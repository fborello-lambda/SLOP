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
//! `step`. Each input of such a node comes from the first rule that applies:
//! 1. `now_ms` is the time of the trace state.
//! 2. A literal in every call of `<node>::step` in the system spec.
//! 3. A `nondet` name of the action, read from `mbt::nondetPicks` of the
//!    trace state that the step made.
//! 4. A system variable, read from the trace state before the step: the
//!    action reads its variables in that state.
//! 5. A field of the node state with the same name and type: the one rule
//!    that assumes a node stores the input it was given.
//! 6. Otherwise the input is unknown. Replay runs the logic with several
//!    values for it and stops with no verdict (exit 3) if the verdict
//!    changes, so an input that matters is never guessed. A sum-type input
//!    stops at once, as there is no small set of values to try.

use std::collections::{BTreeMap, BTreeSet};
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
    /// Output fields with no variable in the trace. Replay does not compare them.
    pub unmatched: Vec<String>,
    /// Inputs that nothing in the trace or the spec gives, each with the
    /// reason. See rule 6.
    pub unknown: Vec<String>,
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
    Const(Val),
    /// `nondet` name, and the path inside the picked value.
    Pick(String, String, LeafType),
    /// System variable, and the path inside its value.
    Var(String, String, LeafType),
    Unknown(LeafType, String),
}

/// Values tried for an unknown input, one per replay.
const FILLS: [i32; 4] = [0, 1, 1000, 1_000_000];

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
    let scan = SystemIr::load(quint, spec)?.scan(node);
    let vars: BTreeSet<String> = trace.states[0]
        .keys()
        .filter(|name| !name.starts_with("mbt::"))
        .cloned()
        .collect();
    let feed = feed(node, input, state, &scan, &vars)?;
    let unknown = match &feed {
        Feed::Steps { inputs } => inputs
            .iter()
            .filter_map(|(path, source)| match source {
                Source::Unknown(_, why) => Some(format!("{path} ({why})")),
                _ => None,
            })
            .collect(),
        Feed::Controller { .. } => Vec::new(),
    };
    let (outputs, unmatched) = output_vars(output, trace)?;
    Ok(Binding {
        state_var,
        outputs,
        unmatched,
        unknown,
        node: node.to_string(),
        feed,
        action_steps: scan.actions,
    })
}

impl Binding {
    /// How many replays an unknown input needs: one value of `FILLS` each.
    pub fn fills(&self) -> usize {
        if self.unknown.is_empty() {
            1
        } else {
            FILLS.len()
        }
    }

    /// The inputs of the node for the step from `prev` to `next`, made by
    /// `action`. `fill` picks the value of every unknown input.
    pub fn inputs(
        &self,
        action: &str,
        prev: &State,
        next: &State,
        fill: usize,
    ) -> Result<Vec<Input>> {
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
                        Source::Const(value) => value.clone(),
                        Source::Pick(name, rest, kind) => {
                            read_path(itf::nondet_pick(next, name)?, rest, kind).ok_or_else(
                                || anyhow!("the pick `{name}` does not fit input `{path}`"),
                            )?
                        }
                        Source::Var(name, rest, kind) => read_path(var(prev, name)?, rest, kind)
                            .ok_or_else(|| {
                                anyhow!("the variable `{name}` does not fit input `{path}`")
                            })?,
                        Source::Unknown(LeafType::Bool, _) => Val::Bool(fill % 2 == 1),
                        Source::Unknown(..) => Val::Int(FILLS[fill % FILLS.len()]),
                    };
                    values.push((path.clone(), value));
                }
                Ok(vec![values])
            }
        }
    }
}

