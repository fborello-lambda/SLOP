//! How the system spec feeds one node.
//!
//! The trace stores system variables, not node inputs. The binding finds the
//! variable that holds the node state, the variables that hold its outputs,
//! and the inputs of every trace step. It reads the node shapes from the
//! generated module and the actions from the system spec, so a new system
//! does not need a hand-written entry here.
//!
//! A node with `now_ms`, `<sensor>_msg` and `<sensor>` inputs, and `has_<sensor>`
//! and `<sensor>_at_ms` in its state, is a controller: one step per LEVEL that
//! arrived, then the tick. Any other node steps on the actions that call its
//! `step`, with inputs taken from its next state and the trace time.

use std::collections::BTreeMap;
use std::path::Path;

use anyhow::{Context, Result, anyhow, bail};
use serde_json::{Map, Value};

use super::harness::{Leaf, LeafType, Val};
use super::itf::{self, Trace};
use crate::config::Project;
use crate::exit;
use crate::quint::Quint;

/// Input field names and values for one call of `step`.
pub type Input = Vec<(String, Val)>;

type State = Map<String, Value>;

pub struct Binding {
    /// The system variable that holds the node state.
    pub state_var: String,
    /// Output fields that the system stores, with their variable.
    pub outputs: Vec<(String, String)>,
    node: String,
    feed: Feed,
    /// Whether each system action calls this node's `step`.
    action_steps: BTreeMap<String, bool>,
}

enum Feed {
    /// One step per `<sensor>_msg` that arrived, then one for the tick.
    Controller { sensors: Vec<String> },
    /// One step on each action that calls the node's `step`.
    Steps { inputs: Vec<(String, Source)> },
}

enum Source {
    NowMs,
    State(String, LeafType),
    True,
    Zero(Val),
}

/// Builds the binding for `node` from the manifest, the module shapes and the
/// system spec. An unknown shape stops with an error; it is never guessed.
#[allow(clippy::too_many_arguments)]
pub fn for_node(
    project: &Project,
    quint: &Quint,
    spec: &Path,
    trace: &Trace,
    node: &str,
    input: &[Leaf],
    state: &[Leaf],
    output: &[Leaf],
) -> Result<Binding> {
    if !project.manifest.nodes.iter().any(|n| n.name == node) {
        bail!("no node `{node}` in slop.toml");
    }
    let state_var = state_var(trace, node, state)?;
    let action_steps = action_steps(quint, spec, node)?;
    let feed = feed(input, state)?;
    let outputs = output_vars(output, trace);
    Ok(Binding {
        state_var,
        outputs,
        node: node.to_string(),
        feed,
        action_steps,
    })
}

impl Binding {
    /// The inputs of the node for the step from `prev` to `next`, made by `action`.
    pub fn inputs(&self, action: &str, prev: &State, next: &State) -> Result<Vec<Input>> {
        if action.is_empty() {
            bail!("the step has no action name. Name every action of the system spec");
        }
        if !self.action_steps.contains_key(action) {
            bail!("unknown action `{action}`. Replay knows only the actions of this system spec");
        }
        // When power returns, the spec restarts the node in its init state.
        // The harness keeps one logic state from start to end, so it cannot
        // follow. Stop instead of reporting a false divergence.
        if power_cut(prev, &self.node)? && !power_cut(next, &self.node)? {
            return Err(exit::error(
                exit::Code::NoVerdict,
                super::Restart.to_string(),
            ));
        }
        let action_steps = self.action_steps.get(action).copied().unwrap_or(false);
        match &self.feed {
            Feed::Controller { sensors } => {
                if action != "tick" || !action_steps {
                    return Ok(Vec::new());
                }
                if power_cut(prev, &self.node)? {
                    return Ok(Vec::new());
                }
                controller_inputs(sensors, &self.state_var, prev, next)
            }
            Feed::Steps { inputs } => {
                if !action_steps || power_cut(prev, &self.node)? {
                    return Ok(Vec::new());
                }
                let now_ms = i32_of(int(var(next, "now_ms")?)?, "now_ms")?;
                let node_state = var(next, &self.state_var)?;
                let mut values = Vec::new();
                for (path, source) in inputs {
                    let value = match source {
                        Source::NowMs => Val::Int(now_ms),
                        Source::State(path, kind) => read_path(node_state, path, kind)
                            .ok_or_else(|| anyhow!("cannot read `{path}` in the node state"))?,
                        Source::True => Val::Bool(true),
                        Source::Zero(value) => value.clone(),
                    };
                    values.push((path.clone(), value));
                }
                Ok(vec![values])
            }
        }
    }
}

