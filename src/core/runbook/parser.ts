/**
 * The runbook language (docs/kli.md, "Runbooks"): C's structure, natural language inside the AI markers. A lexer that
 * loses nothing (spaces and comments are tokens too, so the tokens put together give the text back as it was: the
 * editor and the page will depend on it) and a recursive-descent parser, written by hand, that keeps where each node
 * is.
 */

/** Where a node is: offsets in the text, and the line and column (from 1) where it starts. */
export interface Span {
  start: number;
  end: number;
  line: number;
  col: number;
}

export class RunbookError extends Error {
  override name = "RunbookError";
  constructor(
    message: string,
    readonly at?: Span,
    /** Another runbook's file and text, when the problem is in one it includes or runs. */
    readonly where?: { file: string; source: string },
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ the tree

export type BaseType = "bool" | "int" | "num" | "text" | "list" | "model" | "void" | "struct" | "factor" | "design" | "thread";

export interface TypeRef {
  name: BaseType;
  /** list<T>. */
  of?: TypeRef;
  /** A struct's name, when the type is one. */
  struct?: string;
  /** int(0..10), num(0..1). */
  min?: number;
  max?: number;
  span: Span;
}

/** A piece of a marker's question: text as written, a `$name` (its value goes in a <var> block) or a `${…}` (inline). */
export type QuestionPart = { text: string } | { ref: string; expr: Expr } | { inline: Expr };

/** An `ex:` line: the value the example puts in the question, and its answer. */
export interface Example {
  input: string;
  answer: string;
  span: Span;
}

export type Expr =
  | { kind: "literal"; value: boolean | number; span: Span }
  /** `paren`: a text alone in parentheses, ("…"), which is a marker without its sign wherever it is not a condition. */
  | { kind: "text"; parts: (string | Expr)[]; paren?: boolean; span: Span }
  | { kind: "list"; items: Expr[]; span: Span }
  | { kind: "name"; name: string; span: Span }
  | { kind: "member"; object: Expr; field: string; span: Span }
  | { kind: "index"; object: Expr; index: Expr; span: Span }
  /** `orElse`: only after pulse(), the value when its source gives no seed (pulse("lab") ?? pulse("nist")). */
  | { kind: "call"; callee: string; args: Expr[]; orElse?: Expr; span: Span }
  | { kind: "unary"; op: "not" | "-"; operand: Expr; span: Span }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr; span: Span }
  | Ask
  | Task;

export type BinaryOp = "or" | "and" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "+" | "-" | "*" | "/" | "%";

/**
 * `?("…")`, or `?name("…")` with a model of its own, or `?[a, b, c]("…")`, a vote of models; `think` after it asks for
 * reasoning first; `?? value` is what it is worth when no answer can be read (or, in a vote, when no answer has a
 * majority).
 */
export interface Ask {
  kind: "ask";
  model?: string;
  /** `?[a, b, c]("…")`: the model variables that vote, in order; the answer is the one more than half of them gave. */
  voters?: string[];
  parts: QuestionPart[];
  examples: Example[];
  think?: boolean;
  /** `from list`: the answer is one of the list's items, known only as it runs (files, runbooks). */
  from?: Expr;
  /**
   * `orders 4`: asked once in each of 4 orders of its options (a from list's, a switch's cases, a joint
   * measurement's), as the rows of a Latin square; the answer is the one most orders gave.
   */
  orders?: number;
  /** `in t`: the question goes on in the conversation of `thread t;`, after the turns it has so far. */
  thread?: { name: string; span: Span };
  orElse?: Expr;
  /** A text alone where a condition goes (`if ("…")`): the free line, read as ?("…"). */
  free?: boolean;
  span: Span;
}

/** A marker's sign as written, without its text: `?`, `?forte`, `?[a, b, c]`, `!`, `!forte`. */
export function markerSign(m: Ask | Task): string {
  if (m.kind === "ask" && m.voters) return `?[${m.voters.join(", ")}]`;
  return `${m.kind === "task" ? "!" : "?"}${m.model ?? ""}`;
}

/** `!("…")`, or `!name("…")`: a task, done with the tools in the folder; its value is the model's last message. */
export interface Task {
  kind: "task";
  model?: string;
  parts: QuestionPart[];
  /** A text alone as a line (`"…";`): the free line, read as !("…"). */
  free?: boolean;
  span: Span;
}

/** `struct Name { type field; … };` */
export interface StructDecl {
  name: string;
  fields: { name: string; type: TypeRef; span: Span }[];
  span: Span;
}

/**
 * `#include <skill>`: the skill's SKILL.md goes with the tasks and with what env.model writes; `<skill#section>` only
 * that section; `for decisions` also with the decisions of env.decide (only a section: a whole skill made the small
 * models worse at them).
 */
export interface Include {
  name: string;
  section?: string;
  decisions: boolean;
  span: Span;
}

/** `#include "achar-codigo.runbook"`: another runbook, whose main becomes a function named after the file (achar_codigo). */
export interface Uses {
  /** As written, relative to the file that includes it. */
  path: string;
  /** The function its main becomes. */
  name: string;
  span: Span;
}

/** A runbook's file ends in .runbook or .rb (decided on 14/12/2026; .c would be C's). */
export const RUNBOOK_EXTENSIONS = [".runbook", ".rb"] as const;

/** Whether a path names a runbook's file: it ends in .runbook or .rb. */
export function isRunbookFile(path: string): boolean {
  return RUNBOOK_EXTENSIONS.some((x) => path.endsWith(x));
}

/** A runbook's name: its file's, without the folder and the extension (ola.rb and ola.runbook are ola). */
export function runbookName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.(runbook|rb)$/, "");
}

/**
 * Whether a text reads as a runbook and not as Ruby, which also ends in .rb: it has a main() with a type of the
 * language before it (text main(…), void main(), list<text> main(), or a struct the file declares). What finds
 * runbooks in a folder that is not only theirs (the runbookbuilder, the VS Code extension) asks this of a .rb.
 */
export function looksLikeRunbook(source: string): boolean {
  const structs = [...source.matchAll(/^\s*struct\s+([\p{L}_][\p{L}\p{N}_]*)/gmu)].map((m) => m[1]!);
  const types = ["bool", "int", "num", "text", "model", "void", "list", ...structs].join("|");
  return new RegExp(`^\\s*(?:${types})(?:\\s*\\([^)\\n]*\\)|\\s*<[^>\\n]*>)?\\s+main\\s*\\(`, "mu").test(source);
}

/** The function a runbook's main becomes when another includes it: its file's name, with - and . as _. */
export function runbookFunction(path: string): string {
  return runbookName(path).replace(/[^\p{L}\p{N}_]/gu, "_");
}