fn feed(
    node: &str,
    input: &[Leaf],
    state: &[Leaf],
    scan: &Scan,
    vars: &BTreeSet<String>,
) -> Result<Feed> {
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
        let (top, rest) = leaf.path.split_once('.').unwrap_or((&leaf.path, ""));
        let arg = scan.args.get(top);
        let name = match arg {
            Some(Arg::Name(name)) => Some(name),
            _ => None,
        };
        let source = if leaf.path == "now_ms" {
            Source::NowMs
        } else if let Some(Arg::Lit(value)) = arg
            && rest.is_empty()
        {
            Source::Const(value.clone())
        } else if let Some(name) = name.filter(|name| scan.nondets.contains(*name)) {
            Source::Pick(name.clone(), rest.to_string(), leaf.kind.clone())
        } else if let Some(name) =
            name.filter(|name| vars.contains(*name) && !scan.locals.contains(*name))
        {
            Source::Var(name.clone(), rest.to_string(), leaf.kind.clone())
        } else if let Some(field) = state
            .iter()
            .find(|field| field.path == leaf.path && same_kind(&field.kind, &leaf.kind))
        {
            Source::State(field.path.clone(), field.kind.clone())
        } else {
            let why = match arg {
                Some(Arg::Name(name)) => format!(
                    "`{name}` is a value the action computes, not a system variable or a \
                     nondet pick"
                ),
                Some(Arg::Lit(_)) | Some(Arg::Expr) => {
                    "the step call computes it, it is not a system variable or a nondet pick"
                        .to_string()
                }
                Some(Arg::Mixed) => format!("the calls of `{node}::step` pass different values"),
                None => "the system spec does not pass it as a field of a record".to_string(),
            };
            if matches!(leaf.kind, LeafType::Enum(_)) {
                return Err(exit::error(
                    exit::Code::NoVerdict,
                    format!(
                        "node `{node}`: cannot bind the sum-type input `{}`: {why}. Replay \
                         cannot judge this node",
                        leaf.path
                    ),
                ));
            }
            Source::Unknown(leaf.kind.clone(), why)
        };
        inputs.push((leaf.path.clone(), source));
    }
    Ok(Feed::Steps { inputs })
}

