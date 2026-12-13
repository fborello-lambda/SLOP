mod common;

use std::env;
use std::fs;
use std::path::Path;
use std::process::Command;

use common::{FIXTURE, REPO, skip_tool_tests, slop_cmd, text};

/// The C host tests of the serial OTA receiver: the frame parser on the
/// vectors that `cli/src/ota.rs` also checks, and the session state machine.
#[test]
fn slop_ota_c_host_tests_pass() {
    let run = Path::new(REPO).join("firmware/common/slop_ota/host_test/run.sh");
    let out = match Command::new("sh")
        .arg(run)
        .env("CC", env::var_os("CC").unwrap_or_else(|| "cc".into()))
        .output()
    {
        Ok(out) => out,
        Err(e) => {
            assert!(skip_tool_tests(), "cannot run sh: {e}");
            return;
        }
    };
    if !out.status.success() && skip_tool_tests() {
        eprintln!("note: C host tests skipped: {}", text(&out));
        return;
    }
    assert!(out.status.success(), "{}", text(&out));
    assert!(text(&out).contains("slop_ota frame parser: all checks pass"));
    assert!(text(&out).contains("slop_ota session: all checks pass"));
}

/// A merged image is refused before the port is opened, with exit code 1.
#[test]
fn ota_refuses_a_merged_image_before_opening_the_port() {
    let dir = tempfile::tempdir().unwrap();
    common::copy_dir(Path::new(FIXTURE), dir.path());
    let image = dir.path().join("merged.bin");
    let mut bytes = vec![0xE9u8; 64];
    bytes[32..36].copy_from_slice(&[0, 0, 0, 0]);
    fs::write(&image, &bytes).unwrap();
    let node = node_name(dir.path());
    let out = slop_cmd(
        dir.path(),
        &[
            "ota",
            &node,
            "--port",
            "/dev/null/no-such-port",
            image.to_str().unwrap(),
        ],
    );
    assert_eq!(out.status.code(), Some(1), "{}", text(&out));
    assert!(text(&out).contains("no app description"), "{}", text(&out));
}

/// The first node name in the fixture's slop.toml.
fn node_name(dir: &Path) -> String {
    let manifest = fs::read_to_string(dir.join("slop.toml")).unwrap();
    manifest
        .lines()
        .find_map(|l| l.trim().strip_prefix("name = "))
        .map(|v| v.trim_matches('"').to_string())
        .unwrap()
}
