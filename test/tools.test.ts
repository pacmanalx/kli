import { afterAll, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { diffCount, lineDiff } from "../src/core/diff.ts";
import { walkGlob } from "../src/core/glob.ts";
import { describeLinks, describePasses, sameButSpaces, Workspace, type Answer, type PermissionRequest } from "../src/core/tools.ts";

const base = mkdtempSync(join(tmpdir(), "kli-tools-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
/** A fresh folder with a workspace on it; `answers` are what the person says to each question, in order. */
function workspace(answers: Answer[] = []) {
  const root = join(base, `w${n++}`);
  mkdirSync(root);
  const ws = new Workspace(root);
  const asked: PermissionRequest[] = [];
  ws.ask = async (r) => {
    asked.push(r);
    return answers.shift() ?? "no";
  };
  return { root, ws, asked };
}
const call = (name: string, input: Record<string, unknown>) => ({ id: "1", name, input });

test("Read numbers the lines, in parts for a long file, and says what is left", async () => {
  const { root, ws, asked } = workspace();
  writeFileSync(join(root, "a.txt"), "um\ndois\ntrês\n");
  const r = await ws.run(call("Read", { file_path: "a.txt" }));
  expect(r).toMatchObject({ ok: true, summary: "Read 3 lines" });
  expect(r.output).toBe("     1\tum\n     2\tdois\n     3\ttrês");
  const part = await ws.run(call("Read", { file_path: "a.txt", offset: 2, limit: 1 }));
  expect(part.output).toBe("     2\tdois\n… 1 more lines (read on with offset 3)");
  expect((await ws.run(call("Read", { file_path: "nope.txt" }))).ok).toBe(false);
  expect(asked).toEqual([]); // reading inside the folder never asks
});

test("Write asks with the whole file as a diff; 'always' stops the questions for edits", async () => {
  const { root, ws, asked } = workspace(["always"]);
  const r = await ws.run(call("Write", { file_path: "src/novo.py", content: "print(1)\nprint(2)\n" }));
  expect(r).toMatchObject({ ok: true, summary: "Wrote 2 lines to src/novo.py" });
  expect(readFileSync(join(root, "src/novo.py"), "utf8")).toBe("print(1)\nprint(2)\n");
  expect(asked[0]).toMatchObject({ tool: "Write", title: "Create src/novo.py", scope: { kind: "edits" } });
  expect(asked[0]!.diff!.map((d) => d.op + d.text)).toEqual(["+print(1)", "+print(2)"]);
  // allowed for the session: no second question
  expect((await ws.run(call("Write", { file_path: "b.txt", content: "x" }))).ok).toBe(true);
  expect(asked.length).toBe(1);
});

test("an existing file must be read before it is written or edited", async () => {
  const { root, ws } = workspace(["yes", "yes"]);
  writeFileSync(join(root, "c.txt"), "a\nb\nc\n");
  expect((await ws.run(call("Write", { file_path: "c.txt", content: "z" }))).output).toContain("Read it first");
  expect((await ws.run(call("Edit", { file_path: "c.txt", old_string: "b", new_string: "B" }))).output).toContain("Read c.txt before");
  await ws.run(call("Read", { file_path: "c.txt" }));
  const r = await ws.run(call("Edit", { file_path: "c.txt", old_string: "b", new_string: "B" }));
  expect(r).toMatchObject({ ok: true, summary: "Edited c.txt: +1 −1" });
  expect(readFileSync(join(root, "c.txt"), "utf8")).toBe("a\nB\nc\n");
});

test("Edit wants old_string once (or replace_all), exactly", async () => {
  const { root, ws } = workspace(["yes"]);
  writeFileSync(join(root, "d.txt"), "x = 1\nx = 1\n");
  await ws.run(call("Read", { file_path: "d.txt" }));
  expect((await ws.run(call("Edit", { file_path: "d.txt", old_string: "x = 1", new_string: "x = 2" }))).output).toContain("appears 2 times");
  expect((await ws.run(call("Edit", { file_path: "d.txt", old_string: "y", new_string: "z" }))).output).toContain("was not found");
  const r = await ws.run(call("Edit", { file_path: "d.txt", old_string: "x = 1", new_string: "x = 2", replace_all: true }));
  expect(r.ok).toBe(true);
  expect(readFileSync(join(root, "d.txt"), "utf8")).toBe("x = 2\nx = 2\n");
});

test("an old_string that differs only in spaces: the file's lines, exactly, to copy; the file stays as it was", async () => {
  const { root, ws } = workspace(["yes"]);
  const file = "export function total(a: number) {\n  const d = a * 0.1;\n  return a - d;\n}\n";
  writeFileSync(join(root, "p.ts"), file);
  await ws.run(call("Read", { file_path: "p.ts" }));
  // the model's indentation: four spaces where the file has two (23/11/2026)
  const r = await ws.run(call("Edit", { file_path: "p.ts", old_string: "const d = a * 0.1;\n    return a - d;", new_string: "const d = a * 0.2;\n    return a - d;" }));
  expect(r).toMatchObject({ ok: false, summary: "text not found (spaces differ)" });
  expect(r.output).toContain("Lines 2-3 of the file are, exactly, between the lines <<< and >>>:\n<<<\n  const d = a * 0.1;\n  return a - d;\n>>>");
  expect(readFileSync(join(root, "p.ts"), "utf8")).toBe(file);
  // a text that is not there at all says what it always said
  expect((await ws.run(call("Edit", { file_path: "p.ts", old_string: "return b;", new_string: "x" }))).summary).toBe("text not found");
});

test("the place that differs only in spaces: one, or none at all", () => {
  const file = "a {\n  x = 1;\n  y = 2;\n}\nb {\n  x = 1;\n  y = 3;\n}";
  expect(sameButSpaces(file, "x = 1;\n    y = 3;")).toEqual({ from: 6, to: 7, text: "  x = 1;\n  y = 3;" });
  // in the middle of the file's first line, to the middle of its last
  expect(sameButSpaces(file, "a {\n x  =  1;\n  y")).toEqual({ from: 1, to: 3, text: "a {\n  x = 1;\n  y = 2;" });
  expect(sameButSpaces(file, "{\n x  =  1;\n  y")).toBeUndefined();
  expect(sameButSpaces(file, "y  =  3;")).toEqual({ from: 7, to: 7, text: "  y = 3;" });
  // twice the same: the model must say which
  expect(sameButSpaces(file, "x = 1;\n   y")).toBeUndefined();
  expect(sameButSpaces(file, "z = 9;")).toBeUndefined();
  expect(sameButSpaces(file, "  \n ")).toBeUndefined();
});

test("no: nothing is written and the turn is told to stop; outside the folder always asks", async () => {
  const { root, ws, asked } = workspace(["no"]);
  const r = await ws.run(call("Write", { file_path: "e.txt", content: "x" }));
  expect(r).toMatchObject({ ok: false, refused: true });
  expect(existsSync(join(root, "e.txt"))).toBe(false);
  ws.mode = "acceptEdits";
  expect((await ws.run(call("Write", { file_path: "f.txt", content: "x" }))).ok).toBe(true); // no question
  const outside = await ws.run(call("Write", { file_path: join(base, "fora.txt"), content: "x" }));
  expect(outside.refused).toBe(true); // asked even in acceptEdits, and the answer (none left) was no
  expect(asked.map((a) => a.scope.kind)).toEqual(["edits", "outside"]);
});

test("without anyone to ask (kli -p), what needs permission is refused; plan mode only reads", async () => {
  const { ws } = workspace();
  ws.ask = undefined;
  expect((await ws.run(call("Bash", { command: "touch oi.txt" }))).output).toContain("no terminal to ask");
  // what only reads needs no one: it runs, even here
  expect((await ws.run(call("Bash", { command: "ls -a" }))).ok).toBe(true);
  ws.mode = "plan";
  expect(ws.specs().map((t) => t.name)).toEqual(["Read", "Glob", "Grep", "Bash", "BashOutput", "KillBash"]);
  expect((await ws.run(call("Write", { file_path: "g.txt", content: "x" }))).summary).toBe("plan mode: read only");
  expect((await ws.run(call("Bash", { command: "touch g.txt" }))).summary).toBe("plan mode: read only");
  expect((await ws.run(call("Bash", { command: "pwd" }))).ok).toBe(true);
});

test("Bash runs in the folder; 'always' covers what starts like each part of the line, and nothing else", async () => {
  const { root, ws, asked } = workspace(["always", "no", "no"]);
  writeFileSync(join(root, "h.txt"), "oi\n");
  const r = await ws.run(call("Bash", { command: "cat h.txt && exit 3" }));
  expect(r).toMatchObject({ ok: false, summary: "exit 3 · 1 line" });
  expect(r.output).toBe("oi\n[exit code 3]");
  // cat only reads: only "exit 3" is asked about
  expect(asked[0]).toMatchObject({ command: "cat h.txt && exit 3", scope: { kind: "command", rules: [{ words: ["exit", "3"], exact: false }] } });
  expect((await ws.run(call("Bash", { command: "cat h.txt; exit 3" }))).ok).toBe(false);
  expect(asked.length).toBe(1);
  // the same first word is not enough, and an allowed part does not carry another one along
  expect((await ws.run(call("Bash", { command: "cat h.txt && rm h.txt" }))).refused).toBe(true);
  expect(asked[1]!.scope).toEqual({ kind: "command", rules: [{ words: ["rm", "h.txt"], exact: true }] });
  expect((await ws.run(call("Bash", { command: "cat $(echo h.txt)" }))).refused).toBe(true);
  expect(asked[2]!.scope).toMatchObject({ kind: "once", why: "it has a command inside another ($(…) or `…`)" });
  expect(existsSync(join(root, "h.txt"))).toBe(true);
});

test("questions asked at once go one at a time, in order, and an 'always' covers the ones still waiting", async () => {
  const root = join(base, `w${n++}`);
  mkdirSync(root);
  const ws = new Workspace(root);
  let open = 0;
  let most = 0;
  const asked: string[] = [];
  ws.ask = async (r) => {
    asked.push(r.title);
    most = Math.max(most, ++open);
    await Bun.sleep(20);
    open--;
    return r.tool === "Write" ? "always" : "yes";
  };
  const runs = await Promise.all([
    ws.run(call("Write", { file_path: "a.txt", content: "a\n" })),
    ws.run(call("Bash", { command: "touch c.txt" })),
    ws.run(call("Write", { file_path: "b.txt", content: "b\n" })),
    ws.run(call("Bash", { command: "touch c.txt" })),
  ]);
  expect(runs.map((r) => r.ok)).toEqual([true, true, true, true]);
  // one question on screen at a time; the second Write came under the first's "always", and each touch was asked
  expect(most).toBe(1);
  expect(asked).toEqual(["Create a.txt", "Run touch c.txt", "Run touch c.txt"]);
});

test("a command that writes outside the folder asks every time", async () => {
  const { ws, asked } = workspace(["yes"]);
  ws.rules.push({ words: ["echo"], exact: false });
  expect((await ws.run(call("Bash", { command: "echo oi" }))).ok).toBe(true);
  expect(asked.length).toBe(0);
  await ws.run(call("Bash", { command: `echo oi > ${join(base, "fora.log")}` }));
  expect(asked[0]!.scope).toMatchObject({ kind: "once", why: expect.stringContaining("outside the folder") });
});

test("Glob and Grep look inside the folder; Glob shows the folders too", async () => {
  const { root, ws, asked } = workspace();
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.ts"), "export const vendas = 1;\n");
  writeFileSync(join(root, "src/b.md"), "nada\n");
  writeFileSync(join(root, "vendas.csv"), "a\n");
  expect((await ws.run(call("Glob", { pattern: "**/*.ts" }))).output).toBe("src/a.ts");
  const top = await ws.run(call("Glob", { pattern: "*" }));
  expect(top.output.split("\n").sort()).toEqual(["src/", "vendas.csv"]);
  expect(top.summary).toBe("Found 1 file and 1 folder");
  // and listing it with ls does not ask, as in Claude Code
  const ls = await ws.run(call("Bash", { command: "ls" }));
  expect(ls.output).toBe("src\nvendas.csv\n[exit code 0]");
  expect(asked).toEqual([]);
  const grep = await ws.run(call("Grep", { pattern: "vendas", output_mode: "content" }));
  expect(grep.output).toBe("src/a.ts:1:export const vendas = 1;");
});

/** A folder with files in it that this user may not list; `work` runs with it closed, and it opens again after. */
async function closed(dir: string, work: () => Promise<void>) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "dentro.ts"), "export const vendas = 2;\n");
  chmodSync(dir, 0o000);
  try {
    await work();
  } finally {
    chmodSync(dir, 0o755);
  }
}
// nothing is closed to root (a container)
const asRoot = process.getuid?.() === 0;