fn same_kind(a: &LeafType, b: &LeafType) -> bool {
    matches!(
        (a, b),
        (LeafType::Int, LeafType::Int) | (LeafType::Bool, LeafType::Bool)
    )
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
    // Prefer a variable named after the node (`tank_node` for `tank`). Take
    // any other variable only when it is the only one with this shape.
    let named: Vec<&String> = candidates
        .iter()
        .filter(|name| names_node(name, node))
        .collect();
    let pick = match (named.as_slice(), candidates.as_slice()) {
        ([one], _) => (*one).clone(),
        ([], [one]) => one.clone(),
        _ => {
            let shown = if named.is_empty() {
                candidates.iter().collect::<Vec<_>>()
            } else {
                named
            };
            bail!(
                "the trace has several variables that can hold node `{node}`: {}",
                shown
                    .iter()
                    .map(|name| name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            );
        }
    };
    Ok(pick)
}

/// `tank_node`, `tank_state` and `tank` all name node `tank`.
fn names_node(name: &str, node: &str) -> bool {
    let name = identifier(name);
    let stem = name.strip_suffix("node").unwrap_or(&name);
    let stem = stem.strip_suffix("state").unwrap_or(stem);
    stem == identifier(node)
}

/// The output fields with a trace variable, and the output fields without one.
type OutputVars = (Vec<(String, String)>, Vec<String>);

/// Output variables that the system stores, recognized by type and name.
/// Returns the matches and the output fields that have no variable. A name
/// that two variables match equally is an error: replay cannot pick one.
fn output_vars(output: &[Leaf], trace: &Trace) -> Result<OutputVars> {
    let mut found = Vec::new();
    let mut unmatched = Vec::new();
    for leaf in output {
        let short = leaf.path.rsplit('.').next().unwrap_or(&leaf.path);
        let mut candidates: Vec<(u8, &String)> = Vec::new();
        for name in trace.states[0].keys() {
            if !trace.states.iter().all(|state| {
                state
                    .get(name)
                    .is_some_and(|value| value_matches(value, &leaf.kind))
            }) {
                continue;
            }
            let score = output_name_score(name, short);
            if score < 2 {
                candidates.push((score, name));
            }
        }
        candidates.sort();
        match candidates.as_slice() {
            [] => unmatched.push(leaf.path.clone()),
            [(_, name)] => found.push((leaf.path.clone(), (*name).clone())),
            [(a, first), (b, second), ..] if a == b => bail!(
                "output `{}` matches the trace variables `{first}` and `{second}` equally. \
                 Name one of them after the output",
                leaf.path
            ),
            [(_, name), ..] => found.push((leaf.path.clone(), (*name).clone())),
        }
    }
    Ok((found, unmatched))
}

/// 0: the same name. 1: the variable name ends with the output name, on a
/// word boundary (`ctrl_pump` for `pump`, not `preheat` for `heat`). 2: no match.
fn output_name_score(name: &str, output: &str) -> u8 {
    let words = |text: &str| -> Vec<String> {
        text.split('_')
            .filter(|part| !part.is_empty())
            .map(str::to_lowercase)
            .collect()
    };
    let (name, output) = (words(name), words(output));
    if name == output {
        0
    } else if !output.is_empty() && name.ends_with(&output) {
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
    for part in path.split('.').filter(|part| !part.is_empty()) {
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
// System scan: which actions call this node's `step`, and with which literals.
// ---------------------------------------------------------------------------

struct Def {
    module: String,
    body: Value,
}

/// The definitions of the system spec, with the scope rules of Quint: a name
/// resolves in its own module, then in the modules it imports with `*`. A
/// `<alias>::<name>` resolves in the module that `alias` names. A same-named
/// definition in another module never captures a call.
struct SystemIr {
    defs: Vec<Def>,
    own: BTreeMap<(String, String), usize>,
    wildcard: BTreeMap<String, Vec<String>>,
    aliases: BTreeMap<(String, String), String>,
    /// (module, name, expression) of every action.
    actions: Vec<(String, String, Value)>,
}

/// What the calls of the node's `step` pass for one input field.
#[derive(Clone, Debug, PartialEq)]
enum Arg {
    /// The same literal in every call.
    Lit(Val),
    /// The same bare name in every call.
    Name(String),
    /// Another expression.
    Expr,
    /// Calls that disagree.
    Mixed,
}

#[derive(Default)]
struct Scan {
    actions: BTreeMap<String, bool>,
    /// What every call of the node's `step` passes for each input field.
    args: BTreeMap<String, Arg>,
    /// Names bound with `nondet` in the actions and what they call.
    nondets: BTreeSet<String>,
    /// Names bound with `val` there. Such a name hides a system variable.
    locals: BTreeSet<String>,
    /// A call whose input is not a record literal: its fields are unknown.
    opaque: bool,
}

impl SystemIr {
    fn load(quint: &Quint, spec: &Path) -> Result<Self> {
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

        let mut this = Self {
            defs: Vec::new(),
            own: BTreeMap::new(),
            wildcard: BTreeMap::new(),
            aliases: BTreeMap::new(),
            actions: Vec::new(),
        };
        for module in modules {
            let module_name = module["name"].as_str().unwrap_or_default().to_string();
            for decl in module["declarations"].as_array().into_iter().flatten() {
                match decl["kind"].as_str() {
                    Some("import") => {
                        let Some(target) = decl["protoName"].as_str() else {
                            continue;
                        };
                        if let Some(alias) = decl["qualifiedName"].as_str() {
                            this.aliases.insert(
                                (module_name.clone(), alias.to_string()),
                                target.to_string(),
                            );
                        } else if decl["defName"] == "*" {
                            this.wildcard
                                .entry(module_name.clone())
                                .or_default()
                                .push(target.to_string());
                        }
                    }
                    Some("def") => {
                        let name = decl["name"].as_str().unwrap_or_default().to_string();
                        let expr = &decl["expr"];
                        let body = if expr["kind"] == "lambda" {
                            expr["expr"].clone()
                        } else {
                            expr.clone()
                        };
                        if decl["qualifier"] == "action" {
                            this.actions
                                .push((module_name.clone(), name.clone(), body.clone()));
                        }
                        let index = this.defs.len();
                        this.defs.push(Def {
                            module: module_name.clone(),
                            body,
                        });
                        this.own.insert((module_name.clone(), name), index);
                    }
                    _ => {}
                }
            }
        }
        Ok(this)
    }

    fn resolve(&self, module: &str, opcode: &str) -> Option<usize> {
        if let Some((alias, name)) = opcode.split_once("::") {
            let target = self.aliases.get(&(module.to_string(), alias.to_string()))?;
            return self.own.get(&(target.clone(), name.to_string())).copied();
        }
        if let Some(index) = self.own.get(&(module.to_string(), opcode.to_string())) {
            return Some(*index);
        }
        self.wildcard
            .get(module)?
            .iter()
            .find_map(|target| self.own.get(&(target.clone(), opcode.to_string())))
            .copied()
    }

    /// Whether `name` in `module` is `<alias>::step` of the module `node`.
    fn is_node_step(&self, module: &str, name: &str, node: &str) -> bool {
        let Some((alias, step)) = name.split_once("::") else {
            return false;
        };
        step == "step"
            && self
                .aliases
                .get(&(module.to_string(), alias.to_string()))
                .is_some_and(|target| target == node)
    }

    fn scan(&self, node: &str) -> Scan {
        let mut scan = Scan::default();
        for (module, name, body) in &self.actions {
            let mut found = false;
            self.walk(module, node, body, &mut Vec::new(), &mut found, &mut scan);
            let entry = scan.actions.entry(name.clone()).or_insert(false);
            *entry |= found;
        }
        if scan.opaque {
            scan.args.clear();
        }
        scan
    }

    fn walk(
        &self,
        module: &str,
        node: &str,
        expr: &Value,
        stack: &mut Vec<usize>,
        found: &mut bool,
        scan: &mut Scan,
    ) {
        match expr {
            Value::Array(items) => {
                for item in items {
                    self.walk(module, node, item, stack, found, scan);
                }
            }
            Value::Object(object) => {
                if object.get("kind").and_then(Value::as_str) == Some("let")
                    && let Some(name) = object["opdef"]["name"].as_str()
                {
                    if object["opdef"]["qualifier"] == "nondet" {
                        scan.nondets.insert(name.to_string());
                    } else {
                        scan.locals.insert(name.to_string());
                    }
                }
                if let Some(opcode) = object.get("opcode").and_then(Value::as_str) {
                    if self.is_node_step(module, opcode, node) {
                        *found = true;
                        let args = object.get("args").and_then(Value::as_array);
                        record_call(args.and_then(|a| a.get(1)), scan);
                    } else if let Some(index) = self.resolve(module, opcode)
                        && !stack.contains(&index)
                    {
                        stack.push(index);
                        self.walk(
                            &self.defs[index].module,
                            node,
                            &self.defs[index].body,
                            stack,
                            found,
                            scan,
                        );
                        stack.pop();
                    }
                } else if let Some(name) = object.get("name").and_then(Value::as_str)
                    && self.is_node_step(module, name, node)
                {
                    // `C::step` passed as a value: its inputs are built elsewhere.
                    *found = true;
                    scan.opaque = true;
                }
                for value in object.values() {
                    self.walk(module, node, value, stack, found, scan);
                }
            }
            _ => {}
        }
    }
}

/// Notes what one call `<node>::step(state, input)` passes.
fn record_call(input: Option<&Value>, scan: &mut Scan) {
    let Some(input) = input else {
        scan.opaque = true;
        return;
    };
    if input["opcode"] != "Rec" {
        scan.opaque = true;
        return;
    }
    let args = input["args"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    for pair in args.chunks_exact(2) {
        let Some(field) = pair[0]["value"].as_str() else {
            continue;
        };
        let value = &pair[1]["value"];
        let arg = match pair[1]["kind"].as_str() {
            Some("bool") => value.as_bool().map(|b| Arg::Lit(Val::Bool(b))),
            Some("int") => value
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .map(|n| Arg::Lit(Val::Int(n))),
            Some("name") => pair[1]["name"].as_str().map(|n| Arg::Name(n.to_string())),
            _ => None,
        }
        .unwrap_or(Arg::Expr);
        scan.args
            .entry(field.to_string())
            .and_modify(|seen| {
                if *seen != arg {
                    *seen = Arg::Mixed;
                }
            })
            .or_insert(arg);
    }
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

    fn heater_state() -> Vec<Leaf> {
        vec![
            leaf("mode", LeafType::Enum(vec!["Off".into(), "Heating".into()])),
            leaf("temp", LeafType::Int),
        ]
    }

    fn heater_input() -> Vec<Leaf> {
        vec![
            leaf("now_ms", LeafType::Int),
            leaf("has_temp", LeafType::Bool),
            leaf("temp", LeafType::Int),
        ]
    }

    #[test]
    fn feed_comes_from_the_input_and_state_shapes() {
        let controller = feed(
            "controller",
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
            &Scan::default(),
            &BTreeSet::new(),
        )
        .unwrap();
        assert!(matches!(controller, Feed::Controller { .. }));
    }

    #[test]
    fn an_input_comes_from_a_literal_or_the_state_and_is_otherwise_unknown() {
        // `has_temp: true` is a literal in the call. `temp` is stored in the state.
        let mut scan = Scan::default();
        scan.args
            .insert("has_temp".into(), Arg::Lit(Val::Bool(true)));
        let Feed::Steps { inputs } = feed(
            "heater",
            &heater_input(),
            &heater_state(),
            &scan,
            &BTreeSet::new(),
        )
        .unwrap() else {
            panic!("heater is not a controller");
        };
        assert!(matches!(inputs[0].1, Source::NowMs));
        assert!(matches!(inputs[1].1, Source::Const(Val::Bool(true))));
        assert!(matches!(inputs[2].1, Source::State(..)));

        // Without the literal, and with no `temp` in the state, nothing is guessed.
        let state = vec![heater_state().remove(0)];
        let scan = Scan::default();
        let Feed::Steps { inputs } =
            feed("heater", &heater_input(), &state, &scan, &BTreeSet::new()).unwrap()
        else {
            panic!("heater is not a controller");
        };
        assert!(matches!(inputs[1].1, Source::Unknown(LeafType::Bool, _)));
        assert!(matches!(inputs[2].1, Source::Unknown(LeafType::Int, _)));
    }

    #[test]
    fn an_input_named_after_a_system_variable_or_a_pick_is_read_from_the_trace() {
        // `{ has_temp: sensor_ok, temp: reading }`: `sensor_ok` is a system
        // variable, `reading` a `nondet` pick of the action.
        let mut scan = Scan::default();
        scan.args
            .insert("has_temp".into(), Arg::Name("sensor_ok".into()));
        scan.args.insert("temp".into(), Arg::Name("reading".into()));
        scan.nondets.insert("reading".into());
        let vars = BTreeSet::from(["sensor_ok".to_string()]);
        let state = vec![heater_state().remove(0)];
        let Feed::Steps { inputs } = feed("heater", &heater_input(), &state, &scan, &vars).unwrap()
        else {
            panic!("heater is not a controller");
        };
        assert!(
            matches!(&inputs[1].1, Source::Var(name, _, LeafType::Bool) if name == "sensor_ok")
        );
        assert!(matches!(&inputs[2].1, Source::Pick(name, _, LeafType::Int) if name == "reading"));

        // A `val` that shadows the variable is not the variable.
        scan.locals.insert("sensor_ok".into());
        let Feed::Steps { inputs } = feed("heater", &heater_input(), &state, &scan, &vars).unwrap()
        else {
            panic!("heater is not a controller");
        };
        assert!(matches!(&inputs[1].1, Source::Unknown(LeafType::Bool, _)));
    }

    #[test]
    fn a_literal_that_calls_disagree_on_is_not_a_literal() {
        let mut scan = Scan::default();
        let call = |value: bool| {
            serde_json::json!({
                "opcode": "Rec",
                "args": [{"kind": "str", "value": "has_temp"}, {"kind": "bool", "value": value}]
            })
        };
        record_call(Some(&call(true)), &mut scan);
        record_call(Some(&call(true)), &mut scan);
        assert_eq!(scan.args["has_temp"], Arg::Lit(Val::Bool(true)));
        record_call(Some(&call(false)), &mut scan);
        assert_eq!(scan.args["has_temp"], Arg::Mixed);
    }

    #[test]
    fn output_names_match_on_word_boundaries() {
        assert_eq!(output_name_score("heat", "heat"), 0);
        assert_eq!(output_name_score("ctrl_pump", "pump"), 1);
        assert_eq!(output_name_score("level", "pump"), 2);
        // A longer word that merely ends with the output name is another thing.
        assert_eq!(output_name_score("preheat", "heat"), 2);
        assert_eq!(output_name_score("pre_heat", "heat"), 1);
    }

    #[test]
    fn a_state_variable_is_named_after_its_node() {
        assert!(names_node("tank_node", "tank"));
        assert!(names_node("heater", "heater"));
        assert!(!names_node("controller_prev", "controller"));
    }

    #[test]
    fn a_same_named_definition_in_another_module_does_not_capture_a_call() {
        let ir = SystemIr {
            defs: vec![
                Def {
                    module: "other".into(),
                    body: Value::Null,
                },
                Def {
                    module: "system".into(),
                    body: Value::Null,
                },
            ],
            own: BTreeMap::from([
                (("other".to_string(), "helper".to_string()), 0),
                (("system".to_string(), "helper".to_string()), 1),
            ]),
            wildcard: BTreeMap::new(),
            aliases: BTreeMap::new(),
            actions: Vec::new(),
        };
        assert_eq!(ir.resolve("system", "helper"), Some(1));
        // A module that does not define or import `helper` finds nothing.
        assert_eq!(ir.resolve("third", "helper"), None);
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
            unmatched: Vec::new(),
            unknown: Vec::new(),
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
                dummy(node)
                    .inputs("tick", cut, later, 0)
                    .unwrap()
                    .is_empty(),
                "{node}"
            );
            assert_eq!(
                dummy(other).inputs("tick", cut, later, 0).unwrap().len(),
                1,
                "{node}"
            );
            let err = dummy(node).inputs("fault_off", later, back, 0).unwrap_err();
            assert_eq!(crate::exit::code(&err), crate::exit::Code::NoVerdict);
        }
    }
}
