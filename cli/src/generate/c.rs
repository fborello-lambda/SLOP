//! Writes a checked module as C11: `<prefix>.h` with the types and the glue
//! contract, `<prefix>.c` with the logic. The code has no heap, no globals
//! and no undefined behavior on overflow: arithmetic runs in `int64_t` and
//! the result converts back to `int32_t`, which GCC defines as wrap-around.

use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;

use super::Emitter;
use super::model::{Arith, Cmp, Def, Expr, Kind, Module, Ty};

pub struct C {
    /// `logic` for a node, `plant` for the bench plant model.
    pub prefix: &'static str,
    /// Also write `<prefix>_state_id`. Every node has it.
    pub state_id: bool,
}

impl Emitter for C {
    fn emit(&self, module: &Module, banner: &str) -> Vec<(String, String)> {
        let names = Names::new(self.prefix, module);
        let header = self.header(module, &names, banner);
        let source = self.source(module, &names, banner);
        vec![
            (format!("{}.h", self.prefix), header),
            (format!("{}.c", self.prefix), source),
        ]
    }
}

/// C names of the types of one module.
struct Names {
    enums: Vec<String>,
    variants: Vec<Vec<String>>,
    records: Vec<String>,
}

impl Names {
    fn new(prefix: &'static str, module: &Module) -> Self {
        let upper = prefix.to_uppercase();
        let enums: Vec<String> = module
            .enums
            .iter()
            .map(|e| format!("{prefix}_{}_t", snake(&e.name)))
            .collect();
        let variants = module
            .enums
            .iter()
            .map(|e| {
                e.variants
                    .iter()
                    .map(|v| {
                        format!(
                            "{upper}_{}_{}",
                            snake(&e.name).to_uppercase(),
                            snake(v).to_uppercase()
                        )
                    })
                    .collect()
            })
            .collect();
        let mut used: BTreeSet<String> = enums.iter().cloned().collect();
        for record in &module.records {
            if let Some(name) = &record.name {
                used.insert(format!("{prefix}_{}_t", snake(name)));
            }
        }
        let mut anonymous = 0;
        let records = module
            .records
            .iter()
            .enumerate()
            .map(|(i, r)| match &r.name {
                Some(name) => format!("{prefix}_{}_t", snake(name)),
                None if i == module.result => reserve_name(format!("{prefix}_result_t"), &mut used),
                None => {
                    anonymous += 1;
                    reserve_name(format!("{prefix}_record{anonymous}_t"), &mut used)
                }
            })
            .collect();
        Self {
            enums,
            variants,
            records,
        }
    }

    fn ty(&self, ty: Ty) -> &str {
        match ty {
            Ty::Int => "int32_t",
            Ty::Bool => "bool",
            Ty::Enum(e) => &self.enums[e],
            Ty::Record(r) => &self.records[r],
        }
    }
}

/// `logic_result_t`, or the first free `logic_result_<n>_t`, so a spec type
/// named `Result` cannot redefine an internal type.
fn reserve_name(base: String, used: &mut BTreeSet<String>) -> String {
    if used.insert(base.clone()) {
        return base;
    }
    let stem = base.strip_suffix("_t").unwrap_or(&base);
    for n in 2.. {
        let candidate = format!("{stem}_{n}_t");
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }
    unreachable!("the integer suffix space is not exhausted")
}