test.skipIf(asRoot)("Glob goes past a folder it may not read, and says which one", async () => {
  const { root, ws } = workspace();
  for (const f of ["a/1.ts", "z/fundo/2.ts", "raiz.ts"]) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), "");
  }
  await closed(join(root, "m/fechada"), async () => {
    const r = await ws.run(call("Glob", { pattern: "**/*.ts" }));
    expect(r).toMatchObject({ ok: true, summary: "Found 3 files · 1 not readable" });
    const rows = r.output.split("\n");
    expect(rows.pop()).toBe("… not searched, no permission to read: m/fechada");
    expect(rows.sort()).toEqual(["a/1.ts", "raiz.ts", "z/fundo/2.ts"]);
    // a search that does not go into it has nothing to say, and one only in it says why it is empty
    expect((await ws.run(call("Glob", { pattern: "m/*" }))).output).toBe("m/fechada/");
    expect((await ws.run(call("Glob", { pattern: "m/fechada/*.ts" }))).output).toBe("Nothing found\n… not searched, no permission to read: m/fechada");
    // asked for the folder itself, it fails
    expect(await ws.run(call("Glob", { pattern: "*", path: "m/fechada" }))).toMatchObject({ ok: false, summary: expect.stringContaining("permission denied") });
    // a runbook's glob()
    expect(await ws.files("**/*.ts")).toMatchObject({ paths: ["a/1.ts", "raiz.ts", "z/fundo/2.ts"], result: { ok: true, summary: "Found 3 files · 1 not readable" } });
  });
});

