import { plainText } from "../jobs.ts";
import { McpError } from "./client.ts";

/**
 * What a server asks the person in the middle of a call (elicitation): a form, whose fields are a small part of JSON
 * Schema (texts, numbers, yes or no, choices), or the address of a page, for what must not pass through Kli (a key, a
 * sign-in, a payment). This is the part without a screen: the question read and cleaned, and the answers checked.
 */
export interface ElicitOption {
  value: string;
  label: string;
}

export type ElicitField = { key: string; label: string; about?: string; required: boolean } & (
  | { kind: "text"; format?: "email" | "uri" | "date" | "date-time"; min?: number; max?: number; pattern?: string; start?: string }
  | { kind: "number"; whole: boolean; min?: number; max?: number; start?: number }
  | { kind: "boolean"; start?: boolean }
  | { kind: "one"; options: ElicitOption[]; start?: string }
  | { kind: "many"; options: ElicitOption[]; min?: number; max?: number; start?: string[] }
);

export interface ElicitForm {
  mode: "form";
  server: string;
  message: string;
  fields: ElicitField[];
}

export interface ElicitPage {
  mode: "url";
  server: string;
  message: string;
  /** The address, as a browser writes it: a name in another alphabet shows as xn--…, not as the letters it imitates. */
  url: string;
  host: string;
  /** What makes the address worth a second look. */
  warnings: string[];
  id: string;
}

export type ElicitRequest = ElicitForm | ElicitPage;
export type ElicitValue = string | number | boolean | string[];
export type ElicitAnswer = { action: "accept"; content?: Record<string, ElicitValue> } | { action: "decline" } | { action: "cancel" };

/** The screen that puts a server's questions to the person. Without one (kli -p, kli run), every question is declined. */
export interface Elicitor {
  /** The form, or the consent to open the page (and its opening). `signal`: the server gave up, or the turn stopped. */
  ask(request: ElicitRequest, signal: AbortSignal): Promise<ElicitAnswer>;
  /** The page is open and the call waits for it: true = try the call again, false = give up. `signal`: no need to say. */
  wait(page: ElicitPage, signal: AbortSignal): Promise<boolean>;
}

/** The error of a call that cannot go on before the person opens a page (URLElicitationRequiredError). */
export const URL_REQUIRED = -32042;
const INVALID = -32602;
const invalid = (why: string) => new McpError(INVALID, why);

/** The characters that change the direction of the text or take no room: they can make a text look like another. */
const HIDDEN = /[​-‏‪-‮⁠-⁩﻿]/g;

/** A text of the server's for the screen: no colors, cursor moves or hidden characters, which could draw over Kli's own. */
export const said = (text: unknown): string => (typeof text === "string" ? plainText(text).replace(/\t/g, "  ").replace(HIDDEN, "").trim() : "");
const line = (text: unknown): string => said(text).replace(/\s+/g, " ");

