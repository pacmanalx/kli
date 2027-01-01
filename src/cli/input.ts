/**
 * The text being typed, edited as Claude Code's prompt edits it: graphemes and a caret, words, a kill ring (Ctrl+K,
 * Ctrl+U, Ctrl+W, Option+Delete, Alt+D; Ctrl+Y and Alt+Y paste back), undo (Ctrl+_) and the keys each terminal sends
 * for them. The prompt adds lines, wrapped at the width and drawn whole (up to a room), and the prompts sent before;
 * the forms' text fields edit with the same keys, on one line.
 */

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Text as the units the caret moves over: graphemes, so an emoji or an accent is never split. */
export function units(text: string): string[] {
  return Array.from(graphemes.segment(text), (s) => s.segment);
}

/** The cells a unit takes on the screen: a tab as four spaces, the rest as the terminal draws it. */
export function cellWidth(unit: string): number {
  return unit === "\t" ? 4 : Bun.stringWidth(unit);
}

const isWord = (u: string | undefined) => u !== undefined && /[\p{L}\p{N}]/u.test(u);
const isSpace = (u: string | undefined) => u !== undefined && /\s/.test(u);

/** What was erased, newest first: one for the whole terminal, as readline's, so a form can paste what the prompt cut. */
const RING: string[] = [];
const RING_MAX = 16;
const UNDO_MAX = 200;
/** Each undo step is a copy of the text: with a big one, fewer steps are kept, up to this many units in all. */
const UNDO_UNITS = 5_000_000;

type Last = "type" | "erase" | "kill" | "yank" | "move" | "vertical" | "other";

export class TextInput {
  chars: string[] = [];
  cursor = 0;
  /** The last thing done: typing goes in one undo step a word at a time, kills in a row join in the ring. */
  protected last: Last = "other";
  private undos: { chars: string[]; cursor: number }[] = [];
  private yanked?: { start: number; end: number; at: number };

  constructor(
    text = "",
    /** A prompt has lines; a form's field has one, and a line break pasted in it goes. */
    readonly lines = true,
    private readonly ring: string[] = RING,
  ) {
    this.chars = units(this.clean(text));
    this.cursor = this.chars.length;
  }

  get text(): string {
    return this.chars.join("");
  }

  /** Replaces the text (a prompt from the history, a submit): nothing before it is undone. */
  set(text: string): void {
    this.chars = units(this.clean(text));
    this.cursor = this.chars.length;
    this.undos = [];
    this.last = "other";
  }

  /** Empties it (Ctrl+C on a prompt with text); Ctrl+_ brings it back. */
  clear(): void {
    if (!this.chars.length) return;
    this.save();
    this.chars = [];
    this.cursor = 0;
    this.last = "other";
  }

  insert(text: string, paste = false): void {
    const add = units(this.clean(text));
    if (!add.length) return;
    // typing is undone a word at a time, a paste at once
    if (paste || this.last !== "type" || (isSpace(this.chars[this.cursor - 1]) && !isSpace(add[0]))) this.save();
    this.put(this.cursor, this.cursor, add);
    this.cursor += add.length;
    this.last = paste ? "other" : "type";
  }

  /** Puts `text` in the place of a span, with the caret after it (a completion): Ctrl+_ undoes it at once. */
  replace(start: number, end: number, text: string): void {
    this.save();
    const add = units(this.clean(text));
    this.put(start, end, add);
    this.cursor = start + add.length;
    this.last = "other";
  }

  backspace(): void {
    if (this.cursor > 0) this.erase(this.cursor - 1, this.cursor);
  }

  del(): void {
    if (this.cursor < this.chars.length) this.erase(this.cursor, this.cursor + 1);
  }

  move(to: number): void {
    this.cursor = Math.max(0, Math.min(this.chars.length, to));
    this.last = "move";
  }

  /** Where the word before the caret starts: letters and digits make a word, and `_`, `.` and `/` end it. */
  wordStart(at = this.cursor): number {
    while (at > 0 && !isWord(this.chars[at - 1])) at--;
    while (at > 0 && isWord(this.chars[at - 1])) at--;
    return at;
  }

