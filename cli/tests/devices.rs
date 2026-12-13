mod common;

use std::path::Path;
use std::process::Command;

use common::{REPO, text};

fn slop_devices(dir: &Path, args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_slop"))
        .args(args)
        .env("SLOP_DEVICES_NO_PROBE", "1")
        .current_dir(dir)
        .output()
        .unwrap()
}

#[test]
fn devices_lists_or_reports_empty_without_stub_error() {
    let out = slop_devices(Path::new(REPO), &["devices"]);
    assert!(out.status.success(), "{}", text(&out));
    let output = text(&out);
    assert!(!output.contains("not implemented yet"), "{output}");
}

#[test]
fn devices_json_emits_valid_json_array() {
    let out = slop_devices(Path::new(REPO), &["devices", "--json"]);
    assert!(out.status.success(), "{}", text(&out));
    let parsed: serde_json::Value =
        serde_json::from_slice(&out.stdout).expect("slop devices --json must emit JSON");
    assert!(parsed.is_array(), "{parsed}");
}

#[test]
fn devices_rejects_missing_explicit_config() {
    let out = slop_devices(
        Path::new(REPO),
        &["--config", "/nonexistent/slop.toml", "devices"],
    );
    assert_eq!(out.status.code(), Some(1));
    assert!(text(&out).contains("cannot read"), "{}", text(&out));
}
