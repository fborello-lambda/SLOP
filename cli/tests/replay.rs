mod common;

use std::fs;
use std::path::Path;
use std::process::{Command, Output};

use common::{FIXTURE, REPO, copy_dir, require_quint, skip_tool_tests, slop, text};

/// Fails the test if no C compiler is available, unless tool tests are skipped.
fn require_cc() -> bool {
    let cc = std::env::var_os("CC").unwrap_or_else(|| "cc".into());
    if Command::new(cc).arg("--version").output().is_ok() {
        return true;
    }
    assert!(
        skip_tool_tests(),
        "no C compiler found. Install one, or set SLOP_SKIP_TOOL_TESTS=1 to skip"
    );
    eprintln!("note: no C compiler, skipping because SLOP_SKIP_TOOL_TESTS=1");
    false
}

fn replay(project: &Path, quint: &Path, trace: &Path, node: &str, spec: &str) -> Output {
    slop(
        project,
        quint,
        &[
            "replay",
            "host",
            trace.to_str().unwrap(),
            "--node",
            node,
            "--spec",
            spec,
        ],
    )
}

#[test]
fn replay_host_fails_the_v1_trace_on_v1_and_passes_it_on_v2() {
    let Some(quint) = require_quint() else {
        return;
    };
    if !require_cc() {
        return;
    }
    let trace = Path::new(REPO).join("quint/traces/v1.itf.json");

    let v1 = replay(
        Path::new(REPO),
        &quint,
        &trace,
        "controller",
        "quint/tank_pump/system_v1.qnt",
    );
    assert_eq!(v1.status.code(), Some(1), "{}", text(&v1));
    assert!(
        text(&v1).contains("the logic reproduces the violation at step 325"),
        "{}",
        text(&v1)
    );

    // The last tank LEVEL arrives at 100 ms; the tank node goes down at
    // 1000 ms. v2 drops the reading once it is older than 3 s, so it stops
    // the pump at 3200 ms while v1 keeps it on.
    let v2 = replay(
        Path::new(REPO),
        &quint,
        &trace,
        "controller",
        "quint/tank_pump/system_v2.qnt",
    );
    assert!(v2.status.success(), "{}", text(&v2));
    let out = text(&v2);
    assert!(
        out.contains("step 34 (tick, now_ms 3200): the logic differs"),
        "{out}"
    );
    assert!(out.contains("mode: trace On, logic Off"), "{out}");
    assert!(out.contains("pump: trace true, logic false"), "{out}");
}

#[test]
fn replay_host_calls_an_unchanged_node_not_involved() {
    let Some(quint) = require_quint() else {
        return;
    };
    if !require_cc() {
        return;
    }
    let trace = Path::new(REPO).join("quint/traces/v1.itf.json");

    // The tank logic is the same in v1 and v2, and it follows the trace.
    let out = replay(
        Path::new(REPO),
        &quint,
        &trace,
        "tank",
        "quint/tank_pump/system_v2.qnt",
    );
    assert!(out.status.success(), "{}", text(&out));
    assert!(text(&out).contains("NOT INVOLVED"), "{}", text(&out));

    // On the spec that made the trace, it reproduces the run like any node.
    let out = replay(
        Path::new(REPO),
        &quint,
        &trace,
        "tank",
        "quint/tank_pump/system_v1.qnt",
    );
    assert_eq!(out.status.code(), Some(1), "{}", text(&out));
    assert!(
        text(&out).contains("the logic reproduces the violation at step 325"),
        "{}",
        text(&out)
    );
}

#[test]
fn replay_host_replays_the_thermostat_fixture() {
    let Some(quint) = require_quint() else {
        return;
    };
    if !require_cc() {
        return;
    }
    let project = tempfile::tempdir().unwrap();
    copy_dir(Path::new(FIXTURE), project.path());

    let out = slop(
        project.path(),
        &quint,
        &["trace", "--spec", "quint/thermostat/system_v1.qnt"],
    );
    assert!(out.status.success(), "{}", text(&out));
    let trace = project.path().join("quint/traces/system_v1.itf.json");

    // The trace comes from heater v1. It reproduces the run on v1, and the
    // plausibility check of v2 leaves it.
    let v1 = replay(
        project.path(),
        &quint,
        &trace,
        "heater",
        "quint/thermostat/system_v1.qnt",
    );
    assert_eq!(v1.status.code(), Some(1), "{}", text(&v1));
    assert!(
        text(&v1).contains("the logic reproduces the violation"),
        "{}",
        text(&v1)
    );

    let v2 = replay(
        project.path(),
        &quint,
        &trace,
        "heater",
        "quint/thermostat/system_v2.qnt",
    );
    assert!(v2.status.success(), "{}", text(&v2));
    let out = text(&v2);
    assert!(
        out.contains("step 4 (tick, now_ms 3000): the logic differs"),
        "{out}"
    );
    assert!(out.contains("mode: trace Heating, logic Fault"), "{out}");
    assert!(out.contains("heat: trace true, logic false"), "{out}");
}

