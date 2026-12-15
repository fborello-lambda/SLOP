//! `SLOP_RUN_LEDGER`: every command appends one JSON line when it ends.

use std::fs;
use std::process::Command;

use serde_json::Value;

#[test]
fn each_command_appends_one_line() {
    let dir = tempfile::tempdir().unwrap();
    let ledger = dir.path().join("runs.jsonl");
    let missing = dir.path().join("missing").join("slop.toml");

    for _ in 0..2 {
        let out = Command::new(env!("CARGO_BIN_EXE_slop"))
            .args(["--config", missing.to_str().unwrap(), "check", "--json"])
            .env("SLOP_RUN_LEDGER", &ledger)
            .env("SLOP_RUN_ID", "run-1")
            .env("SLOP_TARGET", "owner/repo")
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(1), "a missing manifest fails");
    }

    let text = fs::read_to_string(&ledger).unwrap();
    let lines: Vec<Value> = text
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    let v = &lines[0];
    assert_eq!(v["type"], "step");
    assert_eq!(v["command"], "check");
    assert_eq!(v["exit_code"], 1);
    assert_eq!(v["outcome"], "fail");
    assert_eq!(v["verdict"], "error");
    assert_eq!(v["run_id"], "run-1");
    assert_eq!(v["target"], "owner/repo");
    assert!(v["duration_ms"].is_u64());
    assert!(v["started_at"].as_str().unwrap().ends_with('Z'));
}

#[test]
fn no_ledger_without_the_variable() {
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("slop.toml");
    let out = Command::new(env!("CARGO_BIN_EXE_slop"))
        .args(["--config", missing.to_str().unwrap(), "check", "--json"])
        .env_remove("SLOP_RUN_LEDGER")
        .current_dir(dir.path())
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        fs::read_dir(dir.path()).unwrap().count(),
        0,
        "nothing is written"
    );
}
