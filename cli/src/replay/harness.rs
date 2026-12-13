//! Builds the generated node logic for the host and runs it.
//!
//! A small generated `main` reads inputs from stdin, one step per line, calls
//! the generated `step` function and prints the state and the output. It goes
//! through the glue contract (`logic.h`) only, like the firmware glue does.
//!
//! The C compiler comes from the `cc` crate, at run time: it honors `CC` and
//! `CFLAGS` and knows the default compiler of each platform. `cc` only builds
//! libraries, so it gives the compiler and `slop` links the program itself.

use std::fmt::{self, Write as _};
use std::fs;
use std::io::{ErrorKind, Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow, bail, ensure};
use tempfile::TempDir;

use crate::config::Lang;
use crate::generate::model::{Module, Ty};
use crate::generate::rust as rust_gen;

/// One scalar field of a record, with its dot-separated path.
#[derive(Clone)]
pub struct Leaf {
    pub path: String,
    pub kind: LeafType,
}

#[derive(Clone)]
pub enum LeafType {
    Int,
    Bool,
    /// The variant names, in index order.
    Enum(Vec<String>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Val {
    Int(i32),
    Bool(bool),
    Enum(String),
}

impl fmt::Display for Val {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Val::Int(n) => write!(f, "{n}"),
            Val::Bool(b) => write!(f, "{b}"),
            Val::Enum(name) => f.write_str(name),
        }
    }
}

/// The scalar fields of record `index`, nested records flattened.
pub fn leaves(module: &Module, index: usize) -> Vec<Leaf> {
    fn walk(module: &Module, index: usize, prefix: &str, out: &mut Vec<Leaf>) {
        for (name, ty) in &module.records[index].fields {
            let path = format!("{prefix}{name}");
            let kind = match *ty {
                Ty::Int => LeafType::Int,
                Ty::Bool => LeafType::Bool,
                Ty::Enum(e) => LeafType::Enum(module.enums[e].variants.clone()),
                Ty::Record(r) => {
                    walk(module, r, &format!("{path}."), out);
                    continue;
                }
            };
            out.push(Leaf { path, kind });
        }
    }
    let mut out = Vec::new();
    walk(module, index, "", &mut out);
    out
}

/// The node logic, compiled to a program in a private temporary folder.
pub struct Harness {
    _dir: TempDir,
    program: PathBuf,
    pub state: Vec<Leaf>,
    pub input: Vec<Leaf>,
    pub output: Vec<Leaf>,
}

/// What the logic did: the state after `init`, then the state and the output
/// after each step.
pub struct Run {
    pub init: Vec<Val>,
    pub steps: Vec<(Vec<Val>, Vec<Val>)>,
}

impl Harness {
    /// `files` are the generated `logic.c`/`logic.h` (for C) or `logic.rs` (for Rust).
    pub fn build(module: &Module, lang: Lang, files: &[(PathBuf, String)]) -> Result<Self> {
        let dir = tempfile::tempdir().context("cannot create a temporary folder")?;
        let mut c_sources = Vec::new();
        for (path, content) in files {
            let name = path
                .file_name()
                .ok_or_else(|| anyhow!("generated file {} has no name", path.display()))?;
            let dest = dir.path().join(name);
            fs::write(&dest, content)
                .with_context(|| format!("cannot write {}", dest.display()))?;
            if dest.extension().is_some_and(|ext| ext == "c") {
                c_sources.push(dest);
            }
        }
        let harness = Self {
            program: dir.path().join("replay"),
            state: leaves(module, module.state),
            input: leaves(module, module.input),
            output: leaves(module, module.output),
            _dir: dir,
        };
        match lang {
            Lang::C => {
                let main = harness._dir.path().join("replay_main.c");
                fs::write(&main, harness.c_driver()).context("cannot write the replay driver")?;
                c_sources.push(main);
                compile_c(&c_sources, harness._dir.path(), &harness.program)?;
            }
            Lang::Rust => {
                let main = harness._dir.path().join("replay_main.rs");
                fs::write(&main, harness.rust_driver(module))
                    .context("cannot write the replay driver")?;
                compile_rust(&main, &harness.program)?;
            }
        }
        Ok(harness)
    }