impl C {
    fn header(&self, module: &Module, names: &Names, banner: &str) -> String {
        let p = self.prefix;
        let guard = format!("{}_H", p.to_uppercase());
        let mut out = String::new();
        let _ = writeln!(out, "{banner}");
        let _ = writeln!(out, "#ifndef {guard}");
        let _ = writeln!(out, "#define {guard}");
        out.push_str("\n#include <stdbool.h>\n#include <stdint.h>\n\n");
        out.push_str("#ifdef __cplusplus\nextern \"C\" {\n#endif\n");
        for (e, def) in module.enums.iter().enumerate() {
            let _ = writeln!(out, "\n// type {} = {}", def.name, def.variants.join(" | "));
            out.push_str("typedef enum {\n");
            for (v, name) in names.variants[e].iter().enumerate() {
                let _ = writeln!(out, "    {name} = {v},");
            }
            let _ = writeln!(out, "}} {};", names.enums[e]);
        }
        for (r, record) in module.records.iter().enumerate() {
            match &record.name {
                Some(name) => {
                    let _ = writeln!(out, "\n// type {name}");
                }
                None => out.push('\n'),
            }
            out.push_str("typedef struct {\n");
            for (field, ty) in &record.fields {
                let _ = writeln!(out, "    {} {field};", names.ty(*ty));
            }
            let _ = writeln!(out, "}} {};", names.records[r]);
        }
        let state = &names.records[module.state];
        let input = &names.records[module.input];
        let output = &names.records[module.output];
        out.push('\n');
        let _ = writeln!(out, "// Sets `s` to `init`.");
        let _ = writeln!(out, "void {p}_init({state} *s);");
        let _ = writeln!(out, "// Runs `step` once: updates `s` and writes `out`.");
        let _ = writeln!(
            out,
            "void {p}_step({state} *s, const {input} *in, {output} *out);"
        );
        if self.state_id {
            let _ = writeln!(out, "// Index of `s->mode` in its type, from 0.");
            let _ = writeln!(out, "uint8_t {p}_state_id(const {state} *s);");
        }
        out.push_str("\n#ifdef __cplusplus\n}\n#endif\n\n");
        let _ = writeln!(out, "#endif // {guard}");
        out
    }

    fn source(&self, module: &Module, names: &Names, banner: &str) -> String {
        let p = self.prefix;
        let used = used_defs(module);
        let mut body = String::new();
        let mut helpers = BTreeSet::new();
        // Constants first, then functions, each one after the ones it calls.
        let (constants, functions): (Vec<_>, Vec<_>) = module
            .defs
            .iter()
            .enumerate()
            .filter(|(index, _)| used.contains(index))
            .partition(|(_, def)| is_constant(def));
        if !constants.is_empty() {
            body.push('\n');
        }
        for (_, def) in &constants {
            let mut writer = Writer {
                module,
                names,
                out: String::new(),
                helpers: &mut helpers,
                scopes: Vec::new(),
                taken: HashMap::new(),
            };
            writer.def(def);
            body.push_str(&writer.out);
        }
        for (_, def) in functions {
            let mut writer = Writer {
                module,
                names,
                out: String::new(),
                helpers: &mut helpers,
                scopes: Vec::new(),
                taken: HashMap::new(),
            };
            writer.def(def);
            body.push('\n');
            body.push_str(&writer.out);
        }

        let mut out = String::new();
        let _ = writeln!(out, "{banner}");
        let _ = writeln!(out, "#include \"{p}.h\"");
        if !helpers.is_empty() {
            out.push_str(
                "\n// Arithmetic runs in 64 bits, so it never overflows. The conversion back to\n\
                 // 32 bits wraps around on GCC. The spec must keep every value in range.\n",
            );
        }
        for helper in &helpers {
            out.push_str(helper_source(*helper));
        }
        out.push_str(&body);

        let state = &names.records[module.state];
        let input = &names.records[module.input];
        let output = &names.records[module.output];
        let result = &names.records[module.result];
        let init = &module.defs[module.init];
        let step = &module.defs[module.step];
        let _ = write!(
            out,
            "\nvoid {p}_init({state} *s)\n{{\n    *s = {};\n}}\n",
            global_ref(init)
        );
        let _ = write!(
            out,
            "\nvoid {p}_step({state} *s, const {input} *in, {output} *out)\n{{\n    \
             const {result} r = q_{}(*s, *in);\n    *s = r.state;\n    *out = r.out;\n}}\n",
            step.name
        );
        if self.state_id {
            let _ = write!(
                out,
                "\nuint8_t {p}_state_id(const {state} *s)\n{{\n    return (uint8_t)s->mode;\n}}\n"
            );
        }
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Helper {
    Add,
    Sub,
    Mul,
    Neg,
}

fn helper_source(helper: Helper) -> &'static str {
    match helper {
        Helper::Add => {
            "\nstatic inline int32_t slop_add(int32_t a, int32_t b)\n{\n    return (int32_t)((int64_t)a + (int64_t)b);\n}\n"
        }
        Helper::Sub => {
            "\nstatic inline int32_t slop_sub(int32_t a, int32_t b)\n{\n    return (int32_t)((int64_t)a - (int64_t)b);\n}\n"
        }
        Helper::Mul => {
            "\nstatic inline int32_t slop_mul(int32_t a, int32_t b)\n{\n    return (int32_t)((int64_t)a * (int64_t)b);\n}\n"
        }
        Helper::Neg => {
            "\nstatic inline int32_t slop_neg(int32_t a)\n{\n    return (int32_t)(-(int64_t)a);\n}\n"
        }
    }
}

/// A module-level `val` whose value is a literal becomes a `static const`.
pub(super) fn is_constant(def: &Def) -> bool {
    def.params.is_empty()
        && matches!(
            def.body.kind,
            Kind::Int(_) | Kind::Bool(_) | Kind::Variant(..)
        )
}

pub(super) fn global_ref(def: &Def) -> String {
    if is_constant(def) {
        format!("q_{}", def.name)
    } else {
        format!("q_{}()", def.name)
    }
}

pub(super) fn cmp_op(op: Cmp) -> &'static str {
    match op {
        Cmp::Lt => "<",
        Cmp::Le => "<=",
        Cmp::Gt => ">",
        Cmp::Ge => ">=",
        Cmp::Eq => "==",
        Cmp::Ne => "!=",
    }
}