test.skipIf(asRoot)("Grep keeps what it found when it may not read a folder or a file, and says which", async () => {
  const { root, ws } = workspace();
  writeFileSync(join(root, "a.ts"), "export const vendas = 1;\n");
  writeFileSync(join(root, "segredo.txt"), "vendas\n", { mode: 0o000 });
  await closed(join(root, "m/fechada"), async () => {
    const r = await ws.run(call("Grep", { pattern: "vendas", output_mode: "content" }));
    expect(r).toMatchObject({ ok: true, summary: "1 line · 2 not readable" });
    const [found, note] = r.output.split("\n");
    expect(found).toBe("a.ts:1:export const vendas = 1;");
    expect(note!.replace("… not searched, no permission to read: ", "").split(", ").sort()).toEqual(["m/fechada", "segredo.txt"]);
    expect((await ws.run(call("Grep", { pattern: "nada-disso" }))).output).toStartWith("No matches\n… not searched, no permission to read: ");
    // a runbook's grep() gives only the lines
    expect((await ws.search("vendas")).lines).toEqual(["a.ts:1:export const vendas = 1;"]);
    expect((await ws.search("nada-disso")).lines).toEqual([]);
    // what is asked for and closed, and a pattern that is wrong, still fail
    for (const input of [{ pattern: "vendas", path: "m/fechada" }, { pattern: "vendas", path: "segredo.txt" }, { pattern: "(" }]) expect(await ws.run(call("Grep", input))).toMatchObject({ ok: false, summary: "search failed" });
  });
});

