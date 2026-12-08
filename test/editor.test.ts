import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ideDir as windowDir, LinkServer, PROTOCOL, sent, SELECTION_SENT, type DiffRequest, type FileProblems, type LinkHost, type Selection } from "../editors/vscode/src/link.ts";
import { EDITOR_PROTOCOL, editorContext, EditorLink, editorsFor, frame, framed, ideDir, readLock, SELECTION_MAX, within } from "../src/core/editor.ts";
import type { ChatRequest, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { Session } from "../src/core/session.ts";
import { Workspace, type PermissionRequest, type WorkspaceEditor } from "../src/core/tools.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import type { Config } from "../src/core/types.ts";

// short: a socket's path has a limit (104 characters on macOS)
const dir = mkdtempSync(join(tmpdir(), "kli-ed-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A window that answers as told: the diffs it got, the ones closed, the kli that left. */
class FakeWindow implements LinkHost {
  editor = "Visual Studio Code";
  version = "1.148.0";
  current?: Selection;
  diffs: DiffRequest[] = [];
  closed: string[] = [];
  gone: number[] = [];
  answers = new Map<string, (a: "yes" | "no" | "closed") => void>();
  problems: FileProblems[] = [];
  constructor(private readonly roots: string[]) {}
  folders() {
    return this.roots;
  }
  selection() {
    return this.current;
  }
  openDiff(_client: number, d: DiffRequest) {
    this.diffs.push(d);
    return new Promise<"yes" | "no" | "closed">((answer) => this.answers.set(d.id, answer));
  }
  closeDiff(_client: number, id: string) {
    this.closed.push(id);
    this.answers.get(id)?.("closed");
  }
  left(client: number) {
    this.gone.push(client);
  }
  async diagnostics(file?: string) {
    return file ? this.problems.filter((p) => p.file === file) : this.problems;
  }
}

let pids = 0;
async function window(roots: string[], ide = join(dir, `ide${pids++}`)) {
  const host = new FakeWindow(roots);
  const server = new LinkServer(host, ide, process.pid);
  await server.start();
  return { host, server, ide };
}

const until = async (ok: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(5);
  }
};

test("both sides speak the same version of the link, and look for each other in the same folder", () => {
  expect(PROTOCOL).toBe(EDITOR_PROTOCOL);
  const saved = process.env.KLI_IDE_DIR;
  delete process.env.KLI_IDE_DIR;
  try {
    expect(ideDir()).toBe(join(homedir(), ".kli", "ide"));
    expect(windowDir({})).toBe(ideDir());
  } finally {
    if (saved !== undefined) process.env.KLI_IDE_DIR = saved;
  }
  expect(windowDir({ KLI_IDE_DIR: "/x/ide" })).toBe("/x/ide");
});

test("a window writes where it listens, for this user only, and a kli finds it by its folder", async () => {
  const project = mkdtempSync(join(dir, "p-"));
  mkdirSync(join(project, "src"));
  const { server, ide } = await window([project]);
  try {
    const lock = readLock(server.lock)!;
    expect(lock).toMatchObject({ pid: process.pid, socket: server.socket, editor: "Visual Studio Code", version: "1.148.0", folders: [project], protocol: EDITOR_PROTOCOL });
    expect(lock.token).toMatch(/^[0-9a-f]{64}$/);
    expect(statSync(server.lock).mode & 0o777).toBe(0o600);
    expect(statSync(ide).mode & 0o777).toBe(0o700);
    // the folder itself, and one inside it; not the folder above, nor one beside
    expect(editorsFor(project, ide).map((l) => l.file)).toEqual([server.lock]);
    expect(editorsFor(join(project, "src"), ide).map((l) => l.file)).toEqual([server.lock]);
    expect(editorsFor(dir, ide)).toEqual([]);
    expect(editorsFor(mkdtempSync(join(dir, "q-")), ide)).toEqual([]);
    // a window that is gone (its process ended) is not offered
    writeFileSync(join(ide, "999999.json"), JSON.stringify({ ...lock, pid: 999_999 }));
    expect(editorsFor(project, ide).map((l) => l.file)).toEqual([server.lock]);
  } finally {
    server.stop();
  }
  expect(editorsFor(project, ide)).toEqual([]);
});

test("the window with the nearest folder comes first", async () => {
  const project = mkdtempSync(join(dir, "p-"));
  mkdirSync(join(project, "app"));
  const ide = join(dir, "ide-near");
  const outer = new LinkServer(new FakeWindow([project]), ide, process.pid);
  const inner = new LinkServer(new FakeWindow([join(project, "app")]), ide, process.ppid);
  await outer.start();
  await inner.start();
  try {
    expect(editorsFor(join(project, "app"), ide).map((l) => l.pid)).toEqual([process.ppid, process.pid]);
    expect(editorsFor(project, ide).map((l) => l.pid)).toEqual([process.pid]);
  } finally {
    outer.stop();
    inner.stop();
  }
});

test("a kli without the token, or with another protocol, is refused; with it, it hears the window and the selection", async () => {
  const project = mkdtempSync(join(dir, "p-"));
  const { host, server } = await window([project]);
  try {
    const lock = readLock(server.lock)!;
    await expect(EditorLink.connect({ ...lock, token: "0".repeat(64) }, { version: "0.28.0", root: project })).rejects.toThrow("refused the link: the token is not this window's");
    await expect(EditorLink.connect({ ...lock, protocol: 2 }, { version: "0.28.0", root: project })).rejects.toThrow("another version of the link");
    host.current = { file: join(project, "a.ts"), text: "", from: { line: 3, character: 0 }, to: { line: 3, character: 0 } };
    const link = await EditorLink.connect(lock, { version: "0.28.0", root: project });
    expect(link).toMatchObject({ name: "Visual Studio Code", version: "1.148.0", folders: [project], selection: host.current });
    let changes = 0;
    link.onChange = () => changes++;
    host.current = { file: join(project, "a.ts"), text: "let x = 1;\nlet y = 2;\n", from: { line: 4, character: 0 }, to: { line: 6, character: 0 } };
    server.selectionChanged();
    await until(() => changes === 1);
    expect(link.selection).toEqual(host.current);
    link.close();
  } finally {
    server.stop();
  }
});

test("a message cut in pieces, and two in one piece, are read whole", () => {
  const got: unknown[] = [];
  const feed = framed((m) => got.push(m));
  const a = frame({ jsonrpc: "2.0", method: "selection", params: { text: "olá 🦉" } });
  const b = frame({ jsonrpc: "2.0", id: 1, result: {} });
  const both = Buffer.concat([a, b]);
  for (let i = 0; i < both.length; i += 7) feed(both.subarray(i, i + 7));
  expect(got).toEqual([
    { jsonrpc: "2.0", method: "selection", params: { text: "olá 🦉" } },
    { jsonrpc: "2.0", id: 1, result: {} },
  ]);
});

test("a diff: the window's answer comes back; one answered in the terminal closes there; a window that goes leaves no answer", async () => {
  const project = mkdtempSync(join(dir, "p-"));
  const { host, server } = await window([project]);
  const link = await EditorLink.connect(readLock(server.lock)!, { version: "0.28.0", root: project });
  const file = { path: join(project, "a.py"), before: "print(1)\n", after: "print(2)\n" };
  // accepted in the window
  const first = link.review(file, "Edit a.py", new AbortController().signal);
  await until(() => host.diffs.length === 1);
  expect(host.diffs[0]).toMatchObject({ file: file.path, title: "Edit a.py", before: "print(1)\n", after: "print(2)\n" });
  host.answers.get(host.diffs[0]!.id)!("yes");
  expect(await first).toBe("yes");
  // rejected
  const second = link.review(file, "Edit a.py", new AbortController().signal);
  await until(() => host.diffs.length === 2);
  host.answers.get(host.diffs[1]!.id)!("no");
  expect(await second).toBe("no");
  // the terminal answered first: the diff closes in the window, and it gives no answer
  const terminal = new AbortController();
  const third = link.review(file, "Edit a.py", terminal.signal);
  await until(() => host.diffs.length === 3);
  terminal.abort();
  expect(await third).toBeUndefined();
  await until(() => host.closed.length === 1);
  expect(host.closed).toEqual([host.diffs[2]!.id]);
  // the window goes away while a diff waits: no answer, and the link says it closed
  let closed = false;
  link.onClose = () => (closed = true);
  const fourth = link.review(file, "Edit a.py", new AbortController().signal);
  await until(() => host.diffs.length === 4);
  server.stop();
  expect(await fourth).toBeUndefined();
  await until(() => closed);
  expect(link.closed).toBe(true);
});

test("the kli that leaves takes its diffs with it", async () => {
  const project = mkdtempSync(join(dir, "p-"));
  const { host, server } = await window([project]);
  try {
    const link = await EditorLink.connect(readLock(server.lock)!, { version: "0.28.0", root: project });
    void link.review({ path: join(project, "a"), before: "", after: "x" }, "Create a", new AbortController().signal);
    await until(() => host.diffs.length === 1);
    link.close();
    await until(() => host.gone.length === 1);
  } finally {
    server.stop();
  }
});

test("a socket that does not greet first is closed", async () => {
  const project = mkdtempSync(join(dir, "p-"));
  const { host, server } = await window([project]);
  try {
    const answers: Record<string, unknown>[] = [];
    const socket = createConnection(server.socket);
    socket.on("data", framed((m) => answers.push(m)));
    await new Promise((r) => socket.once("connect", r));
    socket.write(frame({ jsonrpc: "2.0", id: 1, method: "diagnostics", params: {} }));
    await new Promise((r) => socket.once("close", r));
    expect(answers).toEqual([{ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "the token is not this window's" } }]);
    expect(host.diffs).toEqual([]);
  } finally {
    server.stop();
  }
});

test("a huge selection goes cut in the middle; what goes to the model is cut shorter, and says so", () => {
  const text = "a".repeat(SELECTION_SENT + 10);
  const s = sent({ file: "/p/x", text, from: { line: 0, character: 0 }, to: { line: 0, character: text.length } })!;
  expect(s.text.length).toBeLessThan(SELECTION_SENT + 100);
  expect(s.text).toContain("(10 characters cut)");
  const said = editorContext("VS Code", { file: "/p/x.ts", text: "b".repeat(SELECTION_MAX * 2), from: { line: 0, character: 0 }, to: { line: 0, character: 5 } }, "/p")!;
  expect(said.text).toContain(`(${SELECTION_MAX} characters cut)`);
});

test("what goes with the message: the file in front, or the lines selected, and nothing of a file outside the folder", () => {
  const at = (line: number, character = 0) => ({ line, character });
  expect(editorContext("VS Code", undefined, "/p")).toBeUndefined();
  expect(editorContext("VS Code", { text: "", from: at(0), to: at(0) }, "/p")).toBeUndefined();
  expect(editorContext("VS Code", { file: "/etc/hosts", text: "127.0.0.1 x", from: at(0), to: at(1) }, "/p")).toBeUndefined();
  expect(editorContext("VS Code", { file: "/p/src/a.ts", text: "", from: at(4), to: at(4) }, "/p")).toEqual({ file: "src/a.ts", text: "The person has src/a.ts open in VS Code. It may or may not be related to what they ask." });
  // a selection that ends at the start of a line does not take that line
  expect(editorContext("VS Code", { file: "/p/src/a.ts", text: "x = 1\ny = 2\n", from: at(11), to: at(13) }, "/p")).toEqual({
    file: "src/a.ts",
    lines: "lines 12-13",
    text: 'The person selected lines 12-13 of src/a.ts in VS Code:\n<selection file="src/a.ts" lines="12-13">\nx = 1\ny = 2\n\n</selection>\nIt may or may not be related to what they ask.',
  });
  expect(editorContext("VS Code", { file: "/p/a.ts", text: "count", from: at(6, 4), to: at(6, 9) }, "/p")!.lines).toBe("line 7");
  expect(within("/p", "/p")).toBe(true);
  expect(within("/p", "/pq/x")).toBe(false);
});

/** An editor that answers a review as told: `answer` resolves it; the reviews and the signals it got. */
class FakeEditor implements WorkspaceEditor {
  name = "VS Code";
  reviews: { file: { path: string; before: string; after: string }; signal: AbortSignal }[] = [];
  answer?: (a: "yes" | "no" | undefined) => void;
  problems: FileProblems[] = [];
  asked: (string | undefined)[] = [];
  review(file: { path: string; before: string; after: string }, _title: string, signal: AbortSignal) {
    this.reviews.push({ file, signal });
    return new Promise<"yes" | "no" | undefined>((resolve) => (this.answer = resolve));
  }
  async diagnostics(file?: string) {
    this.asked.push(file);
    return this.problems;
  }
}

/** A terminal that answers when told: the questions and their signals. */
function terminal(ws: Workspace) {
  const asked: { request: PermissionRequest; signal?: AbortSignal; answer: (a: "yes" | "always" | "no") => void }[] = [];
  ws.ask = (request, signal) => new Promise((answer) => asked.push({ request, signal, answer }));
  return asked;
}

test("an edit asks on screen and in the editor at once: the editor's Accept writes it and takes the question off the screen", async () => {
  const root = mkdtempSync(join(dir, "w-"));
  writeFileSync(join(root, "a.py"), "print(1)\n");
  const ws = new Workspace(root);
  const editor = new FakeEditor();
  ws.editor = editor;
  const asked = terminal(ws);
  await ws.run({ id: "r", name: "Read", input: { file_path: "a.py" } });
  const done = ws.run({ id: "e", name: "Edit", input: { file_path: "a.py", old_string: "print(1)", new_string: "print(2)" } });
  await until(() => asked.length === 1 && editor.reviews.length === 1);
  expect(asked[0]!.request.file).toEqual({ path: join(root, "a.py"), before: "print(1)\n", after: "print(2)\n" });
  expect(editor.reviews[0]!.file).toEqual(asked[0]!.request.file!);
  editor.answer!("yes");
  expect(await done).toMatchObject({ ok: true, summary: "Edited a.py: +1 −1" });
  expect(readFileSync(join(root, "a.py"), "utf8")).toBe("print(2)\n");
  // the screen's question was let go
  expect(asked[0]!.signal!.aborted).toBe(true);
});

test("the terminal answers first: the diff closes in the editor; Reject there is a no; a diff closed without a choice leaves the terminal to answer", async () => {
  const root = mkdtempSync(join(dir, "w-"));
  const ws = new Workspace(root);
  const editor = new FakeEditor();
  ws.editor = editor;
  const asked = terminal(ws);
  // the terminal's yes
  const first = ws.run({ id: "w1", name: "Write", input: { file_path: "b.txt", content: "oi\n" } });
  await until(() => asked.length === 1);
  asked[0]!.answer("yes");
  expect(await first).toMatchObject({ ok: true });
  expect(editor.reviews[0]!.signal.aborted).toBe(true);
  // Reject in the editor
  const second = ws.run({ id: "w2", name: "Write", input: { file_path: "c.txt", content: "x\n" } });
  await until(() => editor.reviews.length === 2);
  editor.answer!("no");
  expect(await second).toMatchObject({ ok: false, refused: true });
  // closed without a choice: the terminal still decides
  const third = ws.run({ id: "w3", name: "Write", input: { file_path: "d.txt", content: "y\n" } });
  await until(() => editor.reviews.length === 3);
  editor.answer!(undefined);
  await Bun.sleep(20);
  expect(asked[2]!.signal!.aborted).toBe(false);
  asked[2]!.answer("always");
  expect(await third).toMatchObject({ ok: true });
  // "always" from the terminal still lets the next edits through without asking either place
  expect(await ws.run({ id: "w4", name: "Write", input: { file_path: "e.txt", content: "z\n" } })).toMatchObject({ ok: true });
  expect(editor.reviews.length).toBe(3);
});

test("the editor is not asked what the screen would not ask: a command, an edit in accept edits, or no one to ask at all", async () => {
  const root = mkdtempSync(join(dir, "w-"));
  const ws = new Workspace(root);
  const editor = new FakeEditor();
  ws.editor = editor;
  // kli run, kli -p: nobody to ask, so the editor neither
  expect(await ws.run({ id: "w", name: "Write", input: { file_path: "a.txt", content: "x" } })).toMatchObject({ ok: false, denied: true });
  const asked = terminal(ws);
  const cmd = ws.run({ id: "b", name: "Bash", input: { command: "touch z" } });
  await until(() => asked.length === 1);
  asked[0]!.answer("no");
  await cmd;
  ws.mode = "acceptEdits";
  expect(await ws.run({ id: "w2", name: "Write", input: { file_path: "a.txt", content: "x" } })).toMatchObject({ ok: true });
  expect(editor.reviews).toEqual([]);
});

test("Diagnostics: offered only with an editor (in plan mode too), the folder's problems by file, one file asked for, outside the folder asks", async () => {
  const root = mkdtempSync(join(dir, "w-"));
  const ws = new Workspace(root);
  expect(ws.specs().map((t) => t.name)).not.toContain("Diagnostics");
  expect(await ws.run({ id: "d", name: "Diagnostics", input: {} })).toMatchObject({ ok: false, summary: "no editor linked" });
  const editor = new FakeEditor();
  ws.editor = editor;
  expect(ws.specs().map((t) => t.name)).toContain("Diagnostics");
  ws.mode = "plan";
  expect(ws.specs().map((t) => t.name)).toEqual(["Read", "Glob", "Grep", "Bash", "BashOutput", "KillBash", "Diagnostics"]);
  expect(await ws.run({ id: "d", name: "Diagnostics", input: {} })).toMatchObject({ ok: true, summary: "no problems", output: "VS Code shows no problems in the working directory." });
  editor.problems = [
    { file: join(root, "src/a.ts"), problems: [
      { line: 11, character: 4, severity: "error", message: "Type 'string' is not assignable\n  to type 'number'.", source: "ts", code: "2322" },
      { line: 20, character: 0, severity: "warning", message: "'x' is declared but never used.", source: "ts" },
    ] },
    { file: join(root, "b.py"), problems: [{ line: 0, character: 0, severity: "information", message: "a note" }] },
    { file: "/elsewhere/c.ts", problems: [{ line: 1, character: 1, severity: "error", message: "not ours" }] },
    { file: join(root, "clean.ts"), problems: [] },
  ];
  const all = await ws.run({ id: "d", name: "Diagnostics", input: {} });
  expect(all).toMatchObject({ ok: true, summary: "3 problems (1 error) in 2 files" });
  expect(all.output).toBe("src/a.ts\n  12:5 error Type 'string' is not assignable to type 'number'. (ts 2322)\n  21:1 warning 'x' is declared but never used. (ts)\nb.py\n  1:1 information a note");
  editor.problems = editor.problems.slice(0, 1);
  expect(await ws.run({ id: "d", name: "Diagnostics", input: { file_path: "src/a.ts" } })).toMatchObject({ ok: true, summary: "2 problems (1 error) in 1 file" });
  expect(editor.asked.at(-1)).toBe(join(root, "src/a.ts"));
  // a file outside the folder asks, as Read does; with no one to ask, refused, and the editor is not asked
  const before = editor.asked.length;
  expect(await ws.run({ id: "d", name: "Diagnostics", input: { file_path: "/elsewhere/c.ts" } })).toMatchObject({ ok: false, denied: true });
  expect(editor.asked.length).toBe(before);
});

const config: Config = { locations: { mac: { type: "machine", providers: { ollama: { type: "server", port: 1, model: "m" } } } }, model: "mac/ollama/m" };

test("the session: the file and the lines selected go with the person's words, once each, and the trace says which", async () => {
  const root = mkdtempSync(join(dir, "w-"));
  const seen: ChatRequest[] = [];
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      seen.push({ ...request, messages: [...request.messages] });
      return { text: "ok" };
    },
  }));
  const ws = new Workspace(root);
  const at = (line: number) => ({ line, character: 0 });
  let selection: Selection | undefined = { file: join(root, "a.ts"), text: "", from: at(0), to: at(0) };
  ws.editor = { name: "VS Code", review: async () => undefined, diagnostics: async () => [], context: (r) => editorContext("VS Code", selection, r) };
  const traces = join(dir, "t");
  const trace = new Trace(traces, { user: "t", surface: "test" });
  const session = new Session(router, trace, undefined, ws);
  const last = () => String(seen.at(-1)!.messages.findLast((m) => m.role === "user")!.content);
  await session.send("o que tem aqui?");
  expect(last()).toBe('<note from="kli">\nThe person has a.ts open in VS Code. It may or may not be related to what they ask.\n</note>\n\no que tem aqui?');
  // the same file again: not said again
  await session.send("e agora?");
  expect(last()).toBe("e agora?");
  selection = { file: join(root, "a.ts"), text: "let x = 1;", from: at(2), to: { line: 2, character: 10 } };
  await session.send("explique isto");
  expect(last()).toContain('<selection file="a.ts" lines="3">\nlet x = 1;\n</selection>');
  expect(last().endsWith("explique isto")).toBe(true);
  // a file open from elsewhere says nothing
  selection = { file: "/etc/hosts", text: "secret", from: at(0), to: at(1) };
  await session.send("e isso?");
  expect(last()).toBe("e isso?");
  const prompts = readTrace(traces, trace.id).filter((e) => e.type === "prompt");
  expect(prompts.map((p) => (p as { editor?: unknown }).editor)).toEqual([{ file: "a.ts" }, undefined, { file: "a.ts", lines: "line 3" }, undefined]);
  expect(prompts[0]).toMatchObject({ content: "o que tem aqui?" });
});