    fn c_driver(&self) -> String {
        let mut c = String::from(
            "// Replay driver written by `slop replay host`.\n\
             #include <stdio.h>\n#include <string.h>\n#include \"logic.h\"\n\n",
        );
        let print = |c: &mut String, var: &str, leaves: &[Leaf]| {
            for leaf in leaves {
                let _ = writeln!(c, "    printf(\" %lld\", (long long){var}.{});", leaf.path);
            }
        };
        c.push_str("int main(void)\n{\n");
        c.push_str("    logic_state_t s;\n    logic_input_t in;\n    logic_output_t out;\n");
        let _ = writeln!(c, "    long long v[{}];", self.input.len().max(1));
        c.push_str("    memset(&in, 0, sizeof in);\n    logic_init(&s);\n");
        print(&mut c, "s", &self.state);
        c.push_str("    printf(\"\\n\");\n    for (;;) {\n");
        for i in 0..self.input.len() {
            let _ = writeln!(
                c,
                "        if (scanf(\"%lld\", &v[{i}]) != 1) {{\n            return 0;\n        }}"
            );
        }
        for (i, leaf) in self.input.iter().enumerate() {
            let value = match leaf.kind {
                LeafType::Bool => format!("v[{i}] != 0"),
                LeafType::Int | LeafType::Enum(_) => format!("(int)v[{i}]"),
            };
            let _ = writeln!(c, "        in.{} = {value};", leaf.path);
        }
        c.push_str("        logic_step(&s, &in, &out);\n");
        let mut body = String::new();
        print(&mut body, "s", &self.state);
        print(&mut body, "out", &self.output);
        for line in body.lines() {
            let _ = writeln!(c, "    {line}");
        }
        c.push_str("        printf(\"\\n\");\n    }\n}\n");
        c
    }

    fn rust_driver(&self, module: &Module) -> String {
        let records = rust_gen::record_names(module);
        let mut rs = String::from(
            "// Replay driver written by `slop replay host`.\n\
             mod logic;\n\n\
             use std::io::{self, Read as _, Write as _};\n\n",
        );
        let print_leaves = |rs: &mut String, indent: &str, var: &str, leaves: &[Leaf]| {
            for leaf in leaves {
                let expr = match leaf.kind {
                    LeafType::Int => format!("{var}.{}", leaf.path),
                    LeafType::Bool => format!("i32::from({var}.{})", leaf.path),
                    LeafType::Enum(_) => format!("{var}.{} as i64", leaf.path),
                };
                let _ = writeln!(rs, "{indent}write!(out_buf, \" {{}}\", {expr}).unwrap();");
            }
        };
        rs.push_str(
            "fn main() {\n\
                 \x20   let mut s = logic::init();\n\
                 \x20   assert_eq!(logic::state_id(&s), s.mode as u8);\n\
                 \x20   let mut out_buf = io::BufWriter::new(io::stdout().lock());\n",
        );
        print_leaves(&mut rs, "    ", "s", &self.state);
        rs.push_str(
            "    writeln!(out_buf).unwrap();\n\
                 \x20   let mut raw = String::new();\n\
                 \x20   io::stdin().read_to_string(&mut raw).unwrap();\n\
                 \x20   let mut tokens = raw.split_whitespace();\n\
                 \x20   loop {\n",
        );
        for i in 0..self.input.len() {
            let _ = writeln!(
                rs,
                "        let Some(t{i}) = tokens.next() else {{ break; }};\n\
                 \x20       let v{i}: i64 = t{i}.parse().unwrap();"
            );
        }
        let mut idx = 0usize;
        let input_expr = build_rust_record(module, &records, module.input, &mut idx);
        let _ = writeln!(rs, "        let input = {input_expr};");
        rs.push_str(
            "        let (next, out) = logic::step(&s, &input);\n\
                 \x20       s = next;\n\
                 \x20       assert_eq!(logic::state_id(&s), s.mode as u8);\n",
        );
        print_leaves(&mut rs, "        ", "s", &self.state);
        print_leaves(&mut rs, "        ", "out", &self.output);
        rs.push_str(
            "        writeln!(out_buf).unwrap();\n\
                 \x20   }\n\
                 \x20   out_buf.flush().unwrap();\n\
                 }\n",
        );
        rs
    }

