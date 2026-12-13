//! KiCad hardware checks (`slop hw check <node>`) and `pins.h` generation from
//! KiCad S-expression netlists via `crate::generate::pins::render_pins_h`.

use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::ffi::OsStr;
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, anyhow, bail, ensure};
use sha2::{Digest, Sha256};

use crate::config::Project;
use crate::exit;
use crate::generate::{self, pins::PinBinding};
use crate::proc;

const KICAD_BIN: &str = if cfg!(windows) {
    "kicad-cli.exe"
} else {
    "kicad-cli"
};
const INSTALL_HINT: &str = "Install KiCad 10 (kicad-cli), or set KICAD_CLI to the kicad-cli binary";

/// Entry point for `slop hw check <node>`.
pub fn run_check(config: Option<&Path>, node: &str) -> Result<()> {
    let project = Project::load(config)?;
    let entry = project
        .manifest
        .nodes
        .iter()
        .find(|n| n.name == node)
        .ok_or_else(|| anyhow!("no node `{node}` in slop.toml"))?;
    let hw_rel = entry
        .hardware
        .as_deref()
        .ok_or_else(|| anyhow!("node `{node}` has no `hardware` project in slop.toml"))?;

    let hw_dir = project.root.join(hw_rel);
    ensure!(
        hw_dir.is_dir(),
        "hardware folder {} does not exist",
        hw_dir.display()
    );

    let sch = find_kicad_file(&hw_dir, node, "kicad_sch")?;
    let pcb = find_kicad_file(&hw_dir, node, "kicad_pcb")?;
    let hw_hash = hardware_sha256(&project.root, &hw_dir)?;

    let kicad = locate_kicad()?;
    check_kicad_version(&kicad)?;

    let out_dir = project.root.join("out").join("hw").join(node);
    fs::create_dir_all(&out_dir).with_context(|| format!("cannot create {}", out_dir.display()))?;

    // 1. Electrical Rule Check (ERC)
    let erc_json = out_dir.join("erc.json");
    run_kicad(
        &kicad,
        &[
            OsStr::new("sch"),
            OsStr::new("erc"),
            OsStr::new("--format"),
            OsStr::new("json"),
            OsStr::new("--severity-error"),
            OsStr::new("--exit-code-violations"),
            OsStr::new("-o"),
            erc_json.as_os_str(),
            sch.as_os_str(),
        ],
        "ERC",
    )?;

    // 2. Design Rule Check (DRC) with schematic/PCB parity
    let drc_json = out_dir.join("drc.json");
    run_kicad(
        &kicad,
        &[
            OsStr::new("pcb"),
            OsStr::new("drc"),
            OsStr::new("--format"),
            OsStr::new("json"),
            OsStr::new("--severity-error"),
            OsStr::new("--schematic-parity"),
            OsStr::new("--exit-code-violations"),
            OsStr::new("-o"),
            drc_json.as_os_str(),
            pcb.as_os_str(),
        ],
        "DRC + parity",
    )?;

    // 3. Export schematic and PCB SVGs
    let svg_dir = out_dir.join("svg");
    fs::create_dir_all(&svg_dir)?;
    run_kicad(
        &kicad,
        &[
            OsStr::new("sch"),
            OsStr::new("export"),
            OsStr::new("svg"),
            OsStr::new("-o"),
            svg_dir.as_os_str(),
            sch.as_os_str(),
        ],
        "schematic SVG export",
    )?;
    let pcb_svg = svg_dir.join(format!("{node}.pcb.svg"));
    run_kicad(
        &kicad,
        &[
            OsStr::new("pcb"),
            OsStr::new("export"),
            OsStr::new("svg"),
            OsStr::new("--layers"),
            OsStr::new("F.Cu,B.Cu,F.SilkS,B.SilkS,Edge.Cuts"),
            OsStr::new("-o"),
            pcb_svg.as_os_str(),
            pcb.as_os_str(),
        ],
        "PCB SVG export",
    )?;

    // 4. Export netlist and render pins.h via generate::pins::render_pins_h
    let net_path = out_dir.join(format!("{node}.net"));
    run_kicad(
        &kicad,
        &[
            OsStr::new("sch"),
            OsStr::new("export"),
            OsStr::new("netlist"),
            OsStr::new("--format"),
            OsStr::new("kicadsexpr"),
            OsStr::new("-o"),
            net_path.as_os_str(),
            sch.as_os_str(),
        ],
        "netlist export",
    )?;
    let netlist = fs::read_to_string(&net_path)
        .with_context(|| format!("cannot read netlist {}", net_path.display()))?;
    let pins_h = render_node_pins(&project.root, &sch, &hw_hash, &netlist)?;
    let pins_out = out_dir.join("pins.h");
    fs::write(&pins_out, &pins_h)
        .with_context(|| format!("cannot write {}", pins_out.display()))?;

    println!("hw check `{node}`: ERC, DRC and parity passed");
    println!("hardware_sha256: {hw_hash}");
    println!("pins.h preview: {}", pins_out.display());
    println!("svg dir: {}", svg_dir.display());
    Ok(())
}

