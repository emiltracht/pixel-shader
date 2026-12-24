// Compiles the animation engine (TypeScript, src/engine and what the app
// renders and saves with) to one Lua file, so the Aseprite extension runs the
// very same modes as the web app without a second copy to maintain.
//
//   import { compileLua } from "./scripts/lua/compile.mjs";
//   const lua = compileLua("src/native/index.ts");
//
// It takes the TypeScript the engine is written in, not all of the language:
// anything it can't translate faithfully is an error with its place in the
// source. What the output needs at run time is in runtime.lua. The output is
// checked against the TypeScript engine pixel by pixel (scripts/test-native.ts).
//
// How values map:
// - Arrays and typed arrays are tables counted from 0 with a `length` field.
//   Typed arrays are filled, so a read is a plain table read.
// - null and undefined are both nil; objects are tables, Map and Set come from
//   the runtime.
// - Numbers known to be whole stay Lua integers (`kindOf`, worked out over the
//   whole program), so bit operations need no conversion.
import ts from "typescript-5";
import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");
const K = ts.SyntaxKind;

const LUA_WORDS = new Set(["and", "break", "do", "else", "elseif", "end", "false", "for", "function", "goto", "if", "in",
  "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while"]);
// Lua's own names the output uses.
const TAKEN = new Set(["M", "E", "math", "string", "table", "error", "pcall", "type", "self"]);
const mangle = (n) => (LUA_WORDS.has(n) || TAKEN.has(n) ? `${n}_` : n.replace(/\$/g, "_S_"));
const isName = (n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && !LUA_WORDS.has(n);
const isSimple = (s) => /^-?[A-Za-z0-9_.]+$/.test(s) && !/^-?[A-Za-z_][\w]*\./.test(s);
const luaString = (s) => `"${s.replace(/[\\"\x00-\x1f]/g, (c) => `\\${String(c.charCodeAt(0)).padStart(3, "0")}`)}"`;
const TYPED = new Set(["Uint8Array", "Uint8ClampedArray", "Int8Array", "Uint16Array", "Int16Array", "Uint32Array", "Int32Array", "Float32Array", "Float64Array"]);

// ---- number kinds ---------------------------------------------------------
// u8 ⊂ pos (0..2^31) ⊂ i32, u32 ⊂ int (whole) ⊂ num; f32: exact as a 32-bit float.
const WHOLE = new Set(["u8", "pos", "i32", "u32", "int"]);
const SIGNED = new Set(["u8", "pos", "i32"]);
const UNSIGNED = new Set(["u8", "pos", "u32"]);
const POS = new Set(["u8", "pos"]);
function join2(a, b) {
  if (a === undefined) return b;
  if (b === undefined || a === b) return a;
  if (!WHOLE.has(a) || !WHOLE.has(b)) return "num";
  if (POS.has(a) && POS.has(b)) return "pos";
  if (SIGNED.has(a) && SIGNED.has(b)) return "i32";
  if (UNSIGNED.has(a) && UNSIGNED.has(b)) return "u32";
  return "int";
}
const ELEM = { Uint8Array: "u8", Uint8ClampedArray: "u8", Uint16Array: "pos", Uint32Array: "u32", Int8Array: "i32", Int16Array: "i32", Int32Array: "i32", Float32Array: "f32", Float64Array: "num" };

// ---- regular expressions ----------------------------------------------------
// The few the reachable code uses, as Lua (runtime.lua has no regex engine).
const REGEX = {
  "/^#?([0-9a-f]{6})$/i": "__re_hex",
  "/^#[0-9a-f]{6}$/i": "__re_hash",
  "/^[\\d:,]*$/": "__re_rle",
  "/^a[0-9a-f]+$/": "__re_uid",
};

const HELPERS_1 = { floor: "__floor", ceil: "__ceil", sqrt: "__sqrt", sin: "__sin", cos: "__cos", tan: "__tan", exp: "__exp", round: "__round",
  sign: "__sign", trunc: "__trunc", cbrt: "__cbrt", log1p: "__log1p", log: "__log", log2: "__log2", fround: "__f32", atan2: "__atan2", hypot: "__hypot", atan: "__atan2", random: "__random" };

export function compileLua(entry, { format = "file" } = {}) {
  const entryPath = join(root, entry);
  const program = ts.createProgram([entryPath, join(root, "src/vite-env.d.ts")], {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], strict: true, skipLibCheck: true, noEmit: true,
    jsx: ts.JsxEmit.ReactJSX, allowImportingTsExtensions: true, types: ["vite/client"],
  });
  const checker = program.getTypeChecker();
  const fail = (node, why) => {
    const sf = node.getSourceFile();
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart());
    throw new Error(`${relative(root, sf.fileName)}:${line + 1}:${character + 1}: can't compile to Lua: ${why}\n  ${node.getText().split("\n")[0].slice(0, 120)}`);
  };

  // ---- symbols --------------------------------------------------------------
  const resolve = (sym) => {
    while (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    return sym;
  };
  const symCache = new Map();
  const symbolOf = (id) => {
    if (symCache.has(id)) return symCache.get(id);
    let s = id.parent && ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
      ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
    s = resolve(s);
    symCache.set(id, s);
    return s;
  };
  const isLib = (sf) => sf.isDeclarationFile;
  const declOf = (sym) => sym?.valueDeclaration ?? sym?.declarations?.[0];
  /** The statement at the top of a module that declares `sym`, or null (a local, a parameter, a global). */
  const topOf = (sym) => {
    let d = declOf(sym);
    if (!d || isLib(d.getSourceFile())) return null;
    while (ts.isBindingElement(d) || ts.isObjectBindingPattern(d) || ts.isArrayBindingPattern(d)) d = d.parent;
    if (ts.isVariableDeclaration(d)) d = d.parent.parent;
    return d.parent && ts.isSourceFile(d.parent) && (ts.isVariableStatement(d) || ts.isFunctionDeclaration(d) || ts.isClassDeclaration(d)) ? d : null;
  };
  /** Whether an identifier is used as a value (not a type, a property name, a declaration). */
  const isValueUse = (id) => {
    const p = id.parent;
    if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
    if (ts.isPropertyAssignment(p) && p.name === id) return false;
    if ((ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p)) && p.name === id) return false;
    if (ts.isBindingElement(p) && p.propertyName === id) return false;
    if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
    return true;
  };
  /** Visits the value side of a node: type annotations are skipped. */
  const walk = (node, fn) => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (fn(node) === false) return;
    ts.forEachChild(node, (c) => walk(c, fn));
  };

  // ---- what's reachable from the entry --------------------------------------
  const entryFile = program.getSourceFile(entryPath);
  const problems = [...program.getSyntacticDiagnostics(entryFile), ...program.getSemanticDiagnostics(entryFile)];
  if (problems.length) throw new Error(ts.formatDiagnostics(problems, { getCurrentDirectory: () => root, getCanonicalFileName: (f) => f, getNewLine: () => "\n" }));
  /** What only counts when something uses it; every other statement at the top of a module runs. */
  const DECLARES = new Set([ts.SyntaxKind.VariableStatement, ts.SyntaxKind.FunctionDeclaration, ts.SyntaxKind.ClassDeclaration, ts.SyntaxKind.InterfaceDeclaration, ts.SyntaxKind.TypeAliasDeclaration, ts.SyntaxKind.ImportDeclaration, ts.SyntaxKind.ExportDeclaration, ts.SyntaxKind.EmptyStatement]);
  const kept = new Map(); // source file → Set of statements
  const modules = new Set();
  const deps = new Map(); // source file → Map of source file → used while loading
  const queue = [];
  const keep = (stmt) => {
    const sf = stmt.getSourceFile();
    if (!kept.has(sf)) {
      kept.set(sf, new Set());
      modules.add(sf);
      for (const s of sf.statements) if (!DECLARES.has(s.kind)) keep(s);
    }
    if (kept.get(sf).has(stmt)) return;
    kept.get(sf).add(stmt);
    queue.push(stmt);
  };
  const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(entryFile)).map(resolve).filter((s) => topOf(s));
  for (const s of exported) keep(topOf(s));
  const refs = new Map(); // symbol → identifiers using it
  const writes = new Map(); // symbol → [{ value node | kind }]
  const note = (map, key, v) => (map.get(key) ?? map.set(key, []).get(key)).push(v);
  while (queue.length) {
    const stmt = queue.pop();
    walk(stmt, (node) => {
      if (!ts.isIdentifier(node) || !isValueUse(node)) return;
      const sym = symbolOf(node);
      if (!sym) return;
      note(refs, sym, node);
      const top = topOf(sym);
      if (!top) return;
      const from = stmt.getSourceFile(), to = top.getSourceFile();
      if (from !== to) {
        if (!deps.has(from)) deps.set(from, new Set());
        deps.get(from).add(to);
      }
      keep(top);
    });
  }

  // Modules in the order they load; a module in a cycle is read through its table.
  const order = [];
  const state = new Map();
  const visit = (sf) => {
    if (state.has(sf)) return;
    state.set(sf, 1);
    for (const d of deps.get(sf) ?? []) visit(d);
    state.set(sf, 2);
    order.push(sf);
  };
  visit(entryFile);
  // What the entry hands on from other files may have nothing else that needs it.
  for (const s of exported) visit(topOf(s).getSourceFile());
  const position = new Map(order.map((sf, i) => [sf, i]));
  const moduleName = new Map();
  for (const sf of order) {
    let n = relative(join(root, "src"), sf.fileName).replace(/\.tsx?$/, "").replace(/\W/g, "_");
    moduleName.set(sf, n);
  }

  // ---- types ------------------------------------------------------------------
  const typeCache = new Map();
  const typeOf = (node) => {
    let t = typeCache.get(node);
    if (!t) {
      t = checker.getTypeAtLocation(node);
      if (t.flags & ts.TypeFlags.TypeParameter || t.flags & ts.TypeFlags.IndexedAccess || t.flags & ts.TypeFlags.Conditional) t = checker.getBaseConstraintOfType(t) ?? t;
      typeCache.set(node, t);
    }
    return t;
  };
  const F = ts.TypeFlags;
  const classOfType = (t) => {
    if (t.flags & (F.Any | F.Unknown)) return "any";
    if (t.isUnion()) {
      let c;
      for (const m of t.types) {
        if (m.flags & (F.Null | F.Undefined | F.Void)) continue;
        const k = classOfType(m);
        if (c && c !== k) return "mixed";
        c = k;
      }
      return c ?? "nil";
    }
    if (t.flags & F.NumberLike) return "number";
    if (t.flags & F.StringLike) return "string";
    if (t.flags & F.BooleanLike) return "boolean";
    if (t.flags & (F.Null | F.Undefined | F.Void)) return "nil";
    if (t.flags & F.TypeParameter) {
      const b = checker.getBaseConstraintOfType(t);
      return b && b !== t ? classOfType(b) : "any";
    }
    if (t.isIntersection()) return t.types.map(classOfType).find((c) => c !== "object") ?? "object";
    if (checker.isArrayType(t) || checker.isTupleType(t)) return "array";
    const n = t.symbol?.name;
    const lib = t.symbol && isLib(declOf(t.symbol)?.getSourceFile() ?? { isDeclarationFile: false });
    if (lib) {
      if (TYPED.has(n)) return n;
      if (n === "ArrayLike" || n === "ReadonlyArray" || /Iterator$/.test(n)) return "array";
      if (n === "Iterable") return "mixed";
      if (n === "ReadonlyMap") return "Map";
      if (n === "ReadonlySet") return "Set";
      if (["Map", "Set", "WeakMap", "WeakSet", "WeakRef", "ArrayBuffer", "RegExp", "RegExpExecArray"].includes(n)) return n === "RegExpExecArray" ? "array" : n;
    }
    if (checker.getSignaturesOfType(t, ts.SignatureKind.Call).length) return "function";
    return "object";
  };
  const classOf = (node) => classOfType(typeOf(node));
  /** Whether a value may be one JS counts as false and Lua as true (0, NaN, ""). */
  const oddFalsy = (t) => {
    if (t.isUnion()) return t.types.some(oddFalsy);
    if (t.isNumberLiteral?.()) return t.value === 0;
    if (t.isStringLiteral?.()) return t.value === "";
    return !!(t.flags & (F.Any | F.Unknown | F.NumberLike | F.StringLike | F.TypeParameter));
  };
  /** Whether a value may be nil or false in Lua. */
  const luaFalsy = (t) => {
    if (t.isUnion()) return t.types.some(luaFalsy);
    if (t.flags & F.BooleanLiteral) return checker.typeToString(t) === "false";
    return !!(t.flags & (F.Any | F.Unknown | F.Null | F.Undefined | F.Void | F.BooleanLike | F.TypeParameter));
  };
  const mayBool = (t) => (t.isUnion() ? t.types.some(mayBool) : !!(t.flags & (F.Any | F.Unknown | F.BooleanLike | F.TypeParameter)));

  const skipParens = (n) => {
    while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isTypeAssertionExpression(n))) n = n.expression;
    return n;
  };

  // ---- number kinds over the whole program -------------------------------------
  const calls = new Map(); // function declaration node → call expressions
  const escapes = new Set(); // functions also passed around as values
  const fnOfSym = (sym) => {
    const d = declOf(sym);
    if (!d) return null;
    if (ts.isFunctionDeclaration(d)) return d;
    if (ts.isVariableDeclaration(d) && d.initializer && (d.parent.flags & ts.NodeFlags.Const)) {
      const i = skipParens(d.initializer);
      if (ts.isArrowFunction(i) || ts.isFunctionExpression(i)) return i;
    }
    return null;
  };
  const allStatements = [...kept.values()].flatMap((s) => [...s]);
  const varKinds = new Map(), retKinds = new Map(), returnsOf = new Map();
  const enclosingFn = (n) => {
    for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) return p;
    return null;
  };
  for (const stmt of allStatements) walk(stmt, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
      const s = symbolOf(n.name);
      const loop = n.parent.parent;
      if (ts.isForOfStatement(loop) && loop.initializer === n.parent) {
        const c = classOf(loop.expression);
        note(writes, s, { kind: ELEM[c] ?? "num" });
      } else if (n.initializer) note(writes, s, { node: n.initializer });
    } else if (ts.isBindingElement(n) && ts.isIdentifier(n.name)) note(writes, symbolOf(n.name), { kind: "num" });
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment) {
      const l = skipParens(n.left);
      if (ts.isIdentifier(l)) note(writes, symbolOf(l), n.operatorToken.kind === K.EqualsToken ? { node: n.right, assign: n } : { compound: n, assign: n });
      else if (ts.isArrayLiteralExpression(l)) for (const e of l.elements) if (ts.isIdentifier(e)) note(writes, symbolOf(e), { kind: "num", assign: n });
    } else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken) && ts.isIdentifier(skipParens(n.operand))) {
      note(writes, symbolOf(skipParens(n.operand)), { step: skipParens(n.operand), assign: n });
    } else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const f = fnOfSym(symbolOf(n.expression));
      if (f) note(calls, f, n);
    } else if (ts.isReturnStatement(n)) {
      const f = enclosingFn(n);
      if (f && n.expression) note(returnsOf, f, n.expression);
    } else if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) note(returnsOf, n, n.body);
    if (ts.isIdentifier(n) && isValueUse(n)) {
      const s = symbolOf(n), f = s && fnOfSym(s);
      if (f && declOf(s).name !== n && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) escapes.add(f);
    }
  });
  const exportedFns = new Set(exported.map(fnOfSym).filter(Boolean));
  const isAssigned = (sym) => (writes.get(sym) ?? []).some((w) => w.assign);
  let subst = new Map(); // parameters of a function being expanded in place → its arguments, or { code, kind } for one kept in a variable

  const literal = (n) => {
    n = skipParens(n);
    if (ts.isNumericLiteral(n)) return Number(n.text.replace(/_/g, ""));
    if (ts.isPrefixUnaryExpression(n) && n.operator === K.MinusToken) {
      const v = literal(n.operand);
      return v === undefined ? undefined : -v;
    }
    if (ts.isIdentifier(n)) {
      const s = symbolOf(n), d = s && declOf(s);
      if (d && ts.isVariableDeclaration(d) && d.parent.flags & ts.NodeFlags.Const && topOf(s) && d.initializer) return literal(d.initializer);
    }
    return undefined;
  };
  const kindOfNumber = (v) => (Number.isInteger(v) && !Object.is(v, -0) ? (v >= 0 && v < 256 ? "u8" : v >= 0 && v < 2 ** 31 ? "pos" : v >= 0 && v < 2 ** 32 ? "u32" : v < 0 && v >= -(2 ** 31) ? "i32" : "int") : "num");
  const WHOLE_MATH = new Set(["floor", "ceil", "round", "trunc", "sign"]);
  function kindOf(n) {
    n = skipParens(n);
    const v = literal(n);
    if (v !== undefined) return kindOfNumber(v);
    if (ts.isIdentifier(n)) {
      const s = symbolOf(n), as = subst.get(s);
      if (as) return as.code ? as.kind : kindOf(as);
      return varKinds.get(s);
    }
    if (ts.isConditionalExpression(n)) return join2(kindOf(n.whenTrue), kindOf(n.whenFalse));
    if (ts.isPrefixUnaryExpression(n)) {
      if (n.operator === K.TildeToken) return "i32";
      const k = kindOf(n.operand);
      if (n.operator === K.PlusToken) return classOf(n.operand) === "number" ? k : "num";
      if (n.operator === K.MinusToken) return k === undefined ? k : k === "u8" || k === "pos" ? "i32" : WHOLE.has(k) ? "int" : "num";
      return k === undefined ? k : WHOLE.has(k) ? "int" : "num";
    }
    if (ts.isPostfixUnaryExpression(n)) {
      const k = kindOf(n.operand);
      return k === undefined ? k : WHOLE.has(k) ? "int" : "num";
    }
    if (ts.isBinaryExpression(n)) return binaryKind(n);
    if (ts.isElementAccessExpression(n)) return ELEM[classOf(n.expression)] ?? "num";
    if (ts.isPropertyAccessExpression(n)) {
      const c = classOf(n.expression);
      if ((n.name.text === "length" || n.name.text === "size") && c !== "object" && c !== "any") return "pos";
      return "num";
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (ts.isPropertyAccessExpression(callee) && callee.expression.getText() === "Math") {
        const m = callee.name.text;
        if (WHOLE_MATH.has(m)) return "int";
        if (m === "imul") return "i32";
        if (m === "fround") return "f32";
        if (m === "abs" || m === "min" || m === "max") {
          if (n.arguments.some(ts.isSpreadElement)) return "num";
          let k;
          for (const a of n.arguments) {
            const q = kindOf(a);
            if (q === undefined) continue;
            k = join2(k, q);
          }
          return m === "abs" && k === "i32" ? "int" : k;
        }
        return "num";
      }
      if (ts.isIdentifier(callee)) {
        const f = fnOfSym(symbolOf(callee));
        if (f) return retKinds.get(f);
      }
      if (ts.isPropertyAccessExpression(callee) && ["indexOf", "findIndex", "charCodeAt", "push"].includes(callee.name.text)) return "int";
      return "num";
    }
    return "num";
  }
  function binaryKind(n, op = n.operatorToken.kind) {
    switch (op) {
      case K.EqualsToken: return kindOf(n.right);
      case K.BarToken: case K.CaretToken: case K.BarEqualsToken: case K.CaretEqualsToken: {
        const a = kindOf(n.left), b = kindOf(n.right);
        return a === "u8" && b === "u8" ? "u8" : POS.has(a) && POS.has(b) ? "pos" : "i32";
      }
      case K.AmpersandToken: case K.AmpersandEqualsToken: {
        const a = kindOf(n.left), b = kindOf(n.right);
        return a === "u8" || b === "u8" ? "u8" : a === "pos" || b === "pos" ? "pos" : "i32";
      }
      case K.LessThanLessThanToken: case K.LessThanLessThanEqualsToken: return "i32";
      case K.GreaterThanGreaterThanToken: case K.GreaterThanGreaterThanEqualsToken: return POS.has(kindOf(n.left)) ? kindOf(n.left) : "i32";
      case K.GreaterThanGreaterThanGreaterThanToken: case K.GreaterThanGreaterThanGreaterThanEqualsToken: {
        const by = literal(n.right);
        return by !== undefined && by >= 24 ? "u8" : by ? "pos" : "u32";
      }
      case K.PlusToken: case K.MinusToken: case K.AsteriskToken: case K.PlusEqualsToken: case K.MinusEqualsToken: case K.AsteriskEqualsToken: {
        const a = kindOf(n.left), b = kindOf(n.right);
        if (a === undefined || b === undefined) return a === "num" || b === "num" ? "num" : undefined;
        return WHOLE.has(a) && WHOLE.has(b) ? "int" : "num";
      }
      case K.PercentToken: case K.PercentEqualsToken: {
        const a = kindOf(n.left), b = kindOf(n.right);
        if (a === undefined || b === undefined) return undefined;
        return POS.has(a) && WHOLE.has(b) ? "pos" : WHOLE.has(a) && WHOLE.has(b) ? "int" : "num";
      }
      case K.CommaToken: return kindOf(n.right);
      case K.BarBarToken: case K.AmpersandAmpersandToken: case K.QuestionQuestionToken: return join2(kindOf(n.left), kindOf(n.right));
      default: return "num";
    }
  }
  // Raised from "nothing known" until nothing changes.
  const paramSyms = new Map();
  for (const stmt of allStatements) walk(stmt, (n) => {
    if (!ts.isFunctionLike(n)) return;
    const known = calls.get(n) && !escapes.has(n) && !exportedFns.has(n) && !ts.isMethodDeclaration(n);
    n.parameters.forEach((p, i) => {
      if (!ts.isIdentifier(p.name)) return;
      const s = symbolOf(p.name);
      if (!known || p.dotDotDotToken) return note(writes, s, { kind: "num" });
      paramSyms.set(s, { fn: n, i, init: p.initializer });
    });
  });
  for (let changed = true; changed;) {
    changed = false;
    const raise = (map, key, k) => {
      const was = map.get(key), now = join2(was, k);
      if (now !== was) {
        map.set(key, now);
        changed = true;
      }
    };
    for (const [s, list] of writes) for (const w of list) {
      if (w.kind) raise(varKinds, s, w.kind);
      else if (w.node) raise(varKinds, s, kindOf(w.node));
      else if (w.compound) raise(varKinds, s, binaryKind(w.compound));
      else if (w.step) raise(varKinds, s, WHOLE.has(varKinds.get(s)) ? "int" : varKinds.get(s));
    }
    for (const [s, p] of paramSyms) {
      if (p.init) raise(varKinds, s, kindOf(p.init));
      for (const c of calls.get(p.fn) ?? []) {
        if (c.arguments.some(ts.isSpreadElement)) raise(varKinds, s, "num");
        else if (c.arguments[p.i]) raise(varKinds, s, kindOf(c.arguments[p.i]));
      }
    }
    for (const [f, list] of returnsOf) for (const r of list) raise(retKinds, f, kindOf(r));
  }

  // ---- small functions expanded where they're called ----------------------------
  const expandable = new Map();
  const canExpand = (sym) => {
    if (expandable.has(sym)) return expandable.get(sym);
    expandable.set(sym, null);
    const f = topOf(sym) && fnOfSym(sym);
    let body = f && ts.isArrowFunction(f) && !ts.isBlock(f.body) ? f.body : f && ts.isBlock(f.body) && f.body.statements.length === 1 && ts.isReturnStatement(f.body.statements[0]) ? f.body.statements[0].expression : null;
    if (!body || f.parameters.some((p) => !ts.isIdentifier(p.name) || p.dotDotDotToken || (p.initializer && literal(p.initializer) === undefined))) return null;
    const params = f.parameters.map((p) => symbolOf(p.name));
    let size = 0, ok = true;
    const uses = new Map(params.map((p) => [p, 0]));
    walk(body, (n) => {
      size++;
      if (ts.isFunctionLike(n) || ts.isObjectLiteralExpression(n) || ts.isArrayLiteralExpression(n) || (ts.isBinaryExpression(n) && n.operatorToken.kind >= K.FirstAssignment && n.operatorToken.kind <= K.LastAssignment)) ok = false;
      if (ts.isIdentifier(n) && isValueUse(n)) {
        const s = symbolOf(n);
        if (uses.has(s)) uses.set(s, uses.get(s) + 1);
        else if (literal(n) === undefined && !(ts.isCallExpression(n.parent) && n.parent.expression === n && canExpand(s))) ok = ok && n.text === "Math";
      }
    });
    if (!ok || size > 40 || classOf(body) !== "number") return null;
    const r = { fn: f, body, params, uses };
    expandable.set(sym, r);
    return r;
  };

  // ---- emitting -------------------------------------------------------------------
  let out = [];
  let serial = 0;
  let current; // the module being written
  let ctx = null; // what break, continue and return mean here
  const put = (s) => out.push(s);
  const fresh = (p = "t") => `_${p}${++serial}`;
  /** What `fn` emits, apart. */
  const capture = (fn) => {
    const saved = out;
    out = [];
    const value = fn();
    const lines = out;
    out = saved;
    return { lines, value };
  };
  const temp = (code) => {
    const t = fresh();
    put(`local ${t} = ${code}`);
    return t;
  };
  const stable = (node) => {
    node = skipParens(node);
    if (literal(node) !== undefined || ts.isStringLiteralLike(node) || [K.TrueKeyword, K.FalseKeyword, K.NullKeyword, K.ThisKeyword].includes(node.kind)) return true;
    if (!ts.isIdentifier(node)) return false;
    const s = symbolOf(node);
    return !s || !isAssigned(s);
  };
  /** Several expressions in order: what an earlier one read is kept before a later one's statements run. */
  const exprs = (nodes, each = nodes.map(() => expr)) => {
    const got = nodes.map((n, i) => capture(() => each[i](n)));
    let last = -1;
    got.forEach((g, i) => { if (g.lines.length) last = i; });
    return got.map((g, i) => {
      out.push(...g.lines);
      return i < last && !stable(nodes[i]) ? temp(g.value) : g.value;
    });
  };

  const field = (obj, name) => (isName(name) ? `${obj}.${name}` : `${obj}[${luaString(name)}]`);
  const prefix = (code) => (/^[A-Za-z_][\w.]*$/.test(code) || /^[A-Za-z_][\w.]*[([][^()[\]]*[)\]]$/.test(code) || code.startsWith("(") && balanced(code) ? code : `(${code})`);
  function balanced(code) {
    let d = 0;
    for (let i = 0; i < code.length; i++) {
      if (code[i] === "(") d++;
      else if (code[i] === ")" && --d === 0 && i < code.length - 1) return false;
    }
    return true;
  }

  function nameOf(id) {
    const s = symbolOf(id);
    if (id.text === "undefined") return "nil";
    if (!s) return mangle(id.text);
    if (subst.has(s)) return subst.get(s).code ?? expr(subst.get(s));
    const top = topOf(s);
    if (top) {
      const v = literal(id);
      if (v !== undefined) return num(v);
      const sf = top.getSourceFile();
      const d = declOf(s);
      const name = mangle(s.name === "default" ? "default_" : (d.name?.text ?? s.name));
      if (sf !== current) return late(s, sf) ? `M.${moduleName.get(sf)}.${name}` : `${imported(sf, name)}`;
      if (shared(s)) return `M.${moduleName.get(sf)}.${name}`;
      return name;
    }
    const d = declOf(s);
    if (d && isLib(d.getSourceFile())) {
      if (id.text === "Infinity") return "__inf";
      if (id.text === "NaN") return "__nan";
      return `__G.${id.text}`;
    }
    return mangle(id.text);
  }
  /** Reassigned and read from other modules: lives in the module's table. */
  const sharedCache = new Map();
  const shared = (s) => {
    if (!sharedCache.has(s)) {
      const home = topOf(s).getSourceFile();
      sharedCache.set(s, isAssigned(s) && (refs.get(s) ?? []).some((r) => r.getSourceFile() !== home));
    }
    return sharedCache.get(s);
  };
  const late = (s, sf) => shared(s) || position.get(sf) > position.get(current);
  let imports = new Map();
  const imported = (sf, name) => {
    const key = `${moduleName.get(sf)}.${name}`;
    if (!imports.has(key)) imports.set(key, `${name}__${moduleName.get(sf)}`);
    return imports.get(key);
  };

  const num = (v) => (v === Infinity ? "__inf" : v === -Infinity ? "(-__inf)" : v < 0 || Object.is(v, -0) ? `(-${num(-v)})` : Number.isInteger(v) && v < 2 ** 53 ? String(v) : String(v).includes("e") || String(v).includes(".") ? String(v) : `${v}.0`);

  /** Bits of a number, right modulo 2^32: { code, kind }. */
  function bits(node) {
    const n = skipParens(node);
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      const sign = { [K.BarToken]: "|", [K.AmpersandToken]: "&", [K.CaretToken]: "~" }[op];
      if (sign) {
        if (op === K.BarToken && literal(n.right) === 0) return bits(n.left);
        const [a, b] = exprs([n.left, n.right], [(x) => bits(x).code, (x) => bits(x).code]);
        return { code: `(${a} ${sign} ${b})`, kind: rawKind(n) };
      }
      if (op === K.LessThanLessThanToken || op === K.GreaterThanGreaterThanToken || op === K.GreaterThanGreaterThanGreaterThanToken) {
        const by = literal(n.right);
        const signed = op === K.GreaterThanGreaterThanToken;
        const left = (x) => {
          const b = bits(x);
          if (op === K.LessThanLessThanToken) return b.code;
          if (signed) return POS.has(b.kind) ? b.code : toSigned(b);
          return UNSIGNED.has(b.kind) ? b.code : `(${b.code} & 0xffffffff)`;
        };
        const [a, s] = by !== undefined ? [left(n.left), String(by & 31)] : exprs([n.left, n.right], [left, (x) => `(${bits(x).code} & 31)`]);
        if (by !== undefined && (by & 31) === 0) return { code: a, kind: op === K.GreaterThanGreaterThanGreaterThanToken ? "u32" : "int" };
        if (op === K.LessThanLessThanToken) return { code: `(${a} << ${s})`, kind: "int" };
        if (signed && !POS.has(kindOf(n.left))) return { code: by !== undefined ? `(${a} // ${2 ** (by & 31)})` : `(${a} // (1 << ${s}))`, kind: "i32" };
        return { code: `(${a} >> ${s})`, kind: signed ? kindOf(n.left) : by !== undefined ? (by >= 24 ? "u8" : "pos") : "u32" };
      }
    }
    if (ts.isPrefixUnaryExpression(n) && n.operator === K.TildeToken) return { code: `(~${bits(n.operand).code})`, kind: "int" };
    if (isImul(n)) return imul(n);
    const k = kindOf(n);
    const code = expr(n);
    return WHOLE.has(k) ? { code, kind: k } : { code: `__i(${code})`, kind: "i32" };
  }
  const isImul = (n) => ts.isCallExpression(n) && n.expression.getText() === "Math.imul";
  /** The low 32 bits of a product are right whatever is above them. */
  function imul(n) {
    const [a, b] = exprs([...n.arguments], [(x) => bits(x).code, (x) => bits(x).code]);
    return { code: `(${a} * ${b})`, kind: "int" };
  }
  /** What `a op b` holds before it's brought back into 32 bits. */
  function rawKind(n) {
    const k = binaryKind(n);
    if (POS.has(k)) return k;
    const a = kindOf(n.left), b = kindOf(n.right);
    return SIGNED.has(a) && SIGNED.has(b) && !needsWrap(n.left) && !needsWrap(n.right) ? "i32" : UNSIGNED.has(a) && UNSIGNED.has(b) ? "u32" : "int";
  }
  /** Whether bits() leaves this expression outside 32 signed bits although its value is inside. */
  function needsWrap(n) {
    n = skipParens(n);
    if (ts.isPrefixUnaryExpression(n) && n.operator === K.TildeToken) return needsWrap(n.operand);
    if (isImul(n)) return true;
    if (!ts.isBinaryExpression(n)) return !SIGNED.has(kindOf(n)) && WHOLE.has(kindOf(n));
    const op = n.operatorToken.kind;
    if (op === K.LessThanLessThanToken) return true;
    if (op === K.BarToken || op === K.AmpersandToken || op === K.CaretToken) return !POS.has(binaryKind(n)) && (needsWrap(n.left) || needsWrap(n.right));
    return !SIGNED.has(kindOf(n));
  }
  const toSigned = (b) => (SIGNED.has(b.kind) ? b.code : `(((${b.code} + 0x80000000) & 0xffffffff) - 0x80000000)`);
  const isBitOp = (op) => op === K.BarToken || op === K.AmpersandToken || op === K.CaretToken || op === K.LessThanLessThanToken || op === K.GreaterThanGreaterThanToken || op === K.GreaterThanGreaterThanGreaterThanToken;

  /** A value as a typed array stores it. */
  function stored(type, node) {
    const v = literal(node);
    if (v !== undefined) {
      if (type === "Float32Array") return num(Math.fround(v));
      if (type === "Float64Array") return num(v);
      return num(new globalThis[type]([v])[0]);
    }
    const n = skipParens(node);
    if (ts.isConditionalExpression(n)) {
      const c = cond(n.condition);
      const a = capture(() => stored(type, n.whenTrue)), b = capture(() => stored(type, n.whenFalse));
      if (!a.lines.length && !b.lines.length) return `(${c} and ${a.value} or ${b.value})`;
      const t = fresh();
      put(`local ${t}`);
      put(`if ${c} then`); out.push(...a.lines); put(`${t} = ${a.value}`);
      put("else"); out.push(...b.lines); put(`${t} = ${b.value}`);
      put("end");
      return t;
    }
    return convert(type, node);
  }
  function convert(type, node) {
    const k = kindOf(node);
    switch (type) {
      case "Float64Array": return expr(node);
      case "Float32Array": return k === "f32" || k === "u8" ? expr(node) : `__f32(${expr(node)})`;
      case "Uint8ClampedArray": return k === "u8" ? expr(node) : `__clamp8(${expr(node)})`;
      case "Uint32Array": { const b = bits(node); return UNSIGNED.has(b.kind) ? b.code : `(${b.code} & 0xffffffff)`; }
      case "Uint8Array": { const b = bits(node); return b.kind === "u8" ? b.code : `(${b.code} & 0xff)`; }
      case "Uint16Array": { const b = bits(node); return b.kind === "u8" ? b.code : `(${b.code} & 0xffff)`; }
      case "Int32Array": return toSigned(bits(node));
      case "Int16Array": { const b = bits(node); return b.kind === "u8" ? b.code : `(((${b.code} + 0x8000) & 0xffff) - 0x8000)`; }
      case "Int8Array": return `(((${bits(node).code} + 0x80) & 0xff) - 0x80)`;
    }
  }

  const COMPARE = { [K.EqualsEqualsEqualsToken]: "==", [K.EqualsEqualsToken]: "==", [K.ExclamationEqualsEqualsToken]: "~=", [K.ExclamationEqualsToken]: "~=", [K.LessThanToken]: "<", [K.LessThanEqualsToken]: "<=", [K.GreaterThanToken]: ">", [K.GreaterThanEqualsToken]: ">=" };
  const ARITH = { [K.MinusToken]: "-", [K.AsteriskToken]: "*", [K.SlashToken]: "/", [K.AsteriskAsteriskToken]: "^" };
  const COMPOUND = {
    [K.PlusEqualsToken]: K.PlusToken, [K.MinusEqualsToken]: K.MinusToken, [K.AsteriskEqualsToken]: K.AsteriskToken, [K.SlashEqualsToken]: K.SlashToken,
    [K.PercentEqualsToken]: K.PercentToken, [K.AsteriskAsteriskEqualsToken]: K.AsteriskAsteriskToken, [K.BarEqualsToken]: K.BarToken, [K.AmpersandEqualsToken]: K.AmpersandToken,
    [K.CaretEqualsToken]: K.CaretToken, [K.LessThanLessThanEqualsToken]: K.LessThanLessThanToken, [K.GreaterThanGreaterThanEqualsToken]: K.GreaterThanGreaterThanToken,
    [K.GreaterThanGreaterThanGreaterThanEqualsToken]: K.GreaterThanGreaterThanGreaterThanToken,
  };

  /** An expression as a Lua condition. */
  function cond(node) {
    const n = skipParens(node);
    if (n.kind === K.TrueKeyword) return "true";
    if (n.kind === K.FalseKeyword) return "false";
    if (ts.isPrefixUnaryExpression(n) && n.operator === K.ExclamationToken) return `(not ${cond(n.operand)})`;
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (COMPARE[op]) return expr(n);
      if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
        const word = op === K.AmpersandAmpersandToken ? "and" : "or";
        const a = cond(n.left);
        const b = capture(() => cond(n.right));
        if (!b.lines.length) return `(${a} ${word} ${b.value})`;
        const t = temp(a);
        put(`if ${word === "and" ? t : `not ${t}`} then`);
        out.push(...b.lines);
        put(`${t} = ${b.value}`);
        put("end");
        return t;
      }
    }
    return truthy(expr(n), n);
  }
  /** Whether a value was read by index: it may be missing, though its type doesn't say so. */
  const missing = (node) => {
    const n = skipParens(node);
    if (ts.isElementAccessExpression(n)) return true;
    if (!ts.isIdentifier(n)) return false;
    const d = declOf(symbolOf(n));
    return !!d && ts.isVariableDeclaration(d) && !!d.initializer && missing(d.initializer);
  };
  function truthy(code, node) {
    const t = typeOf(node);
    if (!oddFalsy(t)) return code;
    const c = classOfType(t);
    const nilable = luaFalsy(t);
    const maybe = missing(node);
    if (c === "number" && !nilable && WHOLE.has(kindOf(node))) return maybe ? `((${code} or 0) ~= 0)` : `(${code} ~= 0)`;
    if (c === "number" && !nilable && !maybe && isSimple(code)) return `(${code} ~= 0 and ${code} == ${code})`;
    if (c === "string" && !nilable) return maybe ? `((${code} or "") ~= "")` : `(${code} ~= "")`;
    return `__truthy(${code})`;
  }

  /** `(c and a or b)` when `a` can't be false, else a variable set in an if. */
  function choose(c, a, b, aFalsy) {
    if (!a.lines.length && !b.lines.length && !aFalsy) return `(${c} and ${a.value} or ${b.value})`;
    const t = fresh();
    put(`local ${t}`);
    put(`if ${c} then`); out.push(...a.lines); put(`${t} = ${a.value}`);
    put("else"); out.push(...b.lines); put(`${t} = ${b.value}`);
    put("end");
    return t;
  }

  const toText = (node) => {
    if (ts.isStringLiteralLike(node)) return luaString(node.text);
    const code = expr(node);
    return classOf(node) === "string" && !luaFalsy(typeOf(node)) ? code : `__str(${code})`;
  };

  function binary(n) {
    const op = n.operatorToken.kind;
    if (op >= K.FirstAssignment && op <= K.LastAssignment) return assign(n, true);
    if (op === K.CommaToken) {
      statementOf(n.left);
      return expr(n.right);
    }
    if (op === K.AmpersandAmpersandToken || op === K.BarBarToken || op === K.QuestionQuestionToken) return logical(n, op);
    if (isBitOp(op)) {
      const b = bits(n);
      return op === K.GreaterThanGreaterThanGreaterThanToken ? (UNSIGNED.has(b.kind) ? b.code : `(${b.code} & 0xffffffff)`) : toSigned(b);
    }
    if (op === K.InKeyword) {
      const [k, o] = exprs([n.left, n.right]);
      return `(${prefix(o)}[${k}] ~= nil)`;
    }
    if (op === K.InstanceOfKeyword) fail(n, "instanceof");
    if (COMPARE[op]) {
      // typeof x === "number"
      const l = skipParens(n.left);
      if (ts.isTypeOfExpression(l) && ts.isStringLiteralLike(n.right)) {
        const x = expr(l.expression), want = n.right.text;
        const same = COMPARE[op] === "==";
        if (["number", "string", "function", "boolean"].includes(want)) return `(type(${x}) ${same ? "==" : "~="} "${want}")`;
        if (want === "object") return `(type(${x}) ${same ? "==" : "~="} "table")`;
        if (want === "undefined") return `(${x} ${same ? "==" : "~="} nil)`;
      }
      const [a, b] = exprs([n.left, n.right]);
      return `(${a} ${COMPARE[op]} ${b})`;
    }
    if (op === K.PlusToken) {
      const a = classOf(n.left), b = classOf(n.right);
      if (a === "string" || b === "string") {
        const [x, y] = exprs([n.left, n.right], [toText, toText]);
        return `(${x} .. ${y})`;
      }
      if (a !== "number" || b !== "number") fail(n, `+ on ${a} and ${b}`);
      const [x, y] = exprs([n.left, n.right]);
      return `(${x} + ${y})`;
    }
    if (op === K.PercentToken) {
      const wrapped = wrapPattern(n);
      if (wrapped) return wrapped;
      const [a, b] = exprs([n.left, n.right]);
      return modulo(a, b, n.left, n.right);
    }
    if (ARITH[op]) {
      if (op === K.AsteriskAsteriskToken && literal(n.right) === 2 && isSimple(expr(n.left))) return `(${expr(n.left)} * ${expr(n.left)})`;
      const [a, b] = exprs([n.left, n.right]);
      return `(${a} ${ARITH[op]} ${b})`;
    }
    return fail(n, `operator ${ts.tokenToString(op)}`);
  }
  function modulo(a, b, left, right) {
    const v = literal(right);
    // Both at least 0: Lua's % is the same.
    if (v !== undefined && v > 0 && UNSIGNED.has(kindOf(left))) return `(${a} % ${b})`;
    return v ? `__fmod(${a}, ${b})` : `__mod(${a}, ${b})`;
  }
  /** ((a % n) + n) % n on whole numbers is Lua's own %. */
  function wrapPattern(n) {
    const sum = skipParens(n.left);
    if (!ts.isBinaryExpression(sum) || sum.operatorToken.kind !== K.PlusToken) return null;
    const inner = skipParens(sum.left);
    if (!ts.isBinaryExpression(inner) || inner.operatorToken.kind !== K.PercentToken) return null;
    const m = n.right.getText();
    if (inner.right.getText() !== m || sum.right.getText() !== m || !stable(n.right) || !WHOLE.has(kindOf(inner.left)) || !WHOLE.has(kindOf(n.right))) return null;
    const [a, b] = exprs([inner.left, n.right]);
    return `(${a} % ${b})`;
  }
  function logical(n, op) {
    const lt = typeOf(n.left);
    if (op === K.QuestionQuestionToken) {
      const a = expr(n.left);
      const b = capture(() => expr(n.right));
      if (!b.lines.length && !mayBool(lt)) return `(${a} or ${b.value})`;
      const t = temp(a);
      put(`if ${t} == nil then`); out.push(...b.lines); put(`${t} = ${b.value}`); put("end");
      return t;
    }
    if (classOf(n) === "boolean" && !luaFalsyNil(typeOf(n))) return cond(n);
    const and = op === K.AmpersandAmpersandToken;
    const a = expr(n.left);
    const b = capture(() => expr(n.right));
    if (!oddFalsy(lt) && !b.lines.length) return `(${a} ${and ? "and" : "or"} ${b.value})`;
    const t = temp(a);
    const c = truthy(t, n.left);
    put(`if ${and ? c : `not ${c}`} then`); out.push(...b.lines); put(`${t} = ${b.value}`); put("end");
    return t;
  }
  const luaFalsyNil = (t) => (t.isUnion() ? t.types.some(luaFalsyNil) : !!(t.flags & (F.Null | F.Undefined | F.Void | F.Any | F.Unknown)));

  // ---- assignment
  /** A place to write: { read, write(valueCode), type (typed array), node }. */
  function place(node) {
    const n = skipParens(node);
    if (ts.isIdentifier(n)) {
      const name = nameOf(n);
      return { read: name, write: (v) => put(`${name} = ${v}`) };
    }
    if (ts.isPropertyAccessExpression(n)) {
      let o = expr(n.expression);
      if (!isSimple(o)) o = temp(o);
      const c = classOf(n.expression);
      if (n.name.text === "length" && c === "array") return { read: `${o}.length`, write: (v) => put(`__setlen(${o}, ${v})`) };
      const f = field(o, n.name.text);
      return { read: f, write: (v) => put(`${f} = ${v}`) };
    }
    if (ts.isElementAccessExpression(n)) {
      const c = classOf(n.expression);
      let [o, i] = exprs([n.expression, n.argumentExpression]);
      if (!isSimple(o)) o = temp(o);
      if (!isSimple(i)) i = temp(i);
      if (TYPED.has(c)) return { read: `${o}[${i}]`, type: c, write: (v) => put(`${o}[${i}] = ${v}`) };
      if (c === "array") return { read: `${o}[${i}]`, write: (v) => { put(`${o}[${i}] = ${v}`); put(`if ${i} >= ${o}.length then ${o}.length = ${i} + 1 end`); } };
      if (c === "mixed") return { read: `${o}[${i}]`, write: (v) => put(`__put(${o}, ${i}, ${v})`) };
      return { read: `${o}[${i}]`, write: (v) => put(`${o}[${i}] = ${v}`) };
    }
    return fail(n, "assignment to this");
  }
  function assign(n, wanted) {
    const op = n.operatorToken.kind;
    const left = skipParens(n.left);
    if (op === K.EqualsToken) {
      if (ts.isArrayLiteralExpression(left)) {
        const right = skipParens(n.right);
        const values = ts.isArrayLiteralExpression(right) ? right.elements.map((e) => temp(expr(e))) : null;
        const src = values ? null : temp(expr(n.right));
        left.elements.forEach((e, i) => { if (!ts.isOmittedExpression(e)) place(e).write(values ? values[i] : `${src}[${i}]`); });
        return src ?? "nil";
      }
      if (ts.isObjectLiteralExpression(left)) fail(n, "destructuring assignment to an object pattern");
      if (ts.isIdentifier(left)) {
        const v = expr(n.right);
        const p = place(left);
        p.write(v);
        return p.read;
      }
      // The place is worked out before the value.
      let p;
      const place1 = capture(() => { p = place(left); });
      const val = capture(() => (p.type ? stored(p.type, n.right) : expr(n.right)));
      if (val.lines.length && !stableParts(left)) {
        // Its parts may change while the value is worked out: keep them.
        p = pinned(left);
      } else out.push(...place1.lines);
      out.push(...val.lines);
      let v = val.value;
      if (wanted && !isSimple(v)) v = temp(v);
      p.write(v);
      return v;
    }
    if (op === K.QuestionQuestionEqualsToken || op === K.BarBarEqualsToken || op === K.AmpersandAmpersandEqualsToken) {
      const p = place(left);
      const c = op === K.QuestionQuestionEqualsToken ? `${p.read} == nil` : op === K.BarBarEqualsToken ? `not ${truthy(p.read, left)}` : truthy(p.read, left);
      put(`if ${c} then`);
      p.write(p.type ? stored(p.type, n.right) : expr(n.right));
      put("end");
      return wanted ? (isSimple(p.read) ? p.read : temp(p.read)) : p.read;
    }
    const p = ts.isIdentifier(left) ? place(left) : pinned(left);
    let v = combine(COMPOUND[op], left, p.read, n.right, n);
    if (p.type) v = narrowed(p.type, v, n);
    if (wanted && !isSimple(v)) v = temp(v);
    p.write(v);
    return ts.isIdentifier(left) ? p.read : v;
  }
  const stableParts = (n) => (ts.isPropertyAccessExpression(n) ? stable(n.expression) || stableParts(skipParens(n.expression)) : ts.isElementAccessExpression(n) ? (stable(n.expression) || stableParts(skipParens(n.expression))) && stable(n.argumentExpression) : n.kind === K.ThisKeyword || stable(n));
  /** A place whose object and index are kept in variables of their own if they could change. */
  function pinned(node) {
    const n = skipParens(node);
    if (ts.isPropertyAccessExpression(n)) return place(n);
    const c = classOf(n.expression);
    let [o, i] = exprs([n.expression, n.argumentExpression]);
    if (!isSimple(o) || !stable(n.expression)) o = temp(o);
    if (!isSimple(i) || !stable(n.argumentExpression)) i = temp(i);
    return {
      read: `${o}[${i}]`, type: TYPED.has(c) ? c : undefined,
      write: (v) => { put(`${o}[${i}] = ${v}`); if (c === "array") put(`if ${i} >= ${o}.length then ${o}.length = ${i} + 1 end`); },
    };
  }
  /** left op right, `left` already read as `a`. */
  function combine(op, left, a, right, n) {
    if (op === K.PlusToken) {
      if (classOf(left) === "string") return `(${a} .. ${toText(right)})`;
      const v = capture(() => expr(right));
      if (v.lines.length) a = temp(a);
      out.push(...v.lines);
      return `(${a} + ${v.value})`;
    }
    if (op === K.PercentToken) return modulo(a, expr(right), left, right);
    if (ARITH[op]) {
      const v = capture(() => expr(right));
      if (v.lines.length) a = temp(a);
      out.push(...v.lines);
      return `(${a} ${ARITH[op]} ${v.value})`;
    }
    const lk = kindOf(left);
    const la = WHOLE.has(lk) ? { code: a, kind: lk } : { code: `__i(${a})`, kind: "i32" };
    const sign = { [K.BarToken]: "|", [K.AmpersandToken]: "&", [K.CaretToken]: "~" }[op];
    if (sign) return toSigned({ code: `(${la.code} ${sign} ${bits(right).code})`, kind: POS.has(binaryKind(n)) ? "pos" : "int" });
    const by = literal(right);
    const s = by !== undefined ? String(by & 31) : `(${bits(right).code} & 31)`;
    if (op === K.LessThanLessThanToken) return toSigned({ code: `(${la.code} << ${s})`, kind: "int" });
    if (op === K.GreaterThanGreaterThanToken) return POS.has(lk) ? `(${a} >> ${s})` : `(${toSigned(la)} // (1 << ${s}))`;
    return `(${UNSIGNED.has(la.kind) ? la.code : `(${la.code} & 0xffffffff)`} >> ${s})`;
  }
  /** A compound result as a typed array stores it. */
  function narrowed(type, v, n) {
    const whole = WHOLE.has(binaryKind(n));
    const w = whole ? v : `__i(${v})`;
    switch (type) {
      case "Float64Array": return v;
      case "Float32Array": return `__f32(${v})`;
      case "Uint8ClampedArray": return `__clamp8(${v})`;
      case "Uint8Array": return `(${w} & 0xff)`;
      case "Uint16Array": return `(${w} & 0xffff)`;
      case "Uint32Array": return `(${w} & 0xffffffff)`;
      case "Int32Array": return toSigned({ code: w, kind: whole ? "int" : "i32" });
      case "Int16Array": return `(((${w} + 0x8000) & 0xffff) - 0x8000)`;
      case "Int8Array": return `(((${w} + 0x80) & 0xff) - 0x80)`;
    }
  }
  function step(n, wanted) {
    const operand = skipParens(n.operand);
    const p = ts.isIdentifier(operand) ? place(operand) : pinned(operand);
    const sign = n.operator === K.PlusPlusToken ? "+" : "-";
    const post = ts.isPostfixUnaryExpression(n);
    if (!wanted) {
      p.write(p.type ? narrowed(p.type, `${p.read} ${sign} 1`, { left: operand, right: operand, operatorToken: { kind: K.PlusToken } }) : `${p.read} ${sign} 1`);
      return "nil";
    }
    const was = temp(post ? p.read : `${p.read} ${sign} 1`);
    const next = post ? `${was} ${sign} 1` : was;
    p.write(p.type ? narrowed(p.type, `(${next})`, { left: operand, right: operand, operatorToken: { kind: K.PlusToken } }) : next);
    return was;
  }

  // ---- calls
  const GLOBAL_CALLS = {
    "Array.isArray": "__isArray", "Array.from": "__from", "Array.of": "__of", "Object.keys": "__keys", "Object.values": "__values", "Object.entries": "__entries", "Object.fromEntries": "__fromEntries",
    "Object.assign": "__assign", "Object.is": "__is", "Number.isFinite": "__isFinite", "Number.isInteger": "__isInteger", "Number.isNaN": "__isNaN", "JSON.stringify": "__stringify", "JSON.parse": "__parse",
    "Date.now": "__now", "performance.now": "__now", "String.fromCharCode": "__char",
  };
  const GLOBAL_FNS = { Number: "__num", String: "__str", isNaN: "__isNaN", isFinite: "__isFinite", parseInt: "__parseInt", Boolean: "__truthy", Array: "__newArray" };
  const ARRAY_METHODS = new Set(["push", "pop", "shift", "unshift", "slice", "splice", "concat", "join", "reverse", "sort", "map", "filter", "forEach", "some", "every", "find", "findIndex", "findLast", "indexOf", "includes",
    "reduce", "fill", "flatMap", "flat", "at", "keys", "entries", "values", "set", "subarray", "copyWithin", "lastIndexOf"]);
  const STRING_METHODS = new Set(["slice", "split", "trim", "startsWith", "endsWith", "indexOf", "includes", "padStart", "charCodeAt", "toLowerCase", "replace", "at"]);
  const MAP_METHODS = new Set(["set", "has", "delete", "clear", "keys", "values", "entries", "forEach"]);
  const SET_METHODS = new Set(["add", "has", "delete", "clear", "keys", "values", "forEach"]);

  const callArgs = (nodes) => {
    if (!nodes.some(ts.isSpreadElement)) return exprs([...nodes]).join(", ");
    if (nodes.length === 1) return `__unpack(${expr(nodes[0].expression)})`;
    return `__unpack(${arrayOf(nodes)})`;
  };
  function call(n) {
    const callee = skipParens(n.expression);
    const args = n.arguments;
    if (ts.isPropertyAccessExpression(callee)) {
      const on = callee.expression.getText(), m = callee.name.text;
      const known = ts.isIdentifier(callee.expression) && (!symbolOf(callee.expression) || isLib(declOf(symbolOf(callee.expression))?.getSourceFile() ?? { isDeclarationFile: true }));
      if (known) {
        if (on === "Math") return mathCall(n, m, args);
        if (TYPED.has(on) && (m === "of" || m === "from")) return `__newTyped("${on}", ${m === "of" ? arrayOf(args) : `__from(${callArgs(args)})`})`;
        const g = GLOBAL_CALLS[`${on}.${m}`];
        if (g) return g === "__of" ? arrayOf(args) : `${g}(${callArgs(args)})`;
        if (on === "console") return "nil";
      }
      return method(n, callee, m, args);
    }
    if (ts.isIdentifier(callee)) {
      const s = symbolOf(callee);
      const d = declOf(s);
      if (d && isLib(d.getSourceFile()) && GLOBAL_FNS[callee.text]) return `${GLOBAL_FNS[callee.text]}(${callArgs(args)})`;
      const small = s && !args.some(ts.isSpreadElement) && canExpand(s);
      if (small) {
        const got = expand(small, args);
        if (got !== null) return got;
      }
    }
    const [f] = [expr(callee)];
    const a = capture(() => callArgs(args));
    const fn = a.lines.length && !stable(callee) ? temp(f) : f;
    out.push(...a.lines);
    return `${prefix(fn)}(${a.value})`;
  }
  /**
   * A small function's body in place of the call. An argument read more than
   * once is worked out first and kept in a variable, which also says what kind
   * of number it is here (the function's own parameter is of every caller's).
   */
  function expand({ fn, body, params, uses }, args) {
    const given = params.map((_, i) => args[i] ?? fn.parameters[i].initializer);
    if (given.some((a) => !a) || args.length > params.length) return null;
    const plain = given.map((a) => {
      const n = skipParens(a);
      return ts.isIdentifier(n) && subst.has(symbolOf(n)) ? subst.get(symbolOf(n)) : a;
    });
    const twice = plain.map((v, i) => uses.get(params[i]) > 1 && !v.code && !(literal(v) !== undefined || ts.isIdentifier(skipParens(v))));
    // An argument that itself needs the outer names can't be read under the new ones: it's worked out before them.
    const outer = plain.map((v) => !v.code && subst.size > 0 && mentions(v, subst));
    const keep = twice.map((t, i) => t || outer[i]);
    // Those before one that's kept in a variable are read before it.
    const last = keep.lastIndexOf(true);
    const next = new Map(subst);
    const got = capture(() => {
      plain.forEach((v, i) => {
        const early = keep[i] || (i < last && !v.code && !stable(v));
        next.set(params[i], early ? { code: temp(expr(v)), kind: kindOf(v) } : v);
      });
      const saved = subst;
      subst = next;
      try { return expr(body); } finally { subst = saved; }
    });
    out.push(...got.lines);
    return got.value;
  }
  const mentions = (node, map) => {
    let yes = false;
    walk(node, (n) => { if (ts.isIdentifier(n) && isValueUse(n) && map.has(symbolOf(n))) yes = true; });
    return yes;
  };
  function mathCall(n, m, args) {
    if (m === "max" || m === "min") {
      if (args.some(ts.isSpreadElement)) return `__${m}Of(${arrayOf(args)})`;
      if (args.length === 1) return expr(args[0]);
      const v = exprs([...args]);
      if (v.length === 2 && v.every(isSimple)) return `(${v[0]} ${m === "max" ? ">" : "<"} ${v[1]} and ${v[0]} or ${v[1]})`;
      // Two at a time, left to right: a call with a fixed number of values is several times faster.
      return v.reduce((a, b) => `__${m}2(${a}, ${b})`);
    }
    if (m === "imul") return toSigned(imul(n));
    if (m === "abs") {
      const v = expr(args[0]);
      return isSimple(v) ? `(${v} < 0 and -${v} or ${v})` : `__abs(${v})`;
    }
    if (m === "pow") {
      const [a, b] = exprs([...args]);
      return `(${a} ^ ${b})`;
    }
    if ((m === "floor" || m === "round" || m === "ceil" || m === "trunc") && WHOLE.has(kindOf(args[0]))) return expr(args[0]);
    if (!HELPERS_1[m]) fail(n, `Math.${m}`);
    return `${HELPERS_1[m]}(${exprs([...args]).join(", ")})`;
  }
  const isClassMethod = (callee) => {
    const d = declOf(checker.getSymbolAtLocation(callee.name));
    return !!d && ts.isClassDeclaration(d.parent);
  };
  const nullKeys = (map) => {
    const k = checker.getTypeArguments(checker.getNonNullableType(checker.getTypeAtLocation(map)))[0];
    return !!k && (k.isUnion() ? k.types : [k]).some((t) => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null));
  };
  function method(n, callee, m, args) {
    const c = classOf(callee.expression);
    const obj = callee.expression;
    const helper = (name, ...extra) => {
      if (args.some(ts.isSpreadElement)) {
        const o = expr(obj);
        const a = capture(() => callArgs(args));
        const on = a.lines.length ? temp(o) : o;
        out.push(...a.lines);
        return `${name}(${[on, a.value, ...extra].join(", ")})`;
      }
      return `${name}(${[...exprs([obj, ...args]), ...extra].join(", ")})`;
    };
    if (c === "array" || TYPED.has(c)) {
      if (!ARRAY_METHODS.has(m)) fail(n, `.${m}() on an array`);
      if (m === "push" && args.some(ts.isSpreadElement)) {
        const o = expr(obj);
        const a = capture(() => (args.length === 1 ? expr(args[0].expression) : arrayOf(args)));
        const on = a.lines.length ? temp(o) : o;
        out.push(...a.lines);
        return `__pushAll(${on}, ${a.value})`;
      }
      if (m === "push" && args.length === 1) return helper("__push");
      if (m === "push") return `__pushAll(${exprs([obj])[0]}, ${arrayOf(args)})`;
      if (m === "fill" && TYPED.has(c)) {
        const v = exprs([obj, ...args], [expr, (x) => stored(c, x), expr, expr]);
        return `__fill(${v.join(", ")})`;
      }
      return helper(`__${m}`);
    }
    if (c === "string") {
      if (!STRING_METHODS.has(m)) fail(n, `.${m}() on a string`);
      return helper(`__s_${m}`);
    }
    if (c === "number") {
      if (m === "toString" || m === "toFixed") return helper(m === "toFixed" ? "__toFixed" : "__toString");
      fail(n, `.${m}() on a number`);
    }
    if (c === "Map" || c === "WeakMap" || c === "WeakSet") {
      // Lua has no nil keys: a Map that may be asked for one keeps it as NIL.
      if (c === "Map" && args.length && nullKeys(obj)) {
        const [o, k, ...rest] = exprs([obj, ...args]);
        const key = `__key(${k})`;
        if (m === "get") return `${prefix(o)}.vals[${key}]`;
        if (m === "has") return `(${prefix(o)}.at[${key}] ~= nil)`;
        if (m === "set" || m === "delete") return `__m_${m}(${[o, key, ...rest].join(", ")})`;
        fail(n, `Map.${m}() on a Map with undefined for a key`);
      }
      if (m === "get") {
        const [o, k] = exprs([obj, args[0]]);
        return c === "Map" ? `${prefix(o)}.vals[${k}]` : `${prefix(o)}[${k}]`;
      }
      if (c === "Map") {
        if (!MAP_METHODS.has(m)) fail(n, `Map.${m}()`);
        if (m === "has") { const [o, k] = exprs([obj, args[0]]); return `(${prefix(o)}.at[${k}] ~= nil)`; }
        return helper(`__m_${m}`);
      }
      if (m === "has") { const [o, k] = exprs([obj, args[0]]); return `(${prefix(o)}[${k}] ~= nil)`; }
      if (m === "set") return helper("__wset");
      if (m === "add") return helper("__wset", "true");
      if (m === "delete") return helper("__wdelete");
      fail(n, `${c}.${m}()`);
    }
    if (c === "Set") {
      if (!SET_METHODS.has(m)) fail(n, `Set.${m}()`);
      if (m === "has") { const [o, k] = exprs([obj, args[0]]); return `(${prefix(o)}.at[${k}] ~= nil)`; }
      return helper(`__set_${m}`);
    }
    if (c === "RegExp") {
      const re = regex(obj);
      const [v] = exprs([args[0]]);
      if (m === "test") return `(${re}(${v}) ~= nil)`;
      if (m === "exec") return `${re}(${v})`;
      fail(n, `RegExp.${m}()`);
    }
    if (c === "WeakRef" && m === "deref") return `${expr(obj)}`;
    if (c === "mixed" && ARRAY_METHODS.has(m)) return helper(`__${m}`);
    if (c === "object" || c === "any" || c === "function") {
      const o = expr(obj);
      const a = capture(() => callArgs(args));
      const on = a.lines.length && !stable(obj) ? temp(o) : o;
      out.push(...a.lines);
      return isClassMethod(callee) ? `${prefix(on)}:${m}(${a.value})` : `${field(prefix(on), m)}(${a.value})`;
    }
    return fail(n, `.${m}() on ${c}`);
  }
  function regex(node) {
    const n = skipParens(node);
    if (!ts.isRegularExpressionLiteral(n)) fail(n, "a regular expression that isn't written in place");
    return REGEX[n.text] ?? fail(n, "this regular expression (add it to REGEX and runtime.lua)");
  }

  // ---- literals
  function arrayOf(nodes) {
    nodes = [...nodes];
    if (!nodes.length) return "__arr({}, 0)";
    const one = (x) => (ts.isOmittedExpression(x) ? "nil" : expr(ts.isSpreadElement(x) ? x.expression : x));
    const got = nodes.map((x) => capture(() => one(x)));
    const spread = nodes.some(ts.isSpreadElement);
    if (!got.some((g) => g.lines.length)) {
      const v = got.map((g) => g.value);
      if (!spread) {
        // A call in last place could give Lua several values, or none.
        const last = v.length - 1;
        if (v[last].endsWith(")") && !v[last].startsWith("(")) v[last] = `(${v[last]})`;
        return `__arr({[0]=${v.join(", ")}}, ${v.length})`;
      }
      const parts = [];
      let run = [];
      const flush = () => { if (run.length) parts.push(`__arr({[0]=${run.slice(0, -1).map((x) => `${x}, `).join("")}(${run.at(-1)})}, ${run.length})`); run = []; };
      nodes.forEach((x, i) => {
        if (!ts.isSpreadElement(x)) return void run.push(v[i]);
        flush();
        parts.push(v[i].endsWith(")") ? `(${v[i]})` : v[i]);
      });
      flush();
      return `__spread(${parts.join(", ")})`;
    }
    // One at a time, each with what it needs in a scope of its own.
    const t = temp(spread ? "__arr({}, 0)" : "{}");
    nodes.forEach((x, i) => {
      const { lines, value } = got[i];
      if (lines.length) put("do");
      out.push(...lines);
      put(ts.isSpreadElement(x) ? `__pushAll(${t}, __iter(${value}))` : spread ? `__push(${t}, ${value})` : `${t}[${i}] = ${value}`);
      if (lines.length) put("end");
    });
    return spread ? t : `__arr(${t}, ${nodes.length})`;
  }
  function objectOf(n) {
    if (n.properties.some(ts.isGetAccessorDeclaration)) {
      const getters = n.properties.filter(ts.isGetAccessorDeclaration);
      const plain = objectWith(n.properties.filter((p) => !ts.isGetAccessorDeclaration(p)));
      return `__getters(${plain}, {${getters.map((g) => `${g.name.text} = ${func(g)}`).join(", ")}})`;
    }
    return objectWith(n.properties);
  }
  function objectWith(props) {
    const keyOf = (name) => {
      if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return isName(name.text) ? name.text : `[${luaString(name.text)}]`;
      if (ts.isNumericLiteral(name)) return `[${name.text}]`;
      if (ts.isComputedPropertyName(name)) return `[${expr(name.expression)}]`;
      return fail(name, "this property name");
    };
    const valueOf = (p) => {
      if (ts.isShorthandPropertyAssignment(p)) return nameOf(p.name);
      if (ts.isMethodDeclaration(p)) return func(p);
      return expr(p.initializer);
    };
    if (!props.some(ts.isSpreadAssignment)) {
      const got = props.map((p) => capture(() => [keyOf(p.name), valueOf(p)]));
      if (!got.some((g) => g.lines.length)) return `{${got.map(({ value: [k, v] }) => `${k} = ${v}`).join(", ")}}`;
    }
    const t = temp("{}");
    for (const p of props) {
      const { lines } = capture(() => {
        if (ts.isSpreadAssignment(p)) return put(`__assign(${t}, ${expr(p.expression)})`);
        const k = keyOf(p.name);
        const v = valueOf(p);
        put(`${t}${k.startsWith("[") ? k : `.${k}`} = ${v}`);
      });
      if (lines.length > 1) put("do");
      out.push(...lines);
      if (lines.length > 1) put("end");
    }
    return t;
  }

  // ---- optional chains: a?.b.c(d) is nil from the first missing link on
  const substNode = new Map();
  /** The access or call with its optional part already checked. */
  function plainAccess(n) {
    if (ts.isCallExpression(n)) return n.questionDotToken ? `${substNode.get(n.expression)}(${callArgs(n.arguments)})` : call(n);
    return access(n);
  }
  const firstOptional = (n) => {
    // The nearest ?. below `n` in its own chain.
    for (let at = n; at && (ts.isPropertyAccessExpression(at) || ts.isElementAccessExpression(at) || ts.isCallExpression(at) || ts.isNonNullExpression(at)); at = at.expression) {
      if (at.questionDotToken && !substNode.has(at.expression)) return at;
      if (substNode.has(at)) return null;
    }
    return null;
  };

  function access(n) {
    if (ts.isPropertyAccessExpression(n)) {
      const on = n.expression;
      const m = n.name.text;
      if (ts.isIdentifier(on) && on.text === "Math" && (!symbolOf(on) || isLib(declOf(symbolOf(on)).getSourceFile()))) {
        const v = Math[m];
        if (typeof v === "number") return m === "PI" ? "__pi" : num(v);
        return m === "min" || m === "max" || m === "abs" ? `__${m}` : HELPERS_1[m] ?? fail(n, `Math.${m} as a value`);
      }
      if (ts.isIdentifier(on) && on.text === "Number" && Number[m] !== undefined && typeof Number[m] === "number") return num(Number[m]);
      const c = classOf(on);
      if (m === "buffer" && TYPED.has(c)) return `__buffer(${expr(on)})`;
      if (m === "byteLength" && TYPED.has(c)) return `__byteLength(${expr(on)})`;
      if (c === "string" && m === "length") return `#${prefix(expr(on))}`;
      return field(prefix(expr(on)), m);
    }
    const c = classOf(n.expression);
    const [o, i] = exprs([n.expression, n.argumentExpression]);
    if (c === "string") return `__s_charAt(${o}, ${i})`;
    return `${prefix(o)}[${i}]`;
  }

  function expr(n) {
    if (substNode.has(n)) return substNode.get(n);
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n) || ts.isTypeAssertionExpression(n)) return expr(n.expression);
    if (ts.isNumericLiteral(n)) return num(literal(n));
    if (ts.isStringLiteralLike(n)) return luaString(n.text);
    if (ts.isTemplateExpression(n)) {
      const parts = exprs(n.templateSpans.map((s) => s.expression), n.templateSpans.map(() => toText));
      const texts = [n.head.text, ...n.templateSpans.map((s) => s.literal.text)];
      const all = [];
      texts.forEach((t, i) => {
        if (t) all.push(luaString(t));
        if (i < parts.length) all.push(parts[i]);
      });
      return `(${all.join(" .. ")})`;
    }
    switch (n.kind) {
      case K.TrueKeyword: return "true";
      case K.FalseKeyword: return "false";
      case K.NullKeyword: return "nil";
      case K.ThisKeyword: return "self";
    }
    if (ts.isIdentifier(n)) {
      const s = symbolOf(n), d = s && declOf(s);
      if (d && isLib(d.getSourceFile()) && GLOBAL_FNS[n.text]) return GLOBAL_FNS[n.text];
      return nameOf(n);
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isCallExpression(n)) {
      if (firstOptional(n)) {
        const o = firstOptional(n);
        // Innermost first: a?.b?.c checks a, then a.b.
        let lowest = o;
        for (let next = firstOptional(lowest.expression); next; next = firstOptional(lowest.expression)) lowest = next;
        if (lowest !== o) return nested(n, lowest);
        return chainFrom(n, o);
      }
      return ts.isCallExpression(n) ? call(n) : access(n);
    }
    if (ts.isBinaryExpression(n)) return binary(n);
    if (ts.isPrefixUnaryExpression(n)) {
      if (n.operator === K.ExclamationToken) return cond(n);
      if (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken) return step(n, true);
      if (n.operator === K.TildeToken) return toSigned(bits(n));
      if (n.operator === K.MinusToken) return literal(n) !== undefined ? num(literal(n)) : `(-${expr(n.operand)})`;
      return classOf(n.operand) === "number" ? expr(n.operand) : `__num(${expr(n.operand)})`;
    }
    if (ts.isPostfixUnaryExpression(n)) return step(n, true);
    if (ts.isConditionalExpression(n)) {
      const c = cond(n.condition);
      return choose(c, capture(() => expr(n.whenTrue)), capture(() => expr(n.whenFalse)), luaFalsy(typeOf(n.whenTrue)) || missing(n.whenTrue));
    }
    if (ts.isArrayLiteralExpression(n)) return arrayOf(n.elements);
    if (ts.isObjectLiteralExpression(n)) return objectOf(n);
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return func(n);
    if (ts.isNewExpression(n)) return created(n);
    if (ts.isTypeOfExpression(n)) return `__typeof(${expr(n.expression)})`;
    if (ts.isVoidExpression(n)) {
      statementOf(n.expression);
      return "nil";
    }
    if (ts.isDeleteExpression(n)) {
      const p = place(n.expression);
      p.write("nil");
      return "true";
    }
    if (ts.isRegularExpressionLiteral(n)) return regex(n);
    return fail(n, K[n.kind]);
  }
  function chainFrom(n, link) {
    const t = fresh();
    const o = expr(link.expression);
    put(`local ${t} = ${o}`);
    put(`if ${t} ~= nil then`);
    substNode.set(link.expression, t);
    let value = plainAccess(n);
    // `m?.get(k)`: the call hangs on the link below it.
    put(`${t} = ${value}`);
    substNode.delete(link.expression);
    put("end");
    return t;
  }
  function nested(n, lowest) {
    const t = fresh();
    put(`local ${t} = ${expr(lowest.expression)}`);
    put(`if ${t} ~= nil then`);
    substNode.set(lowest.expression, t);
    put(`${t} = ${expr(n)}`);
    substNode.delete(lowest.expression);
    put("end");
    return t;
  }
  function created(n) {
    const name = n.expression.getText();
    const args = n.arguments ?? [];
    const sym = symbolOf(n.expression);
    if (sym && topOf(sym)) return `${nameOf(n.expression)}.new(${callArgs(args)})`;
    if (TYPED.has(name)) return `__newTyped("${name}", ${args.length ? callArgs(args) : "0"})`;
    if (name === "Map") return `__newMap(${callArgs(args)})`;
    if (name === "Set") return `__newSet(${callArgs(args)})`;
    if (name === "WeakMap" || name === "WeakSet") return "__newWeak()";
    if (name === "WeakRef") return expr(args[0]);
    if (name === "Array") return `__newArray(${callArgs(args)})`;
    if (name === "Error") return `__error(${callArgs(args)})`;
    return `__G.${name}(${callArgs(args)})`;
  }

  // ---- functions
  function func(n, name) {
    const saved = [ctx, out, substNode.size];
    ctx = { fn: n };
    out = [];
    const params = [];
    const isMethod = ts.isMethodDeclaration(n) && ts.isClassDeclaration(n.parent) || ts.isConstructorDeclaration(n);
    let rest = null;
    for (const p of n.parameters) {
      if (p.dotDotDotToken) {
        rest = mangle(p.name.text);
        params.push("...");
        put(`local ${rest} = __pack(...)`);
        continue;
      }
      if (ts.isIdentifier(p.name)) params.push(mangle(p.name.text));
      else params.push(fresh("p"));
    }
    n.parameters.forEach((p, i) => {
      if (p.dotDotDotToken) return;
      if (p.initializer) {
        put(`if ${params[i]} == nil then`);
        put(`${params[i]} = ${expr(p.initializer)}`);
        put("end");
      }
      if (!ts.isIdentifier(p.name)) bind(p.name, params[i], true);
    });
    if (n.body && ts.isBlock(n.body)) block(n.body.statements);
    else if (n.body) {
      const v = expr(n.body);
      put(`return ${v}`);
    }
    const body = out;
    [ctx, out] = saved;
    if (isMethod) params.unshift("self");
    return `${name ? `function ${name}` : "function"}(${params.join(", ")})\n${body.join("\n")}\nend`;
  }

  // ---- destructuring
  function bind(pattern, src, declare, hoisted = () => false) {
    const target = (el, value) => {
      if (ts.isIdentifier(el.name)) {
        const name = mangle(el.name.text);
        put(`${declare && !hoisted(symbolOf(el.name)) ? "local " : ""}${name} = ${value}`);
        if (el.initializer) {
          put(`if ${name} == nil then`);
          put(`${name} = ${expr(el.initializer)}`);
          put("end");
        }
      } else {
        const t = temp(value);
        if (el.initializer) {
          put(`if ${t} == nil then`);
          put(`${t} = ${expr(el.initializer)}`);
          put("end");
        }
        bind(el.name, t, declare, hoisted);
      }
    };
    if (ts.isArrayBindingPattern(pattern)) {
      pattern.elements.forEach((el, i) => {
        if (ts.isOmittedExpression(el)) return;
        if (el.dotDotDotToken) target(el, `__slice(${src}, ${i})`);
        else target(el, `${src}[${i}]`);
      });
      return;
    }
    const names = [];
    for (const el of pattern.elements) {
      if (el.dotDotDotToken) {
        target(el, `__omit(${src}${names.map((x) => `, ${x}`).join("")})`);
        continue;
      }
      const key = el.propertyName ?? el.name;
      if (ts.isComputedPropertyName(key)) {
        const k = temp(expr(key.expression));
        names.push(k);
        target(el, `${src}[${k}]`);
        continue;
      }
      names.push(luaString(key.text));
      target(el, field(src, key.text));
    }
  }

  // ---- statements
  const LOOP_KINDS = new Set([K.ForStatement, K.WhileStatement, K.DoStatement, K.ForOfStatement, K.ForInStatement]);
  const contains = (node, test) => {
    let yes = false;
    const go = (n) => {
      if (yes) return;
      if (test(n)) return void (yes = true);
      ts.forEachChild(n, go);
    };
    ts.forEachChild(node, go);
    return yes;
  };
  /** Whether `node` has a break or continue (of `kind`) that belongs to it. */
  const jumps = (node, kind, inSwitch = false) => {
    let yes = false;
    const go = (n) => {
      if (yes || ts.isFunctionLike(n)) return;
      if (n.kind === kind) {
        if (n.label) fail(n, "a labelled jump");
        yes = true;
        return;
      }
      if (LOOP_KINDS.has(n.kind)) return;
      if (kind === K.BreakStatement && ts.isSwitchStatement(n) && !inSwitch) return;
      if (kind === K.BreakStatement && ts.isSwitchStatement(n)) return;
      ts.forEachChild(n, go);
    };
    go(node);
    return yes;
  };

  function statementOf(node) {
    // An expression for what it does only.
    const n = skipParens(node);
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (op >= K.FirstAssignment && op <= K.LastAssignment) return void assign(n, false);
      if (op === K.CommaToken) {
        statementOf(n.left);
        return statementOf(n.right);
      }
      if (op === K.AmpersandAmpersandToken || op === K.BarBarToken) {
        const c = cond(n.left);
        put(`if ${op === K.AmpersandAmpersandToken ? c : `not ${c}`} then`);
        statementOf(n.right);
        put("end");
        return;
      }
    }
    if ((ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) && (n.operator === K.PlusPlusToken || n.operator === K.MinusMinusToken)) return void step(n, false);
    if (ts.isConditionalExpression(n)) {
      put(`if ${cond(n.condition)} then`);
      statementOf(n.whenTrue);
      put("else");
      statementOf(n.whenFalse);
      put("end");
      return;
    }
    if (ts.isVoidExpression(n)) return statementOf(n.expression);
    if (ts.isDeleteExpression(n)) return void place(n.expression).write("nil");
    // list.push(x)
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "push" && !n.expression.questionDotToken && n.arguments.length === 1 && !ts.isSpreadElement(n.arguments[0]) && classOf(n.expression.expression) === "array") {
      let [o, v] = exprs([n.expression.expression, n.arguments[0]]);
      if (!isSimple(o)) o = temp(o);
      const at = temp(`${o}.length`);
      put(`${o}[${at}] = ${v}`);
      put(`${o}.length = ${at} + 1`);
      return;
    }
    const code = expr(n);
    if (/^[A-Za-z_]\w*$/.test(code) || code === "true") return;
    put(ts.isCallExpression(n) && code.endsWith(")") && !code.startsWith("(") ? code : `local _ = ${code}`);
  }

  /** Statement output in a scope of its own when it needed variables. */
  function scoped(fn) {
    const { lines } = capture(fn);
    if (lines.some((l) => l.startsWith("local "))) {
      put("do");
      out.push(...lines);
      put("end");
    } else out.push(...lines);
  }

  function declare(d, hoisted) {
    if (!ts.isIdentifier(d.name)) {
      if (!d.initializer) fail(d, "a pattern without a value");
      const init = skipParens(d.initializer);
      if (ts.isArrayBindingPattern(d.name) && ts.isArrayLiteralExpression(init) && !init.elements.some(ts.isSpreadElement) && d.name.elements.every((e) => !ts.isOmittedExpression(e) && ts.isIdentifier(e.name) && !e.initializer && !e.dotDotDotToken) && init.elements.length >= d.name.elements.length) {
        const v = exprs([...init.elements]);
        const names = d.name.elements.map((e) => mangle(e.name.text));
        put(`${d.name.elements.some((e) => hoisted(symbolOf(e.name))) ? "" : "local "}${names.join(", ")} = ${v.slice(0, names.length).join(", ")}`);
        return;
      }
      const v = expr(d.initializer);
      const src = isSimple(v) ? v : temp(v);
      bind(d.name, src, true, hoisted);
      return;
    }
    const s = symbolOf(d.name);
    const name = topOf(s) && shared(s) ? nameOf(d.name) : mangle(d.name.text);
    const known = hoisted(s);
    if (!d.initializer) {
      // A variable declared again in a loop starts over.
      put(known ? `${name} = nil` : `local ${name}`);
      return;
    }
    const init = skipParens(d.initializer);
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
      put(known ? `${name} = ${func(init)}` : `local ${func(init, name)}`);
      return;
    }
    // Something inside its own value (a closure) reads it.
    const own = !known && (refs.get(s) ?? []).some((r) => r !== d.name && r.pos >= d.initializer.pos && r.end <= d.initializer.end);
    if (own) put(`local ${name}`);
    const v = expr(d.initializer);
    put(`${known || own ? "" : "local "}${name} = ${v}`);
  }

  /** The names a block's functions need before the block gets to them. */
  function hoist(statements) {
    const early = new Set(), functions = [];
    const own = new Map();
    for (const s of statements) {
      if (ts.isFunctionDeclaration(s) && s.body) own.set(symbolOf(s.name), s);
      else if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
        const names = (p) => (ts.isIdentifier(p) ? [p] : p.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : names(e.name))));
        for (const id of names(d.name)) own.set(symbolOf(id), d);
      }
    }
    if (!own.size) return { early, functions };
    const used = (s, d) => (refs.get(s) ?? []).some((r) => r.pos < d.pos);
    for (const [s, d] of own) if (used(s, d)) early.add(s);
    // A function moved to the top takes the variables it reads with it.
    let grew = true;
    while (grew) {
      grew = false;
      for (const [s, d] of own) {
        if (!early.has(s) || !ts.isFunctionDeclaration(d)) continue;
        for (const [o, od] of own) {
          if (early.has(o)) continue;
          if ((refs.get(o) ?? []).some((r) => r.pos >= d.pos && r.end <= d.end) && od !== d) {
            early.add(o);
            grew = true;
          }
        }
      }
    }
    for (const [s, d] of own) if (early.has(s) && ts.isFunctionDeclaration(d)) functions.push(d);
    return { early, functions };
  }

  function block(statements, top = false) {
    const { early, functions } = top ? { early: top.names, functions: statements.filter(ts.isFunctionDeclaration).filter((f) => f.body) } : hoist(statements);
    const isEarly = (s) => early.has(s);
    if (!top && early.size) put(`local ${[...early].map((s) => mangle(declOf(s).name.text ?? s.name)).join(", ")}`);
    for (const f of functions) put(`${mangle(f.name.text)} = ${func(f)}`);
    for (const s of statements) {
      if (functions.includes(s)) continue;
      statement(s, isEarly);
    }
  }
  const blockOf = (s) => (ts.isBlock(s) ? block(s.statements) : block([s]));

  function statement(s, hoisted = () => false) {
    switch (s.kind) {
      case K.VariableStatement:
        for (const d of s.declarationList.declarations) declareStatement(d, hoisted);
        return;
      case K.FunctionDeclaration:
        if (!s.body) return;
        put(`local ${func(s, mangle(s.name.text))}`);
        return;
      case K.ClassDeclaration: return classOut(s, hoisted);
      case K.ExpressionStatement: return scoped(() => statementOf(s.expression));
      case K.ReturnStatement: {
        const tries = ctx.tries;
        put("do");
        if (tries) {
          const v = s.expression ? expr(s.expression) : "nil";
          put(`return true, ${v}`);
        } else if (s.expression) {
          const v = expr(s.expression);
          put(`return ${v}`);
        } else put("return");
        put("end");
        return;
      }
      case K.IfStatement: {
        scoped(() => {
          put(`if ${cond(s.expression)} then`);
          blockOf(s.thenStatement);
          let e = s.elseStatement;
          while (e && ts.isIfStatement(e)) {
            const c = capture(() => cond(e.expression));
            if (c.lines.length) break;
            put(`elseif ${c.value} then`);
            blockOf(e.thenStatement);
            e = e.elseStatement;
          }
          if (e) {
            put("else");
            blockOf(e);
          }
          put("end");
        });
        return;
      }
      case K.Block:
        put("do");
        block(s.statements);
        put("end");
        return;
      case K.ForStatement: return forOut(s);
      case K.WhileStatement: return whileOut(s, s.expression, s.statement, null);
      case K.DoStatement: {
        const id = ++serial;
        const inner = { ...ctx, loop: id, sw: null };
        const saved = ctx;
        put("repeat");
        put("__n = __n + 1 if __n > 200 then __n = __tick() end");
        ctx = inner;
        put("do");
        blockOf(s.statement);
        put("end");
        if (jumps(s.statement, K.ContinueStatement)) put(`::c${id}::`);
        ctx = saved;
        const t = temp(cond(s.expression));
        put(`until not ${t}`);
        return;
      }
      case K.ForOfStatement: return forOfOut(s);
      case K.SwitchStatement: return switchOut(s);
      case K.BreakStatement:
        if (ctx.inTry && !ctx.sw && !ctx.loopInTry) fail(s, "break out of a try");
        put(ctx.sw ? `goto s${ctx.sw}` : "break");
        return;
      case K.ContinueStatement:
        if (ctx.inTry && !ctx.loopInTry) fail(s, "continue out of a try");
        put(`goto c${ctx.loop}`);
        return;
      case K.ThrowStatement:
        scoped(() => put(`error(${expr(s.expression)}, 0)`));
        return;
      case K.TryStatement: return tryOut(s);
      case K.EmptyStatement: case K.InterfaceDeclaration: case K.TypeAliasDeclaration: case K.ImportDeclaration: case K.ExportDeclaration: return;
      default: fail(s, K[s.kind]);
    }
  }
  function declareStatement(d, hoisted) {
    // What the value needed on the way goes in a scope of its own, so a long function stays under Lua's 200 variables.
    const { lines } = capture(() => declare(d, hoisted));
    const last = lines.at(-1);
    const temps = lines.slice(0, -1).filter((l) => /^local _[tp]\d/.test(l));
    const name = ts.isIdentifier(d.name) ? mangle(d.name.text) : null;
    if (temps.length && name && last === `local ${name} = ${last.slice(`local ${name} = `.length)}` && !lines.slice(0, -1).some((l) => l === `local ${name}`) && !(refs.get(symbolOf(d.name)) ?? []).some((r) => r !== d.name && d.initializer && r.pos >= d.initializer.pos && r.end <= d.initializer.end) && !shadows(d)) {
      put(`local ${name}`);
      put("do");
      out.push(...lines.slice(0, -1));
      put(last.slice("local ".length));
      put("end");
      return;
    }
    out.push(...lines);
  }
  /** Whether the value names something else called the same (an outer variable the new one hides). */
  const shadows = (d) => {
    let yes = false;
    walk(d.initializer, (n) => { if (ts.isIdentifier(n) && n.text === d.name.text && isValueUse(n) && symbolOf(n) !== symbolOf(d.name)) yes = true; });
    return yes;
  };

  const TICK = "__n = __n + 1 if __n > 200 then __n = __tick() end";
  const hasLoop = (body) => contains(body, (n) => LOOP_KINDS.has(n.kind));

  function loopBody(body, id, first = []) {
    const saved = ctx;
    ctx = { ...ctx, loop: id, sw: null, loopInTry: true };
    const cont = jumps(body, K.ContinueStatement);
    if (cont) put("do");
    out.push(...first);
    blockOf(body);
    if (cont) {
      put("end");
      put(`::c${id}::`);
    }
    ctx = saved;
  }
  function whileOut(s, test, body, after, first = []) {
    const id = ++serial;
    const c = test ? capture(() => cond(test)) : { lines: [], value: "true" };
    if (c.lines.length) {
      put("while true do");
      out.push(...c.lines);
      put(`if not ${c.value} then break end`);
    } else put(`while ${c.value} do`);
    put(TICK);
    if (first.length) put("do");
    loopBody(body, id, first);
    if (first.length) put("end");
    if (after) after();
    put("end");
  }
  /** Whether a loop's limit stays what it was when the loop began. */
  function steady(node, loop) {
    const n = skipParens(node);
    if (literal(n) !== undefined) return true;
    const within = (w) => w.assign && w.assign.pos >= loop.pos && w.assign.end <= loop.end;
    if (ts.isIdentifier(n)) {
      const s = symbolOf(n);
      if (!s) return false;
      if (subst.has(s)) return false;
      const list = (writes.get(s) ?? []).filter((w) => w.assign);
      if (!list.length) return true;
      // Changed in the loop, or in a function the loop may call.
      const home = enclosingFn(loop);
      return !list.some((w) => within(w) || enclosingFn(w.assign) !== home);
    }
    if (ts.isPropertyAccessExpression(n)) {
      if (!steady(n.expression, loop) && n.expression.kind !== K.ThisKeyword) return false;
      const name = n.name.text;
      const text = n.expression.getText();
      const list = name === "length" && classOf(n.expression) === "array" || name === "size";
      return !contains(loop, (x) => {
        if (list && ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && ["push", "pop", "shift", "unshift", "splice", "add", "delete", "set", "clear"].includes(x.expression.name.text) && x.expression.expression.getText() === text) return true;
        if (list && ts.isElementAccessExpression(x) && x.expression.getText() === text && ts.isBinaryExpression(x.parent) && x.parent.left === x && x.parent.operatorToken.kind === K.EqualsToken) return true;
        if (ts.isBinaryExpression(x) && x.operatorToken.kind >= K.FirstAssignment && x.operatorToken.kind <= K.LastAssignment) {
          const l = skipParens(x.left);
          return ts.isPropertyAccessExpression(l) && l.name.text === name;
        }
        return (ts.isPostfixUnaryExpression(x) || ts.isPrefixUnaryExpression(x)) && ts.isPropertyAccessExpression(skipParens(x.operand)) && skipParens(x.operand).name.text === name && (x.operator === K.PlusPlusToken || x.operator === K.MinusMinusToken);
      });
    }
    if (ts.isBinaryExpression(n) && (ARITH[n.operatorToken.kind] || n.operatorToken.kind === K.PlusToken || isBitOp(n.operatorToken.kind))) return steady(n.left, loop) && steady(n.right, loop);
    if (ts.isCallExpression(n) && n.expression.getText().startsWith("Math.")) return n.arguments.every((a) => !ts.isSpreadElement(a) && steady(a, loop));
    return false;
  }
  function counted(s) {
    const init = s.initializer, test = s.condition && skipParens(s.condition), inc = s.incrementor && skipParens(s.incrementor);
    if (!init || !ts.isVariableDeclarationList(init) || !test || !inc || !ts.isBinaryExpression(test)) return null;
    const d = init.declarations[0];
    if (init.declarations.length !== 1 || !ts.isIdentifier(d.name) || !d.initializer) return null;
    const sym = symbolOf(d.name);
    if (!ts.isIdentifier(skipParens(test.left)) || symbolOf(skipParens(test.left)) !== sym) return null;
    const op = test.operatorToken.kind;
    if (![K.LessThanToken, K.LessThanEqualsToken, K.GreaterThanToken, K.GreaterThanEqualsToken].includes(op)) return null;
    let by;
    if (ts.isPostfixUnaryExpression(inc) || ts.isPrefixUnaryExpression(inc)) {
      if (!ts.isIdentifier(skipParens(inc.operand)) || symbolOf(skipParens(inc.operand)) !== sym) return null;
      by = inc.operator === K.PlusPlusToken ? 1 : -1;
    } else if (ts.isBinaryExpression(inc) && ts.isIdentifier(inc.left) && symbolOf(inc.left) === sym && (inc.operatorToken.kind === K.PlusEqualsToken || inc.operatorToken.kind === K.MinusEqualsToken)) {
      by = literal(inc.right);
      if (by === undefined || !Number.isInteger(by) || by === 0) return null;
      if (inc.operatorToken.kind === K.MinusEqualsToken) by = -by;
    } else return null;
    const up = op === K.LessThanToken || op === K.LessThanEqualsToken;
    if (up !== by > 0) return null;
    if ((writes.get(sym) ?? []).filter((w) => w.assign).length !== 1) return null;
    if (!steady(test.right, s)) return null;
    return { d, by, op, limit: test.right };
  }
  function forOut(s) {
    const c = counted(s);
    if (c) {
      scoped(() => {
        const id = ++serial;
        const name = mangle(c.d.name.text);
        const whole = WHOLE.has(kindOf(c.d.initializer));
        let [a, b] = exprs([c.d.initializer, c.limit]);
        if (!whole) {
          a = temp(`__int(${a})`);
          b = c.op === K.LessThanToken ? `__below(${a}, ${b})` : c.op === K.GreaterThanToken ? `__above(${a}, ${b})` : b;
        } else if (c.op === K.LessThanToken) b = WHOLE.has(kindOf(c.limit)) ? `${b} - 1` : `__ceil(${b}) - 1`;
        else if (c.op === K.GreaterThanToken) b = WHOLE.has(kindOf(c.limit)) ? `${b} + 1` : `__floor(${b}) + 1`;
        put(`for ${name} = ${a}, ${b}${c.by === 1 ? "" : `, ${c.by}`} do`);
        if (hasLoop(s.statement)) put(TICK);
        loopBody(s.statement, id);
        put("end");
      });
      return;
    }
    put("do");
    const own = [];
    if (s.initializer) {
      if (ts.isVariableDeclarationList(s.initializer)) {
        for (const d of s.initializer.declarations) {
          declareStatement(d, () => false);
          // Each round of a JS loop has a variable of its own.
          if (ts.isIdentifier(d.name)) {
            const sym = symbolOf(d.name);
            const home = enclosingFn(s);
            if ((refs.get(sym) ?? []).some((r) => enclosingFn(r) !== home) && isAssigned(sym)) {
              if ((writes.get(sym) ?? []).some((w) => w.assign && w.assign.pos >= s.statement.pos && w.assign.end <= s.statement.end)) fail(d, "a loop variable a closure keeps, changed in the loop's body");
              own.push(mangle(d.name.text));
            }
          }
        }
      } else statementOf(s.initializer);
    }
    whileOut(s, s.condition, s.statement, s.incrementor ? () => scoped(() => statementOf(s.incrementor)) : null, own.map((v) => `local ${v} = ${v}`));
    put("end");
  }
  function forOfOut(s) {
    const id = ++serial;
    let source = skipParens(s.expression);
    let c = classOf(source);
    const d = ts.isVariableDeclarationList(s.initializer) ? s.initializer.declarations[0] : fail(s, "for…of over an existing variable");
    const lead = (value) => capture(() => {
      if (ts.isIdentifier(d.name)) put(`local ${mangle(d.name.text)} = ${value}`);
      else bind(d.name, value, true);
    }).lines;
    // m.keys(), m.values(), m.entries() without making a list.
    let part = null;
    if (ts.isCallExpression(source) && ts.isPropertyAccessExpression(source.expression) && !source.arguments.length) {
      const on = classOf(source.expression.expression), m = source.expression.name.text;
      if ((on === "Map" || on === "Set") && ["keys", "values", "entries"].includes(m)) {
        c = on;
        part = on === "Set" ? "keys" : m;
        source = source.expression.expression;
      }
    }
    scoped(() => {
      const list = temp(expr(source));
      if (c === "Map" || c === "Set") {
        const k = fresh("k"), v = fresh("v");
        put(`for _, ${k}, ${v} in __each, ${list}, 0 do`);
        put(TICK);
        let first;
        if (c === "Set" || part === "keys") first = lead(k);
        else if (part === "values") first = lead(v);
        else if (ts.isArrayBindingPattern(d.name)) {
          first = capture(() => {
            const vals = [k, v];
            d.name.elements.forEach((e, i) => {
              if (ts.isOmittedExpression(e)) return;
              if (ts.isIdentifier(e.name)) put(`local ${mangle(e.name.text)} = ${vals[i]}`);
              else bind(e.name, vals[i], true);
            });
          }).lines;
        } else first = lead(`__arr({[0]=${k}, ${v}}, 2)`);
        loopBody(s.statement, id, first);
        put("end");
        return;
      }
      const src = c === "string" || c === "any" ? temp(`__from(${list})`) : c === "mixed" ? temp(`__iter(${list})`) : list;
      const i = fresh("i");
      const text = s.expression.getText();
      const grows = contains(s.statement, (x) => ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && ["push", "splice", "pop", "shift", "unshift"].includes(x.expression.name.text) && x.expression.expression.getText() === text);
      if (grows) {
        put(`local ${i} = -1`);
        put(`while ${i} + 1 < ${src}.length do`);
        put(`${i} = ${i} + 1`);
      } else put(`for ${i} = 0, ${src}.length - 1 do`);
      if (grows || hasLoop(s.statement)) put(TICK);
      loopBody(s.statement, id, lead(`${src}[${i}]`));
      put("end");
    });
  }
  function switchOut(s) {
    const id = ++serial;
    put("do");
    const v = temp(expr(s.expression));
    const saved = ctx;
    ctx = { ...ctx, sw: id };
    const clauses = s.caseBlock.clauses;
    const ends = (list) => {
      const last = list.at(-1);
      if (!last) return false;
      if (ts.isBlock(last)) return ends([...last.statements]);
      if (ts.isIfStatement(last)) return !!last.elseStatement && ends([last.thenStatement]) && ends([last.elseStatement]);
      return ts.isBreakStatement(last) || ts.isReturnStatement(last) || ts.isContinueStatement(last) || ts.isThrowStatement(last);
    };
    let tests = [], first = true, fallback = null, isDefault = false, open = false;
    clauses.forEach((c, k) => {
      if (ts.isDefaultClause(c)) isDefault = true;
      else tests.push(c.expression);
      if (!c.statements.length && k < clauses.length - 1) return;
      const list = [...c.statements];
      if (k < clauses.length - 1 && !ends(list)) fail(c, "a case that runs on into the next");
      // The break that ends a case is the end of its branch.
      const strip = (l) => (l.length && ts.isBreakStatement(l.at(-1)) ? l.slice(0, -1) : l.length === 1 && ts.isBlock(l[0]) ? strip([...l[0].statements]) : l);
      const body = capture(() => block(strip(list))).lines;
      if (isDefault) fallback = body;
      else {
        const t = tests.map((x) => `${v} == ${expr(x)}`).join(" or ");
        put(`${first ? "if" : "elseif"} ${t} then`);
        out.push(...body);
        first = false;
        open = true;
      }
      tests = [];
      isDefault = false;
    });
    if (fallback) {
      put(open ? "else" : "do");
      out.push(...fallback);
    }
    if (open || fallback) put("end");
    ctx = saved;
    if (out.some((l) => l === `goto s${id}` || l.includes(`goto s${id}\n`))) put(`::s${id}::`);
    put("end");
  }
  function tryOut(s) {
    put("do");
    const ok = fresh("ok"), done = fresh("r"), value = fresh("v");
    const saved = ctx;
    ctx = { ...ctx, tries: true, inTry: true, loopInTry: false, sw: null };
    const body = capture(() => block(s.tryBlock.statements)).lines;
    put(`local ${ok}, ${done}, ${value} = pcall(function()`);
    out.push(...body);
    put("end)");
    ctx = saved;
    if (s.catchClause) {
      put(`if not ${ok} then`);
      const c = s.catchClause;
      // Within the handler a return leaves the function: the finally block runs first.
      if (s.finallyBlock) fail(s, "try with both catch and finally");
      if (c.variableDeclaration) put(`local ${mangle(c.variableDeclaration.name.text)} = __caught(${done})`);
      put(`${done} = nil`);
      block(c.block.statements);
      put("end");
    }
    if (s.finallyBlock) {
      put("do");
      block(s.finallyBlock.statements);
      put("end");
      put(`if not ${ok} then error(${done}, 0) end`);
    }
    put(`if ${done} then ${ctx.tries ? "return true, " : "return "}${value} end`);
    put("end");
  }
  function classOut(s, hoisted) {
    const name = mangle(s.name.text);
    if (!hoisted(symbolOf(s.name))) put(`local ${name}`);
    put(`${name} = {}`);
    put(`${name}.__index = ${name}`);
    let ctor = null;
    const fields = [];
    for (const m of s.members) {
      if (ts.isConstructorDeclaration(m)) ctor = m;
      else if (ts.isMethodDeclaration(m)) put(`${name}.${m.name.text} = ${func(m)}`);
      else if (ts.isPropertyDeclaration(m)) { if (m.initializer) fields.push(m); }
      else fail(m, "this class member");
    }
    put(`${name}.new = function(...)`);
    put(`local self = setmetatable({}, ${name})`);
    for (const f of fields) put(`self.${f.name.text} = ${expr(f.initializer)}`);
    if (ctor) put(`(${func(ctor)})(self, ...)`);
    put("return self");
    put("end");
  }

  // ---- modules
  /** Plain numbers are written where they're used. */
  const allLiteral = (s) => s.declarationList.declarations.every((d) => ts.isIdentifier(d.name) && literal(d.name) !== undefined);
  const chunks = [];
  for (const sf of order) {
    current = sf;
    imports = new Map();
    out = [];
    ctx = {};
    const statements = sf.statements.filter((x) => kept.get(sf)?.has(x));
    const names = new Set();
    const declared = [];
    for (const s of statements) {
      const list = ts.isVariableStatement(s) ? s.declarationList.declarations.flatMap(function names1(d) { return ts.isIdentifier(d.name) ? [d.name] : d.name.elements.flatMap(names1); }) : s.name ? [s.name] : [];
      for (const id of list) {
        const sym = symbolOf(id);
        names.add(sym);
        if (!shared(sym) && !(ts.isVariableStatement(s) && allLiteral(s))) declared.push(mangle(id.text));
      }
    }
    const { lines } = capture(() => block(statements.filter((s) => !(ts.isVariableStatement(s) && allLiteral(s))), { names }));
    const exports = [];
    for (const s of names) {
      if (shared(s) || !(exported.includes(s) || (refs.get(s) ?? []).some((r) => r.getSourceFile() !== sf))) continue;
      const v = literal(declOf(s).name);
      const n = mangle(declOf(s).name.text);
      exports.push(`E.${n} = ${v !== undefined ? num(v) : n}`);
    }
    const mod = moduleName.get(sf);
    // Lua allows 200 variables in a function.
    if (declared.length + imports.size > 190) throw new Error(`${mod}: too many names for one Lua function (${declared.length + imports.size})`);
    chunks.push([
      `-- ${relative(root, sf.fileName)}`,
      `do local E = M.${mod}`, "(function()",
      ...(imports.size ? [`local ${[...imports.values()].join(", ")} = ${[...imports.keys()].map((k) => `M.${k}`).join(", ")}`] : []),
      ...(declared.length ? [`local ${declared.join(", ")}`] : []),
      ...lines, ...exports, "end)()", "end",
    ].join("\n"));
  }
  const runtime = readFileSync(join(here, "runtime.lua"), "utf8");
  const text = [
    "-- Pixel Shader's animation engine, compiled from its TypeScript source by",
    "-- scripts/lua/compile.mjs. Don't edit: change src/ and build again.",
    runtime,
    `local M = {${order.map((sf) => `${moduleName.get(sf)} = {}`).join(", ")}}`,
    ...chunks,
    // (One name for each: something handed on under another name isn't supported.)
    `return { api = {${exported.map((s) => mangle(declOf(s).name.text)).map((n, i) => `${n} = M.${moduleName.get(topOf(exported[i]).getSourceFile())}.${n}`).join(", ")}}, rt = __rt }`,
    "",
  ].join("\n");
  // Statements that begin with a parenthesis would read as a call of the line before.
  return { code: format === "file" ? text.replace(/^\(/gm, ";(") : text, modules: order.map((sf) => relative(root, sf.fileName)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { code, modules } = compileLua(process.argv[2]);
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.argv[3], code);
  console.log(`${process.argv[3]}: ${(code.length / 1024).toFixed(0)} KB from ${modules.length} modules`);
}
