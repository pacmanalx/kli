/**
 * The runbook language for editors (docs/kli.md, "Runbooks no editor"): the problems, the hover, the completion, the
 * definition, the lenses with the trace's measures, and the colors, all from the parser and the check of --dry. One
 * engine for every client: `kli lsp` (the VS Code extension and any editor that speaks the protocol) and, next, the
 * runbookbuilder's page. Offsets are the text's (JavaScript strings count UTF-16 units, as the protocol does).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { isMachine } from "../locations.ts";
import { listSessions } from "../trace.ts";
import type { Config } from "../types.ts";
import { BUILTINS, checkRunbook, ENV, STACK, type Checked, type CheckOptions, type Point, type Token } from "./check.ts";
import { isRunbookFile, KEYWORDS, lex, Lines, markerSign, parseRunbook, RunbookError, runbookName, TYPES, type Program, type Span, type Stmt, type Token as Lexeme, type TypeRef } from "./parser.ts";
import type { LineMeasure } from "./run.ts";
import { shapeLabel } from "./shape.ts";
import { approxTokens } from "./skills.ts";

/** What the editor knows of where the runbook runs: the config's models, the skills, the stacks. */
export interface LangContext {
  /** Names a model as the config does; throws when the config does not have it. */
  resolve?: (ref: string) => string;
  /** The skills, the stacks and the runbooks it includes, as kli run finds them. */
  options?: CheckOptions;
  /** Who answers when the text does not say, as --dry shows it. */
  defaults?: { model?: string; decide?: string };
  /** The models the config names ("laptop/ollama/qwen3:14b", and "laptop/ollama/" to go on from). */
  models?: string[];
  /** The skills an #include can name. */
  skills?: { name: string; path: string }[];
}

/** A problem at its place in this text (one of an included runbook is said at its #include). */
export interface Problem {
  start: number;
  end: number;
  message: string;
}

/** A name the text declares, where it is declared and where it is seen. */
export interface Declared {
  name: string;
  kind: "parameter" | "variable" | "item" | "global" | "function" | "struct";
  type?: TypeRef;
  /** The name where it is declared. */
  at: Span;
  /** From where to where it can be used. */
  seen: [number, number];
  /** The function it is in. */
  func?: string;
}

export interface Analysis {
  source: string;
  file: string;
  lines: Lines;
  /** Every token, spaces and comments included; when the text does not read, those up to the line that does not. */
  tokens: Lexeme[];
  program?: Program;
  checked?: Checked;
  problems: Problem[];
  names: Declared[];
  /** Who answers env.model's and env.decide's points: the text's, else the context's. */
  who: { model?: string; decide?: string };
}

/** Reads and checks a runbook as kli run would, keeping what an editor asks about. */
export function analyze(source: string, file: string, ctx: LangContext = {}): Analysis {
  const lines = new Lines(source);
  const a: Analysis = { source, file, lines, tokens: [], problems: [], names: [], who: { ...ctx.defaults } };
  try {
    a.program = parseRunbook(source, file);
  } catch (e) {
    if (!(e instanceof RunbookError)) throw e;
    a.problems.push(place(a, e));
    a.tokens = tolerantLex(source, e.at?.start ?? 0, lines);
    return a;
  }
  a.tokens = a.program.tokens;
  a.checked = checkRunbook(a.program, ctx.resolve, ctx.options ?? {});
  a.problems = a.checked.errors.map((e) => place(a, e));
  a.names = declarations(a.program);
  const model = a.checked.models.model ?? ctx.defaults?.model;
  a.who = { model, decide: a.checked.models.decide ?? ctx.defaults?.decide ?? model };
  return a;
}

/** A problem in this text, or one of an included runbook at the #include that brings it. */
function place(a: Analysis, e: RunbookError): Problem {
  if (e.where) {
    const u = a.program?.uses.find((x) => resolvePath(dirname(a.file), x.path) === e.where!.file);
    const at = u?.span ?? { start: 0, end: 0 };
    return { start: at.start, end: at.end, message: `${basename(e.where.file)}${e.at ? `:${e.at.line}` : ""}: ${e.message}` };
  }
  const at = e.at ?? { start: 0, end: 0 };
  return { start: at.start, end: Math.max(at.end, at.start + 1), message: e.message };
}

/** The tokens up to a problem the lexer cannot get past, so the colors stay where the text still reads. */
function tolerantLex(source: string, at: number, lines: Lines): Lexeme[] {
  try {
    return lex(source, 0, source.length, lines);
  } catch {
    const lineStart = source.lastIndexOf("\n", Math.max(0, at - 1)) + 1;
    try {
      return lex(source, 0, lineStart, lines);
    } catch {
      return [];
    }
  }
}

// ------------------------------------------------------------------ names

/** A type as the text writes it: list<text>, int(0..10), Divergencia. */
export function typeText(t?: TypeRef): string {
  if (!t) return "";
  if (t.name === "struct") return t.struct!;
  if (t.name === "list" && t.of) return `list<${typeText(t.of)}>`;
  if ((t.name === "int" || t.name === "num") && t.min !== undefined) return `${t.name}(${t.min}..${t.max})`;
  return t.name;
}