type Schema = Record<string, unknown>;
const object = (v: unknown): v is Schema => !!v && typeof v === "object" && !Array.isArray(v);
const number = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A field that may also be null (Python's Optional) is the field without the null. */
function notNull(s: Schema): Schema {
  const any = s.anyOf;
  if (Array.isArray(any) && any.some((o) => object(o) && o.type === "null")) {
    const rest = any.filter((o) => object(o) && o.type !== "null") as Schema[];
    if (rest.length === 1) return { ...s, anyOf: undefined, ...rest[0] };
  }
  if (Array.isArray(s.type)) {
    const types = s.type.filter((t) => t !== "null");
    if (types.length === 1) return { ...s, type: types[0] };
  }
  return s;
}

/** The choices of a field: "enum" (with "enumNames", the older way to name them), or "oneOf"/"anyOf" of const and title. */
function optionsOf(s: Schema): ElicitOption[] | undefined {
  const label = (text: unknown, value: string) => line(text) || line(value) || '""';
  if (Array.isArray(s.enum)) {
    const names = Array.isArray(s.enumNames) ? s.enumNames : [];
    return s.enum.every((v) => typeof v === "string") ? s.enum.map((value: string, i) => ({ value, label: label(names[i], value) })) : undefined;
  }
  const titled = s.oneOf ?? s.anyOf;
  if (!Array.isArray(titled)) return undefined;
  return titled.every((o) => object(o) && typeof o.const === "string") ? (titled as { const: string; title?: unknown }[]).map((o) => ({ value: o.const, label: label(o.title, o.const) })) : undefined;
}

const FORMATS = ["email", "uri", "date", "date-time"] as const;

function fieldOf(key: string, raw: unknown, required: boolean): ElicitField {
  if (!object(raw)) throw invalid(`the field "${key}" has no schema`);
  const s = notNull(raw);
  const about = said(s.description);
  const base = { key, label: line(s.title) || line(key) || "?", ...(about && { about }), required };
  const options = optionsOf(s);
  if (options?.length && s.type !== "array") {
    const start = options.some((o) => o.value === s.default) ? (s.default as string) : undefined;
    return { ...base, kind: "one", options, ...(start !== undefined && { start }) };
  }
  const min = number(s.type === "string" ? s.minLength : s.type === "array" ? s.minItems : s.minimum);
  const max = number(s.type === "string" ? s.maxLength : s.type === "array" ? s.maxItems : s.maximum);
  const limits = { ...(min !== undefined && { min }), ...(max !== undefined && { max }) };
  switch (s.type) {
    case "string": {
      const format = FORMATS.find((f) => f === s.format);
      return { ...base, kind: "text", ...limits, ...(format && { format }), ...(typeof s.pattern === "string" && { pattern: s.pattern }), ...(typeof s.default === "string" && { start: s.default }) };
    }
    case "number":
    case "integer": {
      const start = number(s.default);
      return { ...base, kind: "number", whole: s.type === "integer", ...limits, ...(start !== undefined && { start }) };
    }
    case "boolean":
      return { ...base, kind: "boolean", ...(typeof s.default === "boolean" && { start: s.default }) };
    case "array": {
      const items = object(s.items) ? optionsOf(s.items) : undefined;
      if (!items?.length) break;
      const start = Array.isArray(s.default) ? items.filter((o) => (s.default as unknown[]).includes(o.value)).map((o) => o.value) : undefined;
      return { ...base, kind: "many", options: items, ...limits, ...(start && { start }) };
    }
  }
  throw invalid(`the field "${key}" is not one a form can ask: a string, a number, an integer, a boolean, a choice (enum or oneOf) or a list of choices`);
}

/** A page's address, taken apart: only http and https open in the browser, never a file or another program's link. */
function pageOf(server: string, p: Schema): ElicitPage {
  let url: URL;
  try {
    url = new URL(String(p.url));
  } catch {
    throw invalid("url is not an address");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw invalid(`url is ${url.protocol}: Kli opens only http and https`);
  if (typeof p.elicitationId !== "string" || !p.elicitationId) throw invalid("elicitationId is missing");
  const local = /^(localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname);
  const warnings = [
    ...(/(^|\.)xn--/.test(url.hostname) ? ["the name of the site has letters of another alphabet, which can imitate a known one"] : []),
    ...(url.username || url.password ? [`what comes before the @ is not the site: the site is ${url.host}`] : []),
    ...(url.protocol === "http:" && !local ? ["http: what you type there goes without encryption"] : []),
  ];
  return { mode: "url", server, message: said(p.message), url: url.href, host: url.host, warnings, id: p.elicitationId };
}

/** The question in the params of elicitation/create (or in the error of a call). One Kli cannot ask is an error, with why. */
export function elicitRequest(server: string, params: unknown): ElicitRequest {
  const p = object(params) ? params : {};
  if (p.mode === "url") return pageOf(server, p);
  if (p.mode !== undefined && p.mode !== "form") throw invalid(`Kli does not know the mode ${JSON.stringify(p.mode)}: form or url`);
  const schema = object(p.requestedSchema) ? p.requestedSchema : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields = Object.entries(object(schema.properties) ? schema.properties : {}).map(([key, s]) => fieldOf(key, s, required.includes(key)));
  return { mode: "form", server, message: said(p.message), fields };
}

/** The pages in the error of a call that needs them opened first; undefined for any other error. */
export function requiredPages(server: string, err: unknown): ElicitPage[] | undefined {
  if (!(err instanceof McpError) || err.code !== URL_REQUIRED || !object(err.data) || !Array.isArray(err.data.elicitations)) return undefined;
  const pages = err.data.elicitations.map((p) => elicitRequest(server, p));
  return pages.length && pages.every((p) => p.mode === "url") ? (pages as ElicitPage[]) : undefined;
}

const two = (n: number) => String(n).padStart(2, "0");
/** A date and time as RFC 3339 wants it, with this machine's offset: what to copy when one was typed another way. */
export function exampleTime(now = new Date()): string {
  const off = -now.getTimezoneOffset();
  const zone = `${off < 0 ? "-" : "+"}${two(Math.floor(Math.abs(off) / 60))}:${two(Math.abs(off) % 60)}`;
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}T${two(now.getHours())}:${two(now.getMinutes())}:00${zone}`;
}

/** A day that exists: Date takes February 30 as March 2. */
function isDate(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

const range = (min: number | undefined, max: number | undefined, unit = "") =>
  (min !== undefined && max !== undefined ? (min === max ? `${min}` : `${min} to ${max}`) : min !== undefined ? `${min} or more` : `up to ${max}`) + unit;

/** What a text or a number has to be, in a few words, for the empty field: "email", "a number, 1 to 100". */
export function fieldHint(f: ElicitField): string {
  if (f.kind === "number") return `${f.whole ? "a whole number" : "a number"}${f.min !== undefined || f.max !== undefined ? `, ${range(f.min, f.max)}` : ""}`;
  if (f.kind === "many") return f.min !== undefined || f.max !== undefined ? `choose ${range(f.min, f.max)}` : "";
  if (f.kind !== "text") return "";
  const min = (f.min ?? 0) > 1 ? f.min : undefined; // "1 or more characters" says nothing
  const what = { email: "an email", uri: "an address, as https://example.com", date: "a date, as 2026-12-31", "date-time": `a date and time, as ${exampleTime()}` };
  return [f.format && what[f.format], (min || f.max !== undefined) && range(min, f.max, " characters")].filter(Boolean).join(", ");
}

/** Why a text is not what the field asks; undefined when it is. */
function textProblem(f: ElicitField & { kind: "text" }, text: string): string | undefined {
  const n = Array.from(text).length;
  if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) return `must be ${range(f.min || undefined, f.max, " characters")} long, not ${n}`;
  if (f.format === "email" && !/^[^\s@]+@[^\s@]+$/.test(text)) return "must be an email, as name@example.com";
  if (f.format === "uri" && !URL.canParse(text)) return "must be an address, as https://example.com";
  if (f.format === "date" && !isDate(text)) return "must be a date, as 2026-12-31";
  if (f.format === "date-time" && !(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i.test(text) && isDate(text.slice(0, 10)) && !Number.isNaN(Date.parse(text)))) return `must be a date and time, as ${exampleTime()}`;
  if (f.pattern !== undefined) {
    let re: RegExp;
    try {
      re = new RegExp(f.pattern, "u");
    } catch {
      return undefined; // a pattern that is not JavaScript's: the server checks it
    }
    if (!re.test(text)) return `must match ${f.pattern}`;
  }
  return undefined;
}

/**
 * A field's answer as the server wants it, from what the form has: the text typed (of a number too), true or false,
 * or the values chosen. A field left empty is left out, or is a problem when it is required.
 */
export function fieldValue(f: ElicitField, got: string | boolean | string[] | undefined): { value?: ElicitValue } | { problem: string } {
  if (got === undefined || got === "") return f.required ? { problem: "is missing" } : {};
  switch (f.kind) {
    case "text": {
      const problem = textProblem(f, got as string);
      return problem ? { problem } : { value: got as string };
    }
    case "number": {
      const text = (got as string).trim();
      const n = Number(text);
      if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text) || !Number.isFinite(n)) return { problem: `must be a number, as ${f.whole ? "3" : "3.5"}` };
      if (f.whole && !Number.isInteger(n)) return { problem: "must be a whole number" };
      if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) return { problem: `must be ${range(f.min, f.max)}` };
      return { value: n };
    }
    case "many": {
      const n = (got as string[]).length;
      // none chosen: the field is left out, or goes empty when the form began with some chosen and an empty list will do
      if (!n && !f.required) return f.start?.length && !f.min ? { value: [] } : {};
      if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) return { problem: `takes ${range(f.min, f.max)} of them, not ${n}` };
      return { value: got as string[] };
    }
    default:
      return { value: got };
  }
}

/** What the form has, by field, as the server wants it; or the first field that will not do, and why. */
export function formContent(fields: ElicitField[], got: (key: string) => string | boolean | string[] | undefined): { content: Record<string, ElicitValue> } | { key: string; problem: string } {
  const content: [string, ElicitValue][] = [];
  for (const f of fields) {
    const v = fieldValue(f, got(f.key));
    if ("problem" in v) return { key: f.key, problem: v.problem };
    if (v.value !== undefined) content.push([f.key, v.value]);
  }
  return { content: Object.fromEntries(content) };
}
