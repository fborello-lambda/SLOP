#![allow(dead_code)]

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

// Tests that need `quint` or a C compiler fail when the tool is missing, so a
// machine without them cannot pass by accident. Set SLOP_SKIP_TOOL_TESTS=1 to
// skip those tests instead, for example on a machine without Node.

pub const REPO: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
pub const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/thermostat");
pub const GUARD: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/guard");
pub const FENCE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fence");
pub const DIAL: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/dial");

pub fn find_quint() -> Option<PathBuf> {
    if let Some(path) = env::var_os("QUINT").filter(|v| !v.is_empty()) {
        return Some(path.into());
    }
    let local = Path::new(env!("CARGO_MANIFEST_DIR")).join("../node_modules/.bin/quint");
    if local.is_file() {
        return Some(local);
    }
    let on_path = Command::new("quint").arg("--version").output();
    on_path
        .is_ok_and(|o| o.status.success())
        .then(|| "quint".into())
}

pub fn skip_tool_tests() -> bool {
    env::var_os("SLOP_SKIP_TOOL_TESTS").is_some_and(|v| v == "1")
}

/// Fails the test if quint is missing, unless SLOP_SKIP_TOOL_TESTS=1.
pub fn require_quint() -> Option<PathBuf> {
    if let Some(quint) = find_quint() {
        return Some(quint);
    }
    assert!(
        skip_tool_tests(),
        "quint not found. Run `pnpm install` at the repo root, or set SLOP_SKIP_TOOL_TESTS=1 to skip"
    );
    eprintln!("note: quint not found, skipping because SLOP_SKIP_TOOL_TESTS=1");
    None
}

pub fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), target).unwrap();
        }
    }
}

pub fn slop_cmd(dir: &Path, args: &[&str]) -> Output {
    let output = Command::new(env!("CARGO_BIN_EXE_slop"))
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    eprintln!(
        "$ slop {}\n{}{}",
        args.join(" "),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

pub fn slop(dir: &Path, quint: &Path, args: &[&str]) -> Output {
    let output = Command::new(env!("CARGO_BIN_EXE_slop"))
        .args(args)
        .current_dir(dir)
        .env("QUINT", quint)
        .output()
        .unwrap();
    eprintln!(
        "$ slop {}\n{}{}",
        args.join(" "),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

pub fn text(output: &Output) -> String {
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    text.push_str(&String::from_utf8_lossy(&output.stderr));
    text
}

/// Compiles C files with the host compiler and the warnings the firmware uses.
/// Fails if there is no C compiler, unless SLOP_SKIP_TOOL_TESTS=1: then it
/// returns false, so the caller can skip.
pub fn compile(sources: &[PathBuf], include: &Path, output: &Path, link: bool) -> bool {
    let mut cmd = Command::new(env::var_os("CC").unwrap_or_else(|| "cc".into()));
    cmd.args([
        "-std=c11",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-pedantic",
        "-Wconversion",
        "-Wshadow",
    ])
    .arg("-I")
    .arg(include)
    .args(sources)
    .arg("-o")
    .arg(output);
    if !link {
        cmd.arg("-c");
    }
    let out = match cmd.output() {
        Ok(out) => out,
        Err(error) => {
            assert!(
                skip_tool_tests(),
                "no C compiler: {error}. Install cc, set $CC, or set SLOP_SKIP_TOOL_TESTS=1 to skip"
            );
            eprintln!("note: no C compiler, skipping because SLOP_SKIP_TOOL_TESTS=1");
            return false;
        }
    };
    assert!(
        out.status.success(),
        "cc failed:\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
    true
}