  wordEnd(at = this.cursor): number {
    while (at < this.chars.length && !isWord(this.chars[at])) at++;
    while (at < this.chars.length && isWord(this.chars[at])) at++;
    return at;
  }

  lineStart(at = this.cursor): number {
    while (at > 0 && this.chars[at - 1] !== "\n") at--;
    return at;
  }

  lineEnd(at = this.cursor): number {
    while (at < this.chars.length && this.chars[at] !== "\n") at++;
    return at;
  }

  /** Ctrl+W: back to the space before, so a path goes whole. */
  killToSpace(): void {
    let start = this.cursor;
    while (start > 0 && isSpace(this.chars[start - 1])) start--;
    while (start > 0 && !isSpace(this.chars[start - 1])) start--;
    this.kill(start, this.cursor, true);
  }

  /** Ctrl+U: back to the start of the line; at the start, the line break, so pressing again goes up the lines. */
  killLineBack(): void {
    const start = this.lineStart();
    this.kill(start === this.cursor ? Math.max(0, start - 1) : start, this.cursor, true);
  }

  /** Ctrl+K: on to the end of the line; at the end, the line break. */
  killLineForward(): void {
    const end = this.lineEnd();
    this.kill(this.cursor, end === this.cursor ? Math.min(this.chars.length, end + 1) : end, false);
  }

  /** Ctrl+Y: what was erased last goes back at the caret. */
  yank(): void {
    const text = this.ring[0];
    if (text === undefined) return;
    this.save();
    const add = units(this.clean(text));
    this.put(this.cursor, this.cursor, add);
    this.yanked = { start: this.cursor, end: this.cursor + add.length, at: 0 };
    this.cursor += add.length;
    this.last = "yank";
  }

  /** Alt+Y right after Ctrl+Y: what was pasted becomes what was erased before it. */
  yankPop(): void {
    const y = this.yanked;
    if (this.last !== "yank" || !y || this.ring.length < 2) return;
    y.at = (y.at + 1) % this.ring.length;
    const add = units(this.clean(this.ring[y.at]!));
    this.put(y.start, y.end, add);
    y.end = y.start + add.length;
    this.cursor = y.end;
  }

  undo(): void {
    const before = this.undos.pop();
    if (!before) return;
    this.chars = before.chars;
    this.cursor = before.cursor;
    this.last = "other";
  }

  /** Erases a span into the ring; kills in a row join, so Ctrl+U pressed three times pastes back as one. */
  kill(start: number, end: number, backward: boolean): void {
    if (start >= end) return;
    const text = this.chars.slice(start, end).join("");
    if (this.last === "kill" && this.ring.length) this.ring[0] = backward ? text + this.ring[0] : this.ring[0] + text;
    else {
      this.save();
      this.ring.unshift(text);
      this.ring.length = Math.min(this.ring.length, RING_MAX);
    }
    this.chars.splice(start, end - start);
    this.cursor = start;
    this.last = "kill";
  }

  private erase(start: number, end: number): void {
    if (this.last !== "erase") this.save();
    this.chars.splice(start, end - start);
    this.cursor = start;
    this.last = "erase";
  }

  protected save(): void {
    this.undos.push({ chars: [...this.chars], cursor: this.cursor });
    let units = this.undos.reduce((n, u) => n + u.chars.length, 0);
    while (this.undos.length > UNDO_MAX || (units > UNDO_UNITS && this.undos.length > 1)) units -= this.undos.shift()!.chars.length;
  }

  /** Units in the place of a span. Not a splice(...add): a big paste has more units than a call takes arguments. */
  private put(start: number, end: number, add: readonly string[]): void {
    this.chars = this.chars.slice(0, start).concat(add, this.chars.slice(end));
  }

  /** Lines and tabs are the only control characters kept: an escape pasted along would draw over the screen. */
  private clean(text: string): string {
    const plain = text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
    return this.lines ? plain : plain.replace(/\n+/g, "");
  }
}

/** A row of the prompt on the screen: units from `start` to `end`; a row that wrapped ends where the next one starts. */
export interface Row {
  start: number;
  end: number;
}

