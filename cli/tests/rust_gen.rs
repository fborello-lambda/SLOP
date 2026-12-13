mod common;

use std::fs;
use std::path::Path;
use std::process::Command;

fn compile_no_std(logic_rs: &Path) {
    let dir = tempfile::tempdir().unwrap();
    fs::copy(logic_rs, dir.path().join("logic.rs")).unwrap();
    let lib_rs = dir.path().join("lib.rs");
    fs::write(&lib_rs, "#![no_std]\npub mod logic;\n").unwrap();
    let rustc = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
    let output = Command::new(&rustc)
        .args([
            "--edition=2021",
            "--crate-type=lib",
            "-D",
            "warnings",
            "--emit=metadata",
            "-o",
        ])
        .arg(dir.path().join("liblogic.rmeta"))
        .arg(&lib_rs)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "rustc failed to compile no_std logic.rs:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn gen_writes_no_std_rust_logic_that_compiles_and_passes_check() {
    let Some(quint) = common::require_quint() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    common::copy_dir(Path::new(common::FIXTURE), dir.path());

    let toml_path = dir.path().join("slop.toml");
    let toml = fs::read_to_string(&toml_path).unwrap();
    let rust_toml = toml.replace("lang = \"c\"", "lang = \"rust\"");
    assert_ne!(
        toml, rust_toml,
        "fixture slop.toml should have lang = \"c\""
    );
    fs::write(&toml_path, rust_toml).unwrap();

    let generated = common::slop(dir.path(), &quint, &["gen"]);
    assert!(generated.status.success(), "{}", common::text(&generated));

    let logic_rs = dir.path().join("firmware/heater/src/logic.rs");
    let source = fs::read_to_string(&logic_rs).unwrap();
    assert!(source.contains("#![forbid(unsafe_code)]"));
    assert!(source.contains("pub fn init() -> State"));
    assert!(source.contains("pub fn step(s: &State, i: &Input) -> (State, Output)"));
    assert!(source.contains("pub fn state_id(s: &State) -> u8"));

    compile_no_std(&logic_rs);

    let check = common::slop(dir.path(), &quint, &["gen", "--check"]);
    assert!(check.status.success(), "{}", common::text(&check));
}

#[test]
fn replay_host_on_rust_node_matches_c_verdicts() {
    let Some(quint) = common::require_quint() else {
        return;
    };
    let repo = Path::new(common::REPO);
    let dir = tempfile::tempdir().unwrap();
    let manifest_path = dir.path().join("slop.toml");

    // Copy tank_pump specs + trace into a temp workspace with `tank` set to lang = "rust".
    common::copy_dir(
        &repo.join("quint/tank_pump"),
        &dir.path().join("quint/tank_pump"),
    );
    fs::create_dir_all(dir.path().join("quint/traces")).unwrap();
    fs::copy(
        repo.join("quint/traces/v1.itf.json"),
        dir.path().join("quint/traces/v1.itf.json"),
    )
    .unwrap();
    let repo_toml = fs::read_to_string(repo.join("slop.toml")).unwrap();
    // Switch the `tank` node (second `lang = "c"` after controller) to Rust.
    let rust_toml = repo_toml.replacen(
        "name = \"tank\"\nid = 1\ntarget = \"esp32c3\"\nlang = \"c\"",
        "name = \"tank\"\nid = 1\ntarget = \"esp32c3\"\nlang = \"rust\"",
        1,
    );
    assert_ne!(repo_toml, rust_toml);
    fs::write(&manifest_path, rust_toml).unwrap();

    // Generate `tank` as Rust and verify it compiles as `#![no_std]`.
    let generated = common::slop(dir.path(), &quint, &["gen", "--node", "tank"]);
    assert!(generated.status.success(), "{}", common::text(&generated));
    compile_no_std(&dir.path().join("firmware/tank/src/logic.rs"));

    // v1 tank on v1 trace -> FAIL (exit 1), matching C.
    let fail = common::slop(
        dir.path(),
        &quint,
        &[
            "--spec",
            "quint/tank_pump/system_v1.qnt",
            "replay",
            "host",
            "quint/traces/v1.itf.json",
            "--node",
            "tank",
        ],
    );
    assert_eq!(fail.status.code(), Some(1));
    assert!(
        common::text(&fail).contains("FAIL:"),
        "{}",
        common::text(&fail)
    );

    // v2 tank on v1 trace -> NOT INVOLVED (exit 0), matching C.
    let unchanged = common::slop(
        dir.path(),
        &quint,
        &[
            "replay",
            "host",
            "quint/traces/v1.itf.json",
            "--node",
            "tank",
        ],
    );
    assert_eq!(unchanged.status.code(), Some(0));
    assert!(
        common::text(&unchanged).contains("NOT INVOLVED:"),
        "{}",
        common::text(&unchanged)
    );
}
