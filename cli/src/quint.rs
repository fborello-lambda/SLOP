use std::env;
use std::error::Error;
use std::ffi::OsString;
use std::fmt;
use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Output};

use anyhow::{Context, Result};

use crate::RunArgs;
use crate::config::{Project, QuintSettings};
use crate::exit;

const BIN: &str = if cfg!(windows) { "quint.cmd" } else { "quint" };
const INSTALL_HINT: &str = "Run `pnpm install` at the repo root, or set QUINT to the quint binary";

/// The simulator ran to the end, with the verdict the command did not want:
/// `slop check` found a violation, or `slop trace` found none. `slop` exits with 1.
#[derive(Debug)]
pub struct Verdict {
    #[allow(dead_code)] // Read by MCP and future JSON output.
    pub outcome: Outcome,
    pub message: String,
}

impl fmt::Display for Verdict {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl Error for Verdict {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Holds,
    Violated,
}

pub struct Quint {
    program: PathBuf,
    root: PathBuf,
}

impl Quint {
    /// Finds quint for the project in `root`. Quint runs with `root` as its working directory.
    pub fn find(root: &Path) -> Result<Self> {
        let program = locate(env::var_os("QUINT"), root, env::var_os("PATH"))?;
        Ok(Self {
            program,
            root: root.to_path_buf(),
        })
    }

    pub fn typecheck(&self, spec: &Path, verbose: bool) -> Result<()> {
        let args = vec!["typecheck".into(), spec.into()];
        self.run_expect_success(args, verbose, || {
            format!("quint typecheck failed on {}", spec.display())
        })
    }

    pub fn test(&self, spec: &Path, verbose: bool) -> Result<()> {
        let args = vec!["test".into(), spec.into()];
        self.run_expect_success(args, verbose, || {
            format!("quint test failed on {}", spec.display())
        })
    }

    /// Runs the random simulator. `itf` is relative to the project root (or absolute)
    /// and receives a trace on a violation.
    pub fn simulate(
        &self,
        spec: &Path,
        invariant: &str,
        settings: QuintSettings,
        mbt: bool,
        itf: &Path,
        verbose: bool,
    ) -> Result<Outcome> {
        let itf_path = self.root.join(itf);
        remove_if_present(&itf_path)?;
        let mut args: Vec<OsString> = vec![
            "run".into(),
            spec.into(),
            format!("--invariant={invariant}").into(),
            format!("--max-samples={}", settings.max_samples).into(),
            format!("--max-steps={}", settings.max_steps).into(),
        ];
        if mbt {
            args.push("--mbt".into());
        }
        let mut out_itf = OsString::from("--out-itf=");
        out_itf.push(itf);
        args.push(out_itf);

        if verbose {
            log_command(&args);
        }
        let output = self.run_captured(args)?;
        if output.status.success() {
            if verbose {
                forward_output(&output);
            }
            Ok(Outcome::Holds)
        } else if itf_path.is_file() && is_invariant_violation(&output.stderr) {
            if verbose {
                forward_output(&output);
            }
            Ok(Outcome::Violated)
        } else {
            // Do not leave a runtime-error trace behind as if it were a violation.
            let _ = remove_if_present(&itf_path);
            forward_output(&output);
            Err(exit::child_failed(
                output.status.code(),
                format!(
                    "quint run failed while checking invariant `{invariant}` on {}",
                    spec.display()
                ),
            ))
        }
    }

    fn run_expect_success(
        &self,
        args: Vec<OsString>,
        verbose: bool,
        message: impl FnOnce() -> String,
    ) -> Result<()> {
        let (status, captured) = self.run_step(args, verbose)?;
        if status.success() {
            return Ok(());
        }
        if let Some(output) = captured {
            forward_output(&output);
        }
        Err(exit::child_failed(status.code(), message()))
    }

    fn run_step(&self, args: Vec<OsString>, verbose: bool) -> Result<(ExitStatus, Option<Output>)> {
        if verbose {
            let status = self.run_streaming(args)?;
            Ok((status, None))
        } else {
            let output = self.run_captured(args)?;
            let status = output.status;
            Ok((status, Some(output)))
        }
    }

    fn run_captured(&self, args: Vec<OsString>) -> Result<Output> {
        let mut command = Command::new(&self.program);
        command.args(&args).current_dir(&self.root);
        crate::proc::output(&mut command)
            .map_err(|e| crate::proc::run_error(&e, &self.program, INSTALL_HINT))
    }