export type Stmt =
  | { kind: "var"; type: TypeRef; name: string; init?: Expr; span: Span }
  | { kind: "assign"; target: Expr; op: "=" | "+=" | "-=" | "*=" | "/="; value: Expr; span: Span }
  | { kind: "step"; target: Expr; op: "++" | "--"; span: Span }
  | { kind: "expr"; expr: Expr; span: Span }
  | { kind: "block"; body: Stmt[]; span: Span }
  | { kind: "if"; cond: Expr; then: Stmt; else?: Stmt; span: Span }
  | { kind: "while"; cond: Expr; body: Stmt; span: Span }
  | { kind: "do"; body: Stmt; cond: Expr; span: Span }
  | { kind: "for"; init?: Stmt; cond?: Expr; step?: Stmt; body: Stmt; span: Span }
  /**
   * `parallel foreach (x in list)`: the items run at the same time, as many as the slots of the servers they ask; a
   * variable from outside only takes `+=`, `-=`, `*=`, `/=`, `++` and `--`, applied in the list's order at the end.
   */
  | { kind: "foreach"; name: string; type?: TypeRef; list: Expr; body: Stmt; parallel?: boolean; span: Span }
  | { kind: "switch"; subject: Expr; cases: Case[]; span: Span }
  /** `(tipo, urgente) = ?("…");`: one answer, chosen among the combinations, gives each variable its value. */
  | { kind: "joint"; targets: { name: string; span: Span }[]; value: Ask; span: Span }
  /**
   * `superpose (?("…")) { case "a": … case "b": … } collapse ?("…");`: every case runs, each a world of its own (the
   * variables as they were, a copy of the folder when it works in it), and the question after collapse sees what
   * each did and chooses the one that stays.
   */
  | { kind: "superpose"; subject: Ask; cases: Case[]; judge: Ask; span: Span }
  | Design
  | { kind: "break" | "continue"; span: Span }
  | { kind: "return"; value?: Expr; span: Span };

/**
 * `design d = pairwise(intencao, tom) exclude (intencao == "agradecer" and tom == "irritado") repeat 5;`: the cases
 * that cover the factors as `how` says, without the combinations an exclude takes out, each run `repeat` times, in an
 * order the seed draws. Each case is a record with a field per factor (its level), `case` and `repeat`.
 */
export interface Design {
  kind: "design";
  name: string;
  /** product, pairwise, cover, latin or stratified, as written (the check says when it is none of them). */
  how: string;
  /** cover's strength t, stratified's number of cases: the first argument. */
  size?: Expr;
  factors: { name: string; span: Span }[];
  excludes: Expr[];
  repeat?: Expr;
  type: TypeRef;
  span: Span;
}

/** `case "a": case "b":` share a body; a body without `break` goes on into the next, as in C. */
export interface Case {
  labels: (string | number)[];
  isDefault: boolean;
  body: Stmt[];
  span: Span;
}

export interface Param {
  name: string;
  type: TypeRef;
  default?: Expr;
  span: Span;
}

export interface Func {
  name: string;
  returns: TypeRef;
  params: Param[];
  body: Stmt;
  span: Span;
}

export interface Program {
  file: string;
  source: string;
  includes: Include[];
  /** The runbooks it includes. */
  uses: Uses[];
  structs: StructDecl[];
  functions: Func[];
  /** Declarations outside the functions (`model forte = "…";`), run before main. */
  globals: Stmt[];
  /** Every token, spaces and comments included: put together, the text as it was. */
  tokens: Token[];
}

// ------------------------------------------------------------------ the lexer

export type TokenKind = "space" | "comment" | "name" | "number" | "duration" | "string" | "ask" | "task" | "directive" | "punct";

export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
  end: number;
  /** A marker's model (`?forte(`): its text comes in the parentheses after it. */
  model?: string;
  /** A vote's models (`?[a, b, c](`), each with where its name is. */
  voters?: { name: string; start: number; end: number }[];
  /** A duration's value in milliseconds. */
  ms?: number;
}

const NAME = /[\p{L}_][\p{L}\p{N}_]*/uy;
const NUMBER = /\d+(?:\.\d+)?(ms|min|s|h)?(?![\p{L}\p{N}_])/uy;
const UNITS: Record<string, number> = { ms: 1, s: 1000, min: 60_000, h: 3_600_000 };
const PUNCTS = ["??", "..", "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "++", "--", "&&", "||", "(", ")", "{", "}", "[", "]", ",", ";", ":", ".", "<", ">", "=", "+", "-", "*", "/", "%", "!", "?"];

/** Line and column (from 1) of each offset, found by the line starts. */
export class Lines {
  private readonly starts: number[] = [0];
  constructor(source: string) {
    for (let i = 0; i < source.length; i++) if (source[i] === "\n") this.starts.push(i + 1);
  }
  at(offset: number): { line: number; col: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - this.starts[lo]! + 1 };
  }
  span(start: number, end: number): Span {
    return { start, end, ...this.at(start) };
  }
}

/** The tokens of `source` between `from` and `to`, spaces and comments included. */
export function lex(source: string, from = 0, to = source.length, lines = new Lines(source)): Token[] {
  const tokens: Token[] = [];
  const fail = (message: string, at: number, end = at + 1): never => {
    throw new RunbookError(message, lines.span(at, end));
  };
  let i = from;
  const push = (kind: TokenKind, end: number, extra: Partial<Token> = {}) => {
    tokens.push({ kind, text: source.slice(i, end), start: i, end, ...extra });
    i = end;
  };
  /** A marker: the sign and the model's name (`?`, `?forte`); its text comes in the parentheses after it. */
  const marker = (kind: "ask" | "task", sign: string) => {
    NAME.lastIndex = i + 1;
    const name = source[i + 1] === "(" || source[i + 1] === "{" ? undefined : NAME.exec(source)?.[0];
    const after = i + 1 + (name?.length ?? 0);
    if (source[after] === "{") fail(`write ${sign}${name ?? ""}("…"): a marker's text goes in quotes, as any text (the ${sign}{ } form changed in Kli 0.7)`, i, after + 1);
    push(kind, after, { ...(name && { model: name }) });
  };
  while (i < to) {
    const c = source[i]!;
    const next = source[i + 1];
    if (/\s/.test(c)) {
      let end = i;
      while (end < to && /\s/.test(source[end]!)) end++;
      push("space", end);
    } else if (c === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      push("comment", end < 0 || end > to ? to : end);
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0 || end + 2 > to) fail("this /* has no closing */", i, i + 2);
      push("comment", end + 2);
    } else if (c === "#") {
      // a comment after it is a comment: #include <x>   // why
      const ends = [source.indexOf("\n", i), source.indexOf("//", i), to].filter((e) => e >= 0 && e <= to);
      let end = Math.min(...ends);
      while (end > i && /\s/.test(source[end - 1]!)) end--;
      push("directive", end);
    } else if (/\d/.test(c)) {
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(source);
      if (!m) fail("a number followed by letters: a duration is written 10s, 5min, 2h or 300ms", i);
      const unit = m![1];
      push(unit ? "duration" : "number", i + m![0].length, unit ? { ms: Number(m![0].slice(0, -unit.length)) * UNITS[unit]! } : {});
    } else if (c === '"') push("string", textEnd(source, i, to, fail));
    else if (c === "$") fail('a $ cites a value inside a text ("… $doc …"); a question or a task in words goes in quotes: if ("…"), "…";', i);
    else if ((c === "?" || c === "!") && next === "[" && voteEnd(source, i + 1) !== undefined) {
      const end = voteEnd(source, i + 1)!;
      if (c === "!") fail('a vote is a question\'s, ?[a, b, c]("…"): a task is done by one model', i, end);
      if (source[end] === "{") fail('write ?[a, b, c]("…"): a vote\'s text goes in quotes, as any text (the ?[…]{ } form changed in Kli 0.7)', i, end + 1);
      const voters = [...source.slice(i + 2, end - 1).matchAll(/[\p{L}_][\p{L}\p{N}_]*/gu)].map((m) => ({ name: m[0], start: i + 2 + m.index!, end: i + 2 + m.index! + m[0].length }));
      push("ask", end, { voters });
    } else if (c === "?" && next !== "?" && isMarker(source, i + 1)) marker("ask", "?");
    else if (c === "!" && isMarker(source, i + 1)) marker("task", "!");
    else if (/[\p{L}_]/u.test(c)) {
      NAME.lastIndex = i;
      push("name", i + NAME.exec(source)![0].length);
    } else {
      const p = PUNCTS.find((p) => source.startsWith(p, i));
      if (!p) fail(`unexpected character ${JSON.stringify(c)}`, i);
      push("punct", i + p!.length);
    }
  }
  return tokens;
}