    /// Runs the logic on `inputs`, one per step, each in the order of `self.input`.
    pub fn run(&self, inputs: &[Vec<Val>]) -> Result<Run> {
        let mut stdin = String::new();
        for input in inputs {
            for (value, leaf) in input.iter().zip(&self.input) {
                let n = match (value, &leaf.kind) {
                    (Val::Int(n), _) => i64::from(*n),
                    (Val::Bool(b), _) => i64::from(*b),
                    // Variants are numbered from 0 in spec order, as in the generated C.
                    (Val::Enum(name), LeafType::Enum(variants)) => {
                        match variants.iter().position(|v| v == name) {
                            Some(index) => index as i64,
                            None => bail!("input `{}` has no variant `{name}`", leaf.path),
                        }
                    }
                    (Val::Enum(name), _) => {
                        bail!("input `{}` is not a sum type: {name}", leaf.path)
                    }
                };
                let _ = write!(stdin, "{n} ");
            }
            stdin.push('\n');
        }
        let mut child = Command::new(&self.program)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .context("cannot run the replay program")?;
        let mut pipe = child.stdin.take().expect("stdin is piped");
        let mut out = child.stdout.take().expect("stdout is piped");
        // Write and read from other threads: the program fills stdout while it
        // reads, and the main thread watches the clock.
        let writer = std::thread::spawn(move || pipe.write_all(stdin.as_bytes()));
        let reader = std::thread::spawn(move || {
            let mut bytes = Vec::new();
            out.read_to_end(&mut bytes).map(|_| bytes)
        });
        let status = wait(&mut child, RUN_TIMEOUT)?;
        // Check the exit status first: a crash also breaks the input pipe.
        ensure!(status.success(), "the replay program failed: {status}");
        match writer
            .join()
            .map_err(|_| anyhow!("the replay input writer panicked"))?
        {
            Err(e) if e.kind() != ErrorKind::BrokenPipe => {
                return Err(e).context("cannot send the inputs to the replay program");
            }
            _ => {}
        }
        let stdout = reader
            .join()
            .map_err(|_| anyhow!("the replay output reader panicked"))?
            .context("cannot read the output of the replay program")?;
        let text = String::from_utf8(stdout).context("the replay program wrote bad text")?;
        let mut lines = text.lines();
        let init = decode(lines.next().unwrap_or(""), &[&self.state])?;
        let mut steps = Vec::new();
        for line in lines {
            let values = decode(line, &[&self.state, &self.output])?;
            let out = values[self.state.len()..].to_vec();
            let mut state = values;
            state.truncate(self.state.len());
            steps.push((state, out));
        }
        ensure!(
            steps.len() == inputs.len(),
            "the replay program ran {} of {} steps",
            steps.len(),
            inputs.len()
        );
        Ok(Run { init, steps })
    }
}

/// How long the replay program may run. A trace of a few thousand steps
/// takes milliseconds, so a longer run means the program hangs.
const RUN_TIMEOUT: Duration = Duration::from_secs(30);