test("Glob's walk gives what Bun's own gives, but for node_modules and .git", async () => {
  const root = join(base, "regras");
  for (const f of ["top.ts", ".dot.ts", "[x].ts", "src/a.ts", "src/c.js", "src/.env", "src/deep/d.ts", "src/deep/er/e.ts", ".hid/h.ts", ".hid/in/i.ts", "a b/s.ts", "real/r.ts"]) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), "");
  }
  symlinkSync("real", join(root, "lnk"));
  symlinkSync("real/r.ts", join(root, "lf.ts"));
  symlinkSync("nada", join(root, "broken.ts"));
  symlinkSync("..", join(root, "real/up")); // a link in a circle
  const patterns = ["**", "**/*", "*", "src", "src/", "src/*", "src/**", "src/**/*.ts", "lnk", "lnk/*", "lnk/**/*.ts", "l*/*", "**/lnk/*", "lf.ts", "broken.ts", "**/r.ts", ".hid/*", ".hid/**", "**/.hid/**", "**/.*", ".*/**", "**/.env", "./src/*.ts", "src/../top.ts", "../regras/*.ts", "src//a.ts", "{src,real}/*.ts", "**/{a,d}.ts", "[st]*.ts", "[!s]*.ts", "!src/**", "\\[x\\].ts", "a b/*", "s?c/*.ts", "**/**/*.ts", "src/**/er/**", "**/deep/**/e.ts", "*/**/*.ts", "top.ts/*", "nada/*", "[a", "{a,b", "", join(root, "**/r.ts")];
  for (const pattern of patterns) {
    const bun = { all: await Array.fromAsync(new Bun.Glob(pattern).scan({ cwd: root, onlyFiles: false })), files: await Array.fromAsync(new Bun.Glob(pattern).scan({ cwd: root })) };
    const kli = await Array.fromAsync(walkGlob(pattern, root, (path) => expect(path).toBe("readable")));
    expect({ pattern, all: kli.map((f) => f.path).sort(), files: kli.filter((f) => f.file).map((f) => f.path).sort() }).toEqual({ pattern, all: bun.all.sort(), files: bun.files.sort() });
  }
  // ** with a slash at the end: the folders, at any depth (Bun gives only the first ones)
  expect((await Array.fromAsync(walkGlob("src/**/", root, () => {}))).map((f) => f.path)).toEqual(["src/deep", "src/deep/er"]);
  for (const f of ["node_modules/p/n.ts", "src/node_modules/q/n.ts", ".git/x.ts"]) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), "");
  }
  for (const pattern of ["**/n.ts", "node_modules/*/*.ts", "node_modules", ".git/*", "**/.git/*"]) expect(await Array.fromAsync(walkGlob(pattern, root, () => {}))).toEqual([]);
});

