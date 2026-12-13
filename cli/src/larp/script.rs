//! The LARP script: one ITF trace, turned into bench commands and the state
//! each node must show after each step. AGENTS.md, section Trace, fixes the
//! format. `slop trace` writes it next to the ITF trace.

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::env;
use std::ffi::OsString;
use std::fmt::Write as _;
use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use crate::RunArgs;
use crate::config::Project;
use crate::exit;
use crate::larp::itf::{self, Trace};
use crate::quint::{self, Quint};

const QUINT_BIN: &str = if cfg!(windows) { "quint.cmd" } else { "quint" };
const INSTALL_HINT: &str = "Run `pnpm install` at the repo root, or set QUINT to the quint binary";

/// Spec actions that map 1:1 to LARP steps and bench commands.
pub const KNOWN_ACTIONS: &[&str] = &["set_plant", "tick", "fault_on", "fault_off"];

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Script {
    pub spec: String,
    pub spec_sha256: String,
    pub invariant: String,
    pub tick_ms: i64,
    pub steps: Vec<Step>,
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Step {
    /// The trace state this step leads to. State 0 is the initial state.
    pub i: usize,
    /// Spec time after the step.
    pub t_ms: i64,
    pub action: String,
    /// `set_plant`: `tank`, `cistern`. `fault_on`, `fault_off`: `kind` and,
    /// for a fault on one node, `node`. `tick`: none.
    pub args: Map<String, Value>,
    /// Per node: `state`, the name of its mode, and each output the system
    /// spec stores, for example the controller's `pump`.
    pub expect: BTreeMap<String, Map<String, Value>>,
}

/// Entry point for `slop trace` without `--itf`. Writes the seeded ITF trace
/// and, when every manifest node has a LARP binding, writes its `.larp.json`.
pub fn run_trace(
    config: Option<&Path>,
    spec_override: Option<&Path>,
    args: &RunArgs,
    out: Option<&Path>,
) -> Result<()> {
    let project = Project::load(config)?;
    let unbound = unbound_nodes(&project);
    if !unbound.is_empty() {
        quint::run_trace(config, spec_override, args, out)?;
        eprintln!("slop: no LARP script for this trace: no binding for the nodes {unbound:?}");
        return Ok(());
    }

    let spec = project.spec(spec_override)?;
    let root = project
        .root
        .canonicalize()
        .with_context(|| format!("cannot resolve {}", project.root.display()))?;
    let spec_name = relative(&root, &project.root.join(&spec))?;
    let quint = Quint::find(&project.root)?;
    let settings = args.settings(project.manifest.quint);
    let out = match out {
        Some(path) => Some(resolve_cli_out(&project.root, path)?),
        None => None,
    };
    let (ir, map_json) = parse_spec(&project.root, &spec)?;

    // `node_layout` binds a node to the tank_pump layout by its name alone, so
    // a node named `controller` in another system looks bound too. The binding
    // holds only when the spec is really tank_pump-shaped: it defines every
    // LARP action (`set_plant`, `tick`, `fault_on`, `fault_off`). Otherwise the
    // ITF is still written first, and the missing actions are reported as the
    // reason for no LARP script, like the unbound-node path above. A binding
    // that comes from the system itself is issue 88.
    if let Err(err) = validate_spec_actions(&ir, &spec_name) {
        quint::trace(&project, &quint, &spec, settings, out.as_deref())?;
        eprintln!("slop: no LARP script for this trace: {err:#}");
        return Ok(());
    }
    if let Some(path) = &out {
        let _ = path_for(path)?;
    }

    let itf = quint::trace(&project, &quint, &spec, settings, out.as_deref())?;
    let script = write_parsed(&project, &spec, &itf, Some((ir, map_json)))?;
    eprintln!("slop: LARP script written to {}", script.display());
    Ok(())
}

/// Entry point for `slop trace --itf <ITF>`. Writes only the LARP script next
/// to `<ITF>`, from the spec that produced it.
pub fn run_itf(config: Option<&Path>, spec_override: Option<&Path>, itf: &Path) -> Result<()> {
    let project = Project::load(config)?;
    let spec = project.spec(spec_override)?;
    let root = project
        .root
        .canonicalize()
        .with_context(|| format!("cannot resolve {}", project.root.display()))?;
    let abs_itf = if itf.is_absolute() {
        itf.to_path_buf()
    } else {
        env::current_dir()?.join(itf)
    };
    let itf_arg = match (
        abs_itf.parent().and_then(|p| p.canonicalize().ok()),
        abs_itf.file_name(),
    ) {
        (Some(parent), Some(name)) => parent
            .strip_prefix(&root)
            .map(|rel| rel.join(name))
            .unwrap_or(abs_itf),
        _ => abs_itf,
    };
    let script = write(&project, &spec, &itf_arg)?;
    eprintln!("slop: LARP script written to {}", script.display());
    Ok(())
}

/// Writes the LARP script of the ITF trace `itf` next to it, and returns its
/// path. `spec` is the spec that made the trace: the script stores its path
/// and hash, so `slop larp` can refuse a script whose spec changed.
pub fn write(project: &Project, spec: &Path, itf: &Path) -> Result<PathBuf> {
    write_parsed(project, spec, itf, None)
}

fn write_parsed(
    project: &Project,
    spec: &Path,
    itf: &Path,
    parsed: Option<(Value, Value)>,
) -> Result<PathBuf> {
    let path = path_for(itf)?;
    let root = project
        .root
        .canonicalize()
        .with_context(|| format!("cannot resolve {}", project.root.display()))?;
    let spec_name = relative(&root, &project.root.join(spec))?;

    let nodes: Vec<&str> = project
        .manifest
        .nodes
        .iter()
        .map(|n| n.name.as_str())
        .collect();
    for node in &nodes {
        let _ = node_layout(node)?;
    }

    let trace = Trace::load(&project.root.join(itf))?;
    check_source(&trace, &itf.display().to_string(), &spec_name)?;

    let (ir, map_json) = match parsed {
        Some(pair) => pair,
        None => parse_spec(&project.root, spec)?,
    };
    validate_spec_actions(&ir, &spec_name)?;
    let spec_sha256 = spec_sha256_from_source_map(&root, &map_json)?;

    let script = Script::from_trace(
        &trace,
        &nodes,
        &spec_name,
        &spec_sha256,
        &project.manifest.invariant,
    )?;
    let out_path = project.root.join(&path);
    fs::write(&out_path, script.to_text()?)
        .with_context(|| format!("cannot write {}", path.display()))?;
    Ok(path)
}

/// A LARP script comes only from a counterexample of the spec it names:
/// `#meta.status` is `violation`, and `#meta.source` is `spec_name`.
pub fn check_source(trace: &Trace, itf: &str, spec_name: &str) -> Result<()> {
    ensure!(
        trace.violation,
        "trace {itf} shows no violation: `#meta.status` is not `violation`. \
         A LARP script comes only from a counterexample"
    );
    let source = trace
        .source
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            anyhow!("trace {itf} has no `#meta.source`: the spec that made it is unknown")
        })?;
    ensure!(
        Path::new(source).ends_with(spec_name) || Path::new(spec_name).ends_with(source),
        "trace {itf} comes from {source}, not {spec_name}. Pass --spec {source}"
    );
    Ok(())
}