/** The declarations of a program: its structs, globals, functions, parameters and the variables of each block. */
function declarations(p: Program): Declared[] {
  const out: Declared[] = [];
  const end = p.source.length;
  const code = p.tokens.filter((t) => t.kind !== "space" && t.kind !== "comment");
  /** The name token, between two offsets: where a declaration's name is. */
  const nameAt = (name: string, from: number, to: number): Span => {
    const t = code.find((x) => x.kind === "name" && x.text === name && x.start >= from && x.end <= to);
    const lines = new Lines(p.source);
    return t ? lines.span(t.start, t.end) : lines.span(from, from);
  };
  const visible = (name: string, at: number) => out.some((d) => d.name === name && d.seen[0] <= at && at <= d.seen[1]);
  for (const s of p.structs) out.push({ name: s.name, kind: "struct", at: nameAt(s.name, s.span.start, s.span.end), seen: [0, end] });
  for (const g of p.globals) if (g.kind === "var") out.push({ name: g.name, kind: "global", type: g.type, at: nameAt(g.name, g.span.start, g.span.end), seen: [0, end] });
  const walk = (s: Stmt, seen: [number, number], func: string): void => {
    switch (s.kind) {
      case "var":
        out.push({ name: s.name, kind: "variable", type: s.type, at: nameAt(s.name, s.type.span.end, s.span.end), seen: [s.span.start, seen[1]], func });
        return;
      case "assign":
        // x = 3 declares x where it is, as the check reads it
        if (s.op === "=" && s.target.kind === "name" && !visible(s.target.name, s.span.start))
          out.push({ name: s.target.name, kind: "variable", at: s.target.span, seen: [s.span.start, seen[1]], func });
        return;
      case "block":
        for (const x of s.body) walk(x, [s.span.start, s.span.end], func);
        return;
      case "if":
        walk(s.then, [s.then.span.start, s.then.span.end], func);
        if (s.else) walk(s.else, [s.else.span.start, s.else.span.end], func);
        return;
      case "while":
      case "do":
        walk(s.body, [s.body.span.start, s.body.span.end], func);
        return;
      case "for":
        if (s.init) walk(s.init, [s.span.start, s.span.end], func);
        walk(s.body, [s.body.span.start, s.body.span.end], func);
        return;
      case "foreach":
        out.push({ name: s.name, kind: "item", ...(s.type && { type: s.type }), at: nameAt(s.name, s.span.start, s.list.span.start), seen: [s.span.start, s.span.end], func });
        walk(s.body, [s.body.span.start, s.body.span.end], func);
        return;
      case "switch":
        for (const c of s.cases) for (const x of c.body) walk(x, [s.span.start, s.span.end], func);
        return;
      case "design":
        out.push({ name: s.name, kind: "variable", type: s.type, at: nameAt(s.name, s.type.span.end, s.span.end), seen: [s.span.start, seen[1]], func });
        return;
    }
  };
  for (const f of p.functions) {
    out.push({ name: f.name, kind: "function", type: f.returns, at: nameAt(f.name, f.returns.span.end, f.body.span.start), seen: [0, end] });
    for (const prm of f.params) out.push({ name: prm.name, kind: "parameter", type: prm.type, at: nameAt(prm.name, prm.type.span.end, prm.span.end), seen: [f.span.start, f.span.end], func: f.name });
    walk(f.body, [f.span.start, f.span.end], f.name);
  }
  return out;
}

/** Whether an offset is in a design's statement (design d = … ;), where exclude and repeat are words of the language. */
function inDesign(a: Analysis, offset: number): boolean {
  return (a.checked?.designs ?? []).some((d) => d.stmt.span.start <= offset && offset < d.stmt.span.end);
}

/** The declaration a name at `offset` points to: the closest one seen there, else a function or a struct. */
function declaredAt(a: Analysis, name: string, offset: number): Declared | undefined {
  const seen = a.names.filter((d) => d.name === name && d.kind !== "function" && d.kind !== "struct" && d.seen[0] <= offset && offset <= d.seen[1] && d.at.start <= offset);
  if (seen.length) return seen.reduce((x, y) => (y.at.start > x.at.start ? y : x));
  return a.names.find((d) => d.name === name && (d.kind === "function" || d.kind === "struct"));
}

/** The token at an offset (the one that starts there wins over the one that ends there). */
function tokenAt(a: Analysis, offset: number): { token: Lexeme; index: number } | undefined {
  const i = a.tokens.findIndex((t) => t.start <= offset && offset < t.end);
  if (i >= 0) return { token: a.tokens[i]!, index: i };
  const j = a.tokens.findIndex((t) => t.end === offset && t.kind === "name");
  return j >= 0 ? { token: a.tokens[j]!, index: j } : undefined;
}

/** The code token next to one (spaces and comments skipped), before (-1) or after (+1). */
function nextCode(a: Analysis, index: number, step: 1 | -1): Lexeme | undefined {
  for (let i = index + step; i >= 0 && i < a.tokens.length; i += step) {
    const t = a.tokens[i]!;
    if (t.kind !== "space" && t.kind !== "comment") return t;
  }
  return undefined;
}

/** A `$name` (or `$name.field`) inside a text token, at an offset: the name. */
function citedAt(t: Lexeme, offset: number): string | undefined {
  const re = /\$([\p{L}_][\p{L}\p{N}_]*)/gu;
  for (let m = re.exec(t.text); m; m = re.exec(t.text)) {
    const from = t.start + m.index;
    if (offset >= from && offset <= from + m[0].length) return m[1];
  }
  return undefined;
}

// ------------------------------------------------------------------ what a point is

