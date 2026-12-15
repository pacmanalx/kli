import { afterAll, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffCount, lineDiff } from "../src/core/diff.ts";
import { sameButSpaces, Workspace, type Answer, type PermissionRequest } from "../src/core/tools.ts";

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
  const asks = [...STOPPABLE.slice(0, 3), call("Glob", { pattern: "*", path: outside }), call("Grep", { pattern: "um", path: outside }), call("Read", { file_path: join(outside, "a.txt") })];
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
  // Bun's walk cannot be stopped: one that never ends stands for a whole disk
  const scan = spyOn(Bun.Glob.prototype, "scan").mockImplementation(async function* () {
    await new Promise(() => {});
  } as never);
  try {
    expect(await stopped(call("Glob", { pattern: "**/*" }))).toEqual({ tool: "Glob", ok: false, summary: "stopped", soon: true });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    expect((await ws.files("**/*", stop.signal)).result.summary).toBe("stopped");
  } finally {
    scan.mockRestore();
  }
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
