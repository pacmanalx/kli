import { editKey, TextInput, units } from "./input.ts";
import { bold, clay, clip, dim, green, red, wrap, yellow } from "./output.ts";

/**
 * A form in the place of the input line: text fields, choices (←/→), checklists (Space) and buttons. ↑/↓ or Tab
 * move between them, Esc cancels. The form only edits its values; the caller decides what a button or a list does.
 */
export type FormField = {
  /** What the field is for, in words, under it while it has focus. */
  note?: string;
} & (
  | {
      type: "text";
      key: string;
      label: string;
      value: string;
      placeholder?: string;
      /** Shown while the field has focus. */
      hint?: string;
      /** Enter asks the caller for a list to choose the value from. */
      list?: boolean;
      /** Shown as dots (an API key). */
      secret?: boolean;
    }
  /** `list`: Enter asks the caller for a list to choose from (many options, too many for ←/→). */
  | { type: "choice"; key: string; label: string; value: string; options: { value: string; label: string }[]; list?: boolean }
  /** `labels`: how each option shows, when not by itself. */
  | { type: "checks"; key: string; label: string; values: string[]; options: string[]; labels?: string[]; at: number }
);

export interface Form {
  title: string;
  subtitle?: string;
  /** Rows under the title, drawn already. */
  text?: string[];
  fields: FormField[];
  buttons: string[];
  /** Focus: a field, or past the fields, a button. */
  index: number;
  /** Caret in the focused text field. */
  cursor: number;
  message?: { kind: "busy" | "ok" | "error" | "info"; text: string };
}

export type FormAction =
  | { kind: "button"; button: string }
  | { kind: "list"; key: string }
  | { kind: "change"; key: string }
  | { kind: "cancel" }
  | undefined;

const width = (s: string) => Bun.stringWidth(s);

export function value(form: Form, key: string): string {
  const f = form.fields.find((x) => x.key === key);
  return f && f.type !== "checks" ? f.value : "";
}

export function checked(form: Form, key: string): string[] {
  const f = form.fields.find((x) => x.key === key);
  return f?.type === "checks" ? f.values : [];
}

function focus(form: Form, index: number): void {
  const stops = form.fields.length + form.buttons.length;
  form.index = (index + stops) % stops;
  const f = form.fields[form.index];
  form.cursor = f?.type === "text" ? units(f.value).length : 0;
}

/** Each text field edits with the prompt's keys (input.ts), on one line; a value the caller changed starts anew. */
const inputs = new WeakMap<FormField, TextInput>();

function inputOf(field: FormField & { type: "text" }, cursor: number): TextInput {
  let input = inputs.get(field);
  if (!input || input.text !== field.value) inputs.set(field, (input = new TextInput(field.value, false)));
  input.cursor = Math.max(0, Math.min(input.chars.length, cursor));
  return input;
}

/** Applies a key; says when a button was pressed, a list was asked for, a choice changed, or the form was left. */
export function formKey(form: Form, key: string): FormAction {
  const field = form.fields[form.index];
  switch (key) {
    case "\x1b":
    case "\x03":
      return { kind: "cancel" };
    case "\x1b[A":
    case "\x1bOA":
    case "\x1b[Z": // Shift+Tab
      focus(form, form.index - 1);
      return;
    case "\x1b[B":
    case "\x1bOB":
    case "\t":
      focus(form, form.index + 1);
      return;
  }
  if (!field) {
    // the buttons, in one row
    const at = form.index - form.fields.length;
    if (key === "\x1b[D" || key === "\x1bOD") focus(form, form.fields.length + ((at - 1 + form.buttons.length) % form.buttons.length));
    else if (key === "\x1b[C" || key === "\x1bOC") focus(form, form.fields.length + ((at + 1) % form.buttons.length));
    else if (key === "\r" || key === "text: ") return { kind: "button", button: form.buttons[at]! };
    return;
  }
  if (field.type === "choice") {
    const i = field.options.findIndex((o) => o.value === field.value);
    const step = key === "\x1b[D" || key === "\x1bOD" ? -1 : key === "\x1b[C" || key === "\x1bOC" || key === "text: " ? 1 : 0;
    if (step) {
      field.value = field.options[(i + step + field.options.length) % field.options.length]!.value;
      return { kind: "change", key: field.key };
    }
    if (key === "\r" && field.list) return { kind: "list", key: field.key };
    if (key === "\r") focus(form, form.index + 1);
    return;
  }
  if (field.type === "checks") {
    if (key === "\x1b[D" || key === "\x1bOD") field.at = (field.at - 1 + field.options.length) % field.options.length;
    else if (key === "\x1b[C" || key === "\x1bOC") field.at = (field.at + 1) % field.options.length;
    else if (key === "text: ") {
      const option = field.options[field.at]!;
      field.values = field.values.includes(option) ? field.values.filter((v) => v !== option) : [...field.values, option];
      return { kind: "change", key: field.key };
    } else if (key === "\r") focus(form, form.index + 1);
    return;
  }
  // a text field: Enter goes on (or asks for the list), the rest are the prompt's editing keys
  if (key === "\r") {
    if (field.list) return { kind: "list", key: field.key };
    focus(form, form.index + 1);
    return;
  }
  const input = inputOf(field, form.cursor);
  const before = field.value;
  if (!editKey(input, key)) return;
  field.value = input.text;
  form.cursor = input.cursor;
  return field.value !== before ? { kind: "change", key: field.key } : undefined;
}

