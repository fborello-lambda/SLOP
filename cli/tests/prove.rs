//! `slop prove` against a stand-in `quint`, so the tests never need Lean or Veil.
#![cfg(unix)]

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use common::{FIXTURE, copy_dir, slop, text};
use serde_json::Value;

/// Writes a fake `quint`: `veil status` exits with `status_code`, `verify`
/// prints `verify_out` and exits with `verify_code`. It logs its arguments.
fn fake_quint(dir: &Path, status_code: i32, verify_out: &str, verify_code: i32) -> PathBuf {
    let path = dir.join("fake-quint");
    let script = format!(
        "#!/bin/sh\n\
         echo \"$@\" >> \"{log}\"\n\
         if [ \"$1\" = veil ] && [ \"$2\" = status ]; then\n\
           [ {status_code} -eq 0 ] && echo installed || echo 'not installed /tmp/veil'\n\
           exit {status_code}\n\
         fi\n\
         if [ \"$1\" = verify ]; then\n\
           echo '{verify_out}'\n\
           exit {verify_code}\n\
         fi\n\
         exit 0\n",
        log = dir.join("quint.log").display(),
    );
    fs::write(&path, script).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn project() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    copy_dir(Path::new(FIXTURE), dir.path());
    dir
}

fn proof_json(dir: &Path) -> Value {
    serde_json::from_str(&fs::read_to_string(dir.join("out/proof.json")).unwrap()).unwrap()
}

#[test]
fn skipped_when_veil_is_not_installed() {
    let dir = project();
    let quint = fake_quint(dir.path(), 1, "", 0);
    let out = slop(dir.path(), &quint, &["prove"]);
    let msg = text(&out);
    assert_eq!(out.status.code(), Some(3), "{msg}");
    assert!(
        msg.contains("skipped: Lean/Veil not available")
            && msg.contains("pnpm exec quint veil install"),
        "{msg}"
    );
    let log = fs::read_to_string(dir.path().join("quint.log")).unwrap();
    assert!(!log.contains("verify"), "must not run verify:\n{log}");
    assert!(!log.contains("install"), "must never install:\n{log}");

    let proof = proof_json(dir.path());
    assert_eq!(proof["result"], "skipped");
    assert_eq!(proof["beta"], true);
    assert_eq!(proof["backend"], "veil");
    assert_eq!(proof["spec"], "quint/thermostat/system_v2.qnt");
    assert_eq!(proof["invariant"], "safe");
    assert_eq!(proof["spec_sha256"].as_str().unwrap().len(), 64);
}

#[test]
fn veil_rejection_writes_not_proved() {
    let dir = project();
    let quint = fake_quint(
        dir.path(),
        0,
        "error: Veil could not check the proofs in p.lean",
        1,
    );
    let out = slop(dir.path(), &quint, &["prove", "--inductive"]);
    assert_eq!(out.status.code(), Some(1), "{}", text(&out));
    assert_eq!(proof_json(dir.path())["result"], "not_proved");
    let log = fs::read_to_string(dir.path().join("quint.log")).unwrap();
    assert!(log.contains("--inductive-invariant=safe"), "{log}");
}

#[test]
fn proved_writes_proved_and_tool_error_removes_the_record() {
    let dir = project();
    let quint = fake_quint(dir.path(), 0, "ok", 0);
    let out = slop(dir.path(), &quint, &["prove"]);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out));
    assert_eq!(proof_json(dir.path())["result"], "proved");

    // A tool error is no verdict (3), never "not proved" (1), whatever the
    // child's exit code. The child's code stays in the message.
    for (stderr, child) in [
        ("Segmentation fault", 139),
        ("quint_module: no field airborne", 1),
    ] {
        let quint = fake_quint(dir.path(), 0, stderr, child);
        let out = slop(dir.path(), &quint, &["prove"]);
        assert_eq!(out.status.code(), Some(3), "{}", text(&out));
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(stderr.contains("gave no verdict"), "{stderr}");
        assert!(stderr.contains(&format!("exit code {child}")), "{stderr}");
        assert!(!dir.path().join("out/proof.json").exists());
    }
}