    fn run_streaming(&self, args: Vec<OsString>) -> Result<ExitStatus> {
        log_command(&args);
        let mut command = Command::new(&self.program);
        command.args(&args).current_dir(&self.root);
        crate::proc::status(&mut command)
            .map_err(|e| crate::proc::run_error(&e, &self.program, INSTALL_HINT))
    }
}

fn log_command(args: &[OsString]) {
    let shown: Vec<_> = args.iter().map(|a| a.to_string_lossy()).collect();
    eprintln!("slop: quint {}", shown.join(" "));
}

fn is_invariant_violation(stderr: &[u8]) -> bool {
    let stderr = String::from_utf8_lossy(stderr);
    stderr.contains("error: Invariant violated") && !stderr.contains("error: Runtime error")
}

/// Entry point for `slop check`.
pub fn run_check(
    config: Option<&Path>,
    spec_override: Option<&Path>,
    args: &RunArgs,
    verbose: bool,
) -> Result<()> {
    let project = Project::load(config)?;
    let spec = project.spec(spec_override)?;
    let quint = Quint::find(&project.root)?;
    let settings = args.settings(project.manifest.quint);
    check(&project, &quint, &spec, settings, verbose)
}

/// Runs `typecheck`, optional `test`, and `run --invariant` for one spec.
pub fn check(
    project: &Project,
    quint: &Quint,
    spec: &Path,
    settings: QuintSettings,
    verbose: bool,
) -> Result<()> {
    let invariant = &project.manifest.invariant;

    quint.typecheck(spec, verbose)?;
    let text = fs::read_to_string(project.root.join(spec))
        .with_context(|| format!("cannot read {}", spec.display()))?;
    if has_tests(&text) {
        quint.test(spec, verbose)?;
    } else if verbose {
        eprintln!(
            "slop: {} defines no name that ends with `Test`, so quint test is skipped",
            spec.display()
        );
    }

    // A private folder, removed on drop, so no other user can plant the file.
    let scratch = tempfile::tempdir().context("cannot create a temporary folder")?;
    let itf = scratch.path().join("check.itf.json");
    match quint.simulate(spec, invariant, settings, false, &itf, verbose)? {
        Outcome::Holds => {
            eprintln!("slop: invariant `{invariant}` holds on {}", spec.display());
            Ok(())
        }
        Outcome::Violated => Err(Verdict {
            outcome: Outcome::Violated,
            message: format!(
                "invariant `{invariant}` is violated on {}. Run `slop trace` to write the trace",
                spec.display()
            ),
        }
        .into()),
    }
}

fn forward_output(output: &Output) {
    let _ = io::stdout().write_all(&output.stdout);
    let _ = io::stdout().flush();
    let _ = io::stderr().write_all(&output.stderr);
    let _ = io::stderr().flush();
}

/// Order: the QUINT variable, then `node_modules/.bin` in `root` or a parent, then PATH.
fn locate(env_var: Option<OsString>, root: &Path, path_var: Option<OsString>) -> Result<PathBuf> {
    let local = root.ancestors().map(|dir| dir.join("node_modules/.bin"));
    crate::proc::locate(BIN, "QUINT", env_var, local, path_var, INSTALL_HINT)
}

/// True if the spec defines a name that `quint test` runs: one that ends with `Test`.
pub fn has_tests(spec_text: &str) -> bool {
    let stripped: String = spec_text
        .lines()
        .map(|line| line.split_once("//").map_or(line, |(code, _)| code))
        .collect::<Vec<_>>()
        .join("\n");
    let words: Vec<&str> = stripped
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .filter(|w| !w.is_empty())
        .collect();
    words.windows(2).any(|pair| {
        matches!(pair[0], "run" | "val" | "def" | "action" | "temporal")
            && pair[1].ends_with("Test")
    })
}

pub fn remove_if_present(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => {
            Err(e).with_context(|| format!("cannot remove {}", path.display()))
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "").unwrap();
    }

    #[test]
    fn prefers_the_quint_variable() {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("my-quint");
        touch(&program);
        touch(&dir.path().join("node_modules/.bin").join(BIN));
        let found = locate(Some(program.clone().into()), dir.path(), None).unwrap();
        assert_eq!(found, program.canonicalize().unwrap());
    }

    #[test]
    fn keeps_a_bare_command_name_in_the_quint_variable() {
        let found = locate(Some("quint-dev".into()), Path::new("/"), None).unwrap();
        assert_eq!(found, Path::new("quint-dev"));
    }

    #[test]
    fn rejects_a_missing_quint_variable_path() {
        let err = locate(Some("./no/such/quint".into()), Path::new("/"), None).unwrap_err();
        assert!(err.to_string().contains("QUINT is set to"), "{err}");
    }

    #[test]
    fn finds_node_modules_in_a_parent_of_the_root() {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("node_modules/.bin").join(BIN);
        touch(&program);
        let root = dir.path().join("systems/demo");
        fs::create_dir_all(&root).unwrap();
        assert_eq!(locate(None, &root, None).unwrap(), program);
    }

    #[test]
    fn falls_back_to_path() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        touch(&bin.join(BIN));
        let root = dir.path().join("project");
        fs::create_dir_all(&root).unwrap();
        let path_var = env::join_paths([dir.path().join("empty"), bin.clone()]).unwrap();
        assert_eq!(locate(None, &root, Some(path_var)).unwrap(), bin.join(BIN));
    }

    #[test]
    fn tells_the_user_to_install_quint() {
        let dir = tempfile::tempdir().unwrap();
        let err = locate(None, dir.path(), None).unwrap_err().to_string();
        assert!(err.contains("pnpm install"), "{err}");
    }

    #[test]
    fn detects_test_definitions() {
        assert!(has_tests("module m {\n  run initTest = init\n}"));
        assert!(has_tests("pure val sumTest = 1 + 1 == 2"));
        assert!(!has_tests(
            "module m {\n  val safe = x < 3\n  action TestStep = x' = 1\n}"
        ));
        assert!(!has_tests(
            "module m {\n  // run ignoredCommentTest = init\n  val safe = true\n}"
        ));
    }
}