pub(super) fn logic_op(is_and: bool) -> (&'static str, &'static str) {
    if is_and {
        (" && ", "true")
    } else {
        (" || ", "false")
    }
}

pub(super) fn needs_member_parens(base: &Expr) -> bool {
    !matches!(
        base.kind,
        Kind::Local(_) | Kind::Global(_) | Kind::Call(..) | Kind::Field(..)
    )
}

/// Definitions that `init` and `step` reach. A `val` binding that nothing
/// reads is left out of the C code, and so are the definitions only it uses.
pub(super) fn used_defs(module: &Module) -> BTreeSet<usize> {
    let mut used = BTreeSet::new();
    let mut todo = vec![module.init, module.step];
    while let Some(index) = todo.pop() {
        if used.insert(index) {
            walk_globals(&module.defs[index].body, &mut todo);
        }
    }
    used
}

fn walk_globals(expr: &Expr, out: &mut Vec<usize>) {
    match &expr.kind {
        Kind::Global(index) => out.push(*index),
        Kind::Call(index, args) => {
            out.push(*index);
            args.iter().for_each(|a| walk_globals(a, out));
        }
        Kind::Let(name, value, body) => {
            if reads(body, name) {
                walk_globals(value, out);
            }
            walk_globals(body, out);
        }
        _ => children(expr)
            .into_iter()
            .for_each(|e| walk_globals(e, out)),
    }
}

fn children(expr: &Expr) -> Vec<&Expr> {
    match &expr.kind {
        Kind::Int(_) | Kind::Bool(_) | Kind::Variant(..) | Kind::Local(_) | Kind::Global(_) => {
            vec![]
        }
        Kind::Call(_, args) | Kind::And(args) | Kind::Or(args) | Kind::Record(args) => {
            args.iter().collect()
        }
        Kind::Neg(e) | Kind::Not(e) | Kind::Field(e, _) => vec![e],
        Kind::Arith(_, a, b) | Kind::Cmp(_, a, b) => vec![a, b],
        Kind::If(c, t, e) => vec![c, t, e],
        Kind::Match(s, arms) => std::iter::once(&**s)
            .chain(arms.iter().map(|(_, e)| e))
            .collect(),
        Kind::With(base, updates) => std::iter::once(&**base)
            .chain(updates.iter().map(|(_, e)| e))
            .collect(),
        Kind::Let(_, value, body) => vec![value, body],
    }
}

/// True if `expr` reads the local `name`.
pub(super) fn reads(expr: &Expr, name: &str) -> bool {
    match &expr.kind {
        Kind::Local(n) => n == name,
        Kind::Let(n, value, body) => {
            (reads(body, n) && reads(value, name)) || (n != name && reads(body, name))
        }
        _ => children(expr).into_iter().any(|e| reads(e, name)),
    }
}

/// True if `expr` reads better, or only works, as `if` or `switch` statements.
fn needs_block(expr: &Expr) -> bool {
    let nested = |e: &Expr| matches!(e.kind, Kind::If(..) | Kind::Match(..));
    match &expr.kind {
        Kind::If(_, t, e) => {
            has_let(expr) || matches!(expr.ty, Ty::Record(_)) || nested(t) || nested(e)
        }
        Kind::Match(_, arms) => {
            has_let(expr) || matches!(expr.ty, Ty::Record(_)) || arms.iter().any(|(_, a)| nested(a))
        }
        _ => has_let(expr),
    }
}

