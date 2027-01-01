import { expect, test } from "bun:test";
import { caretAt, editKey, layout, PromptInput, rowText, TextInput, units } from "../src/cli/input.ts";

/** Types each key into a fresh input (with its own kill ring), as the terminal sends them. */
function typed(text: string, ...keys: string[]): TextInput {
  const t = new TextInput(text, true, []);
  for (const k of keys) editKey(t, k);
  return t;
}

/** The text with a | where the caret is. */
const shown = (t: TextInput) => t.chars.slice(0, t.cursor).join("") + "|" + t.chars.slice(t.cursor).join("");

test("graphemes are the units: an emoji with a modifier or an accent goes whole", () => {
  expect(units("a👍🏽é")).toEqual(["a", "👍🏽", "é"]);
  expect(shown(typed("ok 👍🏽", "\x7f"))).toBe("ok |");
  // control characters pasted along go (an escape would draw over the screen); lines and tabs stay
  expect(typed("", "paste:a\x1b[31mb\tc\r\nd").text).toBe("a[31mb\tc\nd");
});

test("Option+←/→ go a word back and on, in every form a terminal sends them", () => {
  const text = "git commit -m src/utils/foo.ts";
  for (const back of ["\x1bb", "\x1b[1;3D", "\x1b\x1b[D", "\x1b[1;5D"]) expect(shown(typed(text, back))).toBe("git commit -m src/utils/foo.|ts");
  expect(shown(typed(text, "\x1bb", "\x1bb", "\x1bb"))).toBe("git commit -m src/|utils/foo.ts");
  for (const on of ["\x1bf", "\x1b[1;3C", "\x1b\x1b[C", "\x1b[1;5C"]) expect(shown(typed(text, "\x01", on))).toBe("git| commit -m src/utils/foo.ts");
  // ← and → still go one at a time, Ctrl+A and Ctrl+E to the ends of the line
  expect(shown(typed("abc", "\x1b[D", "\x1b[D", "\x1b[C"))).toBe("ab|c");
  expect(shown(typed("one\ntwo", "\x01"))).toBe("one\n|two");
  expect(shown(typed("one\ntwo", "\x01", "\x1b[D", "\x01"))).toBe("|one\ntwo");
});

test("Ctrl+W erases to the space before, Option+Delete only the word, Alt+D the word after", () => {
  expect(shown(typed("cat src/utils/foo.ts", "\x17"))).toBe("cat |");
  expect(shown(typed("cat src/utils/foo.ts", "\x1b\x7f"))).toBe("cat src/utils/foo.|");
  expect(shown(typed("cat src/utils/foo.ts", "\x01", "\x1bd"))).toBe("| src/utils/foo.ts");
  expect(shown(typed("cat src/utils/foo.ts", "\x01", "\x1bd", "\x1bd"))).toBe("|/utils/foo.ts");
});

test("Ctrl+U and Ctrl+K erase to the ends of the line; at an end, the line break; Ctrl+Y pastes it all back", () => {
  expect(shown(typed("one\ntwo three", "\x1bb", "\x15"))).toBe("one\n|three");
  // pressed again at the start of the line, it goes up the lines; the kills in a row paste back as one
  const t = typed("one\ntwo three", "\x1bb", "\x15", "\x15", "\x15");
  expect(shown(t)).toBe("|three");
  editKey(t, "\x19");
  expect(shown(t)).toBe("one\ntwo |three");
  expect(shown(typed("one\ntwo", "\x01", "\x1b[D", "\x0b"))).toBe("one|two");
  expect(shown(typed("one two\nthree", "\x01", "\x1b[D", "\x1bb", "\x0b"))).toBe("one |\nthree");
});

test("Alt+Y right after Ctrl+Y pastes what was erased before", () => {
  const t = typed("alpha beta", "\x17", "\x17");
  expect(t.text).toBe("");
  // two kills in a row are one: erase something else between them to have two
  const ring: string[] = [];
  const u = new TextInput("alpha beta", true, ring);
  editKey(u, "\x17");
  editKey(u, "\x1b[D");
  editKey(u, "\x17");
  expect(ring).toEqual(["alpha", "beta"]);
  editKey(u, "\x19");
  expect(shown(u)).toBe("alpha| ");
  editKey(u, "\x1by");
  expect(shown(u)).toBe("beta| ");
  editKey(u, "\x1by");
  expect(shown(u)).toBe("alpha| ");
  // after anything else, Alt+Y does nothing
  editKey(u, "\x1b[D");
  editKey(u, "\x1by");
  expect(u.text).toBe("alpha ");
});

test("Ctrl+_ undoes typing a word at a time, a paste at once, and a prompt Ctrl+C cleared", () => {
  const t = typed("");
  for (const c of "make the tea") editKey(t, "text:" + c);
  editKey(t, "\x1f");
  expect(t.text).toBe("make the ");
  editKey(t, "paste: now");
  editKey(t, "\x1f");
  expect(t.text).toBe("make the ");
  editKey(t, "\x7f");
  editKey(t, "\x7f");
  editKey(t, "\x1f");
  expect(t.text).toBe("make the ");
  t.clear();
  expect(t.text).toBe("");
  editKey(t, "\x1f");
  expect(t.text).toBe("make the ");
});

test("a new line: Ctrl+J, Option+Enter and Shift+Enter in the prompt; a form's field stays on one line", () => {
  for (const nl of ["\n", "\x1b\r", "\x1b[13;2u", "\x1b[27;2;13~"]) expect(typed("a", nl, "text:b").text).toBe("a\nb");
  const field = new TextInput("a", false, []);
  expect(editKey(field, "\n")).toBe(false);
  editKey(field, "paste:b\nc");
  expect(field.text).toBe("abc");
  // Enter after a backslash, as in Claude Code
  const p = new PromptInput("first line\\");
  expect(p.continued()).toBe(true);
  expect(p.text).toBe("first line\n");
  expect(p.continued()).toBe(false);
});

