//! `slop gen`: writes the logic of every node and the bench plant model from the spec.
//!
//! The steps:
//! 1. `quint typecheck` checks the whole system spec.
//! 2. `quint parse --source-map` gives the IR with ids and the source map.
//!    The source map also lists every file of the spec, for the spec hash.
//! 3. `model` reads one module and checks it against the subset.
//! 4. An `Emitter` writes C (or, in A10, Rust) files.

mod c;
pub mod model;
pub mod pins;

use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow, bail};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::config::{Lang, Project};
use crate::exit;
use crate::quint::Quint;
use model::{Module, SourceMap};

/// Turns a checked module into files. Each file is a name and its content.
pub trait Emitter {
    fn emit(&self, module: &Module, banner: &str) -> Vec<(String, String)>;
}

/// The source of the generator. Its hash is part of the generator version, so
/// a change to any emitter (including `pins.rs`) makes every generated file
/// stale. A test checks that every `.rs` file in this folder is listed.
const GENERATOR_SOURCES: &[&str] = &[
    include_str!("mod.rs"),
    include_str!("model.rs"),
    include_str!("c.rs"),
    include_str!("pins.rs"),
];

/// `slop <crate version>+<first 12 hex digits of the SHA-256 of the generator source>`.
/// It does not use the git commit: a file generated before a commit would be
/// stale after it.
pub fn version() -> String {
    let mut hasher = Sha256::new();
    for source in GENERATOR_SOURCES {
        hasher.update(source.as_bytes());
    }
    let hash = hex(&hasher.finalize());
    format!("slop {}+{}", env!("CARGO_PKG_VERSION"), &hash[..12])
}

pub fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// One module to generate and where its files go.
struct Target {
    /// Node name, or `bench`.
    label: String,
    module: String,
    /// Output folder, relative to the project root.
    dir: PathBuf,
    emitter: Box<dyn Emitter>,
    /// A node, not the plant: see `model::load`.
    node: bool,
}

/// The files of one target, before they are written.
#[allow(dead_code)] // Read by `slop replay host` (A7) and `slop build`.
pub struct Rendered {
    /// Node name, or `bench`.
    pub label: String,
    pub module: Module,
    /// Each path is relative to the project root.
    pub files: Vec<(PathBuf, String)>,
    /// The spec hash in the banner of every file.
    pub spec_sha256: String,
}

/// Entry point for `slop gen`.
pub fn run_cli(
    config: Option<&Path>,
    spec_override: Option<&Path>,
    only: Option<&str>,
    check: bool,
) -> Result<()> {
    let project = Project::load(config)?;
    let spec = project.spec(spec_override)?;
    let quint = Quint::find(&project.root)?;
    run(&project, &quint, &spec, only, check)
}

pub fn run(
    project: &Project,
    quint: &Quint,
    spec: &Path,
    only: Option<&str>,
    check: bool,
) -> Result<()> {
    let rendered = render(project, quint, spec, only)?;
    let logic_files: Vec<_> = rendered.into_iter().flat_map(|item| item.files).collect();
    if check {
        check_files(&project.root, &logic_files)?;
        return Ok(());
    }
    write_files(&project.root, &logic_files)?;
    Ok(())
}

/// Generates the files of every target, or of `only`, without writing them.
pub fn render(
    project: &Project,
    quint: &Quint,
    spec: &Path,
    only: Option<&str>,
) -> Result<Vec<Rendered>> {
    let targets = targets(project, only)?;

    quint.typecheck(spec, false)?;
    // A fresh private folder, removed on drop. A shared, predictable path would
    // let another user plant the IR that `--check` trusts.
    let scratch = tempfile::tempdir().context("cannot create a temporary folder")?;
    let ir_path = scratch.path().join("ir.json");
    let map_path = scratch.path().join("map.json");
    let parsed = quint.parse(spec, &ir_path, &map_path);
    let read = |path: &Path| -> Result<Value> {
        let text =
            fs::read_to_string(path).with_context(|| format!("cannot read {}", path.display()))?;
        serde_json::from_str(&text).with_context(|| format!("cannot parse {}", path.display()))
    };
    let (ir, map_json) = parsed.and_then(|()| Ok((read(&ir_path)?, read(&map_path)?)))?;
    drop(scratch);

    let root = project
        .root
        .canonicalize()
        .with_context(|| format!("cannot resolve {}", project.root.display()))?;
    let map = SourceMap::from_json(&map_json, |path| relative(&root, Path::new(path)))?;
    let spec_hash = spec_sha256(&root, &map)?;
    let spec_name = slash(spec);
    let gen_version = version();

    let mut rendered = Vec::new();
    for target in targets {
        let module = model::load(&ir, &map, &target.module, target.node)
            .with_context(|| format!("cannot generate `{}`", target.label))?;
        let banner = format!(
            "// Generated by {gen_version} from {spec_name}, module {} in {}, spec sha256 {spec_hash}. Do not edit.",
            module.name, module.file
        );
        let files = target
            .emitter
            .emit(&module, &banner)
            .into_iter()
            .map(|(name, content)| (target.dir.join(name), content))
            .collect();
        rendered.push(Rendered {
            label: target.label,
            module,
            files,
            spec_sha256: spec_hash.clone(),
        });
    }
    Ok(rendered)
}