fn feed(input: &[Leaf], state: &[Leaf]) -> Result<Feed> {
    let mut sensors = Vec::new();
    for leaf in input {
        let Some(sensor) = leaf.path.strip_suffix("_msg") else {
            continue;
        };
        if input.iter().any(|field| field.path == sensor)
            && state
                .iter()
                .any(|field| field.path == format!("has_{sensor}"))
            && state
                .iter()
                .any(|field| field.path == format!("{sensor}_at_ms"))
        {
            sensors.push(sensor.to_string());
        }
    }
    if !sensors.is_empty() && input.iter().any(|field| field.path == "now_ms") {
        return Ok(Feed::Controller { sensors });
    }

    let mut inputs = Vec::new();
    for leaf in input {
        let source = if leaf.path == "now_ms" {
            Source::NowMs
        } else if let Some(field) = state.iter().find(|field| field.path == leaf.path) {
            Source::State(field.path.clone(), field.kind.clone())
        } else {
            match &leaf.kind {
                LeafType::Bool => Source::True,
                LeafType::Int => Source::Zero(Val::Int(0)),
                LeafType::Enum(variants) => {
                    Source::Zero(Val::Enum(variants.first().cloned().unwrap_or_default()))
                }
            }
        };
        inputs.push((leaf.path.clone(), source));
    }
    Ok(Feed::Steps { inputs })
}