/**
 * Where the text that opens at `open` ends, after its closing quote. A ${…} inside it is skipped whole, with the texts
 * in it: "${join(l, "+")}" is one text.
 */
function textEnd(source: string, open: number, to: number, fail: (message: string, at: number, end?: number) => never): number {
  let k = open + 1;
  while (k < to && source[k] !== '"') {
    if (source[k] === "\n") fail("this text has no closing quote on its line", open, k);
    if (source[k] === "\\") k += 2;
    else if (source[k] === "$" && source[k + 1] === "{") {
      let depth = 0;
      for (k++; k < to; k++) {
        if (source[k] === '"') k = textEnd(source, k, to, fail) - 1;
        else if (source[k] === "\n") fail("this text has no closing quote on its line", open, k);
        else if (source[k] === "{") depth++;
        else if (source[k] === "}" && --depth === 0) break;
      }
      k++;
    } else k++;
  }
  if (k >= to) fail("this text has no closing quote", open);
  return k + 1;
}

/** After a ? or a !: a parenthesis, or a name right before one (`?forte(`); a brace is the old form, said as such. */
/** A vote's models in brackets, `[a, b, c]` at `at`, before its text's ( (or the old {): where the ] ends, if it is one. */
const VOTE = /\[\s*[\p{L}_][\p{L}\p{N}_]*(?:\s*,\s*[\p{L}_][\p{L}\p{N}_]*)*\s*\](?=[({])/uy;
function voteEnd(source: string, at: number): number | undefined {
  VOTE.lastIndex = at;
  const m = VOTE.exec(source);
  return m ? at + m[0].length : undefined;
}

function isMarker(source: string, at: number): boolean {
  if (source[at] === "(" || source[at] === "{") return true;
  NAME.lastIndex = at;
  const name = NAME.exec(source);
  return !!name && (source[at + name[0].length] === "(" || source[at + name[0].length] === "{");
}

// ------------------------------------------------------------------ the parser

/** The language's types and words: a name is never one of them (the editor colors and completes them too). */
export const TYPES = new Set<string>(["bool", "int", "num", "text", "list", "model", "void", "factor", "design", "thread"]);
export const KEYWORDS = new Set<string>([...TYPES, "struct", "if", "else", "while", "do", "for", "foreach", "in", "switch", "case", "default", "break", "continue", "return", "true", "false", "and", "or", "not", "superpose", "collapse", "parallel"]);

/** Reads a runbook. `file` is only for the messages. */
export function parseRunbook(source: string, file = "runbook"): Program {
  const lines = new Lines(source);
  const tokens = lex(source, 0, source.length, lines);
  // a struct's name is a type anywhere in the file, before or after its declaration
  const code = tokens.filter((t) => t.kind !== "space" && t.kind !== "comment");
  const structs = new Set(code.flatMap((t, k) => (t.kind === "name" && t.text === "struct" && code[k + 1]?.kind === "name" ? [code[k + 1]!.text] : [])));
  const p = new Parser(source, tokens, lines, structs);
  const program: Program = { file, source, includes: [], uses: [], structs: [], functions: [], globals: [], tokens };
  while (!p.done()) {
    const t = p.peek();
    if (t.kind === "directive") {
      const inc = p.include(t);
      if ("path" in inc) program.uses.push(inc);
      else program.includes.push(inc);
      continue;
    }
    if (p.eat("struct")) {
      program.structs.push(p.struct(t));
      continue;
    }
    if (p.at("superpose")) p.fail("superpose goes inside a function", t);
    if (p.at("parallel")) p.fail("parallel foreach goes inside a function", t);
    if (!p.declares()) p.fail("expected a function (text main() { … }), a struct or a declaration (model forte = \"…\";)", t);
    const type = p.type();
    const name = p.name("a name");
    if (p.at("(")) program.functions.push(p.func(type, name));
    else {
      program.globals.push(p.declaration(type, name));
      p.expect(";");
    }
  }
  return program;
}

const TASK_THREAD = 'a task is not part of a conversation: in t is for a question that gives a text, ?("…") in t; give the task what came before in a variable ($x)';

class Parser {
  private i = 0;
  private readonly tokens: Token[];
  /** The texts written as such ("…", or texts side by side), with their tokens: one alone in a condition or as a line is a free line. */
  private readonly literals = new WeakMap<Expr, Token[]>();

  constructor(
    private readonly source: string,
    all: Token[],
    private readonly lines: Lines,
    private readonly structs = new Set<string>(),
  ) {
    this.tokens = all.filter((t) => t.kind !== "space" && t.kind !== "comment");
  }

  /** A type's name: one of the language's, or a struct's (of this file, or of a runbook it includes: the check says). */
  isType(t: Token): boolean {
    return t.kind === "name" && (TYPES.has(t.text) || this.structs.has(t.text) || !KEYWORDS.has(t.text));
  }

  /**
   * What comes is a declaration: a type of the language, or, as in C, two names in a row (`Divergencia d`, a struct
   * this file declares or one from a runbook it includes).
   */
  declares(): boolean {
    const t = this.peek();
    if (t.kind !== "name") return false;
    if (TYPES.has(t.text)) return true;
    const next = this.peek(1);
    return !KEYWORDS.has(t.text) && next.kind === "name" && !KEYWORDS.has(next.text) && next.text !== "in";
  }

  /** `#include <skill>`, `#include <skill#section>`, with `for decisions` after it; `#include "x.runbook"`. */
  include(t: Token): Include | Uses {
    this.i++;
    const span = this.lines.span(t.start, t.end);
    const text = t.text.trim();
    if (!/^#include\b/.test(text)) this.fail(`unknown directive ${text.split(/\s/)[0]}: the one there is is #include`, t);
    if (/^#include\s*"/.test(text)) {
      const m = /^#include\s*"([^"]+)"$/.exec(text);
      if (!m) this.fail('#include of a runbook: #include "name.runbook", with the path in quotes', t);
      const path = m![1]!;
      if (!isRunbookFile(path)) this.fail(`#include "${path}": a runbook's file ends in .runbook or .rb (a skill goes in <>: #include <name>)`, t);
      const name = runbookFunction(path);
      if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) || KEYWORDS.has(name)) this.fail(`#include "${path}" would be the function ${name}(), which is not a name: rename the file`, t);
      return { path, name, span };
    }
    const m = /^#include\s*<\s*([\p{L}\p{N}_.-]+)\s*(?:#\s*([^>]*?)\s*)?>\s*(for\s+decisions)?$/u.exec(text);
    if (!m) this.fail("#include takes a skill: #include <name>, #include <name#section>, #include <name#section> for decisions", t);
    const [, name, section, decisions] = m!;
    if (section === "") this.fail("the section after # is empty: #include <name#section>", t);
    if (decisions && !section)
      this.fail("for decisions takes a section: #include <name#section> for decisions (a whole skill made the small models worse at yes or no)", t);
    return { name: name!, ...(section && { section }), decisions: !!decisions, span };
  }

  /** `struct Name { type field; … };` (after the word struct). */
  struct(t: Token): StructDecl {
    const name = this.name("the struct's name");
    this.expect("{", `to open struct ${name}`);
    const fields: StructDecl["fields"] = [];
    while (!this.eat("}")) {
      if (this.done()) this.fail(`struct ${name} has no closing }`, t);
      const f = this.peek();
      const type = this.type();
      const field = this.name("the field's name");
      if (fields.some((x) => x.name === field)) this.fail(`struct ${name} has ${field} twice`, f);
      this.expect(";");
      fields.push({ name: field, type, span: this.spanFrom(f.start) });
    }
    this.expect(";", `after the } of struct ${name}, as in C`);
    if (!fields.length) this.fail(`struct ${name} has no fields`, t);
    return { name, fields, span: this.spanFrom(t.start) };
  }

  done(): boolean {
    return this.i >= this.tokens.length;
  }

  peek(k = 0): Token {
    const t = this.tokens[this.i + k];
    if (t) return t;
    const end = this.source.length;
    return { kind: "punct", text: "", start: end, end };
  }

  fail(message: string, t: Token = this.peek()): never {
    throw new RunbookError(message, this.lines.span(t.start, Math.max(t.end, t.start + 1)));
  }

  /** The token is this punctuation or this word (not a string or a marker that happens to read the same). */
  at(text: string, k = 0): boolean {
    const t = this.peek(k);
    return (t.kind === "punct" || t.kind === "name") && t.text === text;
  }

  eat(text: string): boolean {
    if (!this.at(text)) return false;
    this.i++;
    return true;
  }

  expect(text: string, why?: string): Token {
    const t = this.peek();
    if (!this.at(text)) this.fail(`expected ${text}${why ? ` ${why}` : ""}${t.text ? ` before ${t.text.length > 20 ? t.text.slice(0, 20) + "…" : t.text}` : " at the end"}`, t);
    this.i++;
    return t;
  }

  name(what: string): string {
    const t = this.peek();
    if (t.kind !== "name" || KEYWORDS.has(t.text)) this.fail(`expected ${what}${t.text ? `, found ${t.text}` : ""}`, t);
    this.i++;
    return t.text;
  }

  private spanFrom(start: number): Span {
    const last = this.tokens[this.i - 1];
    return this.lines.span(start, last ? last.end : start);
  }

  type(): TypeRef {
    const t = this.peek();
    if (!this.isType(t)) this.fail("expected a type (bool, int, num, text, list, model, or a struct)", t);
    this.i++;
    if (!TYPES.has(t.text)) return { name: "struct", struct: t.text, span: this.spanFrom(t.start) };
    const name = t.text as BaseType;
    const ref: TypeRef = { name, span: this.spanFrom(t.start) };
    if ((name === "int" || name === "num") && this.at("(")) {
      this.i++;
      ref.min = this.signedNumber();
      this.expect("..", "between the two ends of the range (int(0..10))");
      ref.max = this.signedNumber();
      this.expect(")");
      if (ref.min > ref.max) this.fail(`the range ${ref.min}..${ref.max} is empty`, t);
    } else if (name === "list" && this.at("<")) {
      this.i++;
      ref.of = this.type();
      this.expect(">");
    }
    ref.span = this.spanFrom(t.start);
    return ref;
  }

  private signedNumber(): number {
    const minus = this.eat("-");
    const t = this.peek();
    if (t.kind !== "number") this.fail("expected a number", t);
    this.i++;
    return (minus ? -1 : 1) * Number(t.text);
  }

  func(returns: TypeRef, name: string): Func {
    const start = returns.span.start;
    this.expect("(");
    const params: Param[] = [];
    while (!this.at(")")) {
      const t = this.peek();
      const type = this.type();
      const pname = this.name("the parameter's name");
      const param: Param = { name: pname, type, span: this.spanFrom(t.start) };
      if (this.eat("=")) param.default = this.expr();
      param.span = this.spanFrom(t.start);
      params.push(param);
      if (!this.eat(",")) break;
    }
    this.expect(")");
    if (!this.at("{")) this.fail(`expected { to open the body of ${name}()`);
    const body = this.statement();
    return { name, returns, params, body, span: this.spanFrom(start) };
  }

  declaration(type: TypeRef, name: string): Stmt {
    if (type.name === "design") return this.design(type, name);
    const init = this.eat("=") ? this.expr() : undefined;
    return { kind: "var", type, name, ...(init && { init }), span: this.spanFrom(type.span.start) };
  }

  /**
   * `design d = how(…) exclude (…) repeat k` (after its type and name): the generator, then any excludes and the
   * repeat, in any order. The generator's arguments are factors by name; cover and stratified take a number first.
   */
  private design(type: TypeRef, name: string): Design {
    const t = this.peek();
    if (!this.eat("=")) this.fail(`a design says how it covers its factors: design ${name} = pairwise(a, b);`, t);
    const g = this.peek();
    const how = this.name("how the design covers its factors: product, pairwise, cover, latin or stratified");
    this.expect("(", `after ${how}: ${how}(the factors)`);
    const sized = how === "cover" || how === "stratified";
    let size: Expr | undefined;
    if (sized) {
      size = this.expr();
      if (!this.eat(",")) this.fail(how === "cover" ? "cover takes the strength and the factors: cover(3, a, b, c)" : "stratified takes how many cases and the factors: stratified(20, a, b)", this.peek());
    }
    const factors: Design["factors"] = [];
    while (!this.at(")")) {
      const f = this.peek();
      if (f.kind !== "name" || KEYWORDS.has(f.text) || this.peek(1).text === "(" || this.peek(1).text === "[" || this.peek(1).text === ".")
        this.fail(`${how} takes factors by name: declare them with factor x = [ … ]; and write ${how}(${sized ? "n, " : ""}x, y)`, f);
      factors.push({ name: this.name("a factor"), span: this.spanFrom(f.start) });
      if (!this.eat(",")) break;
    }
    this.expect(")", `to close ${how}(…)`);
    if (!factors.length) this.fail(`${how}() takes the factors it covers`, g);
    const excludes: Expr[] = [];
    let repeat: Expr | undefined;
    for (;;) {
      const w = this.peek();
      if (this.eat("exclude")) {
        this.expect("(", 'after exclude: exclude (tom == "seco" and tamanho == "longo")');
        excludes.push(this.expr());
        this.expect(")", "to close exclude (…)");
      } else if (this.eat("repeat")) {
        if (repeat) this.fail("a design repeats once: repeat k, with k the times each case runs", w);
        repeat = this.expr();
      } else break;
    }
    return { kind: "design", name, how, ...(size && { size }), factors, excludes, ...(repeat && { repeat }), type, span: this.spanFrom(type.span.start) };
  }

  statement(): Stmt {
    const t = this.peek();
    const start = t.start;
    const first = this.i;
    // three words in a row are never code (R r is a declaration): a task in words, without its quotes
    if ([0, 1, 2].every((k) => this.peek(k).kind === "name" && !KEYWORDS.has(this.peek(k).text)))
      this.fail('a line in words is a task: write it in quotes, "…";', t);
    if (t.kind === "directive") this.fail("#include goes at the top of the file, outside the functions", t);
    if (this.at("struct")) this.fail("a struct is declared at the top of the file, outside the functions", t);
    if (this.at("{")) {
      this.i++;
      const body: Stmt[] = [];
      while (!this.at("}")) {
        if (this.done()) this.fail("this { has no closing }", t);
        body.push(this.statement());
      }
      this.i++;
      return { kind: "block", body, span: this.spanFrom(start) };
    }
    if (this.eat("if")) {
      const cond = this.condition("if");
      const then = this.statement();
      const otherwise = this.eat("else") ? this.statement() : undefined;
      return { kind: "if", cond, then, ...(otherwise && { else: otherwise }), span: this.spanFrom(start) };
    }
    if (this.eat("while")) {
      const cond = this.condition("while");
      return { kind: "while", cond, body: this.statement(), span: this.spanFrom(start) };
    }
    if (this.eat("do")) {
      const body = this.statement();
      this.expect("while", "after the body of do");
      const cond = this.condition("while");
      this.expect(";");
      return { kind: "do", body, cond, span: this.spanFrom(start) };
    }
    if (this.eat("for")) {
      this.expect("(");
      const init = this.at(";") ? undefined : this.simple();
      this.expect(";");
      const cond = this.at(";") ? undefined : this.asked(this.expr());
      this.expect(";");
      const step = this.at(")") ? undefined : this.simple();
      this.expect(")");
      return { kind: "for", ...(init && { init }), ...(cond && { cond }), ...(step && { step }), body: this.statement(), span: this.spanFrom(start) };
    }
    const parallel = this.eat("parallel");
    if (parallel && !this.at("foreach")) this.fail("parallel goes before a foreach: parallel foreach (x in list) { … }", t);
    if (this.eat("foreach")) {
      this.expect("(");
      const type = this.declares() ? this.type() : undefined;
      const name = this.name("the name of each item (foreach (x in list))");
      this.expect("in");
      const list = this.expr();
      this.expect(")");
      return { kind: "foreach", name, ...(type && { type }), list, body: this.statement(), ...(parallel && { parallel }), span: this.spanFrom(start) };
    }
    if (this.eat("switch")) return this.switchBody(start);
    if (this.eat("superpose")) return this.superpose(start);
    if (this.at("collapse")) this.fail('collapse goes after the } of a superpose: superpose (?("…")) { case "a": … } collapse ?("which is right?");', t);
    // (a, b) = ?("…"): C has no comma operator, so a name and a comma after a parenthesis are a joint measurement
    if (this.at("(") && this.peek(1).kind === "name" && !KEYWORDS.has(this.peek(1).text) && this.at(",", 2)) return this.joint(start);
    if (this.eat("break") || this.eat("continue")) {
      this.expect(";");
      return { kind: t.text as "break" | "continue", span: this.spanFrom(start) };
    }
    if (this.eat("return")) {
      const value = this.at(";") ? undefined : this.expr();
      this.expect(";");
      return { kind: "return", ...(value && { value }), span: this.spanFrom(start) };
    }
    if (this.at("case") || this.at("default")) this.fail(`${t.text} goes inside a switch`, t);
    const s = this.simple();
    if (s.kind === "expr") {
      s.expr = this.told(s.expr);
      this.bare(s.expr);
      // env.model ; "…": an = typed as ; would make the value a task, with the tools (the lab's experiment 5)
      const before = this.tokens[first - 1];
      if (s.expr.kind === "task" && s.expr.free && before?.text === ";" && this.lines.at(before.start).line === this.lines.at(t.start).line)
        this.fail('a text alone after a ; on the same line looks like a typo (an = written as ;?): a task in words goes on a line of its own, or as !("…")', t);
    }
    this.expect(";");
    s.span = this.spanFrom(start);
    return s;
  }

  private condition(what: string): Expr {
    this.expect("(", `after ${what}`);
    // two words in a row are never an expression: a question in words, without its quotes
    if (this.peek().kind === "name" && this.peek(1).kind === "name" && !KEYWORDS.has(this.peek().text) && !KEYWORDS.has(this.peek(1).text))
      this.fail(`a question in words goes in quotes: ${what} ("…")`, this.peek());
    const cond = this.asked(this.expr());
    this.bare(cond);
    this.expect(")");
    return cond;
  }

  /** A text alone in a condition: the question ?("…") it stands for. Any other expression stays as it is. */
  private asked(e: Expr): Expr {
    const written = this.literals.get(e);
    if (!written) return e;
    return { kind: "ask", parts: this.freeParts(written, true), examples: [], free: true, span: e.span };
  }

  /** A text alone as a line: the task !("…") it stands for. */
  private told(e: Expr): Expr {
    const written = this.literals.get(e);
    if (!written) return e;
    return { kind: "task", parts: this.freeParts(written, false), free: true, span: e.span };
  }

  private freeParts(written: Token[], question: boolean): QuestionPart[] {
    const parts: QuestionPart[] = [];
    for (const t of written) this.stringParts(t, parts);
    return this.settle(parts, written[0]!, question);
  }

  /** What only a marker takes (think, from, ??) after a text alone: said, with the marker to write. */
  private bare(e: Expr): void {
    if ((e.kind !== "ask" && e.kind !== "task") || !e.free) return;
    const t = this.peek();
    if (!this.at("??") && !this.at("think") && !this.at("from") && !this.at("orders") && !this.at("in")) return;
    if (e.kind === "task") this.fail(t.text === "??" ? "a task has no ?? value: when it cannot be done, the runbook stops at its line" : t.text === "in" ? TASK_THREAD : "a task takes only its text", t);
    this.fail(`a text alone is asked as it is: with ${t.text}, write the marker, ?("…") ${t.text} …`, t);
  }

  private switchBody(start: number): Stmt {
    this.expect("(", "after switch");
    const subject = this.asked(this.expr());
    this.expect(")");
    this.expect("{");
    const cases: Case[] = [];
    while (!this.eat("}")) {
      const t = this.peek();
      if (this.done()) this.fail("this switch has no closing }", t);
      if (!this.at("case") && !this.at("default")) this.fail("expected case or default inside the switch", t);
      const c: Case = { labels: [], isDefault: false, body: [], span: this.spanFrom(t.start) };
      // several labels in a row share a body
      while (this.at("case") || this.at("default")) {
        if (this.eat("default")) c.isDefault = true;
        else {
          this.i++;
          c.labels.push(this.label());
        }
        this.expect(":");
      }
      while (!this.at("case") && !this.at("default") && !this.at("}")) {
        if (this.done()) this.fail("this switch has no closing }", t);
        c.body.push(this.statement());
      }
      c.span = this.spanFrom(t.start);
      cases.push(c);
    }
    return { kind: "switch", subject, cases, span: this.spanFrom(start) };
  }

  /**
   * `superpose (?("…")) { case "a": … } collapse ?("…");` (after the word superpose): the question whose answers all
   * run, one world per case, and the one that chooses a world. Every case runs on its own: there is no default, and
   * one case does not go on into the next.
   */
  private superpose(start: number): Stmt {
    this.expect("(", "after superpose");
    const s = this.peek();
    if (s.kind === "name" && this.peek(1).kind === "name" && !KEYWORDS.has(s.text) && !KEYWORDS.has(this.peek(1).text)) this.fail('a question in words goes in quotes: superpose ("…")', s);
    const subject = this.asked(this.expr());
    if (subject.kind !== "ask") this.fail('superpose takes the question whose answers all run: superpose (?("…")) { case "a": … }', s);
    this.bare(subject);
    this.expect(")");
    const open = this.expect("{", "to open the worlds of superpose");
    const cases: Case[] = [];
    while (!this.eat("}")) {
      const t = this.peek();
      if (this.done()) this.fail("this superpose has no closing }", open);
      if (this.at("default")) this.fail("superpose runs every case: a default has no place in it", t);
      if (!this.at("case")) this.fail("expected case inside the superpose: one per world", t);
      this.i++;
      const label = this.label();
      if (typeof label === "number") this.fail('a world is named by a text: case "detalhe":', t);
      this.expect(":");
      if (this.at("case") || this.at("}")) this.fail("superpose runs each case on its own, as a world: one label each, with its body (a world that does nothing is break;)", this.peek());
      const c: Case = { labels: [label], isDefault: false, body: [], span: this.spanFrom(t.start) };
      while (!this.at("case") && !this.at("default") && !this.at("}")) {
        if (this.done()) this.fail("this superpose has no closing }", open);
        c.body.push(this.statement());
      }
      c.span = this.spanFrom(t.start);
      cases.push(c);
    }
    const w = this.peek();
    if (!this.eat("collapse")) this.fail('a superpose ends with collapse and the question that chooses a world: } collapse ?("which result is right?");', w);
    const j = this.peek();
    const judge = this.asked(this.expr());
    if (judge.kind !== "ask") this.fail('collapse takes a question, ?("…"): a model sees what each world did and chooses one', j);
    this.bare(judge);
    this.expect(";");
    return { kind: "superpose", subject, cases, judge, span: this.spanFrom(start) };
  }

  /** `(a, b) = ?("…");`: the variables measured together, and the question that gives all of them their values. */
  private joint(start: number): Stmt {
    this.expect("(");
    const targets: { name: string; span: Span }[] = [];
    do {
      const t = this.peek();
      targets.push({ name: this.name("a variable"), span: this.spanFrom(t.start) });
    } while (this.eat(","));
    this.expect(")", "to close the variables measured together");
    this.expect("=", 'after (a, b): (a, b) = ?("…"), one answer for all of them');
    const v = this.peek();
    const value = this.expr();
    if (value.kind !== "ask") this.fail('(a, b) = takes a question, ?("…"): one answer gives each its value', v);
    this.expect(";");
    return { kind: "joint", targets, value: value as Ask, span: this.spanFrom(start) };
  }

  /** A case's label: a text (`case "detalhe":`) or a number. */
  private label(): string | number {
    const t = this.peek();
    if (t.kind === "name" && !KEYWORDS.has(t.text)) this.fail(`write case "${t.text}": a text goes in quotes`, t);
    if (t.kind === "number" || (this.at("-") && this.peek(1).kind === "number")) return this.signedNumber();
    if (t.kind === "string") {
      this.i++;
      const text = this.text(t);
      if (text.kind !== "text" || text.parts.some((p) => typeof p !== "string")) this.fail("a case's label is a plain text, without $", t);
      return (text as { parts: string[] }).parts.join("");
    }
    return this.fail('expected the case\'s label: a text ("detalhe") or a number', t);
  }

  /** A declaration, an assignment, a ++ or --, or an expression: what goes before a ; or in a for's parentheses. */
  private simple(): Stmt {
    const t = this.peek();
    // a struct's name followed by a name declares (Divergencia d = …); alone, it is a value
    if (this.declares()) {
      const type = this.type();
      return this.declaration(type, this.name("a name for the variable"));
    }
    const expr = this.expr();
    const op = this.peek();
    if (op.kind === "punct" && ["=", "+=", "-=", "*=", "/="].includes(op.text)) {
      this.assignable(expr);
      this.i++;
      const value = this.expr();
      return { kind: "assign", target: expr, op: op.text as "=", value, span: this.spanFrom(t.start) };
    }
    if (this.at("++") || this.at("--")) {
      this.assignable(expr);
      this.i++;
      return { kind: "step", target: expr, op: op.text as "++", span: this.spanFrom(t.start) };
    }
    return { kind: "expr", expr, span: this.spanFrom(t.start) };
  }

  private assignable(e: Expr): void {
    if (e.kind !== "name" && e.kind !== "member" && e.kind !== "index") this.fail("only a variable, a field (env.model) or an item (x[0]) takes a value", this.peek());
  }

  expr(): Expr {
    const e = this.binary(0);
    // a question and a pulse() take their ?? where they are read; a text alone followed by one is said by bare()
    if (this.at("??") && !this.literals.has(e)) this.fail('?? goes after a question, ?("…") ?? value, or after a pulse(), pulse("lab") ?? pulse("nist")', this.peek());
    return e;
  }

  private static readonly LEVELS: string[][] = [["or"], ["and"], ["==", "!="], ["<", "<=", ">", ">="], ["+", "-"], ["*", "/", "%"]];

  private binary(level: number): Expr {
    if (level === Parser.LEVELS.length) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      if (this.at("&&") || this.at("||")) this.fail(`write ${this.peek().text === "&&" ? "and" : "or"} instead of ${this.peek().text}`);
      const op = Parser.LEVELS[level]!.find((o) => this.at(o));
      if (!op) return left;
      this.i++;
      let right = this.binary(level + 1);
      // the sides of and and or are conditions: a text alone there is a question
      if (op === "and" || op === "or") {
        left = this.asked(left);
        right = this.asked(right);
      }
      left = { kind: "binary", op: op as BinaryOp, left, right, span: this.lines.span(left.span.start, right.span.end) };
    }
  }

  private unary(): Expr {
    const t = this.peek();
    if (this.eat("not") || this.eat("-")) {
      const operand = t.text === "not" ? this.asked(this.unary()) : this.unary();
      return { kind: "unary", op: t.text as "not", operand, span: this.lines.span(t.start, operand.span.end) };
    }
    if (this.at("!")) this.fail('write not instead of ! (the ! is for tasks, !("…"))', t);
    return this.postfix();
  }

  private postfix(): Expr {
    let e = this.primary();
    for (;;) {
      if (this.eat(".")) {
        // a field can be a word of the language: env.model
        const f = this.peek();
        if (f.kind !== "name") this.fail(`expected a field after the dot${f.text ? `, found ${f.text}` : ""}`, f);
        this.i++;
        const field = f.text;
        e = { kind: "member", object: e, field, span: this.lines.span(e.span.start, this.tokens[this.i - 1]!.end) };
      } else if (this.eat("[")) {
        const index = this.expr();
        this.expect("]");
        e = { kind: "index", object: e, index, span: this.lines.span(e.span.start, this.tokens[this.i - 1]!.end) };
      } else return e;
    }
  }

  private primary(): Expr {
    const t = this.peek();
    switch (t.kind) {
      case "number":
        this.i++;
        return { kind: "literal", value: Number(t.text), span: this.spanFrom(t.start) };
      case "duration":
        this.i++;
        return { kind: "literal", value: t.ms!, span: this.spanFrom(t.start) };
      case "string": {
        this.i++;
        // texts side by side are one, as in C: a long text over several lines
        const parts = (this.text(t) as { parts: (string | Expr)[] }).parts;
        const written = [t];
        while (this.peek().kind === "string") {
          const n = this.tokens[this.i++]!;
          parts.push(...(this.text(n) as { parts: (string | Expr)[] }).parts);
          written.push(n);
        }
        const text: Expr = { kind: "text", parts, span: this.lines.span(t.start, written.at(-1)!.end) };
        this.literals.set(text, written);
        return text;
      }
      case "ask":
        this.i++;
        return this.ask(t);
      case "task":
        this.i++;
        return this.task(t);
      case "name": {
        if (t.text === "true" || t.text === "false") {
          this.i++;
          return { kind: "literal", value: t.text === "true", span: this.spanFrom(t.start) };
        }
        const name = this.name("a value");
        if (this.eat("(")) {
          const args: Expr[] = [];
          while (!this.at(")")) {
            args.push(this.expr());
            if (!this.eat(",")) break;
          }
          this.expect(")", `to close the call to ${name}()`);
          // pulse("lab") ?? pulse("nist"): when the source gives no seed, the value after ?? (another pulse, in turn)
          if (name === "pulse" && this.eat("??")) {
            const orElse = this.unary();
            return { kind: "call", callee: name, args, orElse, span: this.lines.span(t.start, orElse.span.end) };
          }
          return { kind: "call", callee: name, args, span: this.spanFrom(t.start) };
        }
        return { kind: "name", name, span: this.spanFrom(t.start) };
      }
    }
    if (this.eat("(")) {
      const e = this.expr();
      this.expect(")");
      if (e.kind === "text" && this.literals.has(e)) e.paren = true;
      return e;
    }
    if (this.eat("[")) {
      const items: Expr[] = [];
      while (!this.at("]")) {
        items.push(this.expr());
        if (!this.eat(",")) break;
      }
      this.expect("]", "to close the list");
      return { kind: "list", items, span: this.spanFrom(t.start) };
    }
    return this.fail(t.text ? `expected a value, found ${t.text}` : "expected a value at the end", t);
  }

  /** "…" with \n, \t, \", \\, \$ and the values in it: $name, $name.field and ${expression}. */
  text(t: Token): Expr {
    const parts: (string | Expr)[] = [];
    let buf = "";
    const end = t.end - 1;
    let k = t.start + 1;
    const flush = () => {
      if (buf) parts.push(buf);
      buf = "";
    };
    while (k < end) {
      const c = this.source[k]!;
      if (c === "\\") {
        const e = this.source[k + 1]!;
        buf += e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e;
        k += 2;
        continue;
      }
      const value = c === "$" ? this.dollar(k, end) : undefined;
      if (value) {
        flush();
        parts.push(value.expr);
        k = value.end;
        continue;
      }
      buf += c;
      k++;
    }
    flush();
    return { kind: "text", parts, span: this.lines.span(t.start, t.end) };
  }

  /** At a $: `$name(.field)*` or `${expression}`, read from the text; nothing when the $ is just a $. */
  private dollar(at: number, end: number): { expr: Expr; ref?: string; inline?: boolean; end: number } | undefined {
    if (this.source[at + 1] === "{") {
      let depth = 0;
      let close = -1;
      const fail = (message: string, from: number, to = from + 1): never => {
        throw new RunbookError(message, this.lines.span(from, to));
      };
      for (let k = at + 1; k < end; k++) {
        if (this.source[k] === '"') k = textEnd(this.source, k, end, fail) - 1;
        else if (this.source[k] === "{") depth++;
        else if (this.source[k] === "}" && --depth === 0) {
          close = k;
          break;
        }
      }
      if (close < 0) throw new RunbookError("this ${ has no closing }", this.lines.span(at, at + 2));
      const inner = new Parser(this.source, lex(this.source, at + 2, close, this.lines), this.lines);
      if (inner.done()) throw new RunbookError("${} is empty", this.lines.span(at, close + 1));
      const expr = inner.expr();
      if (!inner.done()) inner.fail("expected } to close ${");
      return { expr, inline: true, end: close + 1 };
    }
    NAME.lastIndex = at + 1;
    const first = NAME.exec(this.source);
    if (!first || at + 1 + first[0].length > end) return undefined;
    let k = at + 1 + first[0].length;
    let expr: Expr = { kind: "name", name: first[0], span: this.lines.span(at, k) };
    let ref = first[0];
    // $d.trecho: a field, when a name follows the dot (a dot at the end of a sentence stays text)
    while (this.source[k] === ".") {
      NAME.lastIndex = k + 1;
      const field = NAME.exec(this.source);
      if (!field || k + 1 + field[0].length > end) break;
      k += 1 + field[0].length;
      expr = { kind: "member", object: expr, field: field[0], span: this.lines.span(at, k) };
      ref += `.${field[0]}`;
    }
    return { expr, ref, end: k };
  }

  /** A task: !("…") or !name("…"), with the values its text cites. */
  private task(t: Token): Expr {
    const { parts } = this.markerArgs(t, false);
    if (this.at("??")) this.fail("a task has no ?? value: when it cannot be done, the runbook stops at its line", this.peek());
    if (this.at("in")) this.fail(TASK_THREAD, this.peek());
    return { kind: "task", ...(t.model && { model: t.model }), parts, span: this.spanFrom(t.start) };
  }

  /**
   * A marker's parentheses: its text (texts side by side are one, as in C), then, for a question, its examples
   * (ex("a value", "its answer")). In the text, $name cites a value (it goes apart, in a <var> block) and ${…} goes in
   * place; a text kept in a variable goes as it is.
   */
  private markerArgs(t: Token, withExamples: boolean): { parts: QuestionPart[]; examples: Example[] } {
    this.expect("(", `after ${t.text}: ${t.text}("the text, in quotes")`);
    let parts: QuestionPart[] = [];
    if (this.peek().kind === "string") while (this.peek().kind === "string") this.stringParts(this.tokens[this.i++]!, parts);
    else if (!this.at(")")) parts = [{ inline: this.expr() }];
    const examples: Example[] = [];
    while (this.eat(",")) {
      const e = this.peek();
      if (!withExamples) this.fail("a task takes only its text", e);
      if (e.kind !== "name" || e.text !== "ex" || this.peek(1).text !== "(") this.fail('after the text, a question takes examples: ex("a value", "its answer")', e);
      this.i++;
      examples.push(this.example(e));
    }
    this.expect(")", `to close ${t.text}(`);
    return { parts: this.settle(parts, t, withExamples), examples };
  }

  /** A marker's pieces made even: texts next to each other joined, empty ones out, the spaces at the ends cut. */
  private settle(parts: QuestionPart[], t: Token, question: boolean): QuestionPart[] {
    const even: QuestionPart[] = [];
    for (const p of parts) {
      const last = even.at(-1);
      if ("text" in p && last && "text" in last) last.text += p.text;
      else even.push("text" in p ? { text: p.text } : p);
    }
    const kept = even.filter((p) => !("text" in p) || p.text);
    if (kept.every((p) => "text" in p && !p.text.trim())) this.fail(question ? "this question is empty" : "this task says nothing to do", t);
    // the spaces at the ends are layout
    const first = kept[0];
    if (first && "text" in first) first.text = first.text.trimStart();
    const last = kept.at(-1);
    if (last && "text" in last) last.text = last.text.trimEnd();
    return kept;
  }

  /** One text's pieces, for a marker: as text() reads it, but $name is cited apart and ${…} goes in place. */
  private stringParts(t: Token, parts: QuestionPart[]): void {
    let buf = "";
    const end = t.end - 1;
    for (let k = t.start + 1; k < end; ) {
      const c = this.source[k]!;
      if (c === "\\") {
        const e = this.source[k + 1]!;
        buf += e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e;
        k += 2;
        continue;
      }
      const value = c === "$" ? this.dollar(k, end) : undefined;
      if (!value) {
        buf += c;
        k++;
        continue;
      }
      if (buf) parts.push({ text: buf });
      buf = "";
      parts.push(value.inline ? { inline: value.expr } : { ref: value.ref!, expr: value.expr });
      k = value.end;
    }
    if (buf) parts.push({ text: buf });
  }

  /** A question: ?("…", ex("…", "…")), then `think`, then `from list`, then `orders n`, then `in thread`, then `?? value`. */
  private ask(t: Token): Expr {
    const { parts, examples } = this.markerArgs(t, true);
    const node: Ask = { kind: "ask", ...(t.model && { model: t.model }), ...(t.voters && { voters: t.voters.map((v) => v.name) }), parts, examples, span: this.spanFrom(t.start) };
    if (this.peek().kind === "name" && this.peek().text === "think") {
      this.i++;
      node.think = true;
      node.span = this.lines.span(t.start, this.tokens[this.i - 1]!.end);
    }
    if (this.eat("from")) {
      node.from = this.unary();
      node.span = this.lines.span(t.start, node.from.span.end);
    }
    if (this.at("orders")) {
      this.i++;
      const n = this.peek();
      if (n.kind !== "number" || !/^\d+$/.test(n.text)) this.fail('orders takes how many orders, a whole number: ?("…") from list orders 4', n);
      this.i++;
      node.orders = Number(n.text);
      node.span = this.lines.span(t.start, n.end);
    }
    if (this.eat("in")) {
      const n = this.peek();
      node.thread = { name: this.name('the thread after in: thread t; before it, and ?("…") in t'), span: this.spanFrom(n.start) };
      node.span = this.lines.span(t.start, n.end);
      if (this.at("think") || this.at("from") || this.at("orders")) this.fail(`${this.peek().text} has no place in a conversation: in ${node.thread.name} is for a question that gives a text`);
    }
    if (this.eat("??")) {
      node.orElse = this.unary();
      node.span = this.lines.span(t.start, node.orElse.span.end);
      if (this.at("in")) this.fail('in goes before the ??: ?("…") in t ?? "a value"');
    }
    return node;
  }

  /** ex("the value", "its answer"): two plain texts. */
  private example(e: Token): Example {
    this.expect("(", 'after ex: ex("a value", "its answer")');
    const input = this.plain("the example's value");
    this.expect(",", 'between the example\'s value and its answer: ex("a value", "its answer")');
    const answer = this.plain("the example's answer").trim();
    this.expect(")", "to close ex(");
    if (!answer) this.fail("this example has no answer", e);
    return { input, answer, span: this.spanFrom(e.start) };
  }

  /** A text without values in it (texts side by side are one). */
  private plain(what: string): string {
    if (this.peek().kind !== "string") this.fail(`expected ${what}, a text in quotes`);
    let out = "";
    while (this.peek().kind === "string") {
      const s = this.tokens[this.i++]!;
      const x = this.text(s) as { parts: (string | Expr)[] };
      if (x.parts.some((p) => typeof p !== "string")) this.fail(`${what} is a plain text, without $ (write \\$ for a dollar sign)`, s);
      out += x.parts.join("");
    }
    return out;
  }
}
