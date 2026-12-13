//! Process exit codes for the `slop` CLI.
//!
//! Every subcommand maps its error outcomes through [`Code`] and [`ExitError`]
//! so `main()` does not downcast module-specific error types.

use std::fmt;
use std::process::ExitCode;

use anyhow::anyhow;

/// Exit codes returned by the `slop` CLI. See the Exit codes table in AGENTS.md.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    /// Command succeeded.
    Ok,
    /// Command failed (check violation, stale generated file, replay/LARP fail,
    /// OTA refused before END, or runtime/config error).
    Fail,
    /// Invalid CLI arguments (reserved for `clap`).
    Usage,
    /// Outcome could not be decided (LARP incomplete or setup error, host replay
    /// cannot restart a node, OTA outcome unknown after END, or `slop prove`
    /// skipped or Veil gave no verdict).
    NoVerdict,
    /// Non-zero exit code forwarded from a child tool (such as `quint` or `idf.py`).
    Child(u8),
}

impl Code {
    pub fn as_u8(self) -> u8 {
        match self {
            Code::Ok => 0,
            Code::Fail => 1,
            Code::Usage => 2,
            Code::NoVerdict => 3,
            Code::Child(0) => 1,
            Code::Child(code) => code,
        }
    }

    /// Converts a child process exit code (`ExitStatus::code()`) to a non-zero [`Code`].
    pub fn from_child(status: Option<i32>) -> Self {
        status
            .and_then(|c| u8::try_from(c).ok())
            .filter(|&c| c != 0)
            .map_or(Code::Fail, Code::Child)
    }
}

impl From<Code> for ExitCode {
    fn from(code: Code) -> Self {
        ExitCode::from(code.as_u8())
    }
}

/// Error carrying a specific [`Code`] for `main()` to return.
#[derive(Debug)]
pub struct ExitError {
    pub code: Code,
    pub message: String,
}

impl ExitError {
    pub fn new(code: Code, message: impl Into<String>) -> Self {
        let code = match code {
            Code::Ok | Code::Child(0) => Code::Fail,
            other => other,
        };
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for ExitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ExitError {}

/// Builds an [`anyhow::Error`] that causes `slop` to exit with `code`.
pub fn error(code: Code, message: impl Into<String>) -> anyhow::Error {
    ExitError::new(code, message).into()
}

/// Builds an [`anyhow::Error`] that forwards a failed child process exit code.
pub fn child_failed(status: Option<i32>, message: impl Into<String>) -> anyhow::Error {
    ExitError::new(Code::from_child(status), message).into()
}

/// Returns the exit code associated with `err`, defaulting to [`Code::Fail`].
pub fn code(err: &anyhow::Error) -> Code {
    err.downcast_ref::<ExitError>()
        .map_or(Code::Fail, |exit| exit.code)
}

/// Standard error for a planned command that has not been ported yet.
pub fn not_implemented() -> anyhow::Error {
    anyhow!("not implemented yet")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_codes_to_numeric_values() {
        assert_eq!(Code::Ok.as_u8(), 0);
        assert_eq!(Code::Fail.as_u8(), 1);
        assert_eq!(Code::Usage.as_u8(), 2);
        assert_eq!(Code::NoVerdict.as_u8(), 3);
        assert_eq!(Code::Child(2).as_u8(), 2);
        assert_eq!(Code::Child(127).as_u8(), 127);
        assert_eq!(Code::Child(0).as_u8(), 1);
    }

    #[test]
    fn converts_child_exit_status() {
        assert_eq!(Code::from_child(Some(0)), Code::Fail);
        assert_eq!(Code::from_child(None), Code::Fail);
        assert_eq!(Code::from_child(Some(-1)), Code::Fail);
        assert_eq!(Code::from_child(Some(256)), Code::Fail);
        assert_eq!(Code::from_child(Some(2)), Code::Child(2));
        assert_eq!(Code::from_child(Some(42)), Code::Child(42));
    }

    #[test]
    fn extracts_code_through_anyhow_layers() {
        let plain = anyhow!("plain failure");
        assert_eq!(code(&plain), Code::Fail);

        let direct = error(Code::NoVerdict, "bench timed out");
        assert_eq!(code(&direct), Code::NoVerdict);

        let wrapped_outer = direct.context("while running larp");
        assert_eq!(code(&wrapped_outer), Code::NoVerdict);

        let wrapped_context =
            anyhow!("serial port closed").context(ExitError::new(Code::NoVerdict, "no verdict"));
        assert_eq!(code(&wrapped_context), Code::NoVerdict);

        let child = child_failed(Some(12), "quint failed");
        assert_eq!(code(&child), Code::Child(12));

        let never_ok = error(Code::Ok, "errors cannot exit zero");
        assert_eq!(code(&never_ok), Code::Fail);
    }

    #[test]
    fn not_implemented_has_no_issue_number() {
        let msg = format!("{:#}", not_implemented());
        assert_eq!(msg, "not implemented yet");
    }
}