/** What a question asks for, in a few words: bool, detalhe | sentido, int(0..10), list<Divergencia>. */
export function tokenLabel(t: Token | undefined): string {
  if (!t) return "task";
  switch (t.kind) {
    case "choice":
      if (t.joint) return `(${t.joint.join(", ")}) one of ${t.options ? t.options.length : "the list"}`;
      return t.options ? `one of ${t.options.length}` : "one of the list";
    case "json":
      return shapeLabel(t.shape);
    case "option":
      return t.labels.join(" | ");
    case "int":
    case "num":
      return t.min !== undefined ? `${t.kind}(${t.min}..${t.max})` : t.kind;
    default:
      return t.kind;
  }
}

/** The model part of "location/provider/model", which is what tells models apart in a narrow column; a stack by its name. */
export const shortModel = (ref: string) => (ref.startsWith(STACK) ? `stack ${ref.slice(STACK.length)}` : ref.split("/").slice(2).join("/") || ref);

/** Who answers a point: the model, as the config names it, or what the text leaves to the run (a vote has several). */
export function pointModel(a: Analysis, p: Point): string | undefined {
  if (p.voters) return undefined;
  if (p.who === "env.decide") return a.who.decide;
  if (p.who === "env.model") return a.who.model;
  return a.checked?.models.vars[p.who];
}

/** The models that answer a point: a vote's, each one the text names; else the one of pointModel. */
export function pointModels(a: Analysis, p: Point): string[] {
  if (p.voters) return p.voters.flatMap((v) => (a.checked?.models.vars[v] ? [a.checked.models.vars[v]!] : []));
  const model = pointModel(a, p);
  return model ? [model] : [];
}

/** What each Kli function does, for the hover and the completion. */
const BUILTIN_DOCS: Record<string, string> = {
  read: "read(path) → text: a file of the folder",
  write: "write(path, text): writes a file (asks, as the Write tool)",
  append: "append(path, text): adds to the end of a file (asks)",
  glob: "glob(pattern) → list<text>: the files of the folder that match",
  grep: "grep(term, path, context) → list<text>: the lines with the term as written (rg -F)",
  bash: "bash(command) → .code, .out: runs a command (asks unless it only reads); each $value goes in shell quotes",
  check: "check() → .code, .out: runs the project's own check, the one Kli finds (.kli/write.json, package.json, go.mod…), fenced and without asking",
  print: "print(value): a line on the screen and in the trace",
  json: "json(text) → a value: reads JSON",
  len: "len(x) → int: the items of a list, the characters of a text",
  split: "split(text, separator) → list<text>",
  join: "join(list, separator) → text",
  sleep: "sleep(time): waits (300ms, 10s, 5min)",
  now: "now() → text: the date and time",
  random: "random() → num: a number from 0 to 1 (1 left out), drawn from the run's seed",
  pick: "pick(list) → an item: one of the list's items, drawn from the run's seed",
  shuffle: "shuffle(list) → list: the same items in an order drawn from the run's seed",
  sample: "sample(?(\"…\"), n) → list: the same question asked n times, one after the other, each with a seed from the run's (at the runbook's temperature, or 1); each answer is what the list holds: list<bool> r = sample(?(\"…\"), 20);",
  p: "p(x) → num: of a variable a question answered, the probability of its answer, from the logprobs of the first word (yes or no, a from list's option); of a list, the share of the answer that came most",
  entropy: "entropy(x) → num: Shannon's entropy in bits of the distribution behind an answer, or of the answers in a list (0 is certain; between two, 1 is a coin)",
  minentropy: "minentropy(x) → num: the min-entropy in bits, -log2 of the likeliest answer's probability: the worst case, how sure of the answer taken",
  analyze: "analyze(d, results) → text or the numbers: a design's results, one per run in d's order (yes or no, a rate with Wilson's 95% interval; or numbers, a mean with Student's t), by each factor's level, with χ² or F to say whether the level matters, and the pairs of levels whose interval leaves out the whole's value. Where a text goes (text r = analyze(d, certos); write(\"analise.md\", …)), the report in markdown; elsewhere (a = analyze(d, certos);), the numbers: a.whole.value, a.factors[0].test.p, a.pairs.apart",
  solve: "solve(\"name\", problem) or solve(\"name\", problem, 30s) → the solver's answer: a solver the config names in \"solvers\" (\"horario\": { \"command\": \"python3 ~/solvers/horario.py\" }), run without asking, in a fence (it writes only in the temporary folders, no network, no keys). It gets {\"problem\", \"seed\", \"limit\"} as JSON on its input, the seed from the run's for its ties, and answers one JSON object: \"status\" (optimal, feasible, infeasible or limit), and \"solution\", \"objective\", \"conflict\" and \"duals\" as it has them. Read as the place's type (Plano h = solve(…);), where the ones it leaves out hold their zero",
  chi2: "chi2(list, categories) → num: Pearson's χ² of the answers in a list against equal shares of the categories, its p-value: near 1 as even as luck makes them, below 0.05 rarely by luck; chi2(r, [1, 2, 3, 4, 5, 6]), or chi2(r) with the answers seen (yes and no for a list<bool>)",
  round: "round(x, digits) → num: x rounded to that many digits after the point (0 if not given)",
  pulse: 'pulse("nist") → text: a seed from NIST\'s beacon that anyone can check: its latest pulse, or the first from a time on, pulse("nist", "2026-12-06 14:00 -03:00") (waited for); checked (certificate, signature, output) and kept whole in the trace. pulse("lab"): 32 bytes from a physical source the config names in "entropy" (an rfentropy\'s API), private and taken now, with the source\'s health and tests in the trace. pulse("system"): this machine\'s generator, private and always there. When a source gives no seed, the runbook stops at the line, unless ?? says what takes its place: env.seed = pulse("lab") ?? pulse("nist") ?? pulse("system");',
  stack: 'stack("name") → model: a stack of the config, as a model (one answer)',
  run: "run(path, args…): runs another runbook, checked first, with the folder's permission",
  runbooks: "runbooks(pattern) → list<text>: the runbooks that run by name (runbooks/, ~/.kli/runbooks)",
};