/// Checks up front that the system module (and its unqualified imports) defines
/// every action name LARP relies on (`set_plant`, `tick`, `fault_on`, `fault_off`).
pub fn validate_spec_actions(ir: &Value, spec_name: &str) -> Result<()> {
    let mut actions: BTreeSet<&str> = BTreeSet::new();
    if let Some(modules) = ir.get("modules").and_then(Value::as_array)
        && let Some(main_module) = modules.last()
    {
        let mut by_name: HashMap<&str, &Value> = HashMap::new();
        for module in modules {
            if let Some(name) = module.get("name").and_then(Value::as_str) {
                by_name.insert(name, module);
            }
        }
        let mut visited: BTreeSet<&str> = BTreeSet::new();
        let mut queue: VecDeque<&Value> = VecDeque::new();
        if let Some(name) = main_module.get("name").and_then(Value::as_str) {
            visited.insert(name);
        }
        queue.push_back(main_module);

        while let Some(module) = queue.pop_front() {
            let Some(decls) = module.get("declarations").and_then(Value::as_array) else {
                continue;
            };
            for decl in decls {
                let kind = decl.get("kind").and_then(Value::as_str);
                if kind == Some("def")
                    && decl.get("qualifier").and_then(Value::as_str) == Some("action")
                    && let Some(name) = decl.get("name").and_then(Value::as_str)
                {
                    actions.insert(name);
                } else if matches!(kind, Some("import" | "export"))
                    && decl.get("qualifiedName").and_then(Value::as_str).is_none()
                    && let Some(proto) = decl.get("protoName").and_then(Value::as_str)
                    && let Some(&target) = by_name.get(proto)
                {
                    match decl.get("defName").and_then(Value::as_str) {
                        Some("*") => {
                            if visited.insert(proto) {
                                queue.push_back(target);
                            }
                        }
                        Some(def_name) if module_defines_action(target, def_name) => {
                            actions.insert(def_name);
                        }
                        _ => {}
                    }
                }
            }
        }
    }
    let missing: Vec<&str> = KNOWN_ACTIONS
        .iter()
        .copied()
        .filter(|name| !actions.contains(name))
        .collect();
    ensure!(
        missing.is_empty(),
        "spec {spec_name} is missing LARP action(s): {}. LARP requires spec actions {}",
        missing.join(", "),
        KNOWN_ACTIONS.join(", ")
    );
    Ok(())
}

