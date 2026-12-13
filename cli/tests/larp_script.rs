mod common;

use std::fs;
use std::path::Path;

use common::{REPO, require_quint, slop, text};

#[test]
fn trace_writes_itf_and_larp_script_matching_committed_v1() {
    let Some(quint) = require_quint() else {
        return;
    };
    let repo = Path::new(REPO);
    let out_dir = tempfile::tempdir().unwrap();
    let out_itf = out_dir.path().join("v1.itf.json");
    let out_larp = out_dir.path().join("v1.larp.json");

    let out = slop(
        repo,
        &quint,
        &[
            "trace",
            "--spec",
            "quint/tank_pump/system_v1.qnt",
            "--out",
            out_itf.to_str().unwrap(),
        ],
    );
    assert!(out.status.success(), "{}", text(&out));
    assert_eq!(
        fs::read(&out_itf).unwrap(),
        fs::read(repo.join("quint/traces/v1.itf.json")).unwrap(),
        "ITF trace must match committed quint/traces/v1.itf.json byte for byte"
    );
    assert_eq!(
        fs::read(&out_larp).unwrap(),
        fs::read(repo.join("quint/traces/v1.larp.json")).unwrap(),
        "LARP script must match committed quint/traces/v1.larp.json byte for byte"
    );
}

#[test]
fn trace_itf_flag_generates_only_larp_script_and_rejects_bad_inputs() {
    let Some(quint) = require_quint() else {
        return;
    };
    let repo = Path::new(REPO);
    let work = tempfile::tempdir().unwrap();
    let tmp_itf = work.path().join("v1.itf.json");
    let tmp_larp = work.path().join("v1.larp.json");
    fs::copy(repo.join("quint/traces/v1.itf.json"), &tmp_itf).unwrap();

    let ok = slop(
        repo,
        &quint,
        &[
            "trace",
            "--spec",
            "quint/tank_pump/system_v1.qnt",
            "--itf",
            tmp_itf.to_str().unwrap(),
        ],
    );
    assert!(ok.status.success(), "{}", text(&ok));
    assert_eq!(
        fs::read(&tmp_larp).unwrap(),
        fs::read(repo.join("quint/traces/v1.larp.json")).unwrap(),
        "`--itf` must write the same LARP script byte for byte"
    );

    let wrong_spec = slop(
        repo,
        &quint,
        &[
            "trace",
            "--spec",
            "quint/tank_pump/system_v2.qnt",
            "--itf",
            tmp_itf.to_str().unwrap(),
        ],
    );
    assert_eq!(wrong_spec.status.code(), Some(1));
    assert!(
        text(&wrong_spec).contains("Pass --spec"),
        "{}",
        text(&wrong_spec)
    );

    let non_violation = slop(
        repo,
        &quint,
        &[
            "trace",
            "--spec",
            "quint/tank_pump/system_v2.qnt",
            "--itf",
            "cli/tests/fixtures/larp/v2.itf.json",
        ],
    );
    assert_eq!(non_violation.status.code(), Some(1));
    assert!(
        text(&non_violation).contains("shows no violation"),
        "{}",
        text(&non_violation)
    );
}