/** The words of a design (design d = pairwise(a, b) exclude (…) repeat k;), for the hover and the completion. */
const DESIGN_WORDS: Record<string, string> = {
  product: "product(a, b, …): every combination of the factors' levels",
  pairwise: "pairwise(a, b, …): every pair of levels at least once, in few cases (IPOG)",
  cover: "cover(t, a, b, …): every t-tuple of levels at least once (pairwise is cover(2, …))",
  latin: "latin(a): the orders of a factor's levels, a Latin square: each level once in each place",
  stratified: "stratified(n, a, b, …): n cases, each factor's levels as even as they can be, combined at random",
  exclude: 'exclude (tom == "seco" and tamanho == "longo"): takes out the combinations where it is true; code, without a model',
  repeat: "repeat k: each case runs k times; the runs come in an order drawn from the run's seed",
};

/** The words after a question's ), as the completion explains them. */
const MARKER_WORDS: Record<string, string> = {
  think: "after a question: reasoning first",
  from: "after a question: one of a list's items",
  orders: "after a question: asked in n orders of its options, each option once in each place; the answer most orders gave",
  in: 'after a question that gives a text: ?("…") in t goes with the turns of the conversation thread t; opened',
};

/** What each field of env is. */
const ENV_DOCS: Record<string, string> = {
  root: "the folder the runbook works in (only inside kli's)",
  mode: '"default", "acceptEdits" or "plan": it only ever restricts what the person gave',
  model: "who writes the texts, the JSON and the tasks",
  decide: "who answers yes or no, a case, a number",
  fallback: "the models a question or a task tries when its model fails before answering (by default, the config's fallback when its effort is on; none when it only explains)",
  temperature: "the markers' temperature; above 0, each request goes with a seed from the run's (a local server repeats the answer with it)",
  seed: "the run's master seed (64 hex digits): random, pick, shuffle, a from list's order and the seeds of the requests come from it; set it before its first use to repeat another run (kli run --seed holds its own)",
};

// ------------------------------------------------------------------ hover

export interface Hover {
  start: number;
  end: number;
  /** Markdown. */
  text: string;
}

/** What is under the cursor: a marker (who answers, the type, how often, its last measures), a name, an include. */
export function hover(a: Analysis, offset: number, last?: LastRun): Hover | undefined {
  const point = pointAt(a, offset);
  if (point) return { start: point.marker.span.start, end: point.marker.span.end, text: pointHover(a, point, last) };
  const at = tokenAt(a, offset);
  if (!at) return undefined;
  const { token } = at;
  const span = { start: token.start, end: token.end };
  if (token.kind === "directive") {
    const text = includeHover(a, token);
    return text ? { ...span, text } : undefined;
  }
  if (token.kind === "string") {
    const name = citedAt(token, offset);
    const d = name ? declaredAt(a, name, offset) : undefined;
    return d ? { ...span, text: declaredHover(d) } : undefined;
  }
  if (token.kind !== "name") return undefined;
  const before = nextCode(a, at.index, -1);
  const after = nextCode(a, at.index, 1);
  if (before?.text === ".") {
    const object = nextCode(a, a.tokens.indexOf(before), -1);
    if (object?.text === "env" && ENV[token.text]) return { ...span, text: `\`env.${token.text}\`: ${ENV[token.text]} · ${ENV_DOCS[token.text]}` };
    return undefined;
  }
  if (token.text === "env") return { ...span, text: `\`env\`: where the runbook runs: ${Object.keys(ENV).map((f) => `env.${f}`).join(", ")}` };
  if (after?.text === "(" && BUILTIN_DOCS[token.text] && !a.names.some((d) => d.name === token.text && d.kind === "function")) return { ...span, text: `\`${BUILTIN_DOCS[token.text]}\`` };
  if (KEYWORDS.has(token.text)) return undefined;
  if (DESIGN_WORDS[token.text] && inDesign(a, token.start)) return { ...span, text: `\`${DESIGN_WORDS[token.text]}\`` };
  const imported = a.checked?.imported.get(token.text);
  if (after?.text === "(" && imported && !a.names.some((d) => d.name === token.text && d.kind === "function")) {
    const child = a.checked!.uses.get(imported)!;
    const f = token.text === imported ? child.main : child.program.functions.find((x) => x.name === token.text);
    return f ? { ...span, text: `\`${typeText(f.returns)} ${token.text}(${f.params.map((p) => `${typeText(p.type)} ${p.name}`).join(", ")})\` · from ${basename(child.program.file)}` } : undefined;
  }
  const d = declaredAt(a, token.text, offset);
  return d ? { ...span, text: declaredHover(d, a) } : undefined;
}

/** The point (a marker, a text alone, a call to an included runbook) whose span has the offset: the innermost. */
function pointAt(a: Analysis, offset: number): Point | undefined {
  const inside = (a.checked?.points ?? []).filter((p) => p.marker.span.start <= offset && offset < p.marker.span.end);
  return inside.sort((x, y) => x.marker.span.end - x.marker.span.start - (y.marker.span.end - y.marker.span.start))[0];
}

