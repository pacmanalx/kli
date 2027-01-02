import { fieldHint, formContent, type ElicitAnswer, type ElicitField, type ElicitForm, type ElicitPage, type ElicitRequest } from "../core/index.ts";
import { formKey, formRows, type Form, type FormField } from "./form.ts";
import { units } from "./input.ts";
import { bold, clip, dim, wrap, yellow, type Block } from "./output.ts";
import type { Overlay } from "./overlay.ts";
import { chosen, pickerKey, pickerRows, type Picker } from "./picker.ts";

/**
 * What an MCP server asks the person in the middle of a call, in the place of the prompt: a form with its fields, or
 * the yes before a page opens in the browser, and the wait for it. The server's name is always in the title, and its
 * texts arrive clean (elicit.ts): nothing it writes passes for something Kli says.
 */

/** Choices past this many open in a list with a filter (Enter), besides ←/→. */
const LISTED = 6;
/** The widest a field's name goes; the whole of a longer one is in its note. */
const LABEL = 28;
/** Keys this soon after a question comes were meant for what was on screen before it. */
export const SETTLE_MS = 300;

/** A choice by its place in the list (a server's value can be anything, even empty); NONE is no choice yet. */
const NONE = "none";

const short = (text: string, max: number) => clip(text, max).replace(/\x1b\[0m$/, "");

/** A field of the server's as one of Kli's forms. */
function formField(f: ElicitField): FormField {
  const name = f.label + (f.required ? " *" : "");
  const label = short(name, LABEL);
  const note = [label !== name && f.label, f.about, f.kind === "many" && fieldHint(f)].filter(Boolean).join("\n");
  const base = { key: f.key, label, ...(note && { note }) };
  const place = (options: { value: string }[], value: string | undefined) => (value === undefined ? NONE : String(options.findIndex((o) => o.value === value)));
  switch (f.kind) {
    case "text":
    case "number":
      return { ...base, type: "text", value: f.start === undefined ? "" : String(f.start), placeholder: [!f.required && "optional", fieldHint(f)].filter(Boolean).join(" · ") };
    case "boolean": {
      const options = [{ value: "true", label: "yes" }, { value: "false", label: "no" }];
      return { ...base, type: "choice", value: f.start === undefined ? NONE : String(f.start), options: f.start === undefined || !f.required ? [unset(f), ...options] : options };
    }
    case "one": {
      const options = f.options.map((o, i) => ({ value: String(i), label: o.label }));
      return { ...base, type: "choice", value: place(f.options, f.start), options: f.start === undefined || !f.required ? [unset(f), ...options] : options, ...(options.length > LISTED && { list: true }) };
    }
    case "many":
      return { ...base, type: "checks", values: (f.start ?? []).map((v) => place(f.options, v)), options: f.options.map((_, i) => String(i)), labels: f.options.map((o) => o.label), at: 0 };
  }
}

const unset = (f: ElicitField) => ({ value: NONE, label: f.required ? "choose one" : "not answered" });

/** What the form has for a field, as formContent reads it. */
function answerOf(f: ElicitField, got: FormField): string | boolean | string[] | undefined {
  if (got.type === "checks") return f.kind === "many" ? f.options.filter((_, i) => got.values.includes(String(i))).map((o) => o.value) : undefined;
  if (got.type === "text") return got.value;
  if (got.value === NONE) return undefined;
  return f.kind === "one" ? f.options[Number(got.value)]!.value : got.value === "true";
}

/** The server's words, wrapped, in at most `max` rows; what does not fit is said (the conversation gets it whole). */
function message(text: string, cols: number, max: number): string[] {
  if (!text) return [];
  const all = wrap(text, Math.max(10, cols - 2)).map((l) => ` ${l}`);
  return all.length <= max ? all : [...all.slice(0, Math.max(1, max - 1)), " " + dim(`… ${all.length - Math.max(1, max - 1)} more lines, in the conversation once you answer`, true)];
}

/** A form of the server's: Send checks every field first, Decline says no, and Esc leaves it without an answer. */
export function formQuestion(request: ElicitForm, done: (answer: ElicitAnswer) => void): Overlay {
  const send = request.fields.length ? "Send" : "Accept";
  const form: Form = {
    title: `The MCP server ${request.server} asks you`,
    ...(request.fields.length && { subtitle: `what you send goes to ${request.server} · * required` }),
    fields: request.fields.map(formField),
    buttons: [send, "Decline"],
    index: 0,
    cursor: 0,
  };
  const first = form.fields[0];
  if (first?.type === "text") form.cursor = units(first.value).length;
  /** The choices of a field with many, over the form. */
  let list: { picker: Picker; field: FormField & { type: "choice" } } | undefined;

  const submit = () => {
    const r = formContent(request.fields, (key) => {
      const i = request.fields.findIndex((f) => f.key === key);
      return answerOf(request.fields[i]!, form.fields[i]!);
    });
    if ("content" in r) return done({ action: "accept", content: r.content });
    form.index = request.fields.findIndex((f) => f.key === r.key);
    const field = form.fields[form.index]!;
    if (field.type === "text") form.cursor = units(field.value).length;
    form.message = { kind: "error", text: `${short(request.fields[form.index]!.label, LABEL)} ${r.problem}` };
  };

  return {
    rows: (cols, maxRows, page) => {
      if (list) return { rows: pickerRows(list.picker, cols, maxRows, true, page) };
      const bare = formRows({ ...form, text: [] }, cols, true, Infinity, page).rows.length;
      const text = message(request.message, cols, Math.max(3, maxRows - bare));
      return formRows({ ...form, text }, cols, true, maxRows, page);
    },
    key: (key) => {
      if (list) {
        const r = pickerKey(list.picker, key);
        if (r === "choose") {
          const option = chosen(list.picker)?.option;
          if (!option) return;
          list.field.value = option.value!;
        } else if (r !== "cancel") return;
        list = undefined;
        return;
      }
      const action = formKey(form, key);
      if (action?.kind === "cancel") done({ action: "cancel" });
      else if (action?.kind === "button") action.button === send ? submit() : done({ action: "decline" });
      else if (action?.kind === "change") form.message = undefined;
      else if (action?.kind === "list") {
        const field = form.fields[form.index] as FormField & { type: "choice" };
        list = { field, picker: { title: field.label, options: field.options.map((o) => ({ ...o, current: o.value === field.value })), index: Math.max(0, field.options.findIndex((o) => o.value === field.value)), filter: "" } };
      }
    },
  };
}

/**
 * The address in rows, cut at the width and nowhere else (so it is the address, whole), with the site in bold: what
 * comes before and after it can be made to look like another.
 */
function addressRows(page: ElicitPage, cols: number): string[] {
  const room = Math.max(20, cols - 6);
  const start = page.url.indexOf("//") + 2;
  const at = Math.max(start, page.url.lastIndexOf("@", page.url.indexOf("/", start)) + 1);
  const rows: string[] = [];
  for (let i = 0; i < page.url.length; i += room) {
    const end = Math.min(page.url.length, i + room);
    const [from, to] = [Math.min(Math.max(at, i), end), Math.min(Math.max(at + page.host.length, i), end)];
    rows.push("   " + page.url.slice(i, from) + (to > from ? bold(page.url.slice(from, to), true) : "") + page.url.slice(to, end));
  }
  return rows;
}

/** The yes before a page opens in the browser: the server, its words, the whole address, and what is odd about it. */
export function pageQuestion(page: ElicitPage, done: (answer: ElicitAnswer) => void): Overlay {
  const picker: Picker = {
    title: `Open ${page.host} in your browser?`,
    options: [{ label: "Yes, open it", value: "yes" }, { label: "No", value: "no" }],
    index: 0,
  };
  /** The address alone, when it does not fit beside the question. */
  let whole = false;
  /** Where each screen is in it, the terminal and the /tracker page: the first row shown, the last one it can be, and whether it had to be cut. */
  const [onTerminal, onTracker] = [{ from: 0, last: 0, cut: false }, { from: 0, last: 0, cut: false }];
  const views = [onTerminal, onTracker];
  return {
    rows: (cols, maxRows, onPage) => {
      const address = addressRows(page, cols);
      const view = onPage ? onTracker : onTerminal;
      if (whole) {
        const room = Math.max(1, maxRows - 2);
        view.last = Math.max(0, address.length - room);
        view.from = Math.min(view.from, view.last);
        const { from, last } = view;
        const hidden = last ? ` · ${from} above, ${last - from} below` : "";
        return { rows: [clip(" " + bold(`The address ${page.server} wants you to open`, true), cols), ...address.slice(from, from + room), clip(" " + dim(`↑/↓ scroll · Esc back${hidden}`, true), cols)] };
      }
      const title = clip(" " + bold(`The MCP server ${page.server} asks you to open a page`, true), cols);
      const warnings = page.warnings.flatMap((w) => wrap(`! ${w}`, Math.max(10, cols - 6)).map((l) => "   " + yellow(l, true)));
      const choices = pickerRows(picker, cols, maxRows, true, onPage).length;
      // the question, the warnings and the blanks stay; then the address; the server's words get what is left
      const room = maxRows - choices - warnings.length - 3;
      const fits = address.length <= Math.max(2, room - 1);
      const shown = fits ? address : address.slice(0, Math.max(1, room - 2));
      view.cut = !fits;
      if (!fits) shown.push("   " + dim(`… ${address.length - shown.length} more rows · w shows the whole address`, true));
      const asked: Picker = { ...picker, ...(!fits && { actions: [{ key: "w", label: "whole address" }] }) };
      const text = message(page.message, cols, Math.max(1, room - shown.length));
      return { rows: [title, ...text, "", ...shown, ...warnings, "", ...pickerRows(asked, cols, choices, true, onPage)] };
    },
    key: (key) => {
      if (whole) {
        if (key === "\x1b" || key === "\r" || key === "text:q" || key === "text:w") whole = false;
        else if (key === "\x1b[A" || key === "\x1bOA") for (const v of views) v.from = Math.max(0, v.from - 1);
        else if (key === "\x1b[B" || key === "\x1bOB") for (const v of views) v.from = Math.min(v.last, v.from + 1);
        return;
      }
      if (/^text:w$/i.test(key) && views.some((v) => v.cut)) {
        whole = true;
        for (const v of views) v.from = 0;
        return;
      }
      const r = pickerKey(picker, key);
      if (r === "cancel") done({ action: "cancel" });
      else if (r === "choose") done({ action: chosen(picker)?.value === "yes" ? "accept" : "decline" });
    },
  };
}

/** The page is open and the call waits for it: it goes on when the server says the page is done, or the person does. */
export function pageWait(page: ElicitPage, done: (again: boolean) => void): Overlay {
  const picker: Picker = {
    title: `Finish at ${page.host}, in the browser`,
    subtitle: `it goes on by itself once ${page.server} says the page is done`,
    options: [{ label: "I'm done, go on", value: "yes" }, { label: "Give up", value: "no", detail: "the call fails (Esc)" }],
    index: 0,
  };
  return {
    rows: (cols, maxRows, onPage) => ({ rows: pickerRows(picker, cols, maxRows, true, onPage) }),
    key: (key) => {
      const r = pickerKey(picker, key);
      if (r === "cancel") done(false);
      else if (r === "choose") done(chosen(picker)?.value === "yes");
    },
  };
}

/**
 * A question that comes while the person may be typing: the first keys are not for it, and Ctrl+C stops the whole
 * turn (Esc only leaves this question, and a server could ask another).
 */
export function arriving(overlay: Overlay, stop: () => void, now = Date.now): Overlay {
  const from = now() + SETTLE_MS;
  return {
    rows: overlay.rows,
    key: (key) => {
      if (key === "\x03") return stop();
      if (now() >= from) overlay.key(key);
    },
  };
}

/** What the server asked and what came of it, for the conversation. `gone`: the server took the question back. */
export function answered(request: ElicitRequest, answer: ElicitAnswer, gone: boolean): Block[] {
  const said = request.message ? `${request.server} asked: ${request.message}` : `${request.server} asked you something`;
  const end = gone ? "it no longer waits for an answer" : answer.action === "decline" ? "you declined" : answer.action === "cancel" ? "you left it without an answer" : undefined;
  if (end) return [{ lines: [said, `→ ${end}`] }];
  if (request.mode === "url") return [{ lines: [said, `→ the page: ${request.url}`] }];
  const content = (answer.action === "accept" && answer.content) || {};
  const shown = (f: ElicitField): string | undefined => {
    const v = content[f.key];
    if (v === undefined) return undefined;
    const label = (value: string) => ("options" in f ? (f.options.find((o) => o.value === value)?.label ?? value) : value);
    return typeof v === "boolean" ? (v ? "yes" : "no") : Array.isArray(v) ? v.map(label).join(", ") || "none" : label(String(v));
  };
  const pairs = request.fields.flatMap((f) => {
    const v = shown(f);
    return v === undefined ? [] : [[f.label, v] as const];
  });
  return [{ lines: [said, pairs.length ? "→ you sent" : "→ you accepted"] }, ...(pairs.length ? [{ pairs }] : [])];
}
