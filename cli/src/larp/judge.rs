//! Compares observed bench events against the expected node states and outputs
//! in each LARP step.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use crate::larp::bench::Event;
use crate::larp::script::Step;

/// Comparison result for one expected `(node, field)` pair in a LARP step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Row {
    pub node: String,
    pub field: String,
    pub expected: String,
    pub actual: Option<String>,
    /// `None` means the node did not report this field yet (not compared).
    pub matched: Option<bool>,
}

/// Comparison result for one LARP step across all expected fields.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub rows: Vec<Row>,
}

impl Outcome {
    pub fn diverges(&self) -> bool {
        self.rows.iter().any(|r| r.matched == Some(false))
    }

    pub fn compared(&self) -> usize {
        self.rows.iter().filter(|r| r.matched.is_some()).count()
    }

    pub fn diverging_nodes(&self) -> BTreeSet<String> {
        self.rows
            .iter()
            .filter(|r| r.matched == Some(false))
            .map(|r| r.node.clone())
            .collect()
    }

    pub fn compared_nodes(&self) -> BTreeSet<String> {
        self.rows
            .iter()
            .filter(|r| r.matched.is_some())
            .map(|r| r.node.clone())
            .collect()
    }
}

/// Collects bench events and judges each step within a ±1 tick window.
#[derive(Debug, Default)]
pub struct Judge {
    modes: BTreeMap<String, Vec<String>>,
    states: BTreeMap<String, Vec<(i64, String)>>,
    pumps: BTreeMap<String, Vec<(i64, bool)>>,
}

impl Judge {
    pub fn new(modes: BTreeMap<String, Vec<String>>) -> Self {
        Self {
            modes,
            states: BTreeMap::new(),
            pumps: BTreeMap::new(),
        }
    }

    /// Records one bench event. Dropped frames still show what the node sent.
    pub fn observe(&mut self, ev: &Event) {
        let Event::Msg {
            t, src, kind, val, ..
        } = ev
        else {
            return;
        };

        match kind.as_str() {
            "STATE" => {
                if let Some(names) = self.modes.get(src)
                    && let Some(name) = names.get(*val as usize)
                {
                    self.states
                        .entry(src.clone())
                        .or_default()
                        .push((*t, name.clone()));
                }
            }
            "PUMP_CMD" => {
                self.pumps
                    .entry(src.clone())
                    .or_default()
                    .push((*t, *val != 0));
            }
            _ => {}
        }
    }

    /// Judges one LARP step against events observed in `[E - tick_ms, E + tick_ms]`
    /// where `E = anchor + step.t_ms`.
    pub fn judge_step(&self, step: &Step, anchor: i64, tick_ms: i64) -> Outcome {
        let expected_t = anchor + step.t_ms;
        let lo = expected_t - tick_ms;
        let hi = expected_t + tick_ms;

        let mut rows = Vec::new();
        for (node, fields) in &step.expect {
            for (field, expected_val) in fields {
                let row = match field.as_str() {
                    "state" => self.judge_state(node, expected_val, expected_t, lo, hi),
                    "pump" => self.judge_pump(node, expected_val, lo, hi),
                    _ => Row {
                        node: node.clone(),
                        field: field.clone(),
                        expected: format_value(expected_val),
                        actual: None,
                        matched: None,
                    },
                };
                rows.push(row);
            }
        }
        Outcome { rows }
    }

    fn judge_state(
        &self,
        node: &str,
        expected_val: &Value,
        expected_t: i64,
        lo: i64,
        hi: i64,
    ) -> Row {
        let expected = expected_val
            .as_str()
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format_value(expected_val));

        let Some(entries) = self.states.get(node) else {
            return Row {
                node: node.to_owned(),
                field: "state".into(),
                expected,
                actual: None,
                matched: None,
            };
        };

        // Active state at `expected_t` (latest transition at or before `expected_t`),
        // plus any transition inside `(lo, hi]` to allow ±1 tick timing jitter.
        let at_t = entries.iter().rev().find(|(t, _)| *t <= expected_t);
        let in_window: Vec<&(i64, String)> = entries
            .iter()
            .filter(|(t, _)| *t > lo && *t <= hi)
            .collect();

        if at_t.is_none() && in_window.is_empty() {
            return Row {
                node: node.to_owned(),
                field: "state".into(),
                expected,
                actual: None,
                matched: None,
            };
        }