/**
 * The form's rows, and where the caret goes (row and column, both from 0) when a text field has focus. With `maxRows`,
 * a form too tall for it scrolls its fields, so the one with focus and the buttons stay in view. `whole`, for the
 * /tracker page: the texts and the buttons wrap instead of being cut.
 */
export function formRows(form: Form, cols: number, color = true, maxRows = Infinity, whole = false): { rows: string[]; cursor?: [number, number] } {
  const labelW = Math.max(0, ...form.fields.map((f) => width(f.label)));
  const valueCol = 3 + labelW + 2; // " ❯ " + label + two spaces
  const room = Math.max(10, cols - valueCol - 1);
  const text = (s: string, paint: typeof dim) => (whole ? wrap(s, cols - 2) : [s]).map((l) => clip(" " + paint(l, color), cols));
  const head = text(form.title, bold);
  if (form.subtitle) head.push(...text(form.subtitle, dim));
  head.push(...(form.text ?? []), "");
  // the fields, and which of their rows are of the one with focus (past them all, with a button in focus)
  const rows: string[] = [];
  let focused: [from: number, to: number] | undefined;
  /** In a checklist, the row of the option it is at. */
  let option: number | undefined;
  let cursor: [number, number] | undefined;

  form.fields.forEach((f, i) => {
    const on = i === form.index;
    const from = rows.length;
    const head = ` ${on ? clay("❯", color) : " "} ${(on ? (s: string) => clay(bold(s, color), color) : (s: string) => s)(f.label + " ".repeat(labelW - width(f.label)))}  `;
    if (f.type === "text") {
      const shown = f.value ? f.value : f.placeholder ? dim(f.placeholder, color) : "";
      const hint = on && f.hint ? "   " + dim(f.hint, color) : "";
      // a long value scrolls so the caret stays in view
      const chars = f.secret ? units(f.value).map(() => "•") : units(f.value);
      let start = 0;
      if (on) while (width(chars.slice(start, form.cursor).join("")) > room - 1) start++;
      const visible = f.value ? chars.slice(start).join("") : shown;
      if (on) cursor = [rows.length, valueCol + width(chars.slice(start, form.cursor).join(""))];
      rows.push(clip(head + visible + hint, cols));
    } else if (f.type === "choice") {
      const label = f.options.find((o) => o.value === f.value)?.label ?? f.value;
      rows.push(clip(head + (on ? `${dim("‹", color)} ${label} ${dim("›", color)}` : label), cols));
    } else {
      // a checklist wraps under its own column
      const items = f.options.map((o, j) => {
        const box = f.values.includes(o) ? green("◉", color) : dim("○", color);
        const label = f.labels?.[j] ?? o;
        const text = on && j === f.at ? clay(bold(label, color), color) : label;
        return { text: `${box} ${text}`, w: width(label) + 2 };
      });
      let line = head;
      let used = 0;
      for (const [j, item] of items.entries()) {
        if (used && used + 2 + item.w > room) {
          rows.push(clip(line, cols));
          line = " ".repeat(valueCol);
          used = 0;
        }
        if (on && j === f.at) option = rows.length;
        line += (used ? "  " : "") + item.text;
        used += (used ? 2 : 0) + item.w;
      }
      rows.push(clip(line, cols));
    }
    if (on && f.note) rows.push(...wrap(f.note, room).map((l) => clip(" ".repeat(valueCol) + dim(l, color), cols)));
    if (on) focused = [from, rows.length];
  });

  const tail = [""];
  const buttons = form.buttons.map((b, j) => {
    const on = form.index === form.fields.length + j;
    return on ? clay(bold(`[ ${b} ]`, color), color) : dim(`[ ${b} ]`, color);
  });
  let line = "  ";
  for (const b of buttons) {
    if (whole && line.trim() && width(line) + 2 + width(b) > cols) {
      tail.push(line);
      line = "  ";
    }
    line += (line.trim() ? "  " : " ") + b;
  }
  tail.push(line, "");
  const m = form.message;
  if (m) {
    const paint = { busy: yellow, ok: green, error: red, info: dim }[m.kind];
    const icon = { busy: "◐", ok: "✓", error: "✕", info: "·" }[m.kind];
    tail.push(...text(`${icon} ${m.text}`, paint));
  }
  const f = form.fields[form.index];
  const keys =
    f?.type === "text"
      ? `type to edit${f.list ? " · Enter lists the choices" : ""}`
      : f?.type === "choice"
        ? `←/→ change${f.list ? " · Enter lists the choices" : ""}`
        : f?.type === "checks"
          ? "←/→ move · Space toggles"
          : "←/→ button · Enter presses it";
  // too tall: the part of the fields around the one with focus
  const space = Math.max(1, maxRows - head.length - tail.length - 1);
  let [from, to] = focused ?? [rows.length, rows.length];
  if (option !== undefined && to - from > space) [from, to] = [option, option + 1];
  const start = rows.length > space ? Math.max(0, Math.min(from, Math.max(to - space, from - Math.floor(space / 2)), rows.length - space)) : 0;
  const shown = rows.slice(start, start + space);
  const below = rows.length - start - shown.length;
  const hidden = start || below ? ` · ${[start && `${start} above`, below && `${below} below`].filter(Boolean).join(", ")}` : "";
  tail.push(...text(`${form.fields.length ? "↑/↓ field · " : ""}${keys} · Esc cancel${hidden}`, dim));
  const caret = cursor as [number, number] | undefined;
  return { rows: [...head, ...shown, ...tail], cursor: caret && [head.length + caret[0] - start, caret[1]] };
}