test("Glob asks before it leaves the folder by its pattern, and says where it would look", async () => {
  const { root, ws, asked } = workspace();
  const outside = `${root}-vizinha`;
  for (const f of [join(root, "src/a.ts"), join(root, "test/b.ts"), join(outside, "sub/c.ts")]) {
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, "");
  }
  const name = outside.slice(base.length + 1);
  const home = root.slice(base.length + 1);
  const title = (path: string) => `Glob ${ws.where(path).shown}, outside the working folder`;
  const leaves: [Record<string, unknown>, string][] = [
    [{ pattern: `../${name}/*` }, outside],
    [{ pattern: `${outside}/**/*.ts` }, outside],
    [{ pattern: `src/../../${name}/*` }, outside],
    // a ".." after a wildcard
    [{ pattern: `*/../../${name}/*` }, outside],
    [{ pattern: `**/../../${name}/*` }, outside],
    [{ pattern: `../${name}/sub/c.ts` }, join(outside, "sub/c.ts")],
    [{ pattern: "../*" }, base],
    [{ pattern: ".." }, base],
    [{ pattern: "/*" }, "/"],
    [{ pattern: "../../*", path: "src" }, base],
    // the path is outside: the question is about where the pattern takes it
    [{ pattern: "sub/*", path: outside }, join(outside, "sub")],
    [{ pattern: "../*", path: outside }, base],
    [{ pattern: `../${home}/src/*`, path: outside }, outside],
  ];
  for (const mode of ["default", "acceptEdits", "plan"] as const) {
    ws.mode = mode;
    for (const [input, where] of leaves) {
      asked.length = 0;
      const r = await ws.run(call("Glob", input));
      expect({ mode, input, refused: r.refused, asked: asked.map((a) => [a.title, a.scope.kind]) }).toEqual({ mode, input, refused: true, asked: [[title(where), "outside"]] });
    }
  }
  ws.mode = "default";
  // what stays inside, or comes back to it, is free
  asked.length = 0;
  for (const input of [{ pattern: "src/*" }, { pattern: "./src/*.ts" }, { pattern: `${root}/src/*` }, { pattern: `../${home}/src/*` }, { pattern: "../src/*", path: "test" }, { pattern: "test/../src/*" }, { pattern: "{..,src}/*" }])
    expect({ input, output: (await ws.run(call("Glob", input))).output }).toEqual({ input, output: "src/a.ts" });
  expect(asked).toEqual([]);
  // with a yes it looks there, once: the next one asks again
  ws.ask = async (r) => (asked.push(r), "yes");
  for (const n of [1, 2]) {
    expect((await ws.run(call("Glob", { pattern: `*/../../${name}/**/*.ts` }))).output).toBe(ws.where(join(outside, "sub/c.ts")).shown);
    expect(asked.length).toBe(n);
  }
  // no one to ask (kli -p): refused
  ws.ask = undefined;
  expect(await ws.run(call("Glob", { pattern: "../*" }))).toMatchObject({ ok: false, denied: true, summary: "needs permission" });
});

test("a link's name with .. after it is the folder it is in, not the one it leads to", async () => {
  const { root, ws, asked } = workspace();
  const far = join(base, "longe");
  mkdirSync(join(far, "alvo"), { recursive: true });
  writeFileSync(join(far, "segredo.txt"), "");
  writeFileSync(join(root, "a.txt"), "");
  symlinkSync(join(far, "alvo"), join(root, "atalho"));
  expect((await ws.run(call("Glob", { pattern: "atalho/../*.txt" }))).output).toBe("a.txt");
  expect(asked).toEqual([]);
});

/** A folder with links that leave it, the place they lead to beside it, and one that stays. */
function linked(answers: Answer[] = []) {
  const w = workspace(answers);
  const far = `${w.root}-longe`;
  for (const f of [join(far, "nota.txt"), join(far, "sub/c.ts"), join(w.root, "src/a.ts"), join(w.root, "lib/b.ts")]) {
    mkdirSync(join(f, ".."), { recursive: true });
    writeFileSync(f, "segredo\n");
  }
  symlinkSync(far, join(w.root, "vendor"));
  symlinkSync(far, join(w.root, "src/longe"));
  symlinkSync(join(far, "nota.txt"), join(w.root, "nota.txt"));
  symlinkSync(join(far, "novo.txt"), join(w.root, "quebrado"));
  symlinkSync("../lib", join(w.root, "src/lib"));
  return { ...w, far, real: realpathSync(far) };
}

test("a link that leads out of the folder asks, with where it leads; 'always' lets that place for the session", async () => {
  const { ws, asked, real } = linked(["no", "yes", "always"]);
  const read = () => ws.run(call("Read", { file_path: "vendor/nota.txt" }));
  expect(await read()).toMatchObject({ ok: false, refused: true });
  expect(asked[0]).toEqual({ tool: "Read", title: "Read vendor/nota.txt", links: [{ link: "vendor", to: real, write: false }], scope: { kind: "links" } });
  expect(describeLinks(asked[0]!.links!)).toBe(`vendor leads to ${real.replace(homedir(), "~")}, outside the folder`);
  // a yes is for once; the session's is for every way to read that place: other tools, commands, another link to it
  expect((await read()).ok).toBe(true);
  expect((await read()).ok).toBe(true);
  expect(asked.length).toBe(3);
  for (const c of [call("Read", { file_path: "vendor/sub/c.ts" }), call("Read", { file_path: "nota.txt" }), call("Glob", { pattern: "vendor/**/*.ts" }), call("Glob", { pattern: "*/longe/*" }), call("Grep", { pattern: "segredo", path: "src/longe" }), call("Bash", { command: "cat vendor/nota.txt src/longe/sub/*.ts" })])
    expect([c.name, (await ws.run(c)).ok]).toEqual([c.name, true]);
  expect(asked.length).toBe(3);
  // not to write there, nor for the place by its own name, nor for what is above it
  for (const c of [call("Write", { file_path: "vendor/z.txt", content: "x" }), call("Read", { file_path: join(real, "nota.txt") }), call("Bash", { command: "cat vendor/../x" })]) expect([c.name, (await ws.run(c)).refused]).toEqual([c.name, true]);
  expect(asked.slice(3).map((a) => a.scope.kind)).toEqual(["links", "outside", "links"]);
});

