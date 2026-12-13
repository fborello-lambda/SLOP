mod common;

use std::fs;
use std::path::Path;

use serde_json::Value;

fn parse_stdout_json(output: &std::process::Output) -> Value {
    let stdout = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str(stdout.trim())
        .unwrap_or_else(|e| panic!("stdout is not a single JSON object ({e}):\n{stdout}"))
}

#[test]
fn check_json_reports_holds_violated_and_error() {
    let Some(quint) = common::require_quint() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    common::copy_dir(Path::new(common::FIXTURE), dir.path());

    // Holds -> ok: true, verdict: "holds", exit 0
    let ok = common::slop(
        dir.path(),
        &quint,
        &[
            "check",
            "--max-samples",
            "50",
            "--max-steps",
            "10",
            "--json",
        ],
    );
    assert_eq!(ok.status.code(), Some(0));
    let v = parse_stdout_json(&ok);
    assert_eq!(v["ok"], true);
    assert_eq!(v["command"], "check");
    assert_eq!(v["verdict"], "holds");
    assert_eq!(v["exit_code"], 0);
    assert_eq!(v["invariant"], "safe");

    // Violated -> ok: false, verdict: "violated", exit 1
    let bad = common::slop(
        dir.path(),
        &quint,
        &[
            "check",
            "--spec",
            "quint/thermostat/system_v1.qnt",
            "--seed",
            "1",
            "--max-samples",
            "200",
            "--max-steps",
            "30",
            "--json",
        ],
    );
    assert_eq!(bad.status.code(), Some(1));
    let v = parse_stdout_json(&bad);
    assert_eq!(v["ok"], false);
    assert_eq!(v["command"], "check");
    assert_eq!(v["verdict"], "violated");
    assert_eq!(v["exit_code"], 1);
    assert!(v["message"].as_str().is_some());

    // Holds with --verbose -> stdout still strictly one valid JSON object
    let verbose = common::slop(
        dir.path(),
        &quint,
        &[
            "check",
            "--verbose",
            "--max-samples",
            "50",
            "--max-steps",
            "10",
            "--json",
        ],
    );
    assert_eq!(verbose.status.code(), Some(0));
    let v = parse_stdout_json(&verbose);
    assert_eq!(v["ok"], true);
    assert_eq!(v["verdict"], "holds");

    // Setup error -> ok: false, verdict: "error", exit 1
    let err = common::slop(
        dir.path(),
        &quint,
        &["check", "--spec", "missing.qnt", "--json"],
    );
    assert_eq!(err.status.code(), Some(1));
    let v = parse_stdout_json(&err);
    assert_eq!(v["ok"], false);
    assert_eq!(v["command"], "check");
    assert_eq!(v["verdict"], "error");
    assert_eq!(v["exit_code"], 1);
    assert!(v["message"].as_str().is_some());
}

#[test]
fn trace_json_reports_violated_and_holds() {
    let Some(quint) = common::require_quint() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    common::copy_dir(Path::new(common::FIXTURE), dir.path());

    // Violation -> ok: true, verdict: "violated", trace path included
    let out = common::slop(
        dir.path(),
        &quint,
        &[
            "trace",
            "--spec",
            "quint/thermostat/system_v1.qnt",
            "--seed",
            "1",
            "--max-samples",
            "200",
            "--max-steps",
            "30",
            "--json",
        ],
    );
    assert_eq!(out.status.code(), Some(0));
    let v = parse_stdout_json(&out);
    assert_eq!(v["ok"], true);
    assert_eq!(v["command"], "trace");
    assert_eq!(v["verdict"], "violated");
    assert_eq!(v["exit_code"], 0);
    assert_eq!(v["trace"], "quint/traces/thermostat/system_v1.itf.json");

    // Holds -> ok: false, verdict: "holds", exit 1
    let holds = common::slop(
        dir.path(),
        &quint,
        &[
            "trace",
            "--max-samples",
            "50",
            "--max-steps",
            "10",
            "--json",
        ],
    );
    assert_eq!(holds.status.code(), Some(1));
    let v = parse_stdout_json(&holds);
    assert_eq!(v["ok"], false);
    assert_eq!(v["command"], "trace");
    assert_eq!(v["verdict"], "holds");
    assert_eq!(v["exit_code"], 1);
    assert!(v["message"].as_str().is_some());

    // Runtime error during simulation -> stdout still strictly one valid JSON object
    let crash_spec = dir.path().join("quint/thermostat/crash.qnt");
    fs::write(
        &crash_spec,
        "module crash {\n  var x: int\n  action init = x' = 0\n  action step = x' = 1 / 0\n  val safe = x >= 0\n}\n",
    )
    .unwrap();
    let crash = common::slop(
        dir.path(),
        &quint,
        &[
            "trace",
            "--spec",
            "quint/thermostat/crash.qnt",
            "--max-samples",
            "10",
            "--max-steps",
            "5",
            "--json",
        ],
    );
    assert_ne!(crash.status.code(), Some(0));
    let v = parse_stdout_json(&crash);
    assert_eq!(v["ok"], false);
    assert_eq!(v["command"], "trace");
    assert_eq!(v["verdict"], "error");
    assert!(v["message"].as_str().is_some());
}

