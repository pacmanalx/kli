import type { Value } from "./ask.ts";
import type { StructDecl, TypeRef } from "./parser.ts";

/**
 * What a `list<T>` or a `struct` asks of a marker's answer: a JSON value of a known form. The form goes in the format
 * line (the list of strings as the lab measured it, the objects as the extraction of experiment 9 wrote them), and the
 * answer is read against it.
 */
export type Shape =
  | { kind: "text" | "bool" }
  | { kind: "int" | "num"; min?: number; max?: number }
  | { kind: "list"; of: Shape }
  | { kind: "struct"; name: string; fields: [string, Shape][] };

/** A type as a JSON form; a list without <T> holds texts. Undefined when the type has none (model, void) or a struct contains itself. */
export function shapeOf(t: TypeRef, structs: Map<string, StructDecl>, seen = new Set<string>()): Shape | undefined {
  switch (t.name) {
    case "text":
    case "bool":
      return { kind: t.name };
    case "int":
    case "num":
      return { kind: t.name, ...(t.min !== undefined && { min: t.min, max: t.max }) };
    case "list": {
      const of = t.of ? shapeOf(t.of, structs, seen) : { kind: "text" as const };
      return of && { kind: "list", of };
    }
    case "struct": {
      const s = structs.get(t.struct!);
      if (!s || seen.has(s.name)) return undefined;
      const inner = new Set(seen).add(s.name);
      const fields: [string, Shape][] = [];
      for (const f of s.fields) {
        const x = shapeOf(f.type, structs, inner);
        if (!x) return undefined;
        fields.push([f.name, x]);
      }
      return { kind: "struct", name: s.name, fields };
    }
    default:
      return undefined;
  }
}

/** The form as a type is written: list<Divergencia>, int(0..10). */
export function shapeLabel(s: Shape): string {
  switch (s.kind) {
    case "list":
      return `list<${shapeLabel(s.of)}>`;
    case "struct":
      return s.name;
    case "int":
    case "num":
      return s.min !== undefined ? `${s.kind}(${s.min}..${s.max})` : s.kind;
    default:
      return s.kind;
  }
}

const range = (s: { min?: number; max?: number }) => (s.min !== undefined ? ` from ${s.min} to ${s.max}` : "");

/** One value of the form, as the format line writes it: {"trecho": text, "aulas": [integers from 1 to 4]}. */
function form(s: Shape): string {
  switch (s.kind) {
    case "text":
      return "text";
    case "bool":
      return "true or false";
    case "int":
      return `integer${range(s)}`;
    case "num":
      return `number${range(s)}`;
    case "list":
      return `[${many(s.of)}]`;
    case "struct":
      return `{${s.fields.map(([k, v]) => `"${k}": ${form(v)}`).join(", ")}}`;
  }
}

/** Several values of the form. */
function many(s: Shape): string {
  switch (s.kind) {
    case "text":
      return "texts";
    case "bool":
      return "true or false values";
    case "int":
      return `integers${range(s)}`;
    case "num":
      return `numbers${range(s)}`;
    default:
      return `values like ${form(s)}`;
  }
}

/**
 * The format line of a JSON answer. A list of texts is the one the lab measured ("[] when there is none": without it,
 * "no file was changed" came back as an item); a list says the form of its items, since the defect that most models
 * kept making was in the request, not the answer ("the open ports" came back as 22/tcp where 22 was meant).
 */
export function jsonFormat(s: Shape): string {
  if (s.kind === "list") {
    if (s.of.kind === "struct") return `JSON: a list of objects of this form, [] when there is none, and nothing else:\n${form(s.of)}`;
    return `JSON: a list of ${s.of.kind === "text" ? "strings" : many(s.of)}, [] when there is none, and nothing else`;
  }
  if (s.kind === "struct") return `JSON: an object of this form, and nothing else:\n${form(s)}`;
  return `JSON: ${form(s)}, and nothing else`;
}

/**
 * A parsed JSON value read as the form asks, with some give: a number written as a text is a number, "yes" is true,
 * a number where a text goes is that text; a field that is not asked for is left out. A missing field, an item that
 * does not fit or a number out of range is a problem, said with where it is.
 */
export function conform(v: unknown, s: Shape, path = ""): { value: Value } | { problem: string } {
  const where = path || "the answer";
  switch (s.kind) {
    case "text":
      if (typeof v === "string") return { value: v };
      if (typeof v === "number" || typeof v === "boolean") return { value: String(v) };
      return { problem: `${where} is not a text` };
    case "bool":
      if (typeof v === "boolean") return { value: v };
      if (typeof v === "string" && /^(yes|true|sim)$/i.test(v.trim())) return { value: true };
      if (typeof v === "string" && /^(no|false|não|nao)$/i.test(v.trim())) return { value: false };
      return { problem: `${where} is not true or false` };
    case "int":
    case "num": {
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined;
      if (n === undefined) return { problem: `${where} is not a number` };
      if (s.kind === "int" && !Number.isInteger(n)) return { problem: `${where} is not a whole number` };
      if (s.min !== undefined && (n < s.min || n > s.max!)) return { problem: `${where} is out of ${s.min}..${s.max}` };
      return { value: n };
    }
    case "list": {
      if (!Array.isArray(v)) return { problem: `${where} is not a list` };
      const out: Value[] = [];
      for (const [i, x] of v.entries()) {
        const r = conform(x, s.of, `${path}[${i}]`);
        if ("problem" in r) return r;
        out.push(r.value);
      }
      return { value: out };
    }
    case "struct": {
      if (!v || typeof v !== "object" || Array.isArray(v)) return { problem: `${where} is not an object` };
      const out: { [field: string]: Value } = {};
      for (const [k, f] of s.fields) {
        const inner = path ? `${path}.${k}` : k;
        if (!(k in v)) return { problem: `${path || "the object"} has no "${k}"` };
        const r = conform((v as Record<string, unknown>)[k], f, inner);
        if ("problem" in r) return r;
        out[k] = r.value;
      }
      return { value: out };
    }
  }
}

/**
 * The JSON value in an answer, read against the form: the answer as it is, or the part of it from the first bracket
 * to the last (a model that says something before, or wraps it in a code fence). A list asked for and an object with
 * one list in it is read as that list ({"items": […]}).
 */
export function readJson(s: Shape, text: string): Value | undefined {
  const t = text.replace(/```[\w-]*/g, "").trim();
  const [open, close] = s.kind === "list" ? ["[", "]"] : s.kind === "struct" ? ["{", "}"] : ["", ""];
  const candidates = [t];
  if (open) {
    const first = t.indexOf(open);
    const last = t.lastIndexOf(close);
    if (first >= 0 && last > first) candidates.push(t.slice(first, last + 1));
    // the reasoning before it may have a bracket of its own: the last one that starts a line
    const lineStart = t.lastIndexOf(`\n${open}`);
    if (lineStart >= 0 && last > lineStart) candidates.push(t.slice(lineStart + 1, last + 1));
  }
  for (const c of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(c);
    } catch {
      continue;
    }
    let r = conform(parsed, s);
    if ("problem" in r && s.kind === "list" && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const lists = Object.values(parsed).filter(Array.isArray);
      if (lists.length === 1) r = conform(lists[0], s);
    }
    if ("value" in r) return r.value;
  }
  return undefined;
}