test("a link changed to lead elsewhere asks again; a link inside the folder never does", async () => {
  const { root, ws, asked, far } = linked(["always"]);
  expect((await ws.run(call("Read", { file_path: "vendor/nota.txt" }))).ok).toBe(true);
  mkdirSync(`${far}-2`);
  writeFileSync(join(`${far}-2`, "nota.txt"), "outro\n");
  rmSync(join(root, "vendor"));
  symlinkSync(`${far}-2`, join(root, "vendor"));
  expect((await ws.run(call("Read", { file_path: "vendor/nota.txt" }))).refused).toBe(true);
  expect(asked.length).toBe(2);
  for (const c of [call("Read", { file_path: "src/lib/b.ts" }), call("Glob", { pattern: "src/lib/*" }), call("Glob", { pattern: "**/*" }), call("Grep", { pattern: "segredo" }), call("Bash", { command: "cat src/lib/b.ts src/../src/a.ts && ls -la && cat src/*.ts" })]) expect([c.name, (await ws.run(c)).ok]).toEqual([c.name, true]);
  expect(asked.length).toBe(2);
});

test("every tool asks before it goes through a link, in every mode; with no one to ask, it is refused and says why", async () => {
  const { root, ws, asked, far } = linked();
  const calls: [ReturnType<typeof call>, string][] = [
    [call("Read", { file_path: "nota.txt" }), "nota.txt"],
    [call("Glob", { pattern: "vendor/*" }), "vendor"],
    [call("Glob", { pattern: "*", path: "vendor" }), "vendor"],
    [call("Glob", { pattern: "*/longe/*" }), "src/longe"],
    [call("Glob", { pattern: `${root}/vendor/*` }), "vendor"],
    [call("Grep", { pattern: "x", path: "src/longe" }), "src/longe"],
    [call("Bash", { command: "cat vendor/nota.txt" }), "vendor"],
    [call("Bash", { command: "cat nota.t*" }), "nota.txt"],
    [call("Bash", { command: "cat < nota.txt" }), "nota.txt"],
    [call("Bash", { command: "ls v*/sub" }), "vendor"],
    [call("Bash", { command: "echo vendor/*" }), "vendor"],
    [call("Bash", { command: "cd src && cat longe/nota.txt" }), "src/longe"],
    [call("Bash", { command: "cd vendor && ls" }), "vendor"],
    [call("Bash", { command: "grep -fnota.txt src/a.ts" }), "nota.txt"],
    [call("Bash", { command: "cat vendor/../x" }), "vendor/../x"],
    [call("Bash", { command: "find -L src -name c.ts" }), "src/longe"],
    [call("Bash", { command: "diff src lib" }), "src/longe"],
    [call("Bash", { command: "rg -L segredo src" }), "src/longe"],
  ];
  for (const mode of ["default", "acceptEdits", "plan"] as const) {
    ws.mode = mode;
    for (const [c, link] of calls) {
      asked.length = 0;
      const r = await ws.run(c);
      expect({ mode, input: c.input, refused: r.refused, asked: asked.map((a) => [a.scope.kind, a.links!.map((l) => l.link)]) }).toEqual({ mode, input: c.input, refused: true, asked: [["links", [link]]] });
    }
  }
  // to write: in accept edits too, and where a link leads to nothing yet
  ws.mode = "acceptEdits";
  for (const [file, link] of [["vendor/z.txt", "vendor"], ["quebrado", "quebrado"]] as const) {
    asked.length = 0;
    expect((await ws.run(call("Write", { file_path: file, content: "x" }))).refused).toBe(true);
    expect(asked[0]).toMatchObject({ title: `Create ${file}`, scope: { kind: "links" }, links: [{ link, write: true }] });
  }
  expect(existsSync(join(far, "z.txt")) || existsSync(join(far, "novo.txt"))).toBe(false);
  // what does not go through it is free: its name in a list, and a search that does not follow links
  asked.length = 0;
  for (const c of [call("Glob", { pattern: "*" }), call("Glob", { pattern: "**/*.ts" }), call("Grep", { pattern: "segredo" }), call("Bash", { command: "ls -la && find . -name c.ts && grep -rn segredo src; echo * vendor" })]) expect((await ws.run(c)).output).not.toContain("c.ts");
  expect(asked).toEqual([]);
  ws.ask = undefined;
  const r = await ws.run(call("Read", { file_path: "vendor/nota.txt" }));
  expect(r).toMatchObject({ ok: false, denied: true, summary: "needs permission" });
  expect(r.output).toContain("Read vendor/nota.txt needs the person's permission (vendor leads to ");
  // a runbook's own: read(), glob() and grep()
  expect((await ws.readText("nota.txt")).result.denied).toBe(true);
  expect((await ws.files("vendor/*")).result.denied).toBe(true);
  expect((await ws.search("segredo", "vendor")).result.denied).toBe(true);
  expect((await ws.files("**/*.ts")).paths).toEqual(["lib/b.ts", "src/a.ts"]);
});

