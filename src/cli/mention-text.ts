/**
 * The menu of @ as text: where the @ is, what a suggestion writes and what each key does. The terminal and the
 * /tracker page both use it, each on its own prompt, so nothing of Node or Bun comes in here.
 */

/** The @ the caret is in: its span in the prompt, and what was typed after it, up to the caret. */
export interface Typed {
  start: number;
  end: number;
  query: string;
}

export interface Suggestion {
  kind: "file" | "folder" | "resource" | "template" | "server";
  /** What goes after the @: src/a.ts, src/, docs:docs://kli/install, docs: (the server, to see what it has). */
  value: string;
  detail?: string;
}

/** The most suggestions there are. */
export const FOUND_MAX = 50;

export const plain = (s: string) => s.normalize("NFC").toLowerCase();

const isSpace = (u: string | undefined) => u === undefined || /\s/.test(u);

/** The @ the caret is in, if any: at the start of a word, or "in quotes" when the path has spaces. */
export function mentionAt(chars: readonly string[], cursor: number): Typed | undefined {
  let lineStart = cursor;
  while (lineStart > 0 && chars[lineStart - 1] !== "\n") lineStart--;
  const opens = (i: number) => chars[i] === "@" && (isSpace(chars[i - 1]) || chars[i - 1] === "(");
  // @"a path with spaces, its quotes still open at the caret
  for (let i = cursor - 2; i >= lineStart; i--) {
    if (!opens(i) || chars[i + 1] !== '"') continue;
    if (chars.slice(i + 2, cursor).includes('"')) break;
    let end = cursor;
    while (end < chars.length && chars[end] !== '"' && chars[end] !== "\n") end++;
    // without a closing quote after it, what follows the caret is the sentence's
    return { start: i, end: chars[end] === '"' ? end + 1 : cursor, query: chars.slice(i + 2, cursor).join("") };
  }
  let start = cursor;
  while (start > lineStart && !isSpace(chars[start - 1])) start--;
  if (chars[start] === "(") start++;
  if (start >= cursor || !opens(start) || chars[start + 1] === '"') return undefined;
  let end = cursor;
  while (end < chars.length && !isSpace(chars[end])) end++;
  return { start, end, query: chars.slice(start + 1, cursor).join("") };
}

/** What goes in the prompt for a suggestion: quotes when it has spaces; `open`, when the person goes on from it. */
export function mentionText(value: string, open = false): string {
  if (!/\s/.test(value)) return `@${value}`;
  return open ? `@"${value}` : `@"${value}"`;
}

export interface Menu {
  typed: Typed;
  items: Suggestion[];
  index: number;
}

/** The suggestion the keys are on is what was typed already: Enter sends the message. */
export const complete = (menu: Menu): boolean => {
  const value = menu.items[menu.index]?.value;
  return value !== undefined && plain(value) === plain(menu.typed.query);
};

/** The @ the menu would answer in a prompt: a ! command is the shell's, and a /command has its own words. */
export const typedIn = (chars: readonly string[], cursor: number): Typed | undefined => (chars[0] === "!" || chars[0] === "/" ? undefined : mentionAt(chars, cursor));

/** The menu with these suggestions: the one chosen stays chosen while the same text is there (the list of files came, a server connected). */
export function menuWith(before: Menu | undefined, typed: Typed, items: Suggestion[]): Menu | undefined {
  if (!items.length) return undefined;
  const at = before?.typed.query === typed.query ? items.findIndex((i) => i.value === before.items[before.index]?.value) : 0;
  return { typed, items, index: Math.max(0, at) };
}

/** What to write in the prompt, and where; `on`: the person goes on from it, and the menu with them. */
export interface Written {
  start: number;
  end: number;
  text: string;
  on: boolean;
}

/** Writes the suggestion chosen. Tab goes into a folder; a server and an address with blanks go on too. */
export function taken({ typed, items, index }: Menu, chars: readonly string[], tab: boolean): Written {
  const { kind, value } = items[index]!;
  const on = kind === "server" || kind === "template" || (kind === "folder" && tab);
  const space = !on && !/^\s/.test(chars[typed.end] ?? "");
  return { start: typed.start, end: typed.end, text: mentionText(value, on) + (space ? " " : ""), on };
}

/** Before a message goes with a mention typed whole: a folder gone into with Tab still has its quotes open. */
export function closing({ typed, items, index }: Menu, chars: readonly string[]): Written | undefined {
  if (chars[typed.start + 1] !== '"' || (typed.end !== typed.start + 2 && chars[typed.end - 1] === '"')) return undefined;
  return { start: typed.start, end: typed.end, text: mentionText(items[index]!.value), on: false };
}

export type MenuKey = "up" | "down" | "enter" | "tab";

/** What a key does in the menu: another one chosen, something written, or the message goes (`send`). */
export function menuDoes(menu: Menu, key: MenuKey, chars: readonly string[]): { index: number } | { write: Written } | { send: Written | undefined } {
  const n = menu.items.length;
  const next = { index: (menu.index + 1) % n };
  if (key === "up") return { index: (menu.index - 1 + n) % n };
  if (key === "down") return next;
  // typed whole already: Enter sends the message, as without the menu, and Tab goes on to what a folder has
  if (key === "enter") return complete(menu) ? { send: closing(menu, chars) } : { write: taken(menu, chars, false) };
  return complete(menu) && n > 1 ? next : { write: taken(menu, chars, true) };
}

/** What the keys do now, for the line under the suggestions. */
export function keysOf(menu: Menu): string {
  const enter = complete(menu) ? `Enter sends${menu.items.length > 1 ? " · Tab goes on" : ""}` : menu.items[menu.index]!.kind === "folder" ? "Enter takes it · Tab looks inside" : "Enter or Tab takes it";
  return `↑/↓ choose · ${enter} · Esc closes`;
}