const rowsOf = (text: string, width: number) => {
  const chars = units(text);
  return layout(chars, width).map((r) => rowText(chars, r, width));
};

test("the prompt wraps at word boundaries, cuts a longer word, and keeps its line breaks", () => {
  expect(rowsOf("the quick brown fox", 10)).toEqual(["the quick ", "brown fox"]);
  expect(rowsOf("abcdefghijklmno", 6)).toEqual(["abcdef", "ghijkl", "mno"]);
  expect(rowsOf("one\n\ntwo", 10)).toEqual(["one", "", "two"]);
  // wide characters take two cells; a tab, four
  expect(rowsOf("日本語のテキスト", 6)).toEqual(["日本語", "のテキ", "スト"]);
  expect(rowsOf("\tx", 10)).toEqual(["    x"]);
  // spaces where a row breaks hang at its end and are not drawn
  expect(rowsOf("abcde   fg", 5)).toEqual(["abcde", "fg"]);
});

test("the caret: at the start of the next row where one wraps, on a new row after hanging spaces at the end", () => {
  const chars = units("the quick brown");
  const rows = layout(chars, 10);
  expect(caretAt(rows, chars, 10, 10)).toEqual([1, 0]);
  expect(caretAt(rows, chars, 9, 10)).toEqual([0, 9]);
  expect(caretAt(rows, chars, chars.length, 10)).toEqual([1, 5]);
  const full = units("abcde ");
  expect(caretAt(layout(full, 5), full, 6, 5)).toEqual([1, 0]);
  const exact = units("abcde");
  expect(caretAt(layout(exact, 5), exact, 5, 5)).toEqual([0, 5]);
  const lines = units("ab\ncd");
  expect(caretAt(layout(lines, 5), lines, 2, 5)).toEqual([0, 2]);
  expect(caretAt(layout(lines, 5), lines, 3, 5)).toEqual([1, 0]);
});

test("↑/↓ go over the rows, keep the column, and say when they reach the first or the last", () => {
  const p = new PromptInput("short\nmuch longer line\nend");
  const width = 40;
  p.move(units("short\nmuch long").length);
  expect(p.vertical(-1, width)).toBe(true);
  expect(shown(p)).toBe("short|\nmuch longer line\nend");
  expect(p.vertical(-1, width)).toBe(false);
  // the column it aimed at comes back on a longer row
  expect(p.vertical(1, width)).toBe(true);
  expect(shown(p)).toBe("short\nmuch long|er line\nend");
  expect(p.vertical(1, width)).toBe(true);
  expect(shown(p)).toBe("short\nmuch longer line\nend|");
  expect(p.vertical(1, width)).toBe(false);
  // on a row that wraps, the caret stops before the start of the next
  const w = new PromptInput("aaaa bbbb cccc");
  w.move(units("aaaa bbbb cc").length);
  expect(w.vertical(-1, 5)).toBe(true);
  expect(shown(w)).toBe("aaaa bb|bb cccc");
  const v = new PromptInput("ab cdefg");
  expect(v.vertical(-1, 5)).toBe(true);
  expect(shown(v)).toBe("ab| cdefg");
});

test("the prompts sent come back with ↑, and what was being typed after the newest", () => {
  const p = new PromptInput();
  p.insert("first");
  p.submit();
  p.insert("second");
  p.submit();
  p.insert("draft");
  p.recall(-1);
  expect(p.text).toBe("second");
  p.recall(-1);
  expect(p.text).toBe("first");
  p.recall(-1);
  expect(p.text).toBe("first");
  p.recall(1);
  p.recall(1);
  expect(p.text).toBe("draft");
});

test("a prompt sent on the page is among the ones ↑ brings, and does not move who is on another", () => {
  const p = new PromptInput();
  p.insert("first");
  p.submit();
  p.remember("from the page");
  p.insert("draft");
  p.recall(-1);
  expect(p.text).toBe("from the page");
  p.recall(-1);
  p.remember("later");
  expect(p.text).toBe("first");
  p.recall(1);
  expect(p.text).toBe("from the page");
  p.recall(1);
  p.recall(1);
  expect(p.text).toBe("draft");
});

test("a prompt taller than its room shows the rows around the caret, and moves only as much as it needs", () => {
  const p = new PromptInput(Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n"));
  let v = p.view(40, 8);
  expect([v.total, v.top, v.caret[0]]).toEqual([12, 4, 11]);
  p.move(units("line 1\nline 2\nline 3\nline 4\nline 5\nline 6").length);
  v = p.view(40, 8);
  expect(v.top).toBe(4);
  p.move(units("line 1\nline").length);
  v = p.view(40, 8);
  expect([v.top, v.caret[0]]).toEqual([1, 1]);
  // fewer rows than the room: all of them, from the first
  expect(new PromptInput("one").view(40, 8)).toMatchObject({ total: 1, top: 0, caret: [0, 3] });
});

test("a paste of 1 MB goes in whole, and is undone at once", () => {
  const text = "linha com ação e texto colado aqui.\n".repeat(30_000);
  const input = new PromptInput("antes  depois");
  input.move(6);
  input.insert(text, true);
  expect(input.text === `antes ${text} depois`).toBe(true);
  input.undo();
  expect(input.text).toBe("antes  depois");
});
