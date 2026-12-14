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
    let itf_path = project
        .path()
        .join("quint/traces/thermostat/system_v1.itf.json");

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
    let stale_v2 = project
        .path()
        .join("quint/traces/thermostat/system_v2.itf.json");
    fs::write(&stale_v2, "stale").unwrap();
    let out = slop(&dir, &quint, &["trace", "--max-samples", "50"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(text(&out).contains("no violation of `safe` found"));
    assert!(!stale_v2.exists());
}

/// Issue 96 + Issue 88: a non-demo node named `controller` binds from its own
/// system manifest and records non-bench actions as `unbound_actions` instead
/// of failing or assuming tank_pump variables.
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
    let itf = project
        .path()
        .join("quint/traces/thermostat/system.itf.json");
    let script = project
        .path()
        .join("quint/traces/thermostat/system.larp.json");
    assert!(itf.exists(), "{log}");
    assert!(script.exists(), "{log}");
    assert!(log.contains("unbound actions"), "{log}");
    let parsed: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&script).unwrap()).unwrap();
    assert!(
        !parsed["unbound_actions"].as_array().unwrap().is_empty(),
        "expected unbound_actions in script: {parsed}"
    );
}

/// Issue 91: with `out_dir` set, `slop gen` and `slop trace` write only under it.
#[test]
fn out_dir_holds_every_output_of_gen_and_trace() {
    let Some(quint) = require_quint() else {
        return;
    };
    let project = tempfile::tempdir().unwrap();
    copy_dir(Path::new(FIXTURE), project.path());
    let manifest = project.path().join("slop.toml");
    let text_in = fs::read_to_string(&manifest).unwrap();
    fs::write(&manifest, format!("out_dir = \"audit\"\n{text_in}")).unwrap();
    let before = files_of(project.path());

    let out = slop(project.path(), &quint, &["gen"]);
    assert!(out.status.success(), "{}", text(&out));
    let out = slop(
        project.path(),
        &quint,
        &["trace", "--spec", "quint/thermostat/system_v1.qnt"],
    );
    assert!(out.status.success(), "{}", text(&out));

    let added: Vec<_> = files_of(project.path())
        .into_iter()
        .filter(|f| !before.contains(f))
        .collect();
    assert!(!added.is_empty());
    for file in &added {
        assert!(file.starts_with("audit/"), "{file} is outside out_dir");
    }
    assert!(
        project
            .path()
            .join("audit/quint/traces/thermostat/system_v1.itf.json")
            .is_file()
    );
    assert!(
        project
            .path()
            .join("audit/firmware/heater/components/logic/logic.c")
            .is_file()
    );
}

fn files_of(root: &Path) -> std::collections::BTreeSet<String> {
    fn walk(dir: &Path, root: &Path, out: &mut std::collections::BTreeSet<String>) {
        for entry in fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, root, out);
            } else {
                let rel = path.strip_prefix(root).unwrap();
                out.insert(rel.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let mut out = Default::default();
    walk(root, root, &mut out);
    out
}