/// Waits for `child`, and kills it after `limit`.
fn wait(child: &mut Child, limit: Duration) -> Result<ExitStatus> {
    let start = Instant::now();
    loop {
        if let Some(status) = child
            .try_wait()
            .context("cannot wait for the replay program")?
        {
            return Ok(status);
        }
        if start.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            bail!(
                "the replay program ran longer than {} s and was stopped",
                limit.as_secs()
            );
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn decode(line: &str, parts: &[&[Leaf]]) -> Result<Vec<Val>> {
    let leaves: Vec<&Leaf> = parts.iter().flat_map(|part| part.iter()).collect();
    let numbers: Vec<&str> = line.split_whitespace().collect();
    ensure!(
        numbers.len() == leaves.len(),
        "the replay program printed {} values, expected {}",
        numbers.len(),
        leaves.len()
    );
    leaves
        .iter()
        .zip(numbers)
        .map(|(leaf, text)| {
            let n: i64 = text
                .parse()
                .with_context(|| format!("bad value {text} for `{}`", leaf.path))?;
            Ok(match &leaf.kind {
                LeafType::Int => Val::Int(i32::try_from(n)?),
                LeafType::Bool => Val::Bool(n != 0),
                LeafType::Enum(variants) => Val::Enum(
                    usize::try_from(n)
                        .ok()
                        .and_then(|i| variants.get(i))
                        .ok_or_else(|| anyhow!("bad variant {n} for `{}`", leaf.path))?
                        .clone(),
                ),
            })
        })
        .collect()
}

/// Compiles and links `sources` into `program` with the host C compiler.
fn compile_c(sources: &[PathBuf], include: &Path, program: &Path) -> Result<()> {
    let target = env!("SLOP_HOST_TARGET");
    let compiler = cc::Build::new()
        .target(target)
        .host(target)
        .opt_level(0)
        .debug(false)
        .cargo_metadata(false)
        .cargo_warnings(false)
        .emit_rerun_if_env_changed(false)
        .try_get_compiler()
        .context("cannot find a C compiler. Install one, or set CC")?;
    ensure!(
        !compiler.is_like_msvc(),
        "slop replay host does not support MSVC yet. Use clang or gcc, or set CC"
    );
    let mut cmd = compiler.to_command();
    cmd.args(["-std=c11", "-Wall", "-Wextra", "-Werror"])
        .arg("-I")
        .arg(include);
    cmd.args(sources).arg("-o").arg(program);
    let output = crate::proc::output(&mut cmd)
        .with_context(|| format!("cannot run the C compiler {}", compiler.path().display()))?;
    ensure!(
        output.status.success(),
        "the C compiler failed on the generated logic:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(())
}

/// Compiles `source` (which includes `mod logic;`) into `program` with `rustc`.
fn compile_rust(source: &Path, program: &Path) -> Result<()> {
    let rustc = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
    let mut cmd = Command::new(&rustc);
    cmd.arg("--edition=2021")
        .arg("-D")
        .arg("warnings")
        .arg(source)
        .arg("-o")
        .arg(program);
    let output = crate::proc::output(&mut cmd).with_context(|| {
        format!(
            "cannot run the Rust compiler {}. Install rustc, or set RUSTC",
            Path::new(&rustc).display()
        )
    })?;
    ensure!(
        output.status.success(),
        "the Rust compiler failed on the generated logic:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(())
}

/// Builds a Rust struct literal for record `index`, consuming `v{idx}` locals
/// in the same leaf order as [`leaves`].
fn build_rust_record(module: &Module, records: &[String], index: usize, idx: &mut usize) -> String {
    let mut fields = Vec::new();
    for (name, ty) in &module.records[index].fields {
        let value = match *ty {
            Ty::Int => {
                let i = *idx;
                *idx += 1;
                format!("v{i} as i32")
            }
            Ty::Bool => {
                let i = *idx;
                *idx += 1;
                format!("v{i} != 0")
            }
            Ty::Enum(e) => {
                let i = *idx;
                *idx += 1;
                let enum_name = &module.enums[e].name;
                let arms: Vec<String> = module.enums[e]
                    .variants
                    .iter()
                    .enumerate()
                    .map(|(v, variant)| format!("{v} => logic::{enum_name}::{variant}"))
                    .collect();
                format!(
                    "match v{i} {{ {}, _ => panic!(\"bad enum {{}}\", v{i}) }}",
                    arms.join(", ")
                )
            }
            Ty::Record(r) => build_rust_record(module, records, r, idx),
        };
        fields.push(format!("{name}: {value}"));
    }
    format!("logic::{} {{ {} }}", records[index], fields.join(", "))
}