function pointHover(a: Analysis, p: Point, last?: LastRun): string {
  const m = p.marker;
  const measure = last?.lines.find((l) => l.line === m.span.line);
  const measured = measure ? [`last run (${last!.when}): ${lensText(measure, last!.models.get(measure.line))}`] : [];
  if (m.kind === "call") {
    const n = p.runbook!.points;
    return [`**${m.callee}()** · runbook \`${basename(p.runbook!.file)}\` · ${n} point${n === 1 ? "" : "s"} where a model is asked`, `runs ${p.where}`, ...measured].join("\n\n");
  }
  const sign = m.kind === "task" ? "!" : "?";
  const model = pointModel(a, p);
  const who = p.voters
    ? `a vote of ${p.voters!.length}: ${p.voters!.map((v) => (a.checked?.models.vars[v] ? `\`${a.checked.models.vars[v]}\`` : `${v} (set as it runs)`)).join(", ")}; the answer more than half give`
    : `${model ? `\`${model}\`` : "the config's model"} (${p.who})`;
  const what = m.kind === "task" ? "task · its value is the model's last message" : `question · \`${tokenLabel(p.token)}\``;
  return [
    `**${markerSign(m)}("…")** ${what} · ${who}`,
    `runs ${p.where}`,
    ...(m.kind === "ask" && m.thread ? [`in the conversation \`${m.thread.name}\`: the turns before it go with the question, and its answer is the next one`] : []),
    ...(m.free ? [`_a text alone ${m.kind === "ask" ? "in a condition" : "as a line"}: read as ${sign}("…")_`] : []),
    ...measured,
  ].join("\n\n");
}

function declaredHover(d: Declared, a?: Analysis): string {
  if (d.kind === "struct") {
    const s = a?.checked?.structs.get(d.name);
    return `\`struct ${d.name} { ${s?.fields.map((f) => `${typeText(f.type)} ${f.name};`).join(" ") ?? "…"} }\``;
  }
  if (d.kind === "function") {
    const f = a?.program?.functions.find((x) => x.name === d.name);
    return f ? `\`${typeText(f.returns)} ${f.name}(${f.params.map((p) => `${typeText(p.type)} ${p.name}`).join(", ")})\`` : `\`${d.name}()\``;
  }
  const what =
    d.kind === "parameter" ? (d.func === "main" ? "a parameter of main, from the command line (name=value)" : `a parameter of ${d.func}()`)
    : d.kind === "item" ? "each item of the foreach"
    : d.type?.name === "thread" ? 'a conversation: each ?("…") in it goes with the turns before; it ends with its block'
    : d.kind === "global" ? "declared outside the functions"
    : d.type ? "a variable" : "a variable, of the type of its first value";
  return `\`${d.type ? `${typeText(d.type)} ` : ""}${d.name}\` · ${what}`;
}

function includeHover(a: Analysis, t: Lexeme): string | undefined {
  const u = a.program?.uses.find((x) => x.span.start === t.start);
  if (u) {
    const child = a.checked?.uses.get(u.name);
    return `runbook \`${u.path}\` · its main is \`${u.name}()\`${child ? ` · ${child.points.length} point${child.points.length === 1 ? "" : "s"} where a model is asked` : ""}`;
  }
  const inc = a.program?.includes.find((x) => x.span.start === t.start);
  if (!inc) return undefined;
  const skill = a.checked?.skills.find((s) => s.name === inc.name && s.section === inc.section);
  const where = inc.decisions ? "with the tasks, with what env.model writes and with the decisions" : "with the tasks and with what env.model writes (not with the decisions)";
  return `skill \`${inc.name}\`${inc.section ? `, section ${inc.section}` : ""}${skill ? ` · ~${approxTokens(skill.text)} tokens · ${skill.path}` : ""} · goes ${where}`;
}

// ------------------------------------------------------------------ completion

export interface Completion {
  label: string;
  kind: "keyword" | "type" | "function" | "variable" | "field" | "model" | "skill" | "file" | "value";
  detail?: string;
  /** What goes in, when it is not the label (a function with its parenthesis). */
  insert?: string;
}