/// Computes `hardware_sha256` over the board's `.kicad_sch` and `.kicad_pcb`
/// files sorted by path relative to `root`, matching the `sha256sum` listing
/// scheme used by `spec_sha256`.
pub fn hardware_sha256(root: &Path, hw_dir: &Path) -> Result<String> {
    let canonical_root = root
        .canonicalize()
        .with_context(|| format!("cannot resolve {}", root.display()))?;
    let mut files = Vec::new();
    collect_kicad_files(hw_dir, &mut files)?;
    ensure!(
        !files.is_empty(),
        "no .kicad_sch or .kicad_pcb files found in {}",
        hw_dir.display()
    );

    let mut rel_paths = Vec::with_capacity(files.len());
    for file in files {
        let canon = file
            .canonicalize()
            .with_context(|| format!("cannot resolve {}", file.display()))?;
        let rel = canon
            .strip_prefix(&canonical_root)
            .map(generate::slash)
            .unwrap_or_else(|_| generate::slash(&file));
        rel_paths.push((rel, canon));
    }
    rel_paths.sort_by(|a, b| a.0.cmp(&b.0));

    let mut listing = String::new();
    for (rel, full) in &rel_paths {
        let bytes = fs::read(full).with_context(|| format!("cannot read {}", full.display()))?;
        let _ = writeln!(listing, "{}  {rel}", sha256_hex(&bytes));
    }
    Ok(sha256_hex(listing.as_bytes()))
}

/// Parses GPIO bindings from a KiCad S-expression netlist and renders `pins.h`
/// using `generate::pins::render_pins_h`.
pub fn render_node_pins(
    root: &Path,
    sch_path: &Path,
    hw_hash: &str,
    netlist: &str,
) -> Result<String> {
    let pins = parse_netlist_pins(netlist)?;
    let sch_label = sch_path
        .strip_prefix(root)
        .map(generate::slash)
        .unwrap_or_else(|_| generate::slash(sch_path));
    let banner = format!(
        "// Generated by {} from {sch_label}, hardware sha256 {hw_hash}. Do not edit.",
        generate::version()
    );
    Ok(generate::pins::render_pins_h(&pins, &banner))
}

