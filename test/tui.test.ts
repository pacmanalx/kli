import { expect, test } from "bun:test";
import { helpText } from "../src/cli/args.ts";
import { beside, blockRows, GUTTER, hang, pairRows, wrap } from "../src/cli/output.ts";
import { PORTRAIT_WIDTH, portraitRows } from "../src/cli/portrait.ts";
import { KeyReader, keys } from "../src/cli/tui.ts";

test("wrap keeps words whole, keeps indentation and breaks words that do not fit", () => {
  expect(wrap("the quick brown fox", 10)).toEqual(["the quick", "brown fox"]);
  expect(wrap("  indented line\nnext", 20)).toEqual(["  indented line", "next"]);
  expect(wrap("abcdefghijkl", 5)).toEqual(["abcde", "fghij", "kl"]);
  expect(wrap("", 5)).toEqual([""]);
  expect(wrap("ação é ótima", 7)).toEqual(["ação é", "ótima"]);
  expect(wrap("~/dev/projects/kli/sessions/x.jsonl", 20)).toEqual(["~/dev/projects/kli/", "sessions/x.jsonl"]);
});

test("pairs are two columns: a long text wraps beside its name, never under the next one", () => {
  const rows = pairRows([["/stack again", "the last message runs on the whole stack, joined or side by side"], ["/help", "this help"]], 48, false);
  expect(rows).toEqual([
    "/stack again  the last message runs on the whole",
    "              stack, joined or side by side",
    "/help         this help",
  ]);
  for (const r of rows) expect(Bun.stringWidth(r)).toBeLessThanOrEqual(48);
});

test("a name wider than its column goes alone on its row, and a narrow screen puts each text under its name", () => {
  expect(pairRows([["a name far too wide for a third", "its text"], ["x", "y"]], 60, false)).toEqual([
    "a name far too wide for a third",
    `${" ".repeat(22)}its text`,
    `x${" ".repeat(21)}y`,
  ]);
  expect(pairRows([["/model [name]", "choose one, or add, edit and delete them"]], 30, false)).toEqual([
    "/model [name]",
    "  choose one, or add, edit and",
    "  delete them",
  ]);
});

test("a long line of output in a pair wraps under its │, each row with the mark, also on a narrow screen", () => {
  const text = `running for 3s · npm run dev\n${GUTTER}ready in 120 ms, listening on http://localhost:5173 and watching src\n${GUTTER}ok`;
  expect(pairRows([["b1", text]], 44, false)).toEqual([
    "b1  running for 3s · npm run dev",
    "    │ ready in 120 ms, listening on",
    "    │ http://localhost:5173 and watching src",
    "    │ ok",
  ]);
  expect(pairRows([["b1", text]], 26, false)).toEqual([
    "b1",
    "  running for 3s · npm run",
    "  dev",
    "  │ ready in 120 ms,",
    "  │ listening on",
    "  │ http://localhost:5173",
    "  │ and watching src",
    "  │ ok",
  ]);
  // with color the mark is dim and the output keeps the terminal's own color
  expect(pairRows([["b1", `${GUTTER}ok`]], 44, true)).toEqual(["\x1b[1mb1\x1b[0m  \x1b[2m│\x1b[0m ok"]);
  // a │ inside the line is the output's own
  expect(pairRows([["b1", "a │ b"]], 44, false)).toEqual(["b1  a │ b"]);
});

test("a pair's rows of its own come under its text, drawn at the text's width, also on a narrow screen", () => {
  const widths: number[] = [];
  const more = (width: number) => {
    widths.push(width);
    return [`│ ${"x".repeat(width - 2)}`];
  };
  expect(pairRows([["a1", "running for 3s · mac/claude (CLI agent)", more]], 60, false)).toEqual([
    "a1  running for 3s · mac/claude (CLI agent)",
    `    │ ${"x".repeat(54)}`,
  ]);
  expect(pairRows([["a1", "running", more]], 26, false)).toEqual(["a1", "  running", `  │ ${"x".repeat(22)}`]);
  expect(widths).toEqual([56, 24]);
});

test("blocks go one under the other, a blank row between them, each with its title in bold", () => {
  const rows = blockRows([{ title: "Keys", pairs: [["Esc", "stops it"]] }, { lines: ["The model works in this folder."] }], 40, true);
  expect(rows).toEqual(["\x1b[1mKeys\x1b[0m", "\x1b[1mEsc\x1b[0m  stops it", "", "The model works in this folder."]);
  // the texts of blocks whose names are about as wide start at the same column
  expect(blockRows([{ pairs: [["model", "a"]] }, { pairs: [["instructions", "b"]] }], 60, false)).toEqual(["model         a", "", "instructions  b"]);
  // a block of much shorter names keeps its texts near them
  expect(blockRows([{ pairs: [["nist", "a"]] }, { pairs: [["/entropy <name> <url>", "b"]] }], 90, false)).toEqual(["nist  a", "", "/entropy <name> <url>  b"]);
});