/** What can be written at the cursor, and from where it replaces (the part of the word already typed). */
export function complete(a: Analysis, offset: number, ctx: LangContext = {}): { from: number; items: Completion[] } {
  const lineStart = a.source.lastIndexOf("\n", offset - 1) + 1;
  const before = a.source.slice(lineStart, offset);
  const word = /[\p{L}_][\p{L}\p{N}_]*$/u.exec(before)?.[0] ?? "";
  let m: RegExpExecArray | null;
  if ((m = /^\s*#include\s*<\s*([^>#]*)$/.exec(before))) return { from: offset - m[1]!.length, items: (ctx.skills ?? []).map((s) => ({ label: s.name, kind: "skill" as const, detail: s.path })) };
  if ((m = /^\s*#include\s*"([^"]*)$/.exec(before))) return { from: offset - m[1]!.length, items: runbookFiles(a.file) };
  if (insideText(before)) {
    const typed = /"([^"]*)$/.exec(before)![1]!;
    if (/(env\.(model|decide)\s*=\s*|model\s+[\p{L}_][\p{L}\p{N}_]*\s*=\s*)"[^"]*$/u.test(before))
      return { from: offset - typed.length, items: (ctx.models ?? []).map((r) => ({ label: r, kind: "model" as const })) };
    if (/env\.mode\s*=\s*"[^"]*$/.test(before)) return { from: offset - typed.length, items: ["default", "acceptEdits", "plan"].map((v) => ({ label: v, kind: "value" as const })) };
    if ((m = /\$([\p{L}_][\p{L}\p{N}_]*)?$/u.exec(before))) return { from: offset - (m[1]?.length ?? 0), items: variables(a, offset) };
    return { from: offset, items: [] };
  }
  if ((m = /\benv\.([\p{L}_]*)$/u.exec(before))) return { from: offset - m[1]!.length, items: Object.entries(ENV).map(([f, t]) => ({ label: f, kind: "field" as const, detail: `${t} · ${ENV_DOCS[f]}` })) };
  if ((m = /([\p{L}_][\p{L}\p{N}_]*)\.([\p{L}_]*)$/u.exec(before))) {
    const d = declaredAt(a, m[1]!, offset);
    const s = d?.type?.name === "struct" ? a.checked?.structs.get(d.type.struct!) : undefined;
    return { from: offset - m[2]!.length, items: s ? s.fields.map((f) => ({ label: f.name, kind: "field" as const, detail: typeText(f.type) })) : [] };
  }
  const items: Completion[] = [
    ...[...KEYWORDS].filter((k) => !TYPES.has(k) && !MARKER_WORDS[k]).map((k) => ({ label: k, kind: "keyword" as const })),
    ...Object.entries(MARKER_WORDS).map(([k, detail]) => ({ label: k, kind: "keyword" as const, detail })),
    ...Object.entries(DESIGN_WORDS).map(([k, detail]) => ({ label: k, kind: "keyword" as const, detail: `in a design: ${detail}` })),
    ...[...TYPES].map((t) => ({ label: t, kind: "type" as const })),
    ...(a.checked ? [...a.checked.structs.keys()].map((s) => ({ label: s, kind: "type" as const, detail: "struct" })) : []),
    ...Object.keys(BUILTINS).map((f) => ({ label: f, kind: "function" as const, detail: BUILTIN_DOCS[f], insert: `${f}(` })),
    ...(a.program?.functions ?? []).filter((f) => f.name !== "main").map((f) => ({ label: f.name, kind: "function" as const, detail: `${typeText(f.returns)} ${f.name}(…)`, insert: `${f.name}(` })),
    ...(a.checked ? [...a.checked.imported.entries()].map(([f, from]) => ({ label: f, kind: "function" as const, detail: `from ${basename(a.checked!.uses.get(from)!.program.file)}`, insert: `${f}(` })) : []),
    ...variables(a, offset),
    { label: "env", kind: "variable", detail: "where the runbook runs" },
  ];
  return { from: offset - word.length, items };
}

/** Whether the line before the cursor is inside a text: an odd number of quotes that are not escaped. */
function insideText(before: string): boolean {
  let open = false;
  for (let i = 0; i < before.length; i++) {
    if (before[i] === "\\") i++;
    else if (before[i] === '"') open = !open;
  }
  return open;
}

/** The variables seen at the cursor, the closest first. */
function variables(a: Analysis, offset: number): Completion[] {
  const seen = new Map<string, Declared>();
  for (const d of a.names)
    if (d.kind !== "function" && d.kind !== "struct" && d.seen[0] <= offset && offset <= d.seen[1] && d.at.start <= offset && (!seen.has(d.name) || seen.get(d.name)!.at.start < d.at.start)) seen.set(d.name, d);
  return [...seen.values()].map((d) => ({ label: d.name, kind: "variable" as const, detail: d.type ? typeText(d.type) : d.kind }));
}

/** The runbooks next to this one, for an #include "…". */
function runbookFiles(file: string): Completion[] {
  const dir = dirname(file);
  try {
    return readdirSync(dir)
      .filter((f) => isRunbookFile(f) && join(dir, f) !== file)
      .map((f) => ({ label: f, kind: "file" as const }));
  } catch {
    return [];
  }
}

/** The models a config names: each provider's default, the place to go on from, the model and the triage's. */
export function configModels(config: Config): string[] {
  const out = new Set<string>();
  for (const [name, location] of Object.entries(config.locations)) {
    if (isMachine(location))
      for (const [provider, p] of Object.entries(location.providers)) {
        out.add(`${name}/${provider}/`);
        if (p.model) out.add(`${name}/${provider}/${p.model}`);
      }
    else {
      out.add(`${name}/`);
      if (location.model) out.add(`${name}/${location.model}`);
    }
  }
  if (config.model) out.add(config.model);
  if (config.triage?.model) out.add(config.triage.model);
  return [...out];
}

/** The skills an #include can name from a folder: each <name>/SKILL.md in the folders the runbook looks in. */
export function skillsIn(folders: string[]): { name: string; path: string }[] {
  const out = new Map<string, string>();
  for (const dir of folders) {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      const path = join(dir, n, "SKILL.md");
      if (!out.has(n) && existsSync(path)) out.set(n, path);
    }
  }
  return [...out].map(([name, path]) => ({ name, path }));
}

// ------------------------------------------------------------------ definition

export interface Place {
  file: string;
  start: { line: number; col: number };
  end: { line: number; col: number };
}

