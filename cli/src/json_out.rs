//! Unified `--json` verdict envelope for `check`, `trace`, `gen`, and `replay host`.
//!
//! Every command prints exactly one JSON object to stdout on both success and
//! failure, while keeping human diagnostics on stderr and preserving exit codes.

use serde::Serialize;
use serde_json::{Map, Value};

use crate::exit;

/// Top-level JSON verdict printed to stdout when `--json` is passed.
#[derive(Debug, Serialize)]
pub struct JsonVerdict {
    pub ok: bool,
    pub command: &'static str,
    pub verdict: &'static str,
    pub exit_code: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invariant: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(flatten)]
    pub details: Map<String, Value>,
}

impl JsonVerdict {
    pub fn ok(command: &'static str, verdict: &'static str) -> Self {
        Self {
            ok: true,
            command,
            verdict,
            exit_code: exit::Code::Ok.as_u8(),
            spec: None,
            invariant: None,
            message: None,
            details: Map::new(),
        }
    }

    pub fn fail(command: &'static str, verdict: &'static str, err: &anyhow::Error) -> Self {
        Self {
            ok: false,
            command,
            verdict,
            exit_code: exit::code(err).as_u8(),
            spec: None,
            invariant: None,
            message: Some(format!("{err:#}")),
            details: Map::new(),
        }
    }

    pub fn spec(mut self, spec: Option<String>) -> Self {
        self.spec = spec;
        self
    }

    pub fn invariant(mut self, invariant: Option<String>) -> Self {
        self.invariant = invariant;
        self
    }

    pub fn field(mut self, key: &str, value: Value) -> Self {
        self.details.insert(key.to_string(), value);
        self
    }

    pub fn print(&self) {
        let json = serde_json::to_string(self).expect("JsonVerdict serialization cannot fail");
        if let Ok(value) = serde_json::from_str(&json) {
            crate::ledger::note_verdict(&value);
        }
        println!("{json}");
    }
}