/// Extracts sorted `PinBinding`s from a KiCad S-expression netlist.
///
/// Looks for `(net ... (name "<NET>") ... (node ... (pinfunction "<FUNC>") ...))`
/// entries where `<FUNC>` names an ESP GPIO (`GPIO<n>` or `IO<n>`) and `<NET>`
/// is a signal net (not power, ground, or unconnected).
pub fn parse_netlist_pins(netlist: &str) -> Result<Vec<PinBinding>> {
    let tokens = tokenize_sexpr(netlist);
    let mut pos = 0usize;
    let Some(root) = parse_sexpr(&tokens, &mut pos)? else {
        bail!("empty KiCad netlist");
    };

    let mut by_name: BTreeMap<String, u32> = BTreeMap::new();
    let mut by_gpio: BTreeMap<u32, String> = BTreeMap::new();

    let mut nets = Vec::new();
    find_lists(&root, "net", &mut nets);

    for net in nets {
        let Some(raw_name) = child_atom(net, "name") else {
            continue;
        };
        if is_ignored_net(raw_name) {
            continue;
        }
        let mut gpios: BTreeSet<u32> = BTreeSet::new();
        for item in net.iter().skip(1) {
            if let SExpr::List(node) = item
                && node.first().and_then(SExpr::as_atom) == Some("node")
                && let Some(func) = child_atom(node, "pinfunction")
                && let Some(gpio) = parse_gpio_num(func)
            {
                gpios.insert(gpio);
            }
        }
        if gpios.is_empty() {
            continue;
        }
        ensure!(
            gpios.len() == 1,
            "net `{raw_name}` connects multiple GPIOs ({gpios:?})"
        );
        let gpio = *gpios.iter().next().unwrap();
        let macro_name = net_to_macro(raw_name)?;
        if let Some(prev) = by_name.insert(macro_name.clone(), gpio)
            && prev != gpio
        {
            bail!("duplicate pin macro `{macro_name}` mapped to GPIO {prev} and GPIO {gpio}");
        }
        if let Some(prev_name) = by_gpio.insert(gpio, macro_name.clone())
            && prev_name != macro_name
        {
            bail!("GPIO {gpio} is mapped to both `{prev_name}` and `{macro_name}`");
        }
    }

    Ok(by_name
        .into_iter()
        .map(|(name, gpio)| PinBinding { name, gpio })
        .collect())
}

fn is_ignored_net(name: &str) -> bool {
    let trimmed = name.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.starts_with("unconnected-") || trimmed.starts_with("Net-(") {
        return true;
    }
    let upper = trimmed.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "GND"
            | "AGND"
            | "DGND"
            | "VCC"
            | "VDD"
            | "VBUS"
            | "3V3"
            | "+3V3"
            | "3.3V"
            | "+3.3V"
            | "5V"
            | "+5V"
            | "EN"
            | "RST"
            | "RESET"
    )
}

fn parse_gpio_num(pinfunction: &str) -> Option<u32> {
    for part in pinfunction.split(['/', ' ', ',', '(', ')']) {
        let upper = part.trim().to_ascii_uppercase();
        let digits = upper
            .strip_prefix("GPIO")
            .or_else(|| upper.strip_prefix("IO"));
        if let Some(d) = digits
            && !d.is_empty()
            && d.chars().all(|c| c.is_ascii_digit())
            && let Ok(n) = d.parse::<u32>()
        {
            return Some(n);
        }
    }
    None
}

fn net_to_macro(raw_name: &str) -> Result<String> {
    let trimmed = raw_name.trim_start_matches('/');
    let mut cleaned = String::new();
    let mut prev_sep = false;
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() {
            cleaned.push(ch.to_ascii_uppercase());
            prev_sep = false;
        } else if !prev_sep && !cleaned.is_empty() {
            cleaned.push('_');
            prev_sep = true;
        }
    }
    let cleaned = cleaned.trim_matches('_');
    ensure!(
        !cleaned.is_empty(),
        "cannot derive macro name from net `{raw_name}`"
    );
    if cleaned.starts_with("PIN_") {
        Ok(cleaned.to_owned())
    } else {
        Ok(format!("PIN_{cleaned}"))
    }
}

fn collect_kicad_files(dir: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    for entry in fs::read_dir(dir).with_context(|| format!("cannot read {}", dir.display()))? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            collect_kicad_files(&path, out)?;
        } else if matches!(
            path.extension().and_then(|e| e.to_str()),
            Some("kicad_sch" | "kicad_pcb")
        ) {
            out.push(path);
        }
    }
    Ok(())
}