/** Where a name is declared: a variable, a function (of this runbook or one it includes), a struct, an include's file. */
export function definition(a: Analysis, offset: number, ctx: LangContext = {}): Place | undefined {
  const at = tokenAt(a, offset);
  if (!at) return undefined;
  const { token } = at;
  const here = (s: Span): Place => ({ file: a.file, start: { line: s.line, col: s.col }, end: a.lines.at(s.end) });
  if (token.kind === "directive") {
    const u = a.program?.uses.find((x) => x.span.start === token.start);
    if (u) return top(resolvePath(dirname(a.file), u.path));
    const inc = a.program?.includes.find((x) => x.span.start === token.start);
    const skill = inc && ctx.options?.skill?.(inc.name);
    if (!skill) return undefined;
    const line = inc.section ? sectionLine(skill.text, inc.section) : 1;
    return { file: skill.path, start: { line, col: 1 }, end: { line, col: 1 } };
  }
  if (token.kind === "string") {
    const name = citedAt(token, offset);
    const d = name ? declaredAt(a, name, offset) : undefined;
    return d ? here(d.at) : undefined;
  }
  if (token.kind !== "name" || KEYWORDS.has(token.text)) return undefined;
  const local = a.names.find((d) => d.name === token.text && d.kind === "function");
  const imported = a.checked?.imported.get(token.text);
  if (!local && imported) {
    const child = a.checked!.uses.get(imported)!;
    const f = token.text === imported ? child.main : child.program.functions.find((x) => x.name === token.text);
    if (!f) return top(child.program.file);
    const lines = new Lines(child.program.source);
    return { file: child.program.file, start: { line: f.span.line, col: f.span.col }, end: lines.at(f.span.end) };
  }
  const d = declaredAt(a, token.text, offset);
  return d ? here(d.at) : undefined;
}

const top = (file: string): Place => ({ file, start: { line: 1, col: 1 }, end: { line: 1, col: 1 } });

/** The line of a skill's section heading, found as the check finds a section: without numbers, marks and accents. */
function sectionLine(text: string, section: string): number {
  const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/^[#\s\d.]+/, "").replace(/[`*_]/g, "").trim().toLowerCase();
  const want = plain(section);
  const i = text.split("\n").findIndex((l) => /^#{1,6}\s/.test(l) && plain(l).includes(want));
  return i >= 0 ? i + 1 : 1;
}

// ------------------------------------------------------------------ lenses: the trace's measures

/** A runbook's last run in the trace: when, each line's measures, and who answered each line. */
export interface LastRun {
  session: string;
  /** "30/11 21:38". */
  when: string;
  lines: LineMeasure[];
  models: Map<number, string>;
}

/** What a session's trace says of each runbook run in it: kept by the file's time, so a trace is read once. */
type RunSummary = { name: string; file?: string; ts: string; lines: LineMeasure[]; models: Record<string, Record<number, string>> };
const summaries = new Map<string, { mtime: number; runs: RunSummary[] }>();

function sessionRuns(dir: string, id: string): RunSummary[] {
  const path = join(dir, `${id}.jsonl`);
  let mtime = 0;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {
    return [];
  }
  const kept = summaries.get(path);
  if (kept && kept.mtime === mtime) return kept.runs;
  const runs: RunSummary[] = [];
  const started = new Map<string, string | undefined>();
  const models: Record<string, Record<number, string>> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    // only what a lens needs: the runbook events and who answered each line
    if (!line.includes('"runbook"')) continue;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.type === "runbook" && e.phase === "start") started.set(e.name as string, e.file as string | undefined);
    else if ((e.type === "decide" || e.type === "task") && typeof e.runbook === "string" && typeof e.line === "number" && typeof e.model === "string") (models[e.runbook] ??= {})[e.line] = e.model;
    else if (e.type === "runbook" && e.phase === "end" && Array.isArray(e.lines))
      runs.push({ name: e.name as string, file: started.get(e.name as string), ts: e.ts as string, lines: e.lines as LineMeasure[], models: structuredClone(models) });
  }
  summaries.set(path, { mtime, runs });
  return runs;
}

/**
 * The last run of a runbook file in the trace, among the latest sessions. The trace keeps the file as it was given,
 * relative to where it ran: it matches the end of the path.
 */
export function lastRun(sessionsDir: string, file: string, limit = 60): LastRun | undefined {
  const name = runbookName(file);
  const abs = resolvePath(file);
  for (const id of listSessions(sessionsDir, limit)) {
    const runs = sessionRuns(sessionsDir, id).filter((r) => r.name === name && r.file && (abs === resolvePath(r.file) || abs.endsWith(`/${r.file}`)));
    const r = runs.at(-1);
    if (!r) continue;
    const d = new Date(r.ts);
    const p = (n: number) => String(n).padStart(2, "0");
    const models = new Map(Object.entries(r.models[name] ?? {}).map(([l, m]) => [Number(l), m]));
    return { session: id, when: `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`, lines: r.lines.filter((l) => l.runbook === name), models };
  }
  return undefined;
}

/** The last real call of a line in the trace: the values it was asked with (its <var> blocks), who answered, when. */
export interface Asked {
  vars: Record<string, string>;
  model: string;
  when: string;
  /** What it answered, when the trace keeps it (a word, a number). */
  value?: unknown;
}