/**
 * The rows of a text at a width: a line break starts a row, a word that does not fit goes down whole (a longer one is
 * cut), and the spaces where a row breaks stay at its end without being drawn.
 */
export function layout(chars: readonly string[], width: number): Row[] {
  const rows: Row[] = [];
  let i = 0;
  for (;;) {
    let used = 0;
    let j = i;
    let brk = -1;
    while (j < chars.length && chars[j] !== "\n") {
      const w = cellWidth(chars[j]!);
      if (used + w > width && j > i) break;
      used += w;
      j++;
      if (isSpace(chars[j - 1])) brk = j;
    }
    if (j < chars.length && chars[j] !== "\n") {
      if (chars[j] === " " || chars[j] === "\t") while (j < chars.length && (chars[j] === " " || chars[j] === "\t")) j++;
      else if (brk > i) j = brk;
    }
    rows.push({ start: i, end: j });
    if (j >= chars.length) return rows;
    i = chars[j] === "\n" ? j + 1 : j;
  }
}

function widthOf(chars: readonly string[], start: number, end: number): number {
  let w = 0;
  for (let k = start; k < end; k++) w += cellWidth(chars[k]!);
  return w;
}

/**
 * The row and the column of the caret. Where a row wraps into the next, the caret is at the start of the next; after
 * spaces that hang past the width at the very end, it is on a new row (`rows.length`), where the next letter goes.
 */
export function caretAt(rows: readonly Row[], chars: readonly string[], cursor: number, width: number): [number, number] {
  let r = rows.length - 1;
  while (r > 0 && rows[r]!.start > cursor) r--;
  const w = widthOf(chars, rows[r]!.start, cursor);
  if (w <= width) return [r, w];
  return cursor === chars.length ? [rows.length, 0] : [r, width];
}

/** A row as it is drawn: tabs as spaces, without the spaces hanging past the width. */
export function rowText(chars: readonly string[], row: Row, width: number): string {
  let out = "";
  let used = 0;
  for (let k = row.start; k < row.end && chars[k] !== "\n"; k++) {
    const w = cellWidth(chars[k]!);
    if (used + w > width) break;
    out += chars[k] === "\t" ? "    " : chars[k];
    used += w;
  }
  return out;
}

/** The prompt: a text input with lines, drawn whole up to a room, and the prompts sent before (↑/↓). */
export class PromptInput extends TextInput {
  private history: string[] = [];
  private back = 0;
  private draft = "";
  /** The column ↑/↓ aim at, kept while they are pressed in a row, as in an editor. */
  private goal = 0;
  /** The first row shown when the text is taller than its room. */
  private top = 0;

  submit(): string {
    const text = this.text;
    if (text.trim()) this.history.push(text);
    this.back = 0;
    this.draft = "";
    this.top = 0;
    this.set("");
    return text;
  }

  /** A prompt sent from elsewhere (the /tracker page) is among the ones ↑ brings; what is typed here stays. */
  remember(text: string): void {
    this.history.push(text);
    // who was going through them stays on the same one
    if (this.back) this.back++;
  }

  /** The prompts sent before; what was being typed comes back after the newest. */
  recall(direction: -1 | 1): void {
    const next = this.back - direction;
    if (next < 0 || next > this.history.length) return;
    if (this.back === 0) this.draft = this.text;
    this.back = next;
    this.set(next === 0 ? this.draft : this.history[this.history.length - next]!);
  }

  /** Enter right after a backslash starts a new line, as in Claude Code; says whether it did. */
  continued(): boolean {
    if (this.chars[this.cursor - 1] !== "\\") return false;
    this.save();
    this.chars.splice(this.cursor - 1, 1, "\n");
    this.last = "other";
    return true;
  }

