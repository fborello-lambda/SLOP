//! Reads an ITF trace, the JSON that `quint run --mbt --out-itf` writes.
//! See https://apalache-mc.org/docs/adr/015adr-trace.html.

use std::fs;
use std::path::Path;

use anyhow::{Context, Result, anyhow, bail, ensure};
use serde_json::{Map, Value};

pub struct Trace {
    /// The spec that made the trace, as `#meta.source` gives it.
    pub source: Option<String>,
    /// `#meta.status` is `violation`: the last state breaks the invariant.
    pub violation: bool,
    /// State 0 is the initial state.
    pub states: Vec<Map<String, Value>>,
}

impl Trace {
    pub fn load(path: &Path) -> Result<Self> {
        let text = fs::read_to_string(path)
            .with_context(|| format!("cannot read trace {}", path.display()))?;
        let json: Value = serde_json::from_str(&text)
            .with_context(|| format!("trace {} is not JSON", path.display()))?;
        Self::from_json(&json)
            .with_context(|| format!("trace {} is not an ITF trace", path.display()))
    }

    fn from_json(json: &Value) -> Result<Self> {
        let meta = json.get("#meta");
        let text = |key: &str| meta.and_then(|m| m.get(key)).and_then(Value::as_str);
        let states = json
            .get("states")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("it has no `states` list"))?;
        ensure!(
            states.len() >= 2,
            "it has {} states, at least 2 are needed",
            states.len()
        );
        let states = states
            .iter()
            .enumerate()
            .map(|(i, state)| {
                state
                    .as_object()
                    .cloned()
                    .ok_or_else(|| anyhow!("state {i} is not an object"))
            })
            .collect::<Result<_>>()?;
        Ok(Self {
            source: text("source").map(str::to_string),
            violation: text("status") == Some("violation"),
            states,
        })
    }

    /// The action that led to state `k`. State 0 has none.
    pub fn action(&self, k: usize) -> &str {
        self.states[k]
            .get("mbt::actionTaken")
            .and_then(Value::as_str)
            .unwrap_or("")
    }
}

/// The variable `name` of a state.
pub fn var<'a>(state: &'a Map<String, Value>, name: &str) -> Result<&'a Value> {
    state
        .get(name)
        .ok_or_else(|| anyhow!("the trace has no variable `{name}`"))
}

/// The field at `path` (dot separated) of a record.
pub fn field<'a>(record: &'a Value, path: &str) -> Result<&'a Value> {
    path.split('.').try_fold(record, |value, name| {
        value
            .get(name)
            .ok_or_else(|| anyhow!("the trace has no field `{path}`"))
    })
}

/// An int, written `{"#bigint": "<digits>"}` or as a plain JSON number.
pub fn int(value: &Value) -> Result<i64> {
    if let Some(n) = value.as_i64() {
        return Ok(n);
    }
    let digits = value
        .get("#bigint")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("expected an int, found {value}"))?;
    digits
        .parse()
        .map_err(|_| anyhow!("int {digits} does not fit in 64 bits"))
}

pub fn boolean(value: &Value) -> Result<bool> {
    value
        .as_bool()
        .ok_or_else(|| anyhow!("expected a bool, found {value}"))
}

/// The variant name of a sum type value, `{"tag": "On", "value": ...}`.
pub fn tag(value: &Value) -> Result<&str> {
    value
        .get("tag")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("expected a variant, found {value}"))
}

/// The value that the action leading to `state` picked for `nondet name`.
/// State `k` carries the picks of action `k` in `mbt::nondetPicks`, with
/// `None` for each pick that the action did not use.
pub fn nondet_pick<'a>(state: &'a Map<String, Value>, name: &str) -> Result<&'a Value> {
    let value = field(var(state, "mbt::nondetPicks")?, name)?;
    match tag(value)? {
        "Some" => field(value, "value"),
        _ => bail!("the step picked no `{name}`"),
    }
}

/// The items of a list or a set. A list is a JSON array, a set `{"#set": [...]}`.
pub fn items(value: &Value) -> Result<&[Value]> {
    value
        .as_array()
        .or_else(|| value.get("#set").and_then(Value::as_array))
        .map(Vec::as_slice)
        .ok_or_else(|| anyhow!("expected a list or a set, found {value}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_bigints_and_rejects_other_values() {
        assert_eq!(int(&json!({"#bigint": "-42"})).unwrap(), -42);
        assert_eq!(int(&json!(7)).unwrap(), 7);
        assert!(int(&json!({"#bigint": "99999999999999999999"})).is_err());
        assert!(int(&json!("7")).is_err());
    }

    #[test]
    fn a_trace_needs_states() {
        let err = Trace::from_json(&json!({"#meta": {}, "states": [{}]}))
            .err()
            .unwrap();
        assert!(format!("{err}").contains("at least 2"), "{err}");
        assert!(Trace::from_json(&json!({"vars": []})).is_err());
    }
}