fn has_let(expr: &Expr) -> bool {
    matches!(expr.kind, Kind::Let(..)) || children(expr).into_iter().any(has_let)
}

/// Where a statement puts its value.
enum Dest {
    Return,
    Assign(String),
}

struct Writer<'a> {
    module: &'a Module,
    names: &'a Names,
    out: String,
    helpers: &'a mut BTreeSet<Helper>,
    /// Quint local name -> C name, innermost last.
    scopes: Vec<(String, String)>,
    /// How often each C local name is in use in this function.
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
                "static const {ret} q_{} = {};",
                def.name,
                strip_parens(&value)
            );
            return;
        }
        let mut params = Vec::new();
        for (name, ty) in &def.params {
            let c_name = self.bind(name);
            params.push(format!("const {} {c_name}", self.names.ty(*ty)));
        }
        let params = if params.is_empty() {
            "void".to_string()
        } else {
            params.join(", ")
        };
        let _ = writeln!(self.out, "static {ret} q_{}({params})\n{{", def.name);
        for (name, _) in &def.params {
            if !reads(&def.body, name) {
                let c_name = self.local(name);
                let _ = writeln!(self.out, "    (void){c_name};");
            }
        }
        self.stmt(&def.body, &Dest::Return, 1);
        self.out.push_str("}\n");
    }

    fn bind(&mut self, name: &str) -> String {
        let base = format!("v_{name}");
        let count = self.taken.entry(base.clone()).or_insert(0);
        *count += 1;
        let c_name = if *count == 1 {
            base
        } else {
            format!("{base}_{count}")
        };
        self.scopes.push((name.to_string(), c_name.clone()));
        c_name
    }

    fn local(&self, name: &str) -> String {
        self.scopes
            .iter()
            .rev()
            .find(|(n, _)| n == name)
            .map(|(_, c)| c.clone())
            .unwrap_or_else(|| format!("v_{name}"))
    }

    fn line(&mut self, depth: usize, text: &str) {
        for _ in 0..depth {
            self.out.push_str("    ");
        }
        self.out.push_str(text);
        self.out.push('\n');
    }

    /// Writes `expr` as statements that end in `target`.
    fn stmt(&mut self, expr: &Expr, target: &Dest, depth: usize) {
        let as_block = needs_block(expr);
        match &expr.kind {
            Kind::Let(name, value, body) => {
                if !reads(body, name) {
                    self.stmt(body, target, depth);
                    return;
                }
                let ty = self.names.ty(value.ty).to_string();
                if needs_block(value) {
                    let c_name = self.bind(name);
                    self.scopes.pop();
                    self.line(depth, &format!("{ty} {c_name};"));
                    self.stmt(value, &Dest::Assign(c_name.clone()), depth);
                    self.scopes.push((name.clone(), c_name));
                } else {
                    let value = self.top_expr(value, depth);
                    let c_name = self.bind(name);
                    self.line(depth, &format!("const {ty} {c_name} = {value};"));
                }
                self.stmt(body, target, depth);
                self.scopes.pop();
            }
            Kind::If(c, t, e) if as_block => {
                let cond = self.expr(c);
                self.line(depth, &format!("if ({}) {{", strip_parens(&cond)));
                self.branch(t, target, depth + 1);
                // An `else if` chain stays flat.
                let mut rest = &**e;
                while let Kind::If(c, t, e) = &rest.kind {
                    let cond = self.expr(c);
                    self.line(depth, &format!("}} else if ({}) {{", strip_parens(&cond)));
                    self.branch(t, target, depth + 1);
                    rest = e;
                }
                self.line(depth, "} else {");
                self.branch(rest, target, depth + 1);
                self.line(depth, "}");
            }
            Kind::Match(scrutinee, arms) if as_block => {
                let value = self.expr(scrutinee);
                self.line(depth, &format!("switch ({}) {{", strip_parens(&value)));
                let last = arms.len() - 1;
                for (i, (variant, arm)) in arms.iter().enumerate() {
                    let Ty::Enum(e) = scrutinee.ty else {
                        unreachable!("model checks that a match scrutinee is a sum type")
                    };
                    let label = variant.map(|v| format!("case {}:", self.names.variants[e][v]));
                    // The last arm is the default, so the switch always ends in a branch.
                    match (i == last, label) {
                        (false, Some(label)) => self.line(depth, &format!("{label} {{")),
                        (true, Some(label)) => {
                            self.line(depth, &label);
                            self.line(depth, "default: {");
                        }
                        (_, None) => self.line(depth, "default: {"),
                    }
                    self.branch(arm, target, depth + 1);
                    if let Dest::Assign(_) = target {
                        self.line(depth + 1, "break;");
                    }
                    self.line(depth, "}");
                }
                self.line(depth, "}");
            }
            _ => {
                let value = self.top_expr(expr, depth);
                match target {
                    Dest::Return => self.line(depth, &format!("return {value};")),
                    Dest::Assign(name) => self.line(depth, &format!("{name} = {value};")),
                }
            }
        }
    }

    /// A branch gets its own scope, so `val` names in two branches do not clash.
    fn branch(&mut self, expr: &Expr, target: &Dest, depth: usize) {
        let scopes = self.scopes.len();
        let taken = self.taken.clone();
        self.stmt(expr, target, depth);
        self.scopes.truncate(scopes);
        self.taken = taken;
    }

    /// Like `expr`, but a record literal spreads over several lines.
    fn top_expr(&mut self, expr: &Expr, depth: usize) -> String {
        let Ty::Record(r) = expr.ty else {
            return strip_parens(&self.expr(expr)).to_string();
        };
        let fields = match &expr.kind {
            Kind::Record(values) => values.iter().map(|v| self.expr(v)).collect::<Vec<_>>(),
            Kind::With(base, updates) => self.with_fields(base, updates, r),
            _ => return self.expr(expr),
        };
        let pad = "    ".repeat(depth + 1);
        let mut out = format!("({}){{\n", self.names.records[r]);
        for ((field, _), value) in self.module.records[r].fields.iter().zip(fields) {
            let _ = writeln!(out, "{pad}.{field} = {},", strip_parens(&value));
        }
        out.push_str(&"    ".repeat(depth));
        out.push('}');
        out
    }

    fn with_fields(&mut self, base: &Expr, updates: &[(usize, Expr)], r: usize) -> Vec<String> {
        let base = self.member_base(base);
        let fields: Vec<String> = self.module.records[r]
            .fields
            .iter()
            .map(|(f, _)| f.clone())
            .collect();
        fields
            .iter()
            .enumerate()
            .map(|(i, field)| match updates.iter().find(|(u, _)| *u == i) {
                Some((_, value)) => self.expr(value),
                None => format!("{base}.{field}"),
            })
            .collect()
    }

    fn member_base(&mut self, base: &Expr) -> String {
        let text = self.expr(base);
        if needs_member_parens(base) {
            format!("({text})")
        } else {
            text
        }
    }

    fn expr(&mut self, expr: &Expr) -> String {
        match &expr.kind {
            Kind::Int(v) => match *v {
                i32::MIN => "INT32_MIN".to_string(),
                v if v < 0 => format!("({v})"),
                v => v.to_string(),
            },
            Kind::Bool(b) => b.to_string(),
            Kind::Variant(e, v) => self.names.variants[*e][*v].clone(),
            Kind::Local(name) => self.local(name),
            Kind::Global(index) => global_ref(&self.module.defs[*index]),
            Kind::Call(index, args) => {
                let args: Vec<String> = args
                    .iter()
                    .map(|a| strip_parens(&self.expr(a)).to_string())
                    .collect();
                format!("q_{}({})", self.module.defs[*index].name, args.join(", "))
            }
            Kind::Neg(a) => {
                self.helpers.insert(Helper::Neg);
                format!("slop_neg({})", strip_parens(&self.expr(a)))
            }
            Kind::Arith(op, a, b) => {
                let (helper, name) = match op {
                    Arith::Add => (Helper::Add, "slop_add"),
                    Arith::Sub => (Helper::Sub, "slop_sub"),
                    Arith::Mul => (Helper::Mul, "slop_mul"),
                };
                self.helpers.insert(helper);
                let a = self.expr(a);
                let b = self.expr(b);
                format!("{name}({}, {})", strip_parens(&a), strip_parens(&b))
            }
            Kind::Cmp(op, a, b) => {
                let op = cmp_op(*op);
                format!("({} {op} {})", self.expr(a), self.expr(b))
            }
            Kind::And(items) | Kind::Or(items) => {
                let (op, empty) = logic_op(matches!(expr.kind, Kind::And(_)));
                if items.is_empty() {
                    return empty.to_string();
                }
                let items: Vec<String> = items.iter().map(|e| self.expr(e)).collect();
                format!("({})", items.join(op))
            }
            Kind::Not(a) => format!("(!{})", self.expr(a)),
            Kind::If(c, t, e) => {
                format!("({} ? {} : {})", self.expr(c), self.expr(t), self.expr(e))
            }
            Kind::Match(scrutinee, arms) => {
                let value = self.expr(scrutinee);
                let Ty::Enum(e) = scrutinee.ty else {
                    unreachable!("model checks that a match scrutinee is a sum type")
                };
                let last = arms.len() - 1;
                let mut out = String::from("(");
                for (i, (variant, arm)) in arms.iter().enumerate() {
                    let arm = self.expr(arm);
                    match (i == last, variant) {
                        (true, _) | (_, None) => out.push_str(&arm),
                        (false, Some(v)) => {
                            let _ =
                                write!(out, "{value} == {} ? {arm} : ", self.names.variants[e][*v]);
                        }
                    }
                }
                out.push(')');
                out
            }
            Kind::Record(values) => {
                let Ty::Record(r) = expr.ty else {
                    unreachable!("model gives a record expression a record type")
                };
                let values: Vec<String> = values
                    .iter()
                    .map(|v| strip_parens(&self.expr(v)).to_string())
                    .collect();
                self.compound(r, &values)
            }
            Kind::With(base, updates) => {
                let Ty::Record(r) = expr.ty else {
                    unreachable!("model gives a record expression a record type")
                };
                let values = self.with_fields(base, updates, r);
                let values: Vec<String> =
                    values.iter().map(|v| strip_parens(v).to_string()).collect();
                self.compound(r, &values)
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

    fn compound(&self, r: usize, values: &[String]) -> String {
        let fields: Vec<String> = self.module.records[r]
            .fields
            .iter()
            .zip(values)
            .map(|((field, _), value)| format!(".{field} = {value}"))
            .collect();
        format!("(({}){{ {} }})", self.names.records[r], fields.join(", "))
    }
}

/// Drops one pair of outer parentheses when they wrap the whole text.
pub(super) fn strip_parens(text: &str) -> &str {
    let Some(inner) = text.strip_prefix('(').and_then(|t| t.strip_suffix(')')) else {
        return text;
    };
    let mut depth = 0i32;
    for c in inner.chars() {
        match c {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth < 0 {
                    return text;
                }
            }
            _ => {}
        }
    }
    if depth == 0 { inner } else { text }
}

/// `TankLevel` -> `tank_level`, `now_ms` -> `now_ms`.
fn snake(name: &str) -> String {
    let mut out = String::new();
    let chars: Vec<char> = name.chars().collect();
    for (i, c) in chars.iter().enumerate() {
        if c.is_uppercase() {
            let prev_lower =
                i > 0 && (chars[i - 1].is_lowercase() || chars[i - 1].is_ascii_digit());
            let next_lower = chars.get(i + 1).is_some_and(|n| n.is_lowercase());
            let prev_upper = i > 0 && chars[i - 1].is_uppercase();
            if i > 0 && (prev_lower || (prev_upper && next_lower)) && !out.ends_with('_') {
                out.push('_');
            }
            out.extend(c.to_lowercase());
        } else {
            out.push(*c);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snake_case_names() {
        assert_eq!(snake("Mode"), "mode");
        assert_eq!(snake("TankLevel"), "tank_level");
        assert_eq!(snake("HTTPCode"), "http_code");
        assert_eq!(snake("now_ms"), "now_ms");
        assert_eq!(snake("OFF"), "off");
    }

    #[test]
    fn strips_only_outer_parentheses() {
        assert_eq!(strip_parens("(a < b)"), "a < b");
        assert_eq!(strip_parens("(a) + (b)"), "(a) + (b)");
        assert_eq!(strip_parens("x"), "x");
    }
}