const LEAN: &str = "quint/thermostat/p.lean";

/// Adds a Lean file and a `[prove]` table to the fixture's `slop.toml`.
fn with_prove_settings(dir: &Path, prove: &str) {
    fs::write(dir.join(LEAN), "theorem t : True := trivial\n").unwrap();
    let toml = dir.join("slop.toml");
    let mut text = fs::read_to_string(&toml).unwrap();
    text.push_str("\n[prove]\n");
    text.push_str(prove);
    fs::write(toml, text).unwrap();
}

#[test]
fn proofs_flag_passes_the_lean_file() {
    let dir = project();
    fs::write(dir.path().join(LEAN), "theorem t : True := trivial\n").unwrap();
    let quint = fake_quint(dir.path(), 0, "ok", 0);
    let out = slop(dir.path(), &quint, &["prove", "--proofs", LEAN]);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out));
    let log = fs::read_to_string(dir.path().join("quint.log")).unwrap();
    assert!(
        log.contains(&format!("--proofs={LEAN} --invariant=safe")),
        "{log}"
    );
}

#[test]
fn prove_settings_come_from_slop_toml() {
    let dir = project();
    with_prove_settings(
        dir.path(),
        &format!(
            "spec = \"quint/thermostat/system_v1.qnt\"\ninvariant = \"safe\"\nproofs = \"{LEAN}\"\n"
        ),
    );
    let quint = fake_quint(dir.path(), 0, "ok", 0);
    let out = slop(dir.path(), &quint, &["prove"]);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out));
    let log = fs::read_to_string(dir.path().join("quint.log")).unwrap();
    assert!(
        log.contains("verify quint/thermostat/system_v1.qnt"),
        "{log}"
    );
    assert!(log.contains(&format!("--proofs={LEAN}")), "{log}");
    assert_eq!(
        proof_json(dir.path())["spec"],
        "quint/thermostat/system_v1.qnt"
    );
}

#[test]
fn toml_proofs_never_pair_with_another_spec() {
    let dir = project();
    with_prove_settings(dir.path(), &format!("proofs = \"{LEAN}\"\n"));
    let quint = fake_quint(dir.path(), 0, "ok", 0);
    let v1 = "quint/thermostat/system_v1.qnt";
    let out = slop(dir.path(), &quint, &["prove", "--spec", v1]);
    let msg = text(&out);
    assert_eq!(out.status.code(), Some(2), "{msg}");
    assert!(
        msg.contains("--proofs") && msg.contains("--inductive"),
        "{msg}"
    );
    let log = fs::read_to_string(dir.path().join("quint.log")).unwrap_or_default();
    assert!(!log.contains("verify"), "must not run verify:\n{log}");

    // An explicit mode is fine.
    let out = slop(dir.path(), &quint, &["prove", "--spec", v1, "--inductive"]);
    assert_eq!(out.status.code(), Some(0), "{}", text(&out));
}

#[test]
fn early_error_removes_a_stale_record() {
    let dir = project();
    fs::create_dir_all(dir.path().join("out")).unwrap();
    fs::write(
        dir.path().join("out/proof.json"),
        "{\"result\":\"proved\"}\n",
    )
    .unwrap();
    let quint = fake_quint(dir.path(), 0, "ok", 0);
    let out = slop(dir.path(), &quint, &["prove", "--proofs", "missing.lean"]);
    assert_ne!(out.status.code(), Some(0), "{}", text(&out));
    assert!(!dir.path().join("out/proof.json").exists());
}

#[test]
fn rejects_two_proof_modes() {
    let dir = project();
    let quint = fake_quint(dir.path(), 0, "ok", 0);
    let out = slop(
        dir.path(),
        &quint,
        &["prove", "--inductive", "--synthesize"],
    );
    assert_eq!(out.status.code(), Some(2), "{}", text(&out));
}
