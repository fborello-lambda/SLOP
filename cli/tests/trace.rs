mod common;

use std::fs;
use std::path::Path;

use common::{FIXTURE, copy_dir, require_quint, slop, text};

#[test]
fn trace_is_reproducible_byte_for_byte_and_fails_when_invariant_holds() {
    let Some(quint) = require_quint() else {
        return;
    };
    let project = tempfile::tempdir().unwrap();
    copy_dir(Path::new(FIXTURE), project.path());
    let dir = project.path().join("quint/thermostat");
    let itf_path = project.path().join("quint/traces/system_v1.itf.json");

    let out1 = slop(&dir, &quint, &["trace", "--spec", "system_v1.qnt"]);
    assert!(out1.status.success());
    let first = fs::read(&itf_path).unwrap();
    let first_text = String::from_utf8(first.clone()).unwrap();
    assert!(first_text.contains("mbt::actionTaken"), "{first_text}");
    assert!(first_text.contains("sensor_break"), "{first_text}");
    assert!(!first_text.contains("\"timestamp\""), "{first_text}");
    assert!(!first_text.contains("\"description\""), "{first_text}");

    let out2 = slop(&dir, &quint, &["trace", "--spec", "system_v1.qnt"]);
    assert!(out2.status.success());
    let second = fs::read(&itf_path).unwrap();
    assert_eq!(
        first, second,
        "two seeded `slop trace` runs must match byte for byte"
    );

    // Relative `--out` resolves from the caller's working directory (like `--spec`).
    let custom = dir.join("local_v1.itf.json");
    let out3 = slop(
        &dir,
        &quint,
        &[
            "trace",
            "--spec",
            "system_v1.qnt",
            "--out",
            "local_v1.itf.json",
        ],
    );
    assert!(out3.status.success());
    assert_eq!(fs::read(&custom).unwrap(), first);

    // Invalid `--out` (directory or empty) fails cleanly before running Quint.
    let bad_dot = slop(
        &dir,
        &quint,
        &["trace", "--spec", "system_v1.qnt", "--out", "."],
    );
    assert_eq!(bad_dot.status.code(), Some(1));
    let bad_dir = slop(
        &dir,
        &quint,
        &["trace", "--spec", "system_v1.qnt", "--out", "../traces"],
    );
    assert_eq!(bad_dir.status.code(), Some(1));
    let bad_empty = slop(
        &dir,
        &quint,
        &["trace", "--spec", "system_v1.qnt", "--out", ""],
    );
    assert_eq!(bad_empty.status.code(), Some(2));

    // A spec that holds fails with exit 1 and removes any stale trace at the target path.
    let stale_v2 = project.path().join("quint/traces/system_v2.itf.json");
    fs::write(&stale_v2, "stale").unwrap();
    let out = slop(&dir, &quint, &["trace", "--max-samples", "50"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(text(&out).contains("no violation of `safe` found"));
    assert!(!stale_v2.exists());
}

/// Issue 88 & 96: a non-demo node named `controller` derives its layout from
/// `slop.toml` and the spec IR, writes both the ITF and the LARP script, and
/// records any in-model actions without a bench `@C` command in `unbound`.
#[test]
fn trace_writes_itf_for_a_controller_node_without_larp_actions() {
    let Some(quint) = require_quint() else {
        return;
    };
    let project = tempfile::tempdir().unwrap();
    copy_dir(
        &Path::new(FIXTURE).with_file_name("controller_named"),
        project.path(),
    );

    let out = slop(project.path(), &quint, &["trace"]);
    let log = text(&out);
    assert!(out.status.success(), "{log}");
    let itf = project.path().join("quint/traces/system.itf.json");
    let larp = project.path().join("quint/traces/system.larp.json");
    assert!(itf.exists(), "{log}");
    assert!(larp.exists(), "{log}");
    let script: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&larp).unwrap()).unwrap();
    let steps = script["steps"].as_array().unwrap();
    assert!(!steps.is_empty());
    assert!(steps[0]["expect"]["controller"]["state"].is_string());
    assert!(
        !script["unbound"].as_array().unwrap().is_empty(),
        "in-model actions without bench commands must be listed in `unbound`: {script}"
    );
}
