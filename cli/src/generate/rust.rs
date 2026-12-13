//! Writes a checked module as `no_std` Rust: `logic.rs` with the types and
//! the glue contract (`init`, `step`, `state_id`). The code has no heap, no
//! globals, no `unsafe` (`#![forbid(unsafe_code)]`), and matches the C emitter's
//! 32-bit wrap-around arithmetic with `i32::wrapping_*`.

use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;

use anyhow::{Result, bail};

use super::Emitter;
use super::c::{
    cmp_op, global_ref, is_constant, logic_op, needs_member_parens, reads, strip_parens, used_defs,
};
use super::model::{Arith, Def, Expr, Kind, Module, Ty};

pub struct Rust;

/// Rust strict and reserved keywords (editions 2015-2024).
#[rustfmt::skip]
const RUST_KEYWORDS: &[&str] = &[
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum",
    "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop", "match", "mod", "move",
    "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true",
    "type", "unsafe", "use", "where", "while", "abstract", "become", "box", "do", "final",
    "gen", "macro", "override", "priv", "try", "typeof", "unsized", "virtual", "yield",
];

/// Primitive type names that would collide with user type declarations.
const RUST_PRIMITIVES: &[&str] = &[
    "bool", "char", "str", "i8", "i16", "i32", "i64", "i128", "isize", "u8", "u16", "u32", "u64",
    "u128", "usize", "f32", "f64",
];

/// Checks identifiers that the Rust emitter exposes verbatim (type names,
/// enum variants, and record fields) plus the `u8` range of `state_id`.
pub fn check(module: &Module) -> Result<()> {
    for e in &module.enums {
        if is_rust_keyword(&e.name) || RUST_PRIMITIVES.contains(&e.name.as_str()) {
            bail!("type `{}` has a name that Rust reserves", e.name);
        }
        for v in &e.variants {
            if is_rust_keyword(v) {
                bail!(
                    "variant `{v}` of `{}` has a name that Rust reserves",
                    e.name
                );
            }
        }
    }
    for r in &module.records {
        if let Some(name) = &r.name
            && (is_rust_keyword(name) || RUST_PRIMITIVES.contains(&name.as_str()))
        {
            bail!("type `{name}` has a name that Rust reserves");
        }
        for (field, _) in &r.fields {
            if is_rust_keyword(field) {
                bail!("field `{field}` has a name that Rust reserves");
            }
        }
    }
    if let Some((_, Ty::Enum(mode_enum))) = module.records[module.state]
        .fields
        .iter()
        .find(|(f, _)| f == "mode")
        && module.enums[*mode_enum].variants.len() > 256
    {
        bail!(
            "enum `{}` has more than 256 variants and cannot fit in u8 for state_id",
            module.enums[*mode_enum].name
        );
    }
    Ok(())
}

fn is_rust_keyword(name: &str) -> bool {
    RUST_KEYWORDS.contains(&name)
}

impl Emitter for Rust {
    fn emit(&self, module: &Module, banner: &str) -> Vec<(String, String)> {
        let names = Names::new(module);
        let source = render(module, &names, banner);
        vec![("logic.rs".to_string(), source)]
    }
}

/// Rust struct names for `module.records`, in index order. Used by the host
/// replay harness to construct `Input` records (including nested ones).
pub(crate) fn record_names(module: &Module) -> Vec<String> {
    Names::new(module).records
}

/// Rust names of the types of one module.
struct Names {
    enums: Vec<String>,
    records: Vec<String>,
}