test("keys splits escape sequences, control keys, paste and text", () => {
  expect([...keys("olá\x1b[D\x7f\r")]).toEqual(["text:olá", "\x1b[D", "\x7f", "\r"]);
  expect([...keys("\x1b[200~a\nb\x1b[201~x")]).toEqual(["paste:a\nb", "text:x"]);
  expect([...keys("\x1b[5~\x1b\x03")]).toEqual(["\x1b[5~", "\x1b", "\x03"]);
  // with Option as Meta, ESC comes before the key: Option+Delete, Option+Enter and Option+← are one key each, never an
  // Esc (which stopped the answer) and then the key
  expect([...keys("\x1b\x7f\x1b\r\x1b\x1b[D\x1bb")]).toEqual(["\x1b\x7f", "\x1b\r", "\x1b\x1b[D", "\x1bb"]);
  expect([...keys("\x1b\x1b")]).toEqual(["\x1b", "\x1b"]);
});

test("a paste that comes in blocks is one paste, wherever it is cut, and none of its line breaks is an Enter", () => {
  const all = "oi \x1b[200~um\r!dois\r/três\x1b[201~\x1b[D\r";
  const whole = ["text:oi ", "paste:um\r!dois\r/três", "\x1b[D", "\r"];
  expect(new KeyReader().read(all)).toEqual(whole);
  // the start marker is cut only after its digits: ESC and ESC [ alone are keys
  const start = all.indexOf("\x1b") + 3;
  for (let a = start; a < all.indexOf("\x1b[D"); a++)
    for (let b = a; b <= all.indexOf("\x1b[D"); b++) {
      const reader = new KeyReader();
      expect([all.slice(0, a), all.slice(a, b), all.slice(b)].flatMap((d) => reader.read(d))).toEqual(whole);
    }
  // two pastes, the second one cut
  const two = new KeyReader();
  expect(two.read("\x1b[200~a\x1b[201~\x1b[200~b\r")).toEqual(["paste:a"]);
  expect(two.read("c\x1b[201~\r")).toEqual(["paste:b\rc", "\r"]);
});

test("a key cut between blocks is one key, Esc does not wait, and Ctrl+C ends a paste whose end was lost", () => {
  const reader = new KeyReader();
  expect(reader.read("a\x1b[1;3")).toEqual(["text:a"]);
  expect(reader.read("D")).toEqual(["\x1b[1;3D"]);
  expect(reader.read("\x1b")).toEqual(["\x1b"]);
  expect(reader.read("\x1b[200~perdido\r")).toEqual([]);
  expect(reader.read("\x03")).toEqual(["paste:perdido\r"]);
  expect(reader.read("\r")).toEqual(["\r"]);
});

test("a long line hangs under its column when it breaks, and its color carries over the break", () => {
  expect(hang("  L7  bool  once", 80, 10)).toEqual(["  L7  bool  once"]);
  expect(hang("  L7  bool  per doc of the folder and per item", 32, 10)).toEqual(["  L7  bool  per doc of the", "            folder and per item"]);
  expect(hang("\x1b[2mone two three four\x1b[0m", 9, 2)).toEqual(["\x1b[2mone two\x1b[0m", "  \x1b[2mthree\x1b[0m", "  \x1b[2mfour\x1b[0m"]);
});

test("kli --help: titles at the margin, each command beside what it does, wrapped under its column", () => {
  const rows = helpText(90, false).split("\n");
  // the column is a third of the width: the longest command (kli prereg …) goes alone on its row
  expect(rows.slice(0, 4)).toEqual(["kli", "", "Usage", `  kli "prompt"${" ".repeat(19)}answer and exit`]);
  const dap = rows.findIndex((r) => r.startsWith("  kli dap "));
  expect(rows[dap + 1]).toStartWith(`${" ".repeat(33)}Code extension`);
  for (const r of rows) expect(Bun.stringWidth(r)).toBeLessThanOrEqual(90);
});

test("two columns side by side: the left padded to its width, the shorter column ending in blanks", () => {
  expect(beside(["ab", "c", "d"], 3, ["x", "y"], 2)).toEqual(["ab   x", "c    y", "d"]);
  expect(beside(["a"], 2, ["x", "y"])).toEqual(["a    x", "     y"]);
});

test("the portrait of /jobs: rows of one width, the light parts dense on a dark background and the other way round", () => {
  const dark = portraitRows(true);
  const light = portraitRows(false);
  expect(dark.length).toBeGreaterThan(10);
  for (const r of [...dark, ...light]) expect(Bun.stringWidth(r)).toBe(PORTRAIT_WIDTH);
  // where the dark background shows a space, the light one shows the densest character
  expect(dark[0]![0]).toBe(" ");
  expect(light[0]![0]).toBe("@");
});
