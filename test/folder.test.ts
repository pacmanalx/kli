import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { folderOverlay, folderPath, folderProblem, foldersIn, sameFolder, shownFolder } from "../src/cli/folder.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "kli-folder-")));
const config = { locations: { laptop: { type: "machine", providers: { ollama: { type: "server", port: 11434 } } } }, model: "laptop/ollama/qwen3" };
const before = process.env.KLI_CONFIG;
beforeAll(() => {
  for (const d of ["site/src/deep", "site/.git", "api", "my notes", "broken", "closed"]) mkdirSync(join(base, d), { recursive: true });
  writeFileSync(join(base, "a.txt"), "a");
  symlinkSync(join(base, "api"), join(base, "link"));
  symlinkSync(join(base, "gone"), join(base, "nowhere"));
  writeFileSync(join(base, "config.json"), JSON.stringify(config));
  process.env.KLI_CONFIG = join(base, "config.json");
});
afterAll(() => {
  if (before === undefined) delete process.env.KLI_CONFIG;
  else process.env.KLI_CONFIG = before;
  chmodSync(join(base, "closed"), 0o700);
  rmSync(base, { recursive: true, force: true });
});

const DOWN = "\x1b[B";
const RIGHT = "\x1b[C";
const LEFT = "\x1b[D";

/** The list open at `at`, what was chosen in it, and its rows as text. */
function open(at: string, refuse?: string, warning?: string) {
  const went: string[] = [];
  let closed = 0;
  const overlay = folderOverlay({ at, ...(warning && { warning }), choose: (p) => (went.push(p), refuse), close: () => closed++ });
  return {
    went,
    closed: () => closed,
    press: (...keys: string[]) => keys.forEach((k) => overlay.key(k)),
    text: () => Bun.stripANSI(overlay.rows(140, 30).rows.join("\n")),
  };
}

test("a path as a person writes it: ~, relative, quoted, with the \\ of a dragged folder", () => {
  expect(folderPath("~", base)).toBe(homedir());
  expect(folderPath("~/dev", base)).toBe(join(homedir(), "dev"));
  expect(folderPath("../x", join(base, "api"))).toBe(join(base, "x"));
  expect(folderPath('"my notes"', base)).toBe(join(base, "my notes"));
  expect(folderPath("my\\ notes/", base)).toBe(join(base, "my notes"));
  expect(folderPath("~other", base)).toBe(join(base, "~other"));
  expect(shownFolder(join(homedir(), "dev"))).toBe("~/dev");
  expect(shownFolder(`${homedir()}2`)).toBe(`${homedir()}2`);
});

test("only folders are listed: a link to one too, the hidden ones when asked", () => {
  expect(foldersIn(base)).toEqual(["api", "broken", "closed", "link", "my notes", "site"]);
  expect(foldersIn(join(base, "site"))).toEqual(["src"]);
  expect(foldersIn(join(base, "site"), true)).toEqual([".git", "src"]);
  expect(sameFolder(join(base, "link"), join(base, "api"))).toBe(true);
});

test("a folder where Kli would not start says why before the session ends", () => {
  expect(folderProblem(join(base, "api"))).toBeUndefined();
  expect(folderProblem(join(base, "gone"))).toContain("there is no such folder");
  expect(folderProblem(join(base, "a.txt"))).toContain("it is a file");
  // root opens everything
  if (process.getuid?.() !== 0) {
    chmodSync(join(base, "closed"), 0o000);
    expect(folderProblem(join(base, "closed"))).toContain("no permission");
  }
});

test("the config is the one a kli there would find: a kli.json that does not load is said", () => {
  writeFileSync(join(base, "broken", "kli.json"), "{");
  delete process.env.KLI_CONFIG;
  try {
    expect(folderProblem(join(base, "broken"))).toContain("cannot read");
  } finally {
    process.env.KLI_CONFIG = join(base, "config.json");
  }
});

test("Enter chooses the folder highlighted; → looks inside and ← comes back on it", () => {
  const list = open(base);
  list.press(RIGHT); // on ".": nothing
  expect(list.text()).toContain(`${base} ·`);
  list.press("text:si", RIGHT);
  expect(list.text()).toContain(`${join(base, "site")} ·`);
  list.press("\r");
  list.press(DOWN, "\r");
  expect(list.went).toEqual([join(base, "site"), join(base, "site/src")]);
  list.press(LEFT);
  expect(list.text()).toMatch(/❯ \d\. site/);
  list.press("\r");
  expect(list.went.at(-1)).toBe(join(base, "site"));
  list.press("\x1b");
  expect(list.closed()).toBe(1);
});

test("a dot typed brings the hidden folders, and a path typed goes there", () => {
  const list = open(join(base, "site"));
  expect(list.text()).not.toContain(".git");
  list.press("text:.g");
  expect(list.text()).toContain(".git");
  list.press("\x15", "text:../my notes", "\r");
  expect(list.went).toEqual([join(base, "my notes")]);
  list.press(RIGHT);
  expect(list.text()).toContain(`${join(base, "my notes")} ·`);
});

test("a folder that does not open keeps the list, with why; so does one that is refused", () => {
  const list = open(base, "not there", "1 job in the background (/jobs) will stop");
  expect(list.text()).toContain("will stop");
  list.press("text:/none/at/all", RIGHT);
  expect(list.text()).toContain("there is no such folder");
  list.press("\x15");
  expect(list.text()).toContain("will stop");
  list.press("text:api", "\r");
  expect(list.text()).toContain("not there");
  expect(list.text()).toContain(`${base} ·`);
});