/** The last call of a line of a runbook file, among the latest sessions: to try the marker again with real values. */
export function lastAsked(sessionsDir: string, file: string, line: number, limit = 60): Asked | undefined {
  const name = runbookName(file);
  const abs = resolvePath(file);
  for (const id of listSessions(sessionsDir, limit)) {
    let found: Record<string, unknown> | undefined;
    let mine = false;
    let text = "";
    try {
      text = readFileSync(join(sessionsDir, `${id}.jsonl`), "utf8");
    } catch {
      continue;
    }
    for (const l of text.split("\n")) {
      if (!l.includes(`"${name}"`)) continue;
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(l);
      } catch {
        continue;
      }
      if (e.type === "runbook" && e.phase === "start" && e.name === name) {
        const f = e.file as string | undefined;
        mine = !!f && (abs === resolvePath(f) || abs.endsWith(`/${f}`));
      } else if (mine && e.type === "decide" && e.runbook === name && e.line === line) found = e;
    }
    if (!found) continue;
    const vars: Record<string, string> = {};
    for (const m of String(found.content ?? "").matchAll(/<var name="([^"]+)">([\s\S]*?)<\/var>/g)) vars[m[1]!] = m[2]!;
    const d = new Date(found.ts as string);
    const p = (n: number) => String(n).padStart(2, "0");
    return { vars, model: found.model as string, when: `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`, ...(found.value !== undefined && { value: found.value }) };
  }
  return undefined;
}

/** A line's measures in one line: qwen3:14b · 2× · 3.5s each · yes 1 · no 1. */
export function lensText(l: LineMeasure, model?: string): string {
  // a call to another runbook has no answers, only the inferences it made in all
  const answers = l.inferences !== undefined ? [`${l.inferences} inference${l.inferences === 1 ? "" : "s"}`] : Object.entries(l.answers)
    .sort((x, y) => y[1] - x[1])
    .map(([w, n]) => `${w.length > 20 ? w.slice(0, 19) + "…" : w} ${n}`);
  return [
    ...(model ? [shortModel(model)] : []),
    `${l.runs}×`,
    `${(l.ms / 1000 / l.runs).toFixed(1)}s each`,
    ...(answers.length > 3 ? [...answers.slice(0, 3), `+${answers.length - 3}`] : answers),
    ...(l.retried ? [`asked again ${l.retried}`] : []),
    ...(l.defaults ? [`?? ${l.defaults}`] : []),
    ...(l.costUsd ? [`$${l.costUsd.toFixed(3)}`] : []),
  ].join(" · ");
}

/** One lens per line that asked a model in the last run, above the line. */
export function lenses(last?: LastRun): { line: number; text: string }[] {
  return (last?.lines ?? []).map((l) => ({ line: l.line, text: lensText(l, last!.models.get(l.line)) }));
}

// ------------------------------------------------------------------ colors

export type Highlight = "comment" | "string" | "keyword" | "type" | "function" | "variable" | "property" | "number" | "macro" | "operator" | "question" | "task";

const OPERATORS = new Set(["==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "++", "--", "??", "=", "<", ">", "+", "-", "*", "/", "%"]);

/**
 * The colors of the text, by what each token is: the text of a question or of a task (a marker's, or a text alone in
 * a condition or as a line) apart from a plain text, so the eye sees where a model is asked.
 */
export function highlights(a: Analysis): { start: number; end: number; kind: Highlight }[] {
  const code = a.tokens.filter((t) => t.kind !== "space" && t.kind !== "comment");
  const marked = new Map<number, "question" | "task">();
  // a marker's text: the texts right after ?( or !(
  for (let i = 0; i < code.length; i++) {
    const t = code[i]!;
    if ((t.kind === "ask" || t.kind === "task") && code[i + 1]?.text === "(")
      for (let k = i + 2; code[k]?.kind === "string"; k++) marked.set(code[k]!.start, t.kind === "ask" ? "question" : "task");
  }
  // a text alone where a condition or a line goes
  for (const p of a.checked?.points ?? []) {
    const m = p.marker;
    if (m.kind === "call" || !m.free) continue;
    for (const t of code) if (t.kind === "string" && t.start >= m.span.start && t.end <= m.span.end) marked.set(t.start, m.kind === "ask" ? "question" : "task");
  }
  const structs = new Set(a.checked?.structs.keys() ?? a.program?.structs.map((s) => s.name) ?? []);
  const out: { start: number; end: number; kind: Highlight }[] = [];
  for (let i = 0; i < code.length; i++) {
    const t = code[i]!;
    const kind = ((): Highlight | undefined => {
      switch (t.kind) {
        case "string":
          return marked.get(t.start) ?? "string";
        case "number":
        case "duration":
          return "number";
        case "directive":
          return "macro";
        case "ask":
        case "task":
          return "keyword";
        case "punct":
          return OPERATORS.has(t.text) ? "operator" : undefined;
        case "name": {
          const before = code[i - 1];
          // a field after the dot can be a word of the language: env.model
          if (before?.text === ".") return "property";
          if (TYPES.has(t.text) || t.text === "struct" || structs.has(t.text)) return "type";
          if (KEYWORDS.has(t.text)) return "keyword";
          if ((t.text === "think" || t.text === "from") && before?.text === ")") return "keyword";
          if (t.text === "orders" && code[i + 1]?.kind === "number") return "keyword";
          if ((t.text === "exclude" || t.text === "repeat") && inDesign(a, t.start)) return "keyword";
          if (code[i + 1]?.text === "(") return "function";
          return "variable";
        }
      }
      return undefined;
    })();
    if (kind) out.push({ start: t.start, end: t.end, kind });
  }
  // the comments, line by line: an editor's token does not cross a line
  for (const t of a.tokens)
    if (t.kind === "comment") {
      let from = t.start;
      for (let k = t.start; k <= t.end; k++)
        if (k === t.end || a.source[k] === "\n") {
          if (k > from) out.push({ start: from, end: k, kind: "comment" });
          from = k + 1;
        }
    }
  return out.sort((x, y) => x.start - y.start);
}