test("to write through a link, 'always' is for that place; a command's question has its links and its rule", async () => {
  const { ws, asked, far } = linked(["always", "always"]);
  ws.mode = "acceptEdits";
  expect((await ws.run(call("Write", { file_path: "vendor/z.txt", content: "x" }))).ok).toBe(true);
  expect(readFileSync(join(far, "z.txt"), "utf8")).toBe("x");
  expect((await ws.run(call("Write", { file_path: "src/longe/y.txt", content: "y" }))).ok).toBe(true);
  expect((await ws.run(call("Read", { file_path: "vendor/nota.txt" }))).ok).toBe(true);
  expect(asked.length).toBe(1);
  const other = linked(["always"]);
  expect((await other.ws.run(call("Bash", { command: "echo oi > vendor/w.txt && cat nota.txt" }))).ok).toBe(true);
  expect(other.asked[0]).toMatchObject({ scope: { kind: "command", rules: [{ words: ["echo", "oi"], exact: false }] }, links: [{ link: "vendor", write: true }, { link: "nota.txt", write: false }] });
  const [written, read] = other.asked[0]!.links!;
  expect([[read!], [written!], [written!, read!]].map((l) => describePasses(l))).toEqual(["what nota.txt leads to", "writing where vendor leads", "reading and writing where these links lead"]);
  expect((await other.ws.run(call("Bash", { command: "echo oi > vendor/w2.txt" }))).ok).toBe(true);
  expect(other.asked.length).toBe(1);
});

test("a new session asks again for all that was allowed in the last, and for a file to be read before it changes", async () => {
  const { root, ws, asked } = linked(["always", "always", "always", "always", "yes"]);
  writeFileSync(join(root, "a.txt"), "um\n");
  const calls = [call("Edit", { file_path: "a.txt", old_string: "um", new_string: "um!" }), call("Bash", { command: "touch x y" }), call("Read", { file_path: "vendor/nota.txt" }), call("Write", { file_path: "vendor/z.txt", content: "x" })];
  await ws.run(call("Read", { file_path: "a.txt" }));
  for (const c of calls) expect([c.name, (await ws.run(c)).ok]).toEqual([c.name, true]);
  expect(asked.length).toBe(4);
  // what a stack or a runbook shares with it goes too
  const shared = ws.passes;
  expect(shared.length).toBe(2);
  ws.mode = "acceptEdits";
  ws.forget();
  expect([shared.length, ws.passes === shared, ws.rules.length, ws.mode]).toEqual([0, true, 0, "acceptEdits"]);
  ws.mode = "default";
  asked.length = 0;
  expect(await ws.run(calls[0]!)).toMatchObject({ ok: false, summary: "read it first" });
  expect(asked).toEqual([]);
  expect((await ws.run(call("Read", { file_path: "a.txt" }))).ok).toBe(true);
  expect((await ws.run(calls[0]!)).ok).toBe(true);
  expect(asked.map((a) => a.scope.kind)).toEqual(["edits"]);
  for (const c of [calls[1]!, calls[2]!, call("Write", { file_path: "vendor/y.txt", content: "x" })]) expect([c.name, (await ws.run(c)).refused]).toEqual([c.name, true]);
  expect(asked.map((a) => a.scope.kind)).toEqual(["edits", "command", "links", "links"]);
});

test("Glob with .. after a path that is a link looks in the folder the link is in, as it says", async () => {
  const { root, ws, asked } = linked();
  writeFileSync(join(root, "aqui.md"), "");
  writeFileSync(join(base, "fora.md"), "");
  expect((await ws.run(call("Glob", { pattern: "../*.md", path: "vendor" }))).output).toBe("aqui.md");
  expect(asked).toEqual([]);
});

/** What each tool is asked with the turn stopped, and what it would leave or find. */
const STOPPABLE = [
  call("Bash", { command: "touch feito" }),
  call("Write", { file_path: "feito", content: "x" }),
  call("Edit", { file_path: "a.txt", old_string: "um", new_string: "dois" }),
  call("Glob", { pattern: "**/*" }),
  call("Grep", { pattern: "um" }),
  call("Read", { file_path: "a.txt" }),
];

test("a stop that came before a tool starts: it does not start, and nothing is asked", async () => {
  for (const c of STOPPABLE) {
    const { root, ws, asked } = workspace(["yes"]);
    writeFileSync(join(root, "a.txt"), "um\n");
    await ws.run(call("Read", { file_path: "a.txt" }));
    expect({ tool: c.name, ...(await ws.run(c, AbortSignal.abort())) }).toMatchObject({ tool: c.name, ok: false, summary: "stopped" });
    expect({ tool: c.name, asked: asked.length, left: existsSync(join(root, "feito")), text: readFileSync(join(root, "a.txt"), "utf8") }).toEqual({ tool: c.name, asked: 0, left: false, text: "um\n" });
  }
});

