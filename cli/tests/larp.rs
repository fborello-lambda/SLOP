//! End-to-end integration tests for `slop larp --bench fake` (C7).

mod common;

use std::process::Command;

#[test]
fn larp_fake_bench_reproduces_v1_bug_and_leaves_trace_on_v2() {
    if common::require_quint().is_none() {
        return;
    }
    let bin = env!("CARGO_BIN_EXE_slop");

    // 1. v1 controller on v1 counterexample -> reproduces_bug (exit 1)
    let v1 = Command::new(bin)
        .args([
            "larp",
            "quint/traces/v1.larp.json",
            "--spec",
            "quint/tank_pump/system_v1.qnt",
            "--bench",
            "fake",
        ])
        .current_dir(env!("CARGO_MANIFEST_DIR").to_owned() + "/..")
        .output()
        .expect("failed to run slop larp on v1");

    let v1_out = String::from_utf8_lossy(&v1.stdout);
    let v1_err = String::from_utf8_lossy(&v1.stderr);
    assert_eq!(
        v1.status.code(),
        Some(1),
        "expected exit 1 (reproduces_bug) on v1.\nstdout:\n{v1_out}\nstderr:\n{v1_err}"
    );
    assert!(
        v1_out.contains("outcome: reproduces_bug (report verdict: fail)"),
        "expected reproduces_bug in stdout:\n{v1_out}\nstderr:\n{v1_err}"
    );

    // 2. v2 controller on v1 counterexample -> leaves_trace (exit 0)
    let v2 = Command::new(bin)
        .args([
            "larp",
            "quint/traces/v1.larp.json",
            "--spec",
            "quint/tank_pump/system_v2.qnt",
            "--bench",
            "fake",
        ])
        .current_dir(env!("CARGO_MANIFEST_DIR").to_owned() + "/..")
        .output()
        .expect("failed to run slop larp on v2");

    let v2_out = String::from_utf8_lossy(&v2.stdout);
    let v2_err = String::from_utf8_lossy(&v2.stderr);
    assert_eq!(
        v2.status.code(),
        Some(0),
        "expected exit 0 (leaves_trace) on v2.\nstdout:\n{v2_out}\nstderr:\n{v2_err}"
    );
    assert!(
        v2_out.contains("outcome: leaves_trace (report verdict: pass)"),
        "expected leaves_trace in stdout:\n{v2_out}\nstderr:\n{v2_err}"
    );
}
