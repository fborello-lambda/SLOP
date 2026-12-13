mod common;

use std::fs;
use std::path::Path;
use std::process::Command;

use common::{FIXTURE, copy_dir, require_quint, slop, text};

#[test]
fn check_on_thermostat_fixture_holds_on_v2_and_fails_on_v1() {
    let Some(quint) = require_quint() else {
        return;
    };
    let project = tempfile::tempdir().unwrap();
    copy_dir(Path::new(FIXTURE), project.path());
    let dir = project.path().join("quint/thermostat");

    // Default output is concise: verdict only, no full Quint trace or test log.
    let out = slop(&dir, &quint, &["check"]);
    assert!(out.status.success());
    let out_text = text(&out);
    assert!(out_text.contains("invariant `safe` holds"), "{out_text}");
    assert!(!out_text.contains("2 passing"), "{out_text}");
    assert!(!out_text.contains("[ok]"), "{out_text}");

    // --verbose prints the full Quint output.
    let out = slop(&dir, &quint, &["check", "--verbose"]);
    assert!(out.status.success());
    let out_text = text(&out);
    assert!(out_text.contains("2 passing"), "{out_text}");
    assert!(out_text.contains("invariant `safe` holds"), "{out_text}");

    // v1 violates `safe` and exits 1; default output omits Quint's counterexample dump.
    let out = slop(&dir, &quint, &["check", "--spec", "system_v1.qnt"]);
    assert_eq!(out.status.code(), Some(1));
    let out_text = text(&out);
    assert!(
        out_text.contains("invariant `safe` is violated"),
        "{out_text}"
    );
    assert!(!out_text.contains("[violation]"), "{out_text}");

    // v1 with --verbose prints Quint's full output including [violation].
    let out = slop(
        &dir,
        &quint,
        &["check", "--spec", "system_v1.qnt", "--verbose"],
    );
    assert_eq!(out.status.code(), Some(1));
    let out_text = text(&out);
    assert!(out_text.contains("[violation]"), "{out_text}");
    assert!(
        out_text.contains("invariant `safe` is violated"),
        "{out_text}"
    );
}

#[test]
fn check_reports_missing_quint_with_install_hint() {
    let project = tempfile::tempdir().unwrap();
    copy_dir(Path::new(FIXTURE), project.path());

    let out = Command::new(env!("CARGO_BIN_EXE_slop"))
        .arg("check")
        .current_dir(project.path())
        .env_remove("QUINT")
        .env("PATH", "")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    let out_text = text(&out);
    assert!(out_text.contains("quint not found"), "{out_text}");
    assert!(out_text.contains("pnpm install"), "{out_text}");
}

#[test]
fn check_reports_missing_spec() {
    let project = tempfile::tempdir().unwrap();
    fs::copy(
        Path::new(FIXTURE).join("slop.toml"),
        project.path().join("slop.toml"),
    )
    .unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_slop"))
        .arg("check")
        .current_dir(project.path())
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    let out_text = text(&out);
    assert!(
        out_text.contains("spec file quint/thermostat/system_v2.qnt (from slop.toml) not found"),
        "{out_text}"
    );
}

#[test]
fn check_surfaces_runtime_error_instead_of_reporting_violation() {
    let Some(quint) = require_quint() else {
        return;
    };
    let project = tempfile::tempdir().unwrap();
    copy_dir(Path::new(FIXTURE), project.path());
    let broken = project.path().join("quint/thermostat/broken.qnt");
    fs::write(
        &broken,
        "module broken {\n  var x: int\n  action init = x' = 0\n  action step = x' = 1 / 0\n  val safe = x >= 0\n}\n",
    )
    .unwrap();

    let out = slop(
        project.path(),
        &quint,
        &["check", "--spec", "quint/thermostat/broken.qnt"],
    );
    assert_eq!(out.status.code(), Some(1));
    let out_text = text(&out);
    assert!(
        !out_text.contains("is violated"),
        "runtime error misclassified as invariant violation:\n{out_text}"
    );
    assert!(
        out_text.contains("Runtime error") || out_text.contains("Division by zero"),
        "expected Quint runtime error diagnostics:\n{out_text}"
    );
}