fn module_defines_action(module: &Value, action_name: &str) -> bool {
    module
        .get("declarations")
        .and_then(Value::as_array)
        .is_some_and(|decls| {
            decls.iter().any(|decl| {
                decl.get("kind").and_then(Value::as_str) == Some("def")
                    && decl.get("qualifier").and_then(Value::as_str) == Some("action")
                    && decl.get("name").and_then(Value::as_str) == Some(action_name)
            })
        })
}

/// Checks every step's `mbt::actionTaken` up front once, failing clearly before
/// any per-step field or binding parse runs.
pub fn validate_trace_actions(trace: &Trace) -> Result<()> {
    let mut has_tick = false;
    let mut unknown: BTreeMap<String, usize> = BTreeMap::new();
    for (k, _) in trace.states.iter().enumerate().skip(1) {
        let action = trace.action(k);
        if action.is_empty() {
            bail!(
                "trace step {k} has no action name (`mbt::actionTaken` is empty). \
                 Name every action in the system spec ({})",
                KNOWN_ACTIONS.join(", ")
            );
        }
        if action == "tick" {
            has_tick = true;
        } else if !KNOWN_ACTIONS.contains(&action) {
            unknown.entry(action.to_string()).or_insert(k);
        }
    }
    if !unknown.is_empty() {
        let shown: Vec<String> = unknown
            .into_iter()
            .map(|(name, step)| format!("`{name}` (first seen at step {step})"))
            .collect();
        bail!(
            "LARP supports only spec actions {}, but the trace contains unsupported action(s): {}",
            KNOWN_ACTIONS.join(", "),
            shown.join(", ")
        );
    }
    ensure!(has_tick, "the trace has no `tick` step");
    Ok(())
}

/// Where the system spec keeps one node: the variable that holds its state,
/// and its outputs that the system stores, as (output field, variable).
pub fn node_layout(node: &str) -> Result<(String, Vec<(String, String)>)> {
    match node {
        "controller" => Ok(("ctrl".into(), vec![("pump".into(), "ctrl_pump".into())])),
        "tank" | "cistern" => Ok((format!("{node}_node"), Vec::new())),
        _ => bail!(
            "the system spec has no known variable for node `{node}`. \
             LARP only binds controller, tank and cistern"
        ),
    }
}

fn unbound_nodes(project: &Project) -> Vec<&str> {
    project
        .manifest
        .nodes
        .iter()
        .map(|n| n.name.as_str())
        .filter(|n| node_layout(n).is_err())
        .collect()
}

fn resolve_cli_out(root: &Path, path: &Path) -> Result<PathBuf> {
    let raw = path.as_os_str();
    ensure!(!raw.is_empty(), "--out path must not be empty");
    let has_trailing_sep = raw
        .to_string_lossy()
        .ends_with(['/', std::path::MAIN_SEPARATOR]);
    ensure!(
        !has_trailing_sep && path.file_name().is_some(),
        "--out {} must name a file, not a directory",
        path.display()
    );
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        env::current_dir()?.join(path)
    };
    let canonical_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    Ok(abs
        .strip_prefix(&canonical_root)
        .or_else(|_| abs.strip_prefix(root))
        .map(Path::to_path_buf)
        .unwrap_or(abs))
}