test("a stop with the question on screen takes it away, and a yes that comes after it runs nothing", async () => {
  const outside = join(base, "fora-da-pasta");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "a.txt"), "um\n");
  const asks = [...STOPPABLE.slice(0, 3), call("Glob", { pattern: "*", path: outside }), call("Glob", { pattern: `${outside}/*` }), call("Grep", { pattern: "um", path: outside }), call("Read", { file_path: join(outside, "a.txt") })];
  for (const c of asks) {
    const { root, ws } = workspace();
    writeFileSync(join(root, "a.txt"), "um\n");
    await ws.run(call("Read", { file_path: "a.txt" }));
    const stop = new AbortController();
    let taken = false;
    ws.ask = async (_, signal) => {
      signal?.addEventListener("abort", () => (taken = true));
      stop.abort();
      return "yes";
    };
    expect({ tool: c.name, ...(await ws.run(c, stop.signal)) }).toMatchObject({ tool: c.name, ok: false, summary: "stopped" });
    expect({ tool: c.name, taken, left: existsSync(join(root, "feito")), text: readFileSync(join(root, "a.txt"), "utf8") }).toEqual({ tool: c.name, taken: true, left: false, text: "um\n" });
  }
});

test("a question still waiting for its turn when the stop comes is not asked", async () => {
  const { root, ws } = workspace();
  const stop = new AbortController();
  const asked: string[] = [];
  ws.ask = async (r) => {
    asked.push(r.command!);
    await Bun.sleep(5);
    stop.abort();
    return "yes";
  };
  const all = await Promise.all(["touch a", "touch b"].map((command) => ws.run(call("Bash", { command }), stop.signal)));
  expect(all.map((r) => r.summary)).toEqual(["stopped", "stopped"]);
  expect({ asked, a: existsSync(join(root, "a")), b: existsSync(join(root, "b")) }).toEqual({ asked: ["touch a"], a: false, b: false });
  // the next turn asks as before
  ws.ask = async () => "yes";
  expect((await ws.run(call("Bash", { command: "touch b" }), new AbortController().signal)).ok).toBe(true);
});

test("a stop with the tool at work: a command and a search end, and a search of names is left at once", async () => {
  const { root, ws } = workspace(["yes"]);
  const stopped = async (c: ReturnType<typeof call>) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 100);
    const started = performance.now();
    const r = await ws.run(c, stop.signal);
    return { tool: c.name, ok: r.ok, summary: r.summary, soon: performance.now() - started < 1900 };
  };
  expect(await stopped(call("Bash", { command: "sleep 20" }))).toEqual({ tool: "Bash", ok: false, summary: "stopped · 0 lines", soon: true });
  // a pipe no one writes to: rg waits on it
  Bun.spawnSync(["mkfifo", join(root, "cano")]);
  expect(await stopped(call("Grep", { pattern: "x", path: "cano" }))).toEqual({ tool: "Grep", ok: false, summary: "stopped", soon: true });
  // a folder that never answers stands for a network disk that is gone
  const list = spyOn(fsp, "readdir").mockImplementation((() => new Promise(() => {})) as never);
  try {
    expect(await stopped(call("Glob", { pattern: "**/*" }))).toEqual({ tool: "Glob", ok: false, summary: "stopped", soon: true });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    expect((await ws.files("**/*", stop.signal)).result.summary).toBe("stopped");
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    list.mockRestore();
  }
  // and a walk at work opens no other folder
  mkdirSync(join(root, "a/b/c"), { recursive: true });
  const stop = new AbortController();
  const seen: string[] = [];
  for await (const { path } of walkGlob("**/*", root, () => {}, stop.signal)) {
    seen.push(path);
    if (path === "a/b") stop.abort();
  }
  expect(seen.sort()).toEqual(["a", "a/b", "cano"]);
}, 10_000);

test("a program's reads, writes and commands stop the same way", async () => {
  const { root, ws, asked } = workspace(["yes", "yes", "yes"]);
  writeFileSync(join(root, "a.txt"), "um\n");
  const stop = AbortSignal.abort();
  const all = [(await ws.readText("a.txt", stop)).result, await ws.writeText("feito", "x", false, stop), (await ws.files("*", stop)).result, (await ws.search("um", ".", 10, stop)).result, (await ws.command("touch feito", stop)).result, (await ws.permitEdits("Apply the world", undefined, stop))!];
  expect(all.map((r) => [r.ok, r.summary])).toEqual(all.map(() => [false, "stopped"]));
  expect({ asked: asked.length, left: existsSync(join(root, "feito")) }).toEqual({ asked: 0, left: false });
});

test("the diff keeps only the changes and their context", () => {
  const before = Array.from({ length: 20 }, (_, i) => `l${i + 1}`).join("\n");
  const after = before.replace("l10", "L10");
  const d = lineDiff(before, after);
  expect(d.map((x) => `${x.op}${x.text}`)).toEqual([" l7", " l8", " l9", "-l10", "+L10", " l11", " l12", " l13"]);
  expect(diffCount(d)).toEqual({ added: 1, removed: 1 });
});