impl Names {
    fn new(module: &Module) -> Self {
        let mut taken: BTreeSet<String> = BTreeSet::new();
        for e in &module.enums {
            taken.insert(e.name.clone());
        }
        for r in &module.records {
            if let Some(name) = &r.name {
                taken.insert(name.clone());
            }
        }
        let mut fresh = |base: &str| -> String {
            if taken.insert(base.to_string()) {
                return base.to_string();
            }
            for n in 1usize.. {
                let candidate = format!("{base}{n}");
                if taken.insert(candidate.clone()) {
                    return candidate;
                }
            }
            unreachable!()
        };

        let enums = module.enums.iter().map(|e| e.name.clone()).collect();
        let mut anon = 0usize;
        let records = module
            .records
            .iter()
            .enumerate()
            .map(|(i, r)| match &r.name {
                Some(name) => name.clone(),
                None if i == module.result => fresh("StepResult"),
                None => {
                    anon += 1;
                    fresh(&format!("Record{anon}"))
                }
            })
            .collect();
        Self { enums, records }
    }

    fn ty(&self, ty: Ty) -> &str {
        match ty {
            Ty::Int => "i32",
            Ty::Bool => "bool",
            Ty::Enum(e) => &self.enums[e],
            Ty::Record(r) => &self.records[r],
        }
    }

    fn variant(&self, e: usize, v: usize, module: &Module) -> String {
        format!("{}::{}", self.enums[e], module.enums[e].variants[v])
    }
}

fn render(module: &Module, names: &Names, banner: &str) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "{banner}");
    out.push_str("#![forbid(unsafe_code)]\n");
    out.push_str(
        "#![allow(dead_code, non_camel_case_types, non_snake_case, non_upper_case_globals)]\n",
    );

    for (e, def) in module.enums.iter().enumerate() {
        let _ = writeln!(out, "\n// type {} = {}", def.name, def.variants.join(" | "));
        out.push_str("#[derive(Clone, Copy, Debug, PartialEq, Eq)]\n");
        let repr = if def.variants.len() <= 256 {
            "u8"
        } else {
            "u32"
        };
        let _ = writeln!(out, "#[repr({repr})]");
        let _ = writeln!(out, "pub enum {} {{", names.enums[e]);
        for (v, variant) in def.variants.iter().enumerate() {
            let _ = writeln!(out, "    {variant} = {v},");
        }
        out.push_str("}\n");
    }

    for (r, record) in module.records.iter().enumerate() {
        let is_internal_result = record.name.is_none() && r == module.result;
        match &record.name {
            Some(name) => {
                let _ = writeln!(out, "\n// type {name}");
            }
            None => out.push('\n'),
        }
        out.push_str("#[derive(Clone, Copy, Debug, PartialEq, Eq)]\n");
        let vis = if is_internal_result { "" } else { "pub " };
        let _ = writeln!(out, "{vis}struct {} {{", names.records[r]);
        for (field, ty) in &record.fields {
            let _ = writeln!(out, "    {vis}{field}: {},", names.ty(*ty));
        }
        out.push_str("}\n");
    }

    let used = used_defs(module);
    let (constants, functions): (Vec<_>, Vec<_>) = module
        .defs
        .iter()
        .enumerate()
        .filter(|(index, _)| used.contains(index))
        .partition(|(_, def)| is_constant(def));

    if !constants.is_empty() {
        out.push('\n');
    }
    for (_, def) in &constants {
        let mut writer = Writer {
            module,
            names,
            out: String::new(),
            scopes: Vec::new(),
            taken: HashMap::new(),
        };
        writer.def(def);
        out.push_str(&writer.out);
    }
    for (_, def) in functions {
        let mut writer = Writer {
            module,
            names,
            out: String::new(),
            scopes: Vec::new(),
            taken: HashMap::new(),
        };
        writer.def(def);
        out.push('\n');
        out.push_str(&writer.out);
    }

    let state = &names.records[module.state];
    let input = &names.records[module.input];
    let output = &names.records[module.output];
    let init = &module.defs[module.init];
    let step = &module.defs[module.step];

    let _ = write!(
        out,
        "\n// Returns the initial state (`init`).\n\
         pub fn init() -> {state} {{\n    {}\n}}\n",
        global_ref(init),
    );
    let _ = write!(
        out,
        "\n// Runs `step` once: returns the next state and the output.\n\
         pub fn step(s: &{state}, i: &{input}) -> ({state}, {output}) {{\n    \
         let r = q_{}(*s, *i);\n    (r.state, r.out)\n}}\n",
        step.name,
    );
    let _ = write!(
        out,
        "\n// Index of `s.mode` in its type, from 0.\n\
         pub fn state_id(s: &{state}) -> u8 {{\n    s.mode as u8\n}}\n",
    );
    out
}