fn parse_spec(root: &Path, spec: &Path) -> Result<(Value, Value)> {
    let local = root.ancestors().map(|dir| dir.join("node_modules/.bin"));
    let program = crate::proc::locate(
        QUINT_BIN,
        "QUINT",
        env::var_os("QUINT"),
        local,
        env::var_os("PATH"),
        INSTALL_HINT,
    )?;

    let scratch = tempfile::tempdir().context("cannot create a temporary folder")?;
    let ir_path = scratch.path().join("ir.json");
    let map_path = scratch.path().join("map.json");
    let mut out_arg = OsString::from("--out=");
    out_arg.push(&ir_path);
    let mut map_arg = OsString::from("--source-map=");
    map_arg.push(&map_path);

    let mut command = Command::new(&program);
    command
        .arg("parse")
        .arg(out_arg)
        .arg(map_arg)
        .arg(spec)
        .current_dir(root);
    let output = crate::proc::output(&mut command)
        .map_err(|e| crate::proc::run_error(&e, &program, INSTALL_HINT))?;
    if !output.status.success() {
        let _ = io::stdout().write_all(&output.stdout);
        let _ = io::stdout().flush();
        let _ = io::stderr().write_all(&output.stderr);
        let _ = io::stderr().flush();
        return Err(exit::child_failed(
            output.status.code(),
            format!("quint parse failed on {}", spec.display()),
        ));
    }

    let read_json = |p: &Path| -> Result<Value> {
        let text = fs::read_to_string(p).with_context(|| format!("cannot read {}", p.display()))?;
        serde_json::from_str(&text).with_context(|| format!("cannot parse {}", p.display()))
    };
    Ok((read_json(&ir_path)?, read_json(&map_path)?))
}

fn spec_sha256_from_source_map(canonical_root: &Path, map_json: &Value) -> Result<String> {
    let index = map_json
        .get("sourceIndex")
        .and_then(Value::as_object)
        .context("the source map has no sourceIndex")?;
    let mut paths = Vec::with_capacity(index.len());
    for raw_path in index.values() {
        let path_str = raw_path
            .as_str()
            .context("a sourceIndex path is not a string")?;
        paths.push(relative(canonical_root, Path::new(path_str))?);
    }
    paths.sort();
    paths.dedup();
    let mut listing = String::new();
    for path in &paths {
        let bytes =
            fs::read(canonical_root.join(path)).with_context(|| format!("cannot read {path}"))?;
        let _ = writeln!(listing, "{}  {path}", sha256_hex(&bytes));
    }
    Ok(sha256_hex(listing.as_bytes()))
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// `path` relative to canonical `root`, with `/` separators.
pub fn relative(root: &Path, path: &Path) -> Result<String> {
    let path = path
        .canonicalize()
        .with_context(|| format!("cannot resolve {}", path.display()))?;
    let rel = path.strip_prefix(root).map_err(|_| {
        anyhow!(
            "{} lies outside the project {}",
            path.display(),
            root.display()
        )
    })?;
    Ok(slash(rel))
}

fn slash(path: &Path) -> String {
    path.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

/// The LARP script path for an ITF trace: `<name>.itf.json` gives `<name>.larp.json`.
pub fn path_for(itf: &Path) -> Result<PathBuf> {
    let name = itf
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_suffix(".itf.json"))
        .ok_or_else(|| anyhow!("trace {} does not end in .itf.json", itf.display()))?;
    Ok(itf.with_file_name(format!("{name}.larp.json")))
}

/// The ITF trace a LARP script came from: the reverse of `path_for`.
#[allow(dead_code)] // Used by `slop larp` in C6 (#29).
pub fn itf_for(script: &Path) -> Result<PathBuf> {
    let name = script
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_suffix(".larp.json"))
        .ok_or_else(|| {
            anyhow!(
                "LARP script {} does not end in .larp.json",
                script.display()
            )
        })?;
    Ok(script.with_file_name(format!("{name}.itf.json")))
}

