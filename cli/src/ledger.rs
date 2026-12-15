//! Run ledger: when `SLOP_RUN_LEDGER` names a file, every `slop` command appends one
//! JSON line to it when it ends. Agents and the observability dashboard read the lines.
//!
//! The ledger never changes a command's result: a write error prints a warning on stderr.

use std::env;
use std::fs::OpenOptions;
use std::io::Write;
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use clap::CommandFactory;
use serde_json::{Map, Value, json};

/// Path of the JSONL file. Unset or empty: no ledger.
pub const LEDGER_VAR: &str = "SLOP_RUN_LEDGER";
/// Optional id that groups the steps of one agent run.
pub const RUN_ID_VAR: &str = "SLOP_RUN_ID";
/// Optional `owner/repo` of an audit target.
pub const TARGET_VAR: &str = "SLOP_TARGET";

/// Fields of the last `--json` envelope this process printed.
static LAST_VERDICT: Mutex<Option<Map<String, Value>>> = Mutex::new(None);

/// Called by `JsonVerdict::print`, so the ledger line carries the same verdict.
pub fn note_verdict(envelope: &Value) {
    if let (Some(obj), Ok(mut last)) = (envelope.as_object(), LAST_VERDICT.lock()) {
        *last = Some(obj.clone());
    }
}

/// One command, from start to exit.
pub struct Step {
    path: Option<String>,
    started: SystemTime,
    clock: Instant,
}

impl Step {
    pub fn start() -> Self {
        let path = env::var(LEDGER_VAR).ok().filter(|p| !p.trim().is_empty());
        Self {
            path,
            started: SystemTime::now(),
            clock: Instant::now(),
        }
    }

    /// Appends the line. Does nothing without `SLOP_RUN_LEDGER`.
    pub fn finish(self, exit_code: u8) {
        let Some(path) = &self.path else { return };
        let verdict = LAST_VERDICT.lock().ok().and_then(|mut v| v.take());
        let line = step_line(
            &command_path(env::args_os().collect()),
            exit_code,
            verdict.as_ref(),
            self.started,
            self.clock.elapsed().as_millis(),
        );
        let written = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .and_then(|mut f| writeln!(f, "{line}"));
        if let Err(err) = written {
            eprintln!("warning: cannot append to the run ledger {path}: {err}");
        }
    }
}

/// Builds one ledger line. Pure except for the environment variables it reads.
pub fn step_line(
    command: &str,
    exit_code: u8,
    verdict: Option<&Map<String, Value>>,
    started: SystemTime,
    duration_ms: u128,
) -> String {
    let field = |k: &str| {
        verdict
            .and_then(|v| v.get(k))
            .cloned()
            .unwrap_or(Value::Null)
    };
    let mut line = json!({
        "type": "step",
        "v": 1,
        "command": command,
        "exit_code": exit_code,
        "outcome": outcome(exit_code),
        "verdict": field("verdict"),
        "started_at": rfc3339(started),
        "duration_ms": duration_ms as u64,
        "slop_version": env!("CARGO_PKG_VERSION"),
    });
    let obj = line.as_object_mut().expect("json! object");
    for key in ["spec", "invariant", "node"] {
        let value = field(key);
        if !value.is_null() {
            obj.insert(key.to_string(), value);
        }
    }
    for (key, var) in [("run_id", RUN_ID_VAR), ("target", TARGET_VAR)] {
        if let Ok(value) = env::var(var)
            && !value.trim().is_empty()
        {
            obj.insert(key.to_string(), Value::String(value));
        }
    }
    serde_json::to_string(&line).expect("ledger line serialization cannot fail")
}

/// Same names as the exit code table in AGENTS.md.
pub fn outcome(exit_code: u8) -> &'static str {
    match exit_code {
        0 => "ok",
        1 => "fail",
        2 => "usage",
        3 => "no_verdict",
        _ => "child_error",
    }
}

/// Subcommand path from the real argument list, for example `replay host` or `check`.
fn command_path(args: Vec<std::ffi::OsString>) -> String {
    let Ok(matches) = crate::Cli::command().try_get_matches_from(args) else {
        return "unknown".to_string();
    };
    let mut names = Vec::new();
    let mut current = &matches;
    while let Some((name, sub)) = current.subcommand() {
        names.push(name.to_string());
        current = sub;
    }
    if names.is_empty() {
        "slop".to_string()
    } else {
        names.join(" ")
    }
}

/// UTC time as `YYYY-MM-DDTHH:MM:SS.mmmZ`, without a date crate.
pub fn rfc3339(t: SystemTime) -> String {
    let d = t.duration_since(UNIX_EPOCH).unwrap_or_default();
    let secs = d.as_secs();
    let (days, rem) = (secs / 86_400, secs % 86_400);
    let (y, m, day) = civil_from_days(days as i64);
    format!(
        "{y:04}-{m:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60,
        d.subsec_millis()
    )
}

/// Howard Hinnant's days-to-civil algorithm (proleptic Gregorian calendar).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn formats_utc_times() {
        assert_eq!(rfc3339(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
        let t = UNIX_EPOCH + Duration::from_millis(1_797_320_831_250);
        assert_eq!(rfc3339(t), "2026-12-15T07:47:11.250Z");
        let leap = UNIX_EPOCH + Duration::from_secs(951_782_400); // 2000-02-29
        assert_eq!(rfc3339(leap), "2000-02-29T00:00:00.000Z");
    }

    #[test]
    fn line_carries_the_json_verdict() {
        let mut verdict = Map::new();
        verdict.insert("verdict".into(), json!("violated"));
        verdict.insert("spec".into(), json!("quint/x/system_v1.qnt"));
        verdict.insert("invariant".into(), json!("safe"));
        let line = step_line("check", 1, Some(&verdict), UNIX_EPOCH, 42);
        let v: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["type"], "step");
        assert_eq!(v["command"], "check");
        assert_eq!(v["outcome"], "fail");
        assert_eq!(v["verdict"], "violated");
        assert_eq!(v["invariant"], "safe");
        assert_eq!(v["duration_ms"], 42);
        assert!(!line.contains('\n'));
    }

    #[test]
    fn outcomes_follow_the_exit_code_table() {
        assert_eq!(outcome(0), "ok");
        assert_eq!(outcome(3), "no_verdict");
        assert_eq!(outcome(127), "child_error");
    }
}