  /** ↑/↓ over the rows on the screen; false on the first or the last row, where they go through the history. */
  vertical(direction: -1 | 1, width: number): boolean {
    const rows = layout(this.chars, width);
    const [r, c] = caretAt(rows, this.chars, this.cursor, width);
    // from the new row past hanging spaces (r = rows.length), ↑ goes to the last row
    const target = r + direction;
    if (target < 0 || target >= rows.length) return false;
    if (this.last !== "vertical") this.goal = c;
    const row = rows[target]!;
    let at = row.start;
    let used = 0;
    while (at < row.end && this.chars[at] !== "\n" && used + cellWidth(this.chars[at]!) <= this.goal) used += cellWidth(this.chars[at++]!);
    // the end of a row that wraps is the start of the next: stop one before it
    const next = rows[target + 1];
    if (next && next.start === row.end && at === row.end && at > row.start) at--;
    this.cursor = at;
    this.last = "vertical";
    return true;
  }

  /**
   * What the screen shows: the rows, how many there are (one more when the caret waits on a new one), the first one in
   * view when they do not fit in `room`, and the caret. The view moves only as much as the caret needs.
   */
  view(width: number, room: number): { rows: Row[]; total: number; top: number; caret: [number, number] } {
    const rows = layout(this.chars, width);
    const caret = caretAt(rows, this.chars, this.cursor, width);
    const total = Math.max(rows.length, caret[0] + 1);
    this.top = Math.max(0, Math.min(this.top, caret[0], total - room));
    this.top = Math.max(this.top, caret[0] - room + 1);
    return { rows, total, top: this.top, caret };
  }
}

const KEYS: Record<string, (t: TextInput) => void> = {};
const bind = (keys: string[], action: (t: TextInput) => void) => keys.forEach((k) => (KEYS[k] = action));
bind(["\x7f", "\b"], (t) => t.backspace());
bind(["\x1b[3~"], (t) => t.del());
bind(["\x1b[D", "\x1bOD"], (t) => t.move(t.cursor - 1));
bind(["\x1b[C", "\x1bOC"], (t) => t.move(t.cursor + 1));
// a word back and on: Option+←/→ arrive as ESC b and ESC f (Terminal, VS Code) or with the Alt modifier (others),
// Option as Meta adds an ESC before the arrow, and Ctrl+←/→ are the same on Linux
bind(["\x1bb", "\x1b[1;3D", "\x1b[1;9D", "\x1b\x1b[D", "\x1b\x1bOD", "\x1b[1;5D"], (t) => t.move(t.wordStart()));
bind(["\x1bf", "\x1b[1;3C", "\x1b[1;9C", "\x1b\x1b[C", "\x1b\x1bOC", "\x1b[1;5C"], (t) => t.move(t.wordEnd()));
bind(["\x01", "\x1b[H", "\x1bOH", "\x1b[1~", "\x1b[7~"], (t) => t.move(t.lineStart()));
bind(["\x05", "\x1b[F", "\x1bOF", "\x1b[4~", "\x1b[8~"], (t) => t.move(t.lineEnd()));
bind(["\x17"], (t) => t.killToSpace());
bind(["\x1b\x7f"], (t) => t.kill(t.wordStart(), t.cursor, true)); // Option+Delete
bind(["\x1bd", "\x1b[3;3~", "\x1b[3;5~"], (t) => t.kill(t.cursor, t.wordEnd(), false)); // Alt+D, Option+fn+Delete
bind(["\x15"], (t) => t.killLineBack());
bind(["\x0b"], (t) => t.killLineForward());
bind(["\x19"], (t) => t.yank());
bind(["\x1by"], (t) => t.yankPop());
bind(["\x1f"], (t) => t.undo()); // Ctrl+_ (also Ctrl+Shift+-)
// a new line in the prompt: Ctrl+J, Option+Enter (ESC Enter) and Shift+Enter where the terminal tells it from Enter
const NEWLINE = new Set(["\n", "\x1b\r", "\x1b\n", "\x1b[13;2u", "\x1b[27;2;13~"]);

/** Applies an editing key; says whether it was one. The caller keeps Enter, Esc, ↑/↓ and the rest. */
export function editKey(input: TextInput, key: string): boolean {
  if (key.startsWith("text:")) input.insert(key.slice(5));
  else if (key.startsWith("paste:")) input.insert(key.slice(6), true);
  else if (NEWLINE.has(key)) {
    if (!input.lines) return false;
    input.insert("\n");
  } else {
    const action = KEYS[key];
    if (!action) return false;
    action(input);
  }
  return true;
}
