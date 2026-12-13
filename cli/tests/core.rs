mod common;

use std::path::Path;

use common::{slop_cmd, text};

#[test]
fn help_lists_every_planned_command() {
    let out = slop_cmd(Path::new("."), &["--help"]);
    assert!(out.status.success());
    let help = text(&out);
    let commands_section = help
        .split_once("Commands:")
        .map(|(_, rest)| rest.split_once("\n\n").map_or(rest, |(s, _)| s))
        .unwrap_or("");
    let listed: Vec<&str> = commands_section
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .collect();
    for cmd in [
        "check", "trace", "prove", "hw", "gen", "build", "emu", "devices", "replay", "larp", "ota",
        "report", "mcp",
    ] {
        assert!(
            listed.contains(&cmd),
            "expected `{cmd}` in Commands section of `slop --help`:\n{help}"
        );
    }
}

#[test]
fn unported_commands_print_plain_not_implemented_yet() {
    // `report verify` is ported late (C9); update or remove this test when C9 lands.
    let out = slop_cmd(Path::new("."), &["report", "verify"]);
    assert_eq!(out.status.code(), Some(1));
    let msg = text(&out);
    assert!(msg.contains("not implemented yet"), "{msg}");
    assert!(!msg.contains("issue"), "{msg}");
}

#[test]
fn bad_arguments_exit_with_usage_code() {
    let out = slop_cmd(Path::new("."), &["--no-such-flag"]);
    assert_eq!(out.status.code(), Some(2));
}