impl Script {
    /// Turns `trace` into a script. `nodes` are the node names from `slop.toml`.
    pub fn from_trace(
        trace: &Trace,
        nodes: &[&str],
        spec: &str,
        spec_sha256: &str,
        invariant: &str,
    ) -> Result<Self> {
        let layouts = nodes
            .iter()
            .map(|node| Ok((*node, node_layout(node)?)))
            .collect::<Result<Vec<_>>>()?;
        validate_trace_actions(trace)?;

        let mut tick_ms = None;
        let mut steps = Vec::new();
        for (k, state) in trace.states.iter().enumerate().skip(1) {
            let mut step = || -> Result<Step> {
                let t_ms = itf::int(itf::var(state, "now_ms")?)?;
                let before = itf::int(itf::var(&trace.states[k - 1], "now_ms")?)?;
                let action = trace.action(k).to_string();
                let args = match action.as_str() {
                    "tick" => {
                        let dt = t_ms - before;
                        ensure!(
                            dt > 0,
                            "a tick that does not move time ({before} to {t_ms})"
                        );
                        match tick_ms {
                            None => tick_ms = Some(dt),
                            Some(fixed) => ensure!(
                                fixed == dt,
                                "ticks of {fixed} ms and {dt} ms. LARP needs one fixed tick"
                            ),
                        }
                        Map::new()
                    }
                    "set_plant" => plant_args(state)?,
                    "fault_on" | "fault_off" => fault_args(state)?,
                    other => bail!(
                        "LARP has no bench command for action `{other}` (expected {})",
                        KNOWN_ACTIONS.join(", ")
                    ),
                };
                ensure!(
                    action == "tick" || t_ms == before,
                    "action `{action}` moves time from {before} to {t_ms}. Only `tick` may"
                );
                let mut expect = BTreeMap::new();
                for (node, (state_var, outputs)) in &layouts {
                    let mut fields = Map::new();
                    let mode = itf::field(itf::var(state, state_var)?, "mode")?;
                    fields.insert("state".into(), json!(itf::tag(mode)?));
                    for (name, var) in outputs {
                        fields.insert(name.clone(), plain(itf::var(state, var)?)?);
                    }
                    expect.insert((*node).to_string(), fields);
                }
                Ok(Step {
                    i: k,
                    t_ms,
                    action,
                    args,
                    expect,
                })
            };
            steps.push(step().with_context(|| format!("trace step {k}"))?);
        }
        Ok(Self {
            spec: spec.to_string(),
            spec_sha256: spec_sha256.to_string(),
            invariant: invariant.to_string(),
            tick_ms: tick_ms.ok_or_else(|| anyhow!("the trace has no `tick` step"))?,
            steps,
        })
    }

    #[allow(dead_code)] // Used by `slop larp` in C6 (#29) and unit tests.
    pub fn load(path: &Path) -> Result<Self> {
        let text = fs::read_to_string(path)
            .with_context(|| format!("cannot read LARP script {}", path.display()))?;
        let script: Self = serde_json::from_str(&text)
            .with_context(|| format!("{} is not a LARP script", path.display()))?;
        script
            .validate()
            .with_context(|| format!("LARP script {}", path.display()))?;
        Ok(script)
    }

    /// A script LARP can run: at least one step, a positive tick, steps
    /// numbered from 1 in order, and only known bench actions.
    #[allow(dead_code)] // Used by `Script::load`.
    pub fn validate(&self) -> Result<()> {
        ensure!(!self.steps.is_empty(), "it has no steps");
        ensure!(
            self.tick_ms > 0,
            "tick_ms is {}, it must be positive",
            self.tick_ms
        );
        for (k, step) in self.steps.iter().enumerate() {
            ensure!(step.i == k + 1, "step {} has i = {}", k + 1, step.i);
            ensure!(
                KNOWN_ACTIONS.contains(&step.action.as_str()),
                "step {} has unknown action `{}` (expected {})",
                step.i,
                step.action,
                KNOWN_ACTIONS.join(", ")
            );
        }
        Ok(())
    }

    /// Pretty JSON with a final newline, so the committed fixture diffs well.
    pub fn to_text(&self) -> Result<String> {
        Ok(serde_json::to_string_pretty(self)? + "\n")
    }
}

/// `nondetPicks` holds every nondeterministic pick of the step, `None` when unused.
fn pick<'a>(state: &'a Map<String, Value>, name: &str) -> Result<&'a Value> {
    let value = itf::field(itf::var(state, "mbt::nondetPicks")?, name)?;
    match itf::tag(value)? {
        "Some" => itf::field(value, "value"),
        _ => bail!("the step picked no `{name}`"),
    }
}