fn find_kicad_file(dir: &Path, node: &str, ext: &str) -> Result<PathBuf> {
    let preferred = dir.join(format!("{node}.{ext}"));
    if preferred.is_file() {
        return Ok(preferred);
    }
    let mut matches = Vec::new();
    for entry in fs::read_dir(dir).with_context(|| format!("cannot read {}", dir.display()))? {
        let path = entry?.path();
        if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some(ext) {
            matches.push(path);
        }
    }
    matches.sort();
    match matches.len() {
        1 => Ok(matches.remove(0)),
        0 => bail!("no `.{ext}` file found in {}", dir.display()),
        _ => bail!(
            "multiple `.{ext}` files in {} and no `{node}.{ext}`",
            dir.display()
        ),
    }
}

fn locate_kicad() -> Result<PathBuf> {
    proc::locate(
        KICAD_BIN,
        "KICAD_CLI",
        env::var_os("KICAD_CLI"),
        std::iter::empty::<PathBuf>(),
        env::var_os("PATH"),
        INSTALL_HINT,
    )
}

fn check_kicad_version(kicad: &Path) -> Result<()> {
    let mut cmd = Command::new(kicad);
    cmd.arg("version");
    let out = proc::output(&mut cmd).map_err(|e| proc::run_error(&e, kicad, INSTALL_HINT))?;
    ensure!(
        out.status.success(),
        "kicad-cli version failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let ver = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    let major = ver
        .split('.')
        .next()
        .and_then(|m| m.parse::<u32>().ok())
        .unwrap_or(0);
    ensure!(
        major >= 10,
        "slop hw check requires KiCad 10 or newer, found `{ver}`"
    );
    Ok(())
}

fn run_kicad(kicad: &Path, args: &[&OsStr], step: &str) -> Result<()> {
    let mut cmd = Command::new(kicad);
    cmd.args(args);
    let out = proc::output(&mut cmd).map_err(|e| proc::run_error(&e, kicad, INSTALL_HINT))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let stdout = String::from_utf8_lossy(&out.stdout);
        return Err(exit::child_failed(
            out.status.code(),
            format!("kicad-cli {step} failed:\n{stdout}{stderr}"),
        ));
    }
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        let _ = write!(out, "{b:02x}");
    }
    out
}

#[derive(Debug)]
enum SExpr {
    Atom(String),
    List(Vec<SExpr>),
}

impl SExpr {
    fn as_atom(&self) -> Option<&str> {
        match self {
            SExpr::Atom(s) => Some(s.as_str()),
            SExpr::List(_) => None,
        }
    }
}

fn tokenize_sexpr(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut chars = input.chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
        } else if c == '(' || c == ')' {
            out.push(c.to_string());
            chars.next();
        } else if c == '"' {
            chars.next();
            let mut s = String::new();
            while let Some(ch) = chars.next() {
                if ch == '\\' {
                    if let Some(esc) = chars.next() {
                        s.push(esc);
                    }
                } else if ch == '"' {
                    break;
                } else {
                    s.push(ch);
                }
            }
            out.push(format!("\"{s}\""));
        } else {
            let mut s = String::new();
            while let Some(&ch) = chars.peek() {
                if ch.is_whitespace() || ch == '(' || ch == ')' {
                    break;
                }
                s.push(ch);
                chars.next();
            }
            out.push(s);
        }
    }
    out
}

fn parse_sexpr(tokens: &[String], pos: &mut usize) -> Result<Option<SExpr>> {
    let Some(tok) = tokens.get(*pos) else {
        return Ok(None);
    };
    *pos += 1;
    if tok == "(" {
        let mut items = Vec::new();
        while let Some(next) = tokens.get(*pos) {
            if next == ")" {
                *pos += 1;
                return Ok(Some(SExpr::List(items)));
            }
            if let Some(item) = parse_sexpr(tokens, pos)? {
                items.push(item);
            }
        }
        bail!("unterminated S-expression in KiCad netlist");
    } else if tok == ")" {
        bail!("unexpected `)` in KiCad netlist");
    } else if tok.starts_with('"') && tok.ends_with('"') && tok.len() >= 2 {
        Ok(Some(SExpr::Atom(tok[1..tok.len() - 1].to_owned())))
    } else {
        Ok(Some(SExpr::Atom(tok.clone())))
    }
}