/// The trace variable that holds the node state: the record whose fields match
/// the node's `State` in every state.
fn state_var(trace: &Trace, node: &str, leaves: &[Leaf]) -> Result<String> {
    let mut candidates = Vec::new();
    for name in trace.states[0].keys() {
        if trace.states.iter().all(|state| {
            state
                .get(name)
                .is_some_and(|value| read_state(value, leaves).is_some())
        }) {
            candidates.push(name.clone());
        }
    }
    if candidates.is_empty() {
        bail!(
            "the trace has no variable with the state of node `{node}` ({} fields)",
            leaves.len()
        );
    }
    candidates.sort_by_key(|name| state_name_score(name, node));
    let best = state_name_score(&candidates[0], node);
    let tied: Vec<&String> = candidates
        .iter()
        .filter(|name| state_name_score(name, node) == best)
        .collect();
    if tied.len() > 1 {
        bail!(
            "the trace has several variables that can hold node `{node}`: {}",
            tied.iter()
                .map(|name| name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );
    }
    Ok(candidates[0].clone())
}

fn state_name_score(name: &str, node: &str) -> u8 {
    let name = identifier(name);
    let node = identifier(node);
    let stem = name.strip_suffix("node").unwrap_or(&name);
    let stem = stem.strip_suffix("state").unwrap_or(stem);
    if stem == node {
        0
    } else if name.contains(&node) {
        1
    } else {
        2
    }
}

/// Output variables that the system stores, recognized by type and name.
fn output_vars(output: &[Leaf], trace: &Trace) -> Vec<(String, String)> {
    let mut found = Vec::new();
    for leaf in output {
        let short = leaf.path.rsplit('.').next().unwrap_or(&leaf.path);
        let mut candidates: Vec<(u8, String)> = Vec::new();
        for (name, _) in &trace.states[0] {
            if !trace.states.iter().all(|state| {
                state
                    .get(name)
                    .is_some_and(|value| value_matches(value, &leaf.kind))
            }) {
                continue;
            }
            let score = output_name_score(name, short);
            if score < 2 {
                candidates.push((score, name.clone()));
            }
        }
        candidates.sort();
        if let Some((score, name)) = candidates.first()
            && candidates.iter().filter(|(s, _)| s == score).count() == 1
        {
            found.push((leaf.path.clone(), name.clone()));
        }
    }
    found
}

fn output_name_score(name: &str, output: &str) -> u8 {
    let name = identifier(name);
    let output = identifier(output);
    if name == output {
        0
    } else if name.ends_with(&output) {
        1
    } else {
        2
    }
}

fn value_matches(value: &Value, kind: &LeafType) -> bool {
    match kind {
        LeafType::Int => itf::int(value).is_ok(),
        LeafType::Bool => value.as_bool().is_some(),
        LeafType::Enum(variants) => {
            itf::tag(value).is_ok_and(|tag| variants.iter().any(|v| v == tag))
        }
    }
}

fn read_state(value: &Value, leaves: &[Leaf]) -> Option<Vec<Val>> {
    leaves
        .iter()
        .map(|leaf| read_path(value, &leaf.path, &leaf.kind))
        .collect()
}

fn read_path(record: &Value, path: &str, kind: &LeafType) -> Option<Val> {
    let mut value = record;
    for part in path.split('.') {
        value = value.get(part)?;
    }
    match kind {
        LeafType::Int => Some(Val::Int(i32::try_from(itf::int(value).ok()?).ok()?)),
        LeafType::Bool => Some(Val::Bool(value.as_bool()?)),
        LeafType::Enum(variants) => {
            let tag = itf::tag(value).ok()?;
            variants
                .iter()
                .any(|variant| variant == tag)
                .then(|| Val::Enum(tag.to_string()))
        }
    }
}

fn controller_inputs(
    sensors: &[String],
    state_var: &str,
    prev: &State,
    next: &State,
) -> Result<Vec<Input>> {
    let now_ms = i32_of(int(var(next, "now_ms")?)?, "now_ms")?;
    // The trace does not record which frames the bench delivered. It can only
    // be derived when the network is quiet.
    if let Ok(net) = var(prev, "net") {
        for list in ["delayed", "held"] {
            if !itf::items(itf::field(net, list)?)?.is_empty() {
                bail!(
                    "the bench holds frames in `net.{list}`, so the controller inputs are unknown"
                );
            }
        }
    }
    if let Ok(faults) = var(prev, "faults") {
        for fault in itf::items(faults)? {
            let kind = itf::tag(fault)?;
            if matches!(kind, "Delay" | "Dup" | "Reorder") {
                bail!("a {kind} fault is on, so the controller inputs are unknown");
            }
        }
    }
    let ctrl = var(next, state_var)?;
    let now = Val::Int(now_ms);
    let mut inputs = Vec::new();
    for sensor in sensors {
        let arrived = itf::boolean(itf::field(ctrl, &format!("has_{sensor}"))?)?
            && itf::int(itf::field(ctrl, &format!("{sensor}_at_ms"))?)? == i64::from(now_ms);
        if arrived {
            let value = i32_of(itf::int(itf::field(ctrl, sensor)?)?, sensor)?;
            inputs.push(controller_input(sensors, &now, Some((sensor, value))));
        }
    }
    inputs.push(controller_input(sensors, &now, None));
    Ok(inputs)
}

fn controller_input(sensors: &[String], now: &Val, level: Option<(&str, i32)>) -> Input {
    let mut input = vec![("now_ms".to_string(), now.clone())];
    for sensor in sensors {
        let value = level
            .filter(|(from, _)| from == sensor)
            .map(|(_, value)| value);
        input.push((format!("{sensor}_msg"), Val::Bool(value.is_some())));
        input.push((sensor.clone(), Val::Int(value.unwrap_or(0))));
    }
    input
}

/// Whether a `Power(<node>)` fault is on in `state`.
fn power_cut(state: &State, node: &str) -> Result<bool> {
    let Ok(faults) = var(state, "faults") else {
        return Ok(false);
    };
    let node = identifier(node);
    for fault in itf::items(faults)? {
        if itf::tag(fault)? == "Power"
            && fault
                .get("value")
                .map(itf::tag)
                .transpose()?
                .is_some_and(|tag| identifier(tag) == node)
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn identifier(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// Generated code uses 32-bit ints. A trace value outside that range cannot
/// be replayed.
pub fn i32_of(n: i64, what: &str) -> Result<i32> {
    match i32::try_from(n) {
        Ok(n) => Ok(n),
        Err(_) => bail!("`{what}` = {n} does not fit in a 32-bit int"),
    }
}

fn int(value: &Value) -> Result<i64> {
    itf::int(value)
}

fn var<'a>(state: &'a State, name: &str) -> Result<&'a Value> {
    itf::var(state, name)
}

// ---------------------------------------------------------------------------
// System action scan: which actions call this node's `step`.
// ---------------------------------------------------------------------------

struct Def {
    module: String,
    name: String,
    body: Value,
}

fn action_steps(quint: &Quint, spec: &Path, node: &str) -> Result<BTreeMap<String, bool>> {
    let scratch = tempfile::tempdir().context("cannot create a temporary folder")?;
    let ir_path = scratch.path().join("ir.json");
    let map_path = scratch.path().join("map.json");
    quint.parse(spec, &ir_path, &map_path)?;
    let ir: Value = serde_json::from_str(
        &std::fs::read_to_string(&ir_path).context("cannot read the system IR")?,
    )
    .context("cannot parse the system IR")?;
    let modules = ir["modules"]
        .as_array()
        .context("the system IR has no modules")?;

    let mut defs: Vec<Def> = Vec::new();
    let mut by_name: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    let mut imports: BTreeMap<(String, String), String> = BTreeMap::new();
    for module in modules {
        let module_name = module["name"].as_str().unwrap_or_default();
        for decl in module["declarations"].as_array().into_iter().flatten() {
            match decl["kind"].as_str() {
                Some("import") => {
                    if let (Some(alias), Some(target)) =
                        (decl["qualifiedName"].as_str(), decl["protoName"].as_str())
                    {
                        imports.insert(
                            (module_name.to_string(), alias.to_string()),
                            target.to_string(),
                        );
                    }
                }
                Some("def") => {
                    let name = decl["name"].as_str().unwrap_or_default();
                    let expr = &decl["expr"];
                    let body = if expr["kind"] == "lambda" {
                        expr["expr"].clone()
                    } else {
                        expr.clone()
                    };
                    let index = defs.len();
                    defs.push(Def {
                        module: module_name.to_string(),
                        name: name.to_string(),
                        body,
                    });
                    by_name.entry(name.to_string()).or_default().push(index);
                }
                _ => {}
            }
        }
    }
    for ((module, alias), target) in &imports {
        for (index, def) in defs.iter().enumerate() {
            if &def.module == target {
                by_name
                    .entry(format!("{module}::{alias}::{}", def.name))
                    .or_default()
                    .push(index);
            }
        }
    }

    let mut actions = BTreeMap::new();
    for module in modules {
        let module_name = module["name"].as_str().unwrap_or_default();
        for decl in module["declarations"].as_array().into_iter().flatten() {
            if decl["qualifier"] != "action" {
                continue;
            }
            let name = decl["name"].as_str().unwrap_or_default();
            let mut found = false;
            let mut stack = Vec::new();
            scan(
                &defs,
                &by_name,
                &imports,
                module_name,
                node,
                &decl["expr"],
                &mut stack,
                &mut found,
            );
            actions.insert(name.to_string(), found);
        }
    }
    Ok(actions)
}

#[allow(clippy::too_many_arguments)]
fn scan(
    defs: &[Def],
    by_name: &BTreeMap<String, Vec<usize>>,
    imports: &BTreeMap<(String, String), String>,
    module: &str,
    node: &str,
    expr: &Value,
    stack: &mut Vec<usize>,
    found: &mut bool,
) {
    if *found {
        return;
    }
    match expr {
        Value::Array(items) => {
            for item in items {
                scan(defs, by_name, imports, module, node, item, stack, found);
            }
        }
        Value::Object(object) => {
            if let Some(opcode) = object.get("opcode").and_then(Value::as_str) {
                if calls_node_step(opcode, module, node, imports) {
                    *found = true;
                    return;
                }
                if let Some(index) = resolve_def(by_name, module, opcode)
                    && !stack.contains(&index)
                {
                    stack.push(index);
                    scan(
                        defs,
                        by_name,
                        imports,
                        &defs[index].module,
                        node,
                        &defs[index].body,
                        stack,
                        found,
                    );
                    stack.pop();
                }
            }
            if let Some(name) = object.get("name").and_then(Value::as_str)
                && calls_node_step(name, module, node, imports)
            {
                *found = true;
                return;
            }
            for value in object.values() {
                scan(defs, by_name, imports, module, node, value, stack, found);
            }
        }
        _ => {}
    }
}

fn calls_node_step(
    opcode: &str,
    module: &str,
    node: &str,
    imports: &BTreeMap<(String, String), String>,
) -> bool {
    let Some((alias, name)) = opcode.split_once("::") else {
        return false;
    };
    name == "step"
        && imports
            .get(&(module.to_string(), alias.to_string()))
            .is_some_and(|target| target == node)
}

fn resolve_def(
    by_name: &BTreeMap<String, Vec<usize>>,
    module: &str,
    opcode: &str,
) -> Option<usize> {
    if opcode.contains("::") {
        return by_name
            .get(&format!("{module}::{opcode}"))
            .and_then(|indices| indices.first())
            .copied();
    }
    by_name
        .get(opcode)
        .and_then(|indices| indices.first())
        .copied()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::harness::LeafType;

    fn leaf(path: &str, kind: LeafType) -> Leaf {
        Leaf {
            path: path.into(),
            kind,
        }
    }

    #[test]
    fn feed_comes_from_the_input_and_state_shapes() {
        let controller = feed(
            &[
                leaf("now_ms", LeafType::Int),
                leaf("tank_msg", LeafType::Bool),
                leaf("tank", LeafType::Int),
                leaf("cistern_msg", LeafType::Bool),
                leaf("cistern", LeafType::Int),
            ],
            &[
                leaf("mode", LeafType::Enum(vec!["Off".into(), "On".into()])),
                leaf("has_tank", LeafType::Bool),
                leaf("tank_at_ms", LeafType::Int),
                leaf("tank", LeafType::Int),
                leaf("has_cistern", LeafType::Bool),
                leaf("cistern_at_ms", LeafType::Int),
                leaf("cistern", LeafType::Int),
            ],
        )
        .unwrap();
        assert!(matches!(controller, Feed::Controller { .. }));

        let heater = feed(
            &[
                leaf("now_ms", LeafType::Int),
                leaf("has_temp", LeafType::Bool),
                leaf("temp", LeafType::Int),
            ],
            &[
                leaf("mode", LeafType::Enum(vec!["Off".into(), "Heating".into()])),
                leaf("temp", LeafType::Int),
            ],
        )
        .unwrap();
        let Feed::Steps { inputs } = heater else {
            panic!("heater is not a controller");
        };
        assert!(matches!(inputs[1].1, Source::True));
        assert!(matches!(inputs[2].1, Source::State(..)));
    }

    #[test]
    fn output_names_follow_the_system_variables() {
        assert_eq!(output_name_score("heat", "heat"), 0);
        assert_eq!(output_name_score("ctrl_pump", "pump"), 1);
        assert_eq!(output_name_score("level", "pump"), 2);
    }

    fn power_states(node: &str) -> Vec<State> {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/power_faults.itf.json"
        );
        let text = std::fs::read_to_string(path).unwrap();
        let fixture: Value = serde_json::from_str(&text).unwrap();
        fixture["states"][node]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_object().unwrap().clone())
            .collect()
    }

    fn dummy(node: &str) -> Binding {
        Binding {
            state_var: "plant".to_string(),
            outputs: Vec::new(),
            node: node.to_string(),
            feed: Feed::Steps { inputs: Vec::new() },
            action_steps: BTreeMap::from([("tick".into(), true), ("fault_off".into(), false)]),
        }
    }

    #[test]
    fn a_power_cut_skips_the_node_and_power_back_has_no_verdict() {
        for (node, other) in [("tank", "cistern"), ("cistern", "tank")] {
            let states = power_states(node);
            let (cut, later, back) = (&states[0], &states[1], &states[2]);
            assert!(
                dummy(node).inputs("tick", cut, later).unwrap().is_empty(),
                "{node}"
            );
            assert_eq!(
                dummy(other).inputs("tick", cut, later).unwrap().len(),
                1,
                "{node}"
            );
            let err = dummy(node).inputs("fault_off", later, back).unwrap_err();
            assert_eq!(crate::exit::code(&err), crate::exit::Code::NoVerdict);
        }
    }
}