        let matched = at_t.is_some_and(|(_, s)| s == &expected)
            || in_window.iter().any(|(_, s)| s == &expected);
        let actual = at_t
            .map(|(_, s)| s.clone())
            .or_else(|| in_window.last().map(|(_, s)| s.clone()));

        Row {
            node: node.to_owned(),
            field: "state".into(),
            expected,
            actual,
            matched: Some(matched),
        }
    }

    fn judge_pump(&self, node: &str, expected_val: &Value, lo: i64, hi: i64) -> Row {
        let expected_bool = expected_val.as_bool();
        let expected = format_value(expected_val);

        let Some(entries) = self.pumps.get(node) else {
            return Row {
                node: node.to_owned(),
                field: "pump".into(),
                expected,
                actual: None,
                matched: None,
            };
        };

        let in_window: Vec<&(i64, bool)> = entries
            .iter()
            .filter(|(t, _)| *t > lo && *t <= hi)
            .collect();

        if in_window.is_empty() {
            return Row {
                node: node.to_owned(),
                field: "pump".into(),
                expected,
                actual: None,
                matched: None,
            };
        }

        let matched = expected_bool.is_some_and(|want| in_window.iter().any(|(_, v)| *v == want));
        let actual = in_window.last().map(|(_, v)| v.to_string());

        Row {
            node: node.to_owned(),
            field: "pump".into(),
            expected,
            actual,
            matched: Some(matched),
        }
    }
}

fn format_value(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, json};

    use super::*;

    fn sample_modes() -> BTreeMap<String, Vec<String>> {
        BTreeMap::from([
            ("controller".into(), vec!["Off".into(), "On".into()]),
            ("tank".into(), vec!["Boot".into(), "Run".into()]),
            ("cistern".into(), vec!["Boot".into(), "Run".into()]),
        ])
    }

    fn step(t_ms: i64, ctrl_state: &str, pump: bool) -> Step {
        let mut ctrl = Map::new();
        ctrl.insert("state".into(), json!(ctrl_state));
        ctrl.insert("pump".into(), json!(pump));
        let mut tank = Map::new();
        tank.insert("state".into(), json!("Run"));
        Step {
            i: 2,
            t_ms,
            action: "tick".into(),
            args: Map::new(),
            expect: BTreeMap::from([("controller".into(), ctrl), ("tank".into(), tank)]),
        }
    }

    #[test]
    fn judge_matches_state_across_unchanged_steps_and_ignores_unseen_nodes() {
        let mut judge = Judge::new(sample_modes());
        judge.observe(&Event::Msg {
            t: 1100,
            src: "controller".into(),
            dst: "bench".into(),
            kind: "STATE".into(),
            seq: 1,
            val: 1, // On
            act: "fwd".into(),
        });
        judge.observe(&Event::Msg {
            t: 1210,
            src: "controller".into(),
            dst: "bench".into(),
            kind: "PUMP_CMD".into(),
            seq: 2,
            val: 1,
            act: "drop".into(), // dropped frames still show what the node did
        });

        let out = judge.judge_step(&step(200, "On", true), 1000, 100);
        assert!(!out.diverges());
        assert_eq!(out.compared(), 2);
        assert_eq!(
            out.compared_nodes(),
            BTreeSet::from(["controller".to_owned()])
        );
        // tank was never seen -> matched is None
        let tank_row = out.rows.iter().find(|r| r.node == "tank").unwrap();
        assert_eq!(tank_row.matched, None);
        assert_eq!(tank_row.actual, None);
    }

    #[test]
    fn judge_detects_divergence_within_window() {
        let mut judge = Judge::new(sample_modes());
        judge.observe(&Event::Msg {
            t: 1100,
            src: "controller".into(),
            dst: "bench".into(),
            kind: "STATE".into(),
            seq: 1,
            val: 0, // Off
            act: "fwd".into(),
        });
        judge.observe(&Event::Msg {
            t: 1150,
            src: "controller".into(),
            dst: "bench".into(),
            kind: "PUMP_CMD".into(),
            seq: 2,
            val: 0,
            act: "fwd".into(),
        });

        let out = judge.judge_step(&step(100, "On", true), 1000, 100);
        assert!(out.diverges());
        assert_eq!(
            out.diverging_nodes(),
            BTreeSet::from(["controller".to_owned()])
        );
    }
}