#[test]
fn gen_json_reports_written_fresh_and_stale() {
    let Some(quint) = common::require_quint() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    common::copy_dir(Path::new(common::FIXTURE), dir.path());

    // Write -> ok: true, verdict: "written", files & diagrams populated
    let wrote = common::slop(dir.path(), &quint, &["gen", "--json"]);
    assert_eq!(wrote.status.code(), Some(0));
    let v = parse_stdout_json(&wrote);
    assert_eq!(v["ok"], true);
    assert_eq!(v["command"], "gen");
    assert_eq!(v["verdict"], "written");
    assert_eq!(v["check"], false);
    assert!(!v["files"].as_array().unwrap().is_empty());
    assert!(!v["diagrams"].as_array().unwrap().is_empty());

    // Check fresh -> ok: true, verdict: "fresh"
    let fresh = common::slop(dir.path(), &quint, &["gen", "--check", "--json"]);
    assert_eq!(fresh.status.code(), Some(0));
    let v = parse_stdout_json(&fresh);
    assert_eq!(v["ok"], true);
    assert_eq!(v["command"], "gen");
    assert_eq!(v["verdict"], "fresh");
    assert_eq!(v["check"], true);

    // Corrupt a generated file -> ok: false, verdict: "stale", exit 1
    let first_file = v["files"][0].as_str().unwrap();
    fs::write(dir.path().join(first_file), "// tampered\n").unwrap();
    let stale = common::slop(dir.path(), &quint, &["gen", "--check", "--json"]);
    assert_eq!(stale.status.code(), Some(1));
    let v = parse_stdout_json(&stale);
    assert_eq!(v["ok"], false);
    assert_eq!(v["command"], "gen");
    assert_eq!(v["verdict"], "stale");
    assert_eq!(v["exit_code"], 1);
    assert!(!v["stale"].as_array().unwrap().is_empty());
}

#[test]
fn replay_host_json_reports_pass_fail_not_involved_and_no_verdict() {
    let Some(quint) = common::require_quint() else {
        return;
    };
    let repo = Path::new(common::REPO);

    // v1 controller reproduces counterexample -> fail, exit 1
    let fail = common::slop(
        repo,
        &quint,
        &[
            "--spec",
            "quint/tank_pump/system_v1.qnt",
            "replay",
            "host",
            "quint/traces/v1.itf.json",
            "--node",
            "controller",
            "--json",
        ],
    );
    assert_eq!(fail.status.code(), Some(1));
    let v = parse_stdout_json(&fail);
    assert_eq!(v["ok"], false);
    assert_eq!(v["command"], "replay host");
    assert_eq!(v["verdict"], "fail");
    assert_eq!(v["exit_code"], 1);
    assert_eq!(v["node"], "controller");
    assert!(v["steps"].as_u64().unwrap() > 0);

    // v2 controller leaves counterexample -> pass with divergence_step, exit 0
    let pass = common::slop(
        repo,
        &quint,
        &[
            "replay",
            "host",
            "quint/traces/v1.itf.json",
            "--node",
            "controller",
            "--json",
        ],
    );
    assert_eq!(pass.status.code(), Some(0));
    let v = parse_stdout_json(&pass);
    assert_eq!(v["ok"], true);
    assert_eq!(v["command"], "replay host");
    assert_eq!(v["verdict"], "pass");
    assert_eq!(v["exit_code"], 0);
    assert!(v["divergence_step"].as_u64().is_some());

    // v2 tank is unchanged -> not_involved, exit 0
    let unchanged = common::slop(
        repo,
        &quint,
        &[
            "replay",
            "host",
            "quint/traces/v1.itf.json",
            "--node",
            "tank",
            "--json",
        ],
    );
    assert_eq!(unchanged.status.code(), Some(0));
    let v = parse_stdout_json(&unchanged);
    assert_eq!(v["ok"], true);
    assert_eq!(v["command"], "replay host");
    assert_eq!(v["verdict"], "not_involved");
    assert_eq!(v["exit_code"], 0);

    // Power-return restart -> no_verdict, exit 3
    let raw = fs::read_to_string(repo.join("quint/traces/v1.itf.json")).unwrap();
    let mut trace: Value = serde_json::from_str(&raw).unwrap();
    trace["#meta"]["status"] = Value::String("ok".to_string());
    let s0 = trace["states"][0].clone();
    let mut s1 = s0.clone();
    s1["#meta"]["index"] = Value::from(1);
    s1["mbt::actionTaken"] = Value::String("fault_on".to_string());
    s1["faults"]["#set"] =
        serde_json::json!([{"tag": "Power", "value": {"tag": "Tank", "value": {"#tup": []}}}]);
    let mut s2 = s0.clone();
    s2["#meta"]["index"] = Value::from(2);
    s2["mbt::actionTaken"] = Value::String("fault_off".to_string());
    s2["faults"]["#set"] = serde_json::json!([]);
    trace["states"] = Value::Array(vec![s0, s1, s2]);
    let dir = tempfile::tempdir().unwrap();
    let restart_trace = dir.path().join("restart.itf.json");
    fs::write(&restart_trace, serde_json::to_string(&trace).unwrap()).unwrap();

    let no_verdict = common::slop(
        repo,
        &quint,
        &[
            "replay",
            "host",
            restart_trace.to_str().unwrap(),
            "--node",
            "tank",
            "--json",
        ],
    );
    assert_eq!(no_verdict.status.code(), Some(3));
    let v = parse_stdout_json(&no_verdict);
    assert_eq!(v["ok"], false);
    assert_eq!(v["command"], "replay host");
    assert_eq!(v["verdict"], "no_verdict");
    assert_eq!(v["exit_code"], 3);
    assert!(!v["trace"].as_str().unwrap().starts_with("//"));
}