fn targets(project: &Project, only: Option<&str>) -> Result<Vec<Target>> {
    let manifest = &project.manifest;
    let mut targets = Vec::new();
    for node in &manifest.nodes {
        if only.is_some_and(|name| name != node.name) {
            continue;
        }
        let (dir, emitter): (PathBuf, Box<dyn Emitter>) = match node.lang {
            Lang::C => (
                node.project.join("components/logic"),
                Box::new(c::C {
                    prefix: "logic",
                    state_id: true,
                }),
            ),
            Lang::Rust => return Err(exit::not_implemented()),
        };
        targets.push(Target {
            label: node.name.clone(),
            module: node.name.clone(),
            dir,
            emitter,
            node: true,
        });
    }
    if only.is_none_or(|name| name == "bench") {
        targets.push(Target {
            label: "bench".to_string(),
            module: manifest.bench.module.clone(),
            dir: manifest.bench.project.join("components/plant"),
            emitter: Box::new(c::C {
                prefix: "plant",
                state_id: false,
            }),
            node: false,
        });
    }
    if targets.is_empty() {
        let mut names: Vec<&str> = manifest.nodes.iter().map(|n| n.name.as_str()).collect();
        names.push("bench");
        bail!(
            "no node `{}` in slop.toml. Nodes: {}",
            only.unwrap_or_default(),
            names.join(", ")
        );
    }
    Ok(targets)
}

/// SHA-256 over the lines `<sha256 of file>  <path>`, one per spec file, sorted
/// by path. It is the output of `sha256sum <files> | sha256sum` with the files
/// in that order, so anyone can recompute it.
fn spec_sha256(root: &Path, map: &SourceMap) -> Result<String> {
    let mut paths: Vec<&String> = map.files.values().collect();
    paths.sort();
    paths.dedup();
    let mut listing = String::new();
    for path in paths {
        let bytes = fs::read(root.join(path)).with_context(|| format!("cannot read {path}"))?;
        let _ = writeln!(listing, "{}  {path}", hex(&Sha256::digest(&bytes)));
    }
    Ok(hex(&Sha256::digest(listing.as_bytes())))
}

fn relative(root: &Path, path: &Path) -> Result<String> {
    let path = path
        .canonicalize()
        .with_context(|| format!("cannot resolve {}", path.display()))?;
    let rel = path.strip_prefix(root).map_err(|_| {
        anyhow!(
            "spec file {} lies outside the project {}",
            path.display(),
            root.display()
        )
    })?;
    Ok(slash(rel))
}

/// A path with `/` separators, so the generated files are the same on every OS.
pub fn slash(path: &Path) -> String {
    path.components()
        .map(|c| c.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn write_files(root: &Path, files: &[(PathBuf, String)]) -> Result<()> {
    for (path, content) in files {
        let full = root.join(path);
        if fs::read(&full).is_ok_and(|old| old == content.as_bytes()) {
            eprintln!("slop: {} is up to date", slash(path));
            continue;
        }
        if let Some(dir) = full.parent() {
            fs::create_dir_all(dir).with_context(|| format!("cannot create {}", dir.display()))?;
        }
        write_atomic(&full, content.as_bytes())
            .with_context(|| format!("cannot write {}", path.display()))?;
        eprintln!("slop: wrote {}", slash(path));
    }
    Ok(())
}

/// Writes a sibling temporary file, then renames it over `path`. A crash or a
/// full disk leaves either the old file or the new one, never a partial file.
fn write_atomic(path: &Path, content: &[u8]) -> std::io::Result<()> {
    let mut name = std::ffi::OsString::from(".");
    name.push(path.file_name().unwrap_or_default());
    name.push(".slop-tmp");
    let temp = path.with_file_name(name);
    let result = fs::write(&temp, content).and_then(|()| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

pub fn check_files(root: &Path, files: &[(PathBuf, String)]) -> Result<()> {
    let mut stale = Vec::new();
    for (path, content) in files {
        match fs::read(root.join(path)) {
            Ok(old) if old == content.as_bytes() => {}
            Ok(_) => stale.push(format!("{} is stale", slash(path))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                stale.push(format!("{} is missing", slash(path)));
            }
            Err(e) => stale.push(format!("cannot read {}: {e}", slash(path))),
        }
    }
    if stale.is_empty() {
        eprintln!("slop: {} generated files are up to date", files.len());
        return Ok(());
    }
    bail!("{}. Run `slop gen` and commit the result", stale.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_generator_file_is_in_the_version_hash() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/generate");
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|e| e == "rs") {
                let source = fs::read_to_string(&path).unwrap();
                assert!(
                    GENERATOR_SOURCES.contains(&source.as_str()),
                    "add {} to GENERATOR_SOURCES",
                    path.display()
                );
            }
        }
    }

    #[test]
    fn write_atomic_replaces_the_file_and_leaves_no_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("logic.c");
        fs::write(&path, "old").unwrap();
        write_atomic(&path, b"new").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, ["logic.c"]);
    }

    #[test]
    fn check_files_tells_a_read_error_from_a_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("logic.c")).unwrap();
        let files = [
            (PathBuf::from("logic.c"), String::new()),
            (PathBuf::from("logic.h"), String::new()),
        ];
        let error = check_files(dir.path(), &files).unwrap_err().to_string();
        assert!(error.contains("cannot read logic.c: "), "{error}");
        assert!(error.contains("logic.h is missing"), "{error}");
    }
}