fn find_lists<'a>(expr: &'a SExpr, tag: &str, out: &mut Vec<&'a [SExpr]>) {
    if let SExpr::List(items) = expr {
        if items.first().and_then(SExpr::as_atom) == Some(tag) {
            out.push(items.as_slice());
        }
        for child in items {
            find_lists(child, tag, out);
        }
    }
}

fn child_atom<'a>(list: &'a [SExpr], tag: &str) -> Option<&'a str> {
    for item in list.iter().skip(1) {
        if let SExpr::List(sub) = item
            && sub.first().and_then(SExpr::as_atom) == Some(tag)
            && let Some(val) = sub.get(1).and_then(SExpr::as_atom)
        {
            return Some(val);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::*;

    const SAMPLE_NETLIST: &str = r#"(export (version "E")
  (nets
    (net (code "1") (name "GND")
      (node (ref "U1") (pin "1") (pinfunction "GND")))
    (net (code "2") (name "+3V3")
      (node (ref "U1") (pin "2") (pinfunction "3V3")))
    (net (code "3") (name "/LEVEL_ADC")
      (node (ref "U1") (pin "3") (pinfunction "GPIO2/ADC1_CH2"))
      (node (ref "J1") (pin "1") (pinfunction "SIG")))
    (net (code "4") (name "/STATUS_LED")
      (node (ref "U1") (pin "5") (pinfunction "IO4"))
      (node (ref "D1") (pin "1") (pinfunction "A")))
    (net (code "5") (name "unconnected-(U1-GPIO5-Pad6)")
      (node (ref "U1") (pin "6") (pinfunction "GPIO5")))
  )
)"#;

    #[test]
    fn parses_netlist_pins_and_renders_pins_h_with_generator_version() {
        let pins = parse_netlist_pins(SAMPLE_NETLIST).unwrap();
        assert_eq!(
            pins,
            vec![
                PinBinding {
                    name: "PIN_LEVEL_ADC".into(),
                    gpio: 2,
                },
                PinBinding {
                    name: "PIN_STATUS_LED".into(),
                    gpio: 4,
                },
            ]
        );

        let dir = tempdir().unwrap();
        let hw_dir = dir.path().join("hardware/tank");
        fs::create_dir_all(&hw_dir).unwrap();
        let sch = hw_dir.join("tank.kicad_sch");
        let pcb = hw_dir.join("tank.kicad_pcb");
        fs::write(&sch, "(kicad_sch (version 20250101))\n").unwrap();
        fs::write(&pcb, "(kicad_pcb (version 20250101))\n").unwrap();

        let h1 = hardware_sha256(dir.path(), &hw_dir).unwrap();
        let h2 = hardware_sha256(dir.path(), &hw_dir).unwrap();
        assert_eq!(h1, h2);
        assert_eq!(h1.len(), 64);

        let header = render_node_pins(dir.path(), &sch, &h1, SAMPLE_NETLIST).unwrap();
        assert!(header.contains(&generate::version()));
        assert!(header.contains(&h1));
        assert!(header.contains("#define PIN_LEVEL_ADC GPIO_NUM_2\n"));
        assert!(header.contains("#define PIN_STATUS_LED GPIO_NUM_4\n"));
    }

    #[test]
    fn rejects_conflicting_gpio_assignments() {
        let bad = r#"(export (version "E")
  (nets
    (net (code "1") (name "/A")
      (node (ref "U1") (pin "3") (pinfunction "GPIO2")))
    (net (code "2") (name "/B")
      (node (ref "U1") (pin "3") (pinfunction "GPIO2")))
  )
)"#;
        let err = parse_netlist_pins(bad).unwrap_err().to_string();
        assert!(err.contains("GPIO 2"), "{err}");
    }
}