#[test]
fn replay_host_rejects_bad_input_with_clear_errors() {
    let Some(quint) = require_quint() else {
        return;
    };
    if !require_cc() {
        return;
    }
    let repo = Path::new(REPO);
    let v1 = "quint/tank_pump/system_v1.qnt";
    let trace = repo.join("quint/traces/v1.itf.json");
    let dir = tempfile::tempdir().unwrap();

    let out = replay(repo, &quint, &trace, "heater", v1);
    assert!(!out.status.success());
    assert!(
        text(&out).contains("no node `heater` in slop.toml. Nodes: controller, tank, cistern"),
        "{}",
        text(&out)
    );

    let missing = dir.path().join("missing.itf.json");
    let out = replay(repo, &quint, &missing, "controller", v1);
    assert!(!out.status.success());
    assert!(text(&out).contains("cannot read trace"), "{}", text(&out));

    let not_itf = dir.path().join("not.itf.json");
    fs::write(&not_itf, r#"{"vars": []}"#).unwrap();
    let out = replay(repo, &quint, &not_itf, "controller", v1);
    assert!(!out.status.success());
    assert!(text(&out).contains("is not an ITF trace"), "{}", text(&out));

    // A trace that disagrees with the logic of its own spec is a bug, not a pass.
    let mut json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&trace).unwrap()).unwrap();
    json["states"][5]["ctrl"]["tank"] = serde_json::json!({"#bigint": "999"});
    let tampered = dir.path().join("tampered.itf.json");
    fs::write(&tampered, json.to_string()).unwrap();
    let out = replay(repo, &quint, &tampered, "controller", v1);
    assert!(!out.status.success());
    assert!(
        text(&out).contains("differs from the trace of its own spec at step 5"),
        "{}",
        text(&out)
    );

    // With the fixed spec, replay still checks the trace on its own spec first.
    let out = replay(
        repo,
        &quint,
        &tampered,
        "controller",
        "quint/tank_pump/system_v2.qnt",
    );
    assert!(!out.status.success());
    assert!(
        text(&out).contains("the spec of the trace, differs from the trace at step 5"),
        "{}",
        text(&out)
    );

    // Without its spec, a counterexample cannot be checked.
    let mut json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&trace).unwrap()).unwrap();
    json["#meta"].as_object_mut().unwrap().remove("source");
    let sourceless = dir.path().join("sourceless.itf.json");
    fs::write(&sourceless, json.to_string()).unwrap();
    let out = replay(
        repo,
        &quint,
        &sourceless,
        "controller",
        "quint/tank_pump/system_v2.qnt",
    );
    assert!(!out.status.success());
    assert!(
        text(&out).contains("is a counterexample without `#meta.source`"),
        "{}",
        text(&out)
    );

    // An unknown action name: replay cannot tell whether it steps the node.
    let mut json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&trace).unwrap()).unwrap();
    json["states"][7]["mbt::actionTaken"] = serde_json::json!("");
    let unnamed = dir.path().join("unnamed.itf.json");
    fs::write(&unnamed, json.to_string()).unwrap();
    let out = replay(repo, &quint, &unnamed, "tank", v1);
    assert!(!out.status.success());
    assert!(
        text(&out).contains("at step 7: the step has no action name"),
        "{}",
        text(&out)
    );

    // A delay fault hides how many LEVEL frames reached the controller.
    let mut json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(&trace).unwrap()).unwrap();
    json["states"][20]["faults"] = serde_json::json!({"#set": [
        {"tag": "Delay", "value": {"tag": "Tank", "value": {"#tup": []}}}
    ]});
    let delayed = dir.path().join("delayed.itf.json");
    fs::write(&delayed, json.to_string()).unwrap();
    let out = replay(repo, &quint, &delayed, "controller", v1);
    assert!(!out.status.success());
    assert!(
        text(&out).contains(
            "cannot derive the inputs of node `controller` at step 21: a Delay fault is on"
        ),
        "{}",
        text(&out)
    );
}
