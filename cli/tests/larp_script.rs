mod common;

use std::fs;
use std::path::Path;

use common::{FIXTURE, REPO, copy_dir, require_quint, slop, text};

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

#[test]
fn trace_itf_resolves_relative_and_symlink_paths_without_hitting_repo_root() {
    let Some(quint) = require_quint() else {
        return;
    };
    let repo = Path::new(REPO);
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path().join("project");
    fs::create_dir_all(&root).unwrap();
    fs::copy(repo.join("slop.toml"), root.join("slop.toml")).unwrap();
    copy_dir(&repo.join("quint/tank_pump"), &root.join("quint/tank_pump"));
    fs::create_dir_all(root.join("traces")).unwrap();

    // Place a decoy `v1.itf.json` at `root` and verify missing `--itf v1.itf.json` from `root/sub`
    // does NOT fall back to `root/v1.itf.json`.
    let root_itf = root.join("v1.itf.json");
    let orig_itf = root.join("traces/orig.itf.json");
    fs::copy(repo.join("quint/traces/v1.itf.json"), &root_itf).unwrap();
    fs::copy(repo.join("quint/traces/v1.itf.json"), &orig_itf).unwrap();

    let sub = root.join("sub");
    fs::create_dir_all(&sub).unwrap();
    let missing = slop(
        &sub,
        &quint,
        &[
            "trace",
            "--spec",
            "../quint/tank_pump/system_v1.qnt",
            "--itf",
            "v1.itf.json",
        ],
    );
    assert_eq!(missing.status.code(), Some(1));
    assert!(
        text(&missing).contains("sub/v1.itf.json"),
        "{}",
        text(&missing)
    );
    assert!(
        !root.join("v1.larp.json").exists(),
        "missing relative path in subdir must not resolve to project root"
    );

    // Existing relative `--itf` from subdir writes sibling `.larp.json`.
    let sub_itf = sub.join("present.itf.json");
    fs::copy(repo.join("quint/traces/v1.itf.json"), &sub_itf).unwrap();
    let rel_ok = slop(
        &sub,
        &quint,
        &[
            "trace",
            "--spec",
            "../quint/tank_pump/system_v1.qnt",
            "--itf",
            "present.itf.json",
        ],
    );
    assert!(rel_ok.status.success(), "{}", text(&rel_ok));
    assert_eq!(
        fs::read(sub.join("present.larp.json")).unwrap(),
        fs::read(repo.join("quint/traces/v1.larp.json")).unwrap()
    );

    // Symlink outside `root` pointing to `root/traces/orig.itf.json` writes next to the symlink,
    // never creating `root/traces/orig.larp.json`.
    #[cfg(unix)]
    {
        let ext = sandbox.path().join("external");
        fs::create_dir_all(&ext).unwrap();
        let link = ext.join("alias.itf.json");
        std::os::unix::fs::symlink(&orig_itf, &link).unwrap();
        let link_ok = slop(
            &root,
            &quint,
            &[
                "trace",
                "--spec",
                "quint/tank_pump/system_v1.qnt",
                "--itf",
                link.to_str().unwrap(),
            ],
        );
        assert!(link_ok.status.success(), "{}", text(&link_ok));
        assert_eq!(
            fs::read(ext.join("alias.larp.json")).unwrap(),
            fs::read(repo.join("quint/traces/v1.larp.json")).unwrap()
        );
        assert!(
            !root.join("traces/orig.larp.json").exists(),
            "symlinked --itf must not write next to symlink target inside project root"
        );
    }
}

#[test]
fn trace_reports_missing_larp_actions_and_unbound_nodes() {
    let Some(quint) = require_quint() else {
        return;
    };
    let repo = Path::new(REPO);

    // Spec missing `fault_off`: the ITF is still written (issue 96), and the
    // missing action is reported as the reason for no LARP script.
    let sandbox = tempfile::tempdir().unwrap();
    let root = sandbox.path();
    fs::copy(repo.join("slop.toml"), root.join("slop.toml")).unwrap();
    copy_dir(&repo.join("quint/tank_pump"), &root.join("quint/tank_pump"));

    let sys_v1 = root.join("quint/tank_pump/system_v1.qnt");
    let sys_text = fs::read_to_string(&sys_v1)
        .unwrap()
        .replace("fault_off", "release_fault");
    fs::write(&sys_v1, sys_text).unwrap();

    let common = root.join("quint/tank_pump/system_common.qnt");
    let common_text = fs::read_to_string(&common)
        .unwrap()
        .replace("fault_off", "release_fault");
    fs::write(&common, common_text).unwrap();

    let bad_out = root.join("no_actions.itf.json");
    let fail_sim = slop(
        root,
        &quint,
        &[
            "trace",
            "--spec",
            "quint/tank_pump/system_v1.qnt",
            "--out",
            bad_out.to_str().unwrap(),
        ],
    );
    assert!(fail_sim.status.success(), "{}", text(&fail_sim));
    assert!(
        text(&fail_sim).contains("no LARP script for this trace")
            && text(&fail_sim).contains("missing LARP action(s): fault_off"),
        "{}",
        text(&fail_sim)
    );
    assert!(
        bad_out.exists(),
        "the ITF trace comes before the LARP check"
    );
    assert!(!root.join("no_actions.larp.json").exists());

    let dummy_itf = root.join("dummy.itf.json");
    fs::copy(repo.join("quint/traces/v1.itf.json"), &dummy_itf).unwrap();
    let fail_itf = slop(
        root,
        &quint,
        &[
            "trace",
            "--spec",
            "quint/tank_pump/system_v1.qnt",
            "--itf",
            dummy_itf.to_str().unwrap(),
        ],
    );
    assert_eq!(fail_itf.status.code(), Some(1));
    assert!(
        text(&fail_itf).contains("missing LARP action(s): fault_off"),
        "{}",
        text(&fail_itf)
    );

    // `slop trace --itf` on an unbound node fixture (`thermostat`) fails naming the unbound node.
    let thermo = tempfile::tempdir().unwrap();
    copy_dir(Path::new(FIXTURE), thermo.path());
    let thermo_dir = thermo.path().join("quint/thermostat");
    let gen_itf = slop(&thermo_dir, &quint, &["trace", "--spec", "system_v1.qnt"]);
    assert!(gen_itf.status.success(), "{}", text(&gen_itf));
    let thermo_itf = thermo.path().join("quint/traces/system_v1.itf.json");
    let unbound_err = slop(
        &thermo_dir,
        &quint,
        &[
            "trace",
            "--spec",
            "system_v1.qnt",
            "--itf",
            thermo_itf.to_str().unwrap(),
        ],
    );
    assert_eq!(unbound_err.status.code(), Some(1));
    assert!(
        text(&unbound_err).contains("heater"),
        "{}",
        text(&unbound_err)
    );
}