/// True if `expr` renders better as a multiline block/statement form.
fn is_multiline(expr: &Expr) -> bool {
    match &expr.kind {
        Kind::Let(..) | Kind::Match(..) => true,
        Kind::If(_, t, e) => matches!(expr.ty, Ty::Record(_)) || is_multiline(t) || is_multiline(e),
        _ => false,
    }
}

/// True if `expr` needs no parentheses as an operand of `!` or binary ops.
fn is_atomic(expr: &Expr) -> bool {
    matches!(
        expr.kind,
        Kind::Int(_)
            | Kind::Bool(_)
            | Kind::Variant(..)
            | Kind::Local(_)
            | Kind::Global(_)
            | Kind::Call(..)
            | Kind::Neg(_)
            | Kind::Arith(..)
            | Kind::Field(..)
    )
}

struct Writer<'a> {
    module: &'a Module,
    names: &'a Names,
    out: String,
    /// Quint local name -> Rust name, innermost last.
    scopes: Vec<(String, String)>,
    /// How often each Rust local name is in use in this function.
    taken: HashMap<String, usize>,
}

impl Writer<'_> {
    fn def(&mut self, def: &Def) {
        if let Some(loc) = &def.loc {
            let _ = writeln!(self.out, "// spec: {}:{}", loc.file, loc.line);
        }
        let ret = self.names.ty(def.ret).to_string();
        if is_constant(def) {
            let value = self.expr(&def.body);
            let _ = writeln!(
                self.out,
                "const q_{}: {ret} = {};",
                def.name,
                strip_parens(&value)
            );
            return;
        }
        let mut params = Vec::new();
        for (name, ty) in &def.params {
            let used = reads(&def.body, name);
            let r_name = self.bind(name, !used);
            params.push(format!("{r_name}: {}", self.names.ty(*ty)));
        }
        let _ = writeln!(
            self.out,
            "fn q_{}({}) -> {ret} {{",
            def.name,
            params.join(", ")
        );
        self.block_body(&def.body, 1);
        self.out.push_str("}\n");
    }

    fn bind(&mut self, name: &str, unused: bool) -> String {
        let base = if unused {
            format!("_v_{name}")
        } else {
            format!("v_{name}")
        };
        let count = self.taken.entry(base.clone()).or_insert(0);
        *count += 1;
        let r_name = if *count == 1 {
            base
        } else {
            format!("{base}_{count}")
        };
        self.scopes.push((name.to_string(), r_name.clone()));
        r_name
    }

    fn local(&self, name: &str) -> String {
        self.scopes
            .iter()
            .rev()
            .find(|(n, _)| n == name)
            .map(|(_, r)| r.clone())
            .unwrap_or_else(|| format!("v_{name}"))
    }

    fn pad(depth: usize) -> String {
        "    ".repeat(depth)
    }

    fn line(&mut self, depth: usize, text: &str) {
        self.out.push_str(&Self::pad(depth));
        self.out.push_str(text);
        self.out.push('\n');
    }

    /// Writes `expr` as the statements + trailing expression of a block.
    fn block_body(&mut self, expr: &Expr, depth: usize) {
        match &expr.kind {
            Kind::Let(name, value, body) => {
                if !reads(body, name) {
                    self.block_body(body, depth);
                    return;
                }
                let ty = self.names.ty(value.ty).to_string();
                let rhs = if is_multiline(value) {
                    self.multiline_expr(value, depth)
                } else {
                    self.top_expr(value, depth)
                };
                let r_name = self.bind(name, false);
                self.line(depth, &format!("let {r_name}: {ty} = {rhs};"));
                self.block_body(body, depth);
                self.scopes.pop();
            }
            Kind::If(..) | Kind::Match(..) if is_multiline(expr) => {
                let text = self.multiline_expr(expr, depth);
                self.line(depth, &text);
            }
            _ => {
                let text = self.top_expr(expr, depth);
                self.line(depth, &text);
            }
        }
    }

    /// Formats a multiline `if`, `match`, or `let`-block expression whose first
    /// line has no leading indent and whose subsequent lines align to `depth`.
    fn multiline_expr(&mut self, expr: &Expr, depth: usize) -> String {
        match &expr.kind {
            Kind::Let(..) => {
                let mut sub = Writer {
                    module: self.module,
                    names: self.names,
                    out: String::new(),
                    scopes: self.scopes.clone(),
                    taken: self.taken.clone(),
                };
                sub.block_body(expr, depth + 1);
                format!("{{\n{}{}}}", sub.out, Self::pad(depth))
            }
            Kind::If(c, t, e) => {
                let mut out = String::new();
                let cond = self.bare_expr(c);
                let _ = writeln!(out, "if {cond} {{");
                out.push_str(&self.branch_body(t, depth + 1));
                let mut rest = &**e;
                while let Kind::If(c, t, e) = &rest.kind {
                    let cond = self.bare_expr(c);
                    let _ = writeln!(out, "{}}} else if {cond} {{", Self::pad(depth));
                    out.push_str(&self.branch_body(t, depth + 1));
                    rest = e;
                }
                let _ = writeln!(out, "{}}} else {{", Self::pad(depth));
                out.push_str(&self.branch_body(rest, depth + 1));
                let _ = write!(out, "{}}}", Self::pad(depth));
                out
            }
            Kind::Match(scrutinee, arms) => {
                let Ty::Enum(e) = scrutinee.ty else {
                    unreachable!("model checks that a match scrutinee is a sum type")
                };
                let scrut = self.bare_expr(scrutinee);
                let mut out = format!("match {scrut} {{\n");
                let total_variants = self.module.enums[e].variants.len();
                let mut seen = BTreeSet::new();
                for (variant, arm) in arms {
                    let pat = match variant {
                        Some(v) => {
                            if !seen.insert(*v) {
                                continue;
                            }
                            self.names.variant(e, *v, self.module)
                        }
                        None => {
                            if seen.len() == total_variants {
                                break;
                            }
                            "_".to_string()
                        }
                    };
                    if is_multiline(arm) || matches!(arm.ty, Ty::Record(_)) {
                        let _ = writeln!(out, "{}{pat} => {{", Self::pad(depth + 1));
                        out.push_str(&self.branch_body(arm, depth + 2));
                        let _ = writeln!(out, "{}}}", Self::pad(depth + 1));
                    } else {
                        let body = self.bare_expr(arm);
                        let _ = writeln!(out, "{}{pat} => {body},", Self::pad(depth + 1));
                    }
                    if variant.is_none() {
                        break;
                    }
                }
                let _ = write!(out, "{}}}", Self::pad(depth));
                out
            }
            _ => self.top_expr(expr, depth),
        }
    }

    fn branch_body(&mut self, expr: &Expr, depth: usize) -> String {
        let mut sub = Writer {
            module: self.module,
            names: self.names,
            out: String::new(),
            scopes: self.scopes.clone(),
            taken: self.taken.clone(),
        };
        sub.block_body(expr, depth);
        sub.out
    }

    /// Like `bare_expr`, but spreads record literals and updates over lines.
    fn top_expr(&mut self, expr: &Expr, depth: usize) -> String {
        let Ty::Record(r) = expr.ty else {
            return self.bare_expr(expr);
        };
        match &expr.kind {
            Kind::Record(values) => {
                let mut out = format!("{} {{\n", self.names.records[r]);
                for ((field, _), value) in self.module.records[r].fields.iter().zip(values) {
                    let v = self.top_expr(value, depth + 1);
                    let _ = writeln!(out, "{}{field}: {v},", Self::pad(depth + 1));
                }
                let _ = write!(out, "{}}}", Self::pad(depth));
                out
            }
            Kind::With(base, updates) => {
                if updates.is_empty() {
                    return self.top_expr(base, depth);
                }
                let field_count = self.module.records[r].fields.len();
                let mut out = format!("{} {{\n", self.names.records[r]);
                for (i, (field, _)) in self.module.records[r].fields.iter().enumerate() {
                    if let Some((_, value)) = updates.iter().find(|(u, _)| *u == i) {
                        let v = self.top_expr(value, depth + 1);
                        let _ = writeln!(out, "{}{field}: {v},", Self::pad(depth + 1));
                    }
                }
                if updates.len() < field_count {
                    let base_text = self.bare_expr(base);
                    let _ = writeln!(out, "{}..{base_text}", Self::pad(depth + 1));
                }
                let _ = write!(out, "{}}}", Self::pad(depth));
                out
            }
            _ => self.bare_expr(expr),
        }
    }

    /// Top-level expression with outer parentheses stripped so rustc never
    /// emits `unused_parens`.
    fn bare_expr(&mut self, expr: &Expr) -> String {
        strip_parens(&self.expr(expr)).to_string()
    }

    fn operand(&mut self, expr: &Expr) -> String {
        let text = self.expr(expr);
        if is_atomic(expr) {
            strip_parens(&text).to_string()
        } else if text.starts_with('(') && text.ends_with(')') && strip_parens(&text) != text {
            text
        } else {
            format!("({text})")
        }
    }

    fn member_base(&mut self, base: &Expr) -> String {
        let text = self.bare_expr(base);
        if needs_member_parens(base) {
            format!("({text})")
        } else {
            text
        }
    }

    fn expr(&mut self, expr: &Expr) -> String {
        match &expr.kind {
            Kind::Int(v) => match *v {
                i32::MIN => "i32::MIN".to_string(),
                v => v.to_string(),
            },
            Kind::Bool(b) => b.to_string(),
            Kind::Variant(e, v) => self.names.variant(*e, *v, self.module),
            Kind::Local(name) => self.local(name),
            Kind::Global(index) => global_ref(&self.module.defs[*index]),
            Kind::Call(index, args) => {
                let args: Vec<String> = args.iter().map(|a| self.bare_expr(a)).collect();
                format!("q_{}({})", self.module.defs[*index].name, args.join(", "))
            }
            Kind::Neg(a) => format!("i32::wrapping_neg({})", self.bare_expr(a)),
            Kind::Arith(op, a, b) => {
                let func = match op {
                    Arith::Add => "i32::wrapping_add",
                    Arith::Sub => "i32::wrapping_sub",
                    Arith::Mul => "i32::wrapping_mul",
                };
                format!("{func}({}, {})", self.bare_expr(a), self.bare_expr(b))
            }
            Kind::Cmp(op, a, b) => {
                let op = cmp_op(*op);
                format!("({} {op} {})", self.operand(a), self.operand(b))
            }
            Kind::And(items) | Kind::Or(items) => {
                let (op, empty) = logic_op(matches!(expr.kind, Kind::And(_)));
                if items.is_empty() {
                    return empty.to_string();
                }
                if items.len() == 1 {
                    return self.expr(&items[0]);
                }
                let items: Vec<String> = items
                    .iter()
                    .map(|e| match &e.kind {
                        Kind::Not(_) => self.bare_expr(e),
                        _ => self.operand(e),
                    })
                    .collect();
                format!("({})", items.join(op))
            }
            Kind::Not(a) => match &a.kind {
                Kind::Not(_) => format!("!{}", self.bare_expr(a)),
                _ => format!("!{}", self.operand(a)),
            },
            Kind::If(c, t, e) => format!(
                "if {} {{ {} }} else {{ {} }}",
                self.bare_expr(c),
                self.bare_expr(t),
                self.bare_expr(e)
            ),
            Kind::Match(scrutinee, arms) => {
                let Ty::Enum(e) = scrutinee.ty else {
                    unreachable!("model checks that a match scrutinee is a sum type")
                };
                let scrut = self.bare_expr(scrutinee);
                let total_variants = self.module.enums[e].variants.len();
                let mut seen = BTreeSet::new();
                let mut parts = Vec::new();
                for (variant, arm) in arms {
                    let pat = match variant {
                        Some(v) => {
                            if !seen.insert(*v) {
                                continue;
                            }
                            self.names.variant(e, *v, self.module)
                        }
                        None => {
                            if seen.len() == total_variants {
                                break;
                            }
                            "_".to_string()
                        }
                    };
                    parts.push(format!("{pat} => {}", self.bare_expr(arm)));
                    if variant.is_none() {
                        break;
                    }
                }
                format!("match {scrut} {{ {} }}", parts.join(", "))
            }
            Kind::Record(values) => {
                let Ty::Record(r) = expr.ty else {
                    unreachable!("model gives a record expression a record type")
                };
                let fields: Vec<String> = self.module.records[r]
                    .fields
                    .iter()
                    .zip(values)
                    .map(|((field, _), value)| format!("{field}: {}", self.bare_expr(value)))
                    .collect();
                format!("{} {{ {} }}", self.names.records[r], fields.join(", "))
            }
            Kind::With(base, updates) => {
                let Ty::Record(r) = expr.ty else {
                    unreachable!("model gives a record expression a record type")
                };
                if updates.is_empty() {
                    return self.expr(base);
                }
                let field_count = self.module.records[r].fields.len();
                let mut parts: Vec<String> = self.module.records[r]
                    .fields
                    .iter()
                    .enumerate()
                    .filter_map(|(i, (field, _))| {
                        updates
                            .iter()
                            .find(|(u, _)| *u == i)
                            .map(|(_, value)| format!("{field}: {}", self.bare_expr(value)))
                    })
                    .collect();
                if updates.len() < field_count {
                    parts.push(format!("..{}", self.bare_expr(base)));
                }
                format!("{} {{ {} }}", self.names.records[r], parts.join(", "))
            }
            Kind::Field(base, index) => {
                let Ty::Record(r) = base.ty else {
                    unreachable!("model checks that a field access reads a record")
                };
                let base = self.member_base(base);
                format!("{base}.{}", self.module.records[r].fields[*index].0)
            }
            // `statement_lets` in the model keeps every `val` in statement position.
            Kind::Let(..) => unreachable!("a val binding inside an expression"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generate::model::{Enum, Record};

    #[test]
    fn rejects_rust_keywords_in_fields_types_and_variants() {
        let base = || Module {
            name: "n".into(),
            file: "n.qnt".into(),
            enums: vec![Enum {
                name: "Mode".into(),
                variants: vec!["Off".into(), "On".into()],
            }],
            records: vec![
                Record {
                    name: Some("State".into()),
                    fields: vec![("mode".into(), Ty::Enum(0))],
                },
                Record {
                    name: Some("Input".into()),
                    fields: vec![("now_ms".into(), Ty::Int)],
                },
                Record {
                    name: Some("Output".into()),
                    fields: vec![("ok".into(), Ty::Bool)],
                },
            ],
            defs: vec![],
            state: 0,
            input: 1,
            output: 2,
            result: 0,
            init: 0,
            step: 0,
        };

        assert!(check(&base()).is_ok());

        let mut bad_field = base();
        bad_field.records[2].fields[0].0 = "match".into();
        let err = check(&bad_field).unwrap_err().to_string();
        assert!(err.contains("field `match`"), "{err}");

        let mut bad_variant = base();
        bad_variant.enums[0].variants[0] = "Self".into();
        let err = check(&bad_variant).unwrap_err().to_string();
        assert!(err.contains("variant `Self`"), "{err}");

        let mut bad_type = base();
        bad_type.enums[0].name = "i32".into();
        let err = check(&bad_type).unwrap_err().to_string();
        assert!(err.contains("type `i32`"), "{err}");
    }
}