fn plant_args(state: &Map<String, Value>) -> Result<Map<String, Value>> {
    let mut args = Map::new();
    for name in ["tank", "cistern"] {
        args.insert(name.into(), json!(itf::int(pick(state, name)?)?));
    }
    Ok(args)
}

/// `NodeDown(Tank)` gives `{"kind": "node_down", "node": "tank"}`, the fields of `@C fault`.
fn fault_args(state: &Map<String, Value>) -> Result<Map<String, Value>> {
    let fault = pick(state, "fault")?;
    let mut args = Map::new();
    args.insert("kind".into(), json!(snake(itf::tag(fault)?)));
    let payload = itf::field(fault, "value")?;
    if let Ok(node) = itf::tag(payload) {
        args.insert("node".into(), json!(node.to_lowercase()));
    }
    Ok(args)
}

/// `NodeDown` gives `node_down`.
fn snake(name: &str) -> String {
    let mut out = String::new();
    for (n, c) in name.chars().enumerate() {
        if c.is_ascii_uppercase() && n > 0 {
            out.push('_');
        }
        out.push(c.to_ascii_lowercase());
    }
    out
}

/// A bool or an int output as plain JSON.
fn plain(value: &Value) -> Result<Value> {
    if let Some(b) = value.as_bool() {
        return Ok(json!(b));
    }
    Ok(json!(itf::int(value)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v1() -> Trace {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        Trace::load(&root.join("quint/traces/v1.itf.json")).unwrap()
    }

    fn script() -> Script {
        Script::from_trace(
            &v1(),
            &["controller", "tank", "cistern"],
            "quint/tank_pump/system_v1.qnt",
            "x",
            "safe",
        )
        .unwrap()
    }

    #[test]
    fn names_follow_the_trace() {
        assert_eq!(snake("NodeDown"), "node_down");
        assert_eq!(snake("StuckPump"), "stuck_pump");
        let itf = Path::new("quint/traces/v1.itf.json");
        let larp = path_for(itf).unwrap();
        assert_eq!(larp, Path::new("quint/traces/v1.larp.json"));
        assert_eq!(itf_for(&larp).unwrap(), itf);
        assert!(path_for(Path::new("v1.json")).is_err());
        assert!(itf_for(Path::new("v1.json")).is_err());
    }

    #[test]
    fn checks_action_names_once_up_front_for_trace_and_spec_ir() {
        // Spec IR check catches missing action definitions up front across main + wildcard imports.
        let good_ir = json!({
            "modules": [
                {
                    "name": "system_common",
                    "declarations": [
                        { "kind": "def", "qualifier": "action", "name": "set_plant" },
                        { "kind": "def", "qualifier": "action", "name": "fault_on" },
                        { "kind": "def", "qualifier": "action", "name": "fault_off" },
                    ]
                },
                {
                    "name": "system",
                    "declarations": [
                        { "kind": "import", "protoName": "system_common", "defName": "*" },
                        { "kind": "def", "qualifier": "action", "name": "tick" },
                    ]
                },
            ]
        });
        validate_spec_actions(&good_ir, "system.qnt").unwrap();

        // Unimported module defining `fault_off` must not satisfy the main module check.
        let unimported_ir = json!({
            "modules": [
                {
                    "name": "unused_helper",
                    "declarations": [
                        { "kind": "def", "qualifier": "action", "name": "fault_off" },
                    ]
                },
                {
                    "name": "system",
                    "declarations": [
                        { "kind": "def", "qualifier": "action", "name": "set_plant" },
                        { "kind": "def", "qualifier": "action", "name": "tick" },
                        { "kind": "def", "qualifier": "action", "name": "fault_on" },
                    ]
                },
            ]
        });
        let err = validate_spec_actions(&unimported_ir, "system.qnt")
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("fault_off") && err.contains("LARP requires"),
            "{err}"
        );

        let bad_ir = json!({
            "modules": [{
                "name": "system",
                "declarations": [
                    { "kind": "def", "qualifier": "action", "name": "set_plant" },
                    { "kind": "def", "qualifier": "action", "name": "tick" },
                ]
            }]
        });
        let err = validate_spec_actions(&bad_ir, "system.qnt")
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("fault_on") && err.contains("fault_off") && err.contains("LARP requires"),
            "{err}"
        );

        // Trace check rejects empty or unsupported actions up front, even before reading step fields.
        let no_name = Trace::from_json(&json!({
            "#meta": { "status": "violation", "source": "s.qnt" },
            "states": [
                { "now_ms": 0 },
                { "mbt::actionTaken": "" }
            ]
        }))
        .unwrap();
        let err = Script::from_trace(&no_name, &["controller"], "s.qnt", "h", "safe")
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("step 1") && err.contains("no action name"),
            "{err}"
        );

        let unknown = Trace::from_json(&json!({
            "#meta": { "status": "violation", "source": "s.qnt" },
            "states": [
                { "now_ms": 0 },
                { "mbt::actionTaken": "sensor_break" },
                { "mbt::actionTaken": "tick" }
            ]
        }))
        .unwrap();
        let err = Script::from_trace(&unknown, &["controller"], "s.qnt", "h", "safe")
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("sensor_break")
                && err.contains("step 1")
                && err.contains("set_plant, tick, fault_on, fault_off"),
            "{err}"
        );

        let no_tick = Trace::from_json(&json!({
            "#meta": { "status": "violation", "source": "s.qnt" },
            "states": [
                { "now_ms": 0 },
                { "mbt::actionTaken": "set_plant" }
            ]
        }))
        .unwrap();
        let err = Script::from_trace(&no_tick, &["controller"], "s.qnt", "h", "safe")
            .unwrap_err()
            .to_string();
        assert!(err.contains("no `tick` step"), "{err}");
    }

    #[test]
    fn only_a_counterexample_of_the_spec_makes_a_script() {
        let spec = "quint/tank_pump/system_v1.qnt";
        let mut trace = v1();
        check_source(&trace, "v1.itf.json", spec).unwrap();
        let err = check_source(&trace, "v1.itf.json", "quint/tank_pump/system_v2.qnt")
            .unwrap_err()
            .to_string();
        assert!(err.contains("Pass --spec"), "{err}");
        trace.violation = false;
        let err = check_source(&trace, "v1.itf.json", spec)
            .unwrap_err()
            .to_string();
        assert!(err.contains("shows no violation"), "{err}");
        trace.violation = true;
        trace.source = Some(String::new());
        let err = check_source(&trace, "v1.itf.json", spec)
            .unwrap_err()
            .to_string();
        assert!(err.contains("no `#meta.source`"), "{err}");
        trace.source = None;
        let err = check_source(&trace, "v1.itf.json", spec)
            .unwrap_err()
            .to_string();
        assert!(err.contains("no `#meta.source`"), "{err}");
    }

    #[test]
    fn a_script_without_steps_or_tick_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("x.larp.json");
        let mut s = script();
        s.steps.clear();
        fs::write(&path, s.to_text().unwrap()).unwrap();
        let err = format!("{:#}", Script::load(&path).unwrap_err());
        assert!(err.contains("no steps"), "{err}");
        let mut s = script();
        s.tick_ms = 0;
        fs::write(&path, s.to_text().unwrap()).unwrap();
        let err = format!("{:#}", Script::load(&path).unwrap_err());
        assert!(err.contains("must be positive"), "{err}");
        let mut s = script();
        s.steps[0].i = 9;
        fs::write(&path, s.to_text().unwrap()).unwrap();
        let err = format!("{:#}", Script::load(&path).unwrap_err());
        assert!(err.contains("has i = 9"), "{err}");
        let mut s = script();
        s.steps[0].action = "sensor_break".into();
        fs::write(&path, s.to_text().unwrap()).unwrap();
        let err = format!("{:#}", Script::load(&path).unwrap_err());
        assert!(err.contains("unknown action `sensor_break`"), "{err}");
        fs::write(&path, script().to_text().unwrap()).unwrap();
        assert_eq!(Script::load(&path).unwrap(), script());
    }

    #[test]
    fn a_script_round_trips_and_rejects_extra_fields() {
        let s = script();
        assert_eq!(
            serde_json::from_str::<Script>(&s.to_text().unwrap()).unwrap(),
            s
        );
        let mut v: Value = serde_json::from_str(&s.to_text().unwrap()).unwrap();
        v["extra"] = json!(1);
        assert!(serde_json::from_value::<Script>(v).is_err());
    }

    #[test]
    fn the_v1_script_matches_committed_fixture_and_steps() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let trace = v1();
        let larp_path = root.join("quint/traces/v1.larp.json");
        let committed_text = fs::read_to_string(&larp_path).unwrap();
        let committed = Script::load(&larp_path).unwrap();

        let fresh = Script::from_trace(
            &trace,
            &["controller", "tank", "cistern"],
            &committed.spec,
            &committed.spec_sha256,
            "safe",
        )
        .unwrap();
        assert_eq!(
            fresh, committed,
            "run `slop trace --spec quint/tank_pump/system_v1.qnt --itf quint/traces/v1.itf.json`"
        );
        assert_eq!(fresh.to_text().unwrap(), committed_text);
        assert_eq!(committed.spec, "quint/tank_pump/system_v1.qnt");
        assert_eq!(committed.spec_sha256.len(), 64);
        assert_eq!(committed.tick_ms, 100);
        assert_eq!(committed.steps.len(), trace.states.len() - 1);

        let first = &committed.steps[0];
        assert_eq!(
            (first.i, first.t_ms, first.action.as_str()),
            (1, 0, "set_plant")
        );
        assert_eq!(
            first.args,
            json!({"tank": 400, "cistern": 1000})
                .as_object()
                .unwrap()
                .clone()
        );
        assert_eq!(
            first.expect["controller"],
            *json!({"state": "Off", "pump": false}).as_object().unwrap()
        );
        assert_eq!(first.expect["tank"]["state"], "Boot");

        let faults: Vec<_> = committed
            .steps
            .iter()
            .filter(|st| st.action.starts_with("fault"))
            .collect();
        assert_eq!(faults.len(), 3);
        assert_eq!(
            faults[0].args,
            *json!({"kind": "node_down", "node": "controller"})
                .as_object()
                .unwrap()
        );
        assert_eq!(
            faults[2].args,
            *json!({"kind": "drop", "node": "tank"}).as_object().unwrap()
        );

        let last = committed.steps.last().unwrap();
        assert_eq!(
            last.expect["controller"],
            *json!({"state": "On", "pump": true}).as_object().unwrap()
        );

        // Time only moves on ticks, one tick at a time.
        for pair in committed.steps.windows(2) {
            let dt = pair[1].t_ms - pair[0].t_ms;
            assert!(
                dt == 0 || (dt == committed.tick_ms && pair[1].action == "tick"),
                "{pair:?}"
            );
        }
    }

    #[test]
    fn fixtures_cover_v2_delay_reorder_and_power() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/larp");
        for (name, expected_kind, expected_node) in [
            ("v2", "drop", "tank"),
            ("delay", "delay", "cistern"),
            ("reorder", "reorder", "controller"),
            ("power", "power", "cistern"),
        ] {
            let itf_path = dir.join(format!("{name}.itf.json"));
            let larp_path = dir.join(format!("{name}.larp.json"));
            let trace = Trace::load(&itf_path).unwrap();
            let committed_text = fs::read_to_string(&larp_path).unwrap();
            let committed = Script::load(&larp_path).unwrap();
            assert_eq!(committed.spec, "quint/tank_pump/system_v2.qnt");
            assert_eq!(committed.spec_sha256.len(), 64);

            let fresh = Script::from_trace(
                &trace,
                &["controller", "tank", "cistern"],
                &committed.spec,
                &committed.spec_sha256,
                &committed.invariant,
            )
            .unwrap();
            assert_eq!(fresh.to_text().unwrap(), committed_text, "{name}");

            let fault = committed
                .steps
                .iter()
                .find(|s| s.action == "fault_on")
                .unwrap_or_else(|| panic!("{name} has no fault_on step"));
            assert_eq!(fault.args["kind"], expected_kind, "{name}");
            assert_eq!(fault.args["node"], expected_node, "{name}");

            if name == "v2" || name == "reorder" {
                let modes: Vec<&str> = committed
                    .steps
                    .iter()
                    .filter_map(|s| s.expect["controller"]["state"].as_str())
                    .collect();
                let first_on = modes
                    .iter()
                    .position(|&m| m == "On")
                    .unwrap_or_else(|| panic!("{name} must transition controller On"));
                if name == "v2" {
                    let then_off = modes[first_on..].iter().position(|&m| m == "Off").unwrap();
                    assert!(then_off > 0, "v2 must turn Off after Drop(Tank) staleness");
                }
            }
        }
    }
}
