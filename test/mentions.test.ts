import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PromptInput } from "../src/cli/input.ts";
import { complete, initials, mentionAt, mentionText, menuDoes, menuRows, menuWith, typedIn, offered, projectPaths, searchPaths, suggest, type Offered } from "../src/cli/mention-menu.ts";
import { McpHub, READ_RESOURCE } from "../src/core/mcp/hub.ts";
import { McpStore } from "../src/core/mcp/store.ts";
import { findMentions, MENTION_MAX, readMentions, withMentions, withoutAt } from "../src/core/mentions.ts";
import type { ChatRequest, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { Session } from "../src/core/session.ts";
import { StackRunner } from "../src/core/stack-run.ts";
import { Workspace, type Answer, type PermissionRequest } from "../src/core/tools.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import type { Config, McpServerConfig, StackConfig } from "../src/core/types.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "kli-mentions-")));
const hubs: McpHub[] = [];
afterAll(async () => {
  await Promise.all(hubs.map((h) => h.close()));
  rmSync(base, { recursive: true, force: true });
});

let n = 0;
/** A folder with the files given (name → text). */
function folder(files: Record<string, string | Uint8Array> = {}): string {
  const root = join(base, `w${n++}`);
  mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}
/** A workspace there, without the person's own ~/.kli, that answers each question as given and keeps them. */
function workspace(root: string, answer?: Answer): { ws: Workspace; asked: PermissionRequest[] } {
  const ws = new Workspace(root, root);
  const asked: PermissionRequest[] = [];
  if (answer)
    ws.ask = async (r) => {
      asked.push(r);
      return answer;
    };
  return { ws, asked };
}
const FAKE = join(import.meta.dir, "fixtures", "fake-mcp.ts");
async function docs(root: string, more: Partial<McpServerConfig> = {}, env: Record<string, string> = { FAKE_MCP_RICH: "1" }): Promise<McpHub> {
  const hub = new McpHub({ root, version: "1.0.0", servers: { docs: { command: "bun", args: [FAKE], env, ...more } }, project: {}, store: new McpStore(join(root, "state.json")) });
  hubs.push(hub);
  hub.start();
  await hub.ready();
  return hub;
}
const typed = (text: string, ws: Workspace) => findMentions(text, ws).map((m) => m.text);

test("what is there is a mention; any other word with an @ is only a word", () => {
  const { ws } = workspace(folder({ "src/a.ts": "a", "my notes.md": "n", "relatório final.md": "r", "c#L2": "odd", "README": "r" }));
  expect(typed("veja @src/a.ts e @src/", ws)).toEqual(["@src/a.ts", "@src/"]);
  expect(typed('resuma @"my notes.md" e @"relatório final.md"', ws)).toEqual(['@"my notes.md"', '@"relatório final.md"']);
  // the sentence's punctuation is not the path's
  expect(typed("olhe @src/a.ts, depois (@README). E @src/a.ts?!", ws)).toEqual(["@src/a.ts", "@README"]);
  // at the start of a line too
  expect(typed("compare:\n@src/a.ts\n@README", ws)).toEqual(["@src/a.ts", "@README"]);
  expect(typed("fale com @joao, instale @types/node, ana@README, @Override, @... e @", ws)).toEqual([]);
  // lines; a name that has a # of its own is the name
  expect(findMentions("@src/a.ts#L10-20 @src/a.ts#L7, @src/a.ts#3-5 @c#L2", ws)).toEqual([
    { text: "@src/a.ts#L10-20", path: "src/a.ts", lines: { from: 10, to: 20 } },
    { text: "@src/a.ts#L7", path: "src/a.ts", lines: { from: 7, to: 7 } },
    { text: "@src/a.ts#3-5", path: "src/a.ts", lines: { from: 3, to: 5 } },
    { text: "@c#L2", path: "c#L2" },
  ]);
  expect(findMentions('@"my notes.md"#L1-2', ws)).toEqual([{ text: '@"my notes.md"#L1-2', path: "my notes.md", lines: { from: 1, to: 2 } }]);
});

test("a file goes with its lines numbered, a folder as the list of what it has, and the model may edit the file at once", async () => {
  const root = folder({ "src/a.ts": "one\ntwo\nthree\n", "src/b/c.ts": "c", "logo.png": new Uint8Array([1, 0, 2]), "src/CLAUDE.md": "Use tabs." });
  const { ws, asked } = workspace(root, "yes");
  const r = (await readMentions("explique @src/a.ts, @src e @logo.png", ws))!;
  expect(r.problem).toBeUndefined();
  expect(asked).toEqual([]);
  expect(r.items).toEqual([
    { what: "@src/a.ts", ok: true, summary: "Read 3 lines · instructions in src/CLAUDE.md" },
    { what: "@src", ok: true, summary: "Found 2 files and 1 folder" },
    { what: "@logo.png", ok: false, summary: "not read: binary file" },
  ]);
  expect(r.text).toContain('<file path="src/a.ts">\n     1\tone\n     2\ttwo\n     3\tthree');
  // the folder's own instructions come with its first file, as with Read
  expect(r.text).toContain("Use tabs.");
  expect(r.text).toMatch(/<folder path="src">\n[^<]*src\/b\/\n?[^<]*<\/folder>/);
  expect(r.text).not.toContain("src/b/c.ts");
  expect(r.text).toContain("logo.png is a binary file (3 bytes)");
  expect((await ws.run({ id: "1", name: "Edit", input: { file_path: "src/a.ts", old_string: "two", new_string: "2" } })).ok).toBe(true);
  expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe("one\n2\nthree\n");
  expect(await readMentions("nada aqui, @ninguem", ws)).toBeUndefined();
});

test("what Kli read goes without its @, which a CLI would read again; what it did not read keeps it", async () => {
  const root = folder({ "a.ts": "a", "a.tsx": "x", "my notes.md": "n", "logo.png": new Uint8Array([1, 0, 2]) });
  const { ws } = workspace(root);
  const text = 'veja @a.ts, (@a.ts) e @"my notes.md"#L1! Não @a.tsx.bak, @joao nem @logo.png: ana@a.ts';
  const mentions = await readMentions(text, ws);
  expect(withoutAt(text, mentions)).toBe('veja a.ts, (a.ts) e "my notes.md"#L1! Não @a.tsx.bak, @joao nem @logo.png: ana@a.ts');
  expect(withoutAt(text)).toBe(text);
});

test("only the lines asked for; a long file goes up to its room, in whole lines, and says where to read on", async () => {
  const root = folder({ "long.txt": Array.from({ length: 1500 }, (_, i) => `${i + 1} ${"x".repeat(96)}`).join("\n"), "short.txt": "a\nb\n" });
  const { ws } = workspace(root);
  const part = (await readMentions("@long.txt#L10-12", ws))!;
  expect(part.items[0]!.summary).toBe("Read 3 lines of 1500");
  expect(part.text).toContain('<file path="long.txt" lines="10-12">\n    10\t10 x');
  expect(part.text).not.toContain("    13\t");
  const whole = (await readMentions("@long.txt", ws))!;
  expect(whole.text.length).toBeLessThan(MENTION_MAX + 500);
  const read = Number(/Read (\d+) lines of 1500/.exec(whole.items[0]!.summary)![1]);
  expect(read).toBeGreaterThan(800);
  expect(whole.text).toContain(`read on with offset ${read + 1}`);
  expect((await readMentions("@short.txt#L9", ws))!.items[0]!.summary).toBe("no line 9: the file has 2 lines");
});

test("outside the folder it asks, as Read does; a no, or no one to ask, stops the message", async () => {
  const other = folder({ "key.txt": "secret" });
  const root = folder();
  const yes = workspace(root, "yes");
  expect((await readMentions(`@${other}/key.txt`, yes.ws))!.text).toContain("secret");
  expect(yes.asked.map((a) => [a.tool, a.scope.kind])).toEqual([["Read", "outside"]]);
  const no = workspace(root, "no");
  const refused = (await readMentions(`@../${other.split("/").pop()}/key.txt e @${other}`, no.ws))!;
  expect(refused.problem).toContain("you did not let Kli read @../");
  expect(refused.text).toBe("");
  expect(no.asked).toHaveLength(1);
  // accept edits is about edits: it still asks
  no.ws.mode = "acceptEdits";
  expect((await readMentions(`@${other}/`, no.ws))!.problem).toContain("you did not let Kli read");
  const alone = (await readMentions(`@${other}/key.txt`, workspace(root).ws))!;
  expect(alone.problem).toContain("is outside the working folder, and there is no terminal to ask you");
  expect(alone.problem).toContain(`| kli "…"`);
});

test("a resource of an MCP server: asked once a server ('always'), free with 'allow'; what the server does not give stops the message", async () => {
  const root = folder();
  const { ws, asked } = workspace(root, "always");
  ws.mcp = await docs(root);
  const r = (await readMentions("veja @docs:file:///notes.md, e @docs:db://rows/7.", ws))!;
  expect(r.items.map((i) => i.what)).toEqual(["@docs:file:///notes.md", "@docs:db://rows/7"]);
  expect(r.text).toContain('<resource server="docs" uri="file:///notes.md">\n# Notes\nbuy milk\n</resource>');
  expect(r.text).toContain("row 7");
  expect(asked.map((a) => a.title)).toEqual(["Read file:///notes.md from docs"]);
  expect((await readMentions("@docs:file:///nope.md", ws))!.problem).toContain("could not read file:///nope.md: Resource not found");
  // a word after the server's name is not an address, and no other server is known
  expect(await readMentions("@docs: veja, @docs:hoje e @outro:docs://x", ws)).toBeUndefined();
  ws.mode = "plan";
  expect((await readMentions("@docs:file:///notes.md", ws))!.problem).toContain("plan mode");
  // no one to ask (kli -p): how to allow it; allowed, it goes
  const alone = workspace(root).ws;
  alone.mcp = ws.mcp;
  expect((await readMentions("@docs:file:///notes.md", alone))!.problem).toContain(`put "${READ_RESOURCE}" in the "allow"`);
  alone.mcp = await docs(root, { allow: [READ_RESOURCE] });
  expect((await readMentions("@docs:file:///notes.md", alone))!.text).toContain("buy milk");
});

test("Esc while a file or a folder that was mentioned waits for the person: the message stops, read nothing", async () => {
  const other = folder({ "key.txt": "secret" });
  const { ws } = workspace(folder());
  for (const mention of [`@${other}/key.txt`, `@${other}/`]) {
    const esc = new AbortController();
    ws.ask = async () => {
      esc.abort();
      return "yes";
    };
    expect(await readMentions(mention, ws, esc.signal).then((m) => m?.text ?? "read", (e: Error) => e.name)).toBe("AbortError");
  }
});

test("a server that is not up, or has no resources, says so; Esc stops a wait", async () => {
  const root = folder();
  const { ws } = workspace(root, "yes");
  ws.mcp = await docs(root, {}, { FAKE_MCP_MODE: "crash" });
  expect((await readMentions("@docs:file:///notes.md", ws))!.problem).toContain("the MCP server docs is not connected: ");
  ws.mcp = await docs(root, {}, {});
  expect((await readMentions("@docs:file:///notes.md", ws))!.problem).toBe("the MCP server docs has no resources");
  const slow = new McpHub({ root, version: "1.0.0", servers: { docs: { command: "bun", args: [FAKE], env: { FAKE_MCP_MODE: "silent" } } }, project: {}, store: new McpStore(join(root, "s2.json")) });
  hubs.push(slow);
  slow.start();
  ws.mcp = slow;
  const stop = new AbortController();
  const going = readMentions("@docs:file:///notes.md", ws, stop.signal);
  setTimeout(() => stop.abort(), 50);
  expect(await going.then(() => "read", (e: Error) => e.name)).toBe("AbortError");
});

/** A model that answers "ok" and keeps what it was asked. */
function model() {
  const seen: ChatRequest[] = [];
  const config: Config = { locations: { mac: { type: "machine", providers: { ollama: { type: "server", port: 1, model: "m" } } } }, model: "mac/ollama/m" };
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      seen.push({ ...request, messages: [...request.messages] });
      return { text: "ok" };
    },
  }));
  return { router, seen };
}

test("the model gets what was mentioned before the person's words, and it stays in the conversation; the trace keeps the words and the names", async () => {
  const root = folder({ "a.txt": "content of a" });
  const { ws } = workspace(root);
  const { router, seen } = model();
  const trace = new Trace(join(root, "sessions"), { user: "t", surface: "test" });
  const session = new Session(router, trace, "Be brief.", ws);
  const mentions = await readMentions("resuma @a.txt", ws);
  await session.send("resuma @a.txt", { mentions });
  const said = seen[0]!.messages.at(-1)!.content;
  expect(said).toBe(withMentions("resuma @a.txt", mentions));
  expect(said).toMatch(/^<note from="kli">\nThe person mentioned this in the message below[^]*content of a[^]*<\/note>\n\nresuma a\.txt$/);
  await session.send("e agora?");
  expect(seen[1]!.messages.filter((m) => m.content.includes("content of a"))).toHaveLength(1);
  const prompt = readTrace(join(root, "sessions"), trace.id).find((e) => e.type === "prompt")!;
  expect(prompt).toMatchObject({ content: "resuma @a.txt", mentions: [{ what: "@a.txt", ok: true, summary: "Read 1 line" }] });
  expect(JSON.stringify(prompt)).not.toContain("content of a");
});

test("a stack: every node gets what was mentioned, read once; a grounding node searches with the words alone", async () => {
  const root = folder({ "a.txt": "content of a", "facts/one.md": "# Resumo\n\nresuma os fatos aqui" });
  const { router, seen } = model();
  const trace = new Trace(join(root, "sessions"), { user: "t", surface: "test" });
  const stack: StackConfig = {
    nodes: {
      facts: { role: "ground", sources: ["facts"] },
      one: { model: "mac/ollama/m", from: ["facts"] },
      two: { model: "mac/ollama/m" },
      last: { model: "mac/ollama/m", role: "aggregate", from: ["one", "two"] },
    },
  };
  const runner = new StackRunner(router, trace.tagged({}), "s", stack, { root, sources: { facts: { type: "files", paths: [join(root, "facts")] } } });
  const { ws } = workspace(root);
  const r = await runner.send("resuma @a.txt", { mentions: await readMentions("resuma @a.txt", ws) });
  expect(r.outputs[0]!.status).toBe("ok");
  expect(seen).toHaveLength(3);
  for (const s of seen) expect(s.messages.at(-1)!.content).toContain("content of a");
  expect(r.nodes.find((n) => n.node === "facts")!.grounding!.query).toBe("resuma @a.txt");
  expect(readTrace(join(root, "sessions"), trace.id).find((e) => e.type === "prompt")).toMatchObject({ content: "resuma @a.txt", mentions: [{ what: "@a.txt" }] });
  await runner.close();
});

/** The @ the caret (the |) is in. */
const at = (text: string) => {
  const cursor = text.indexOf("|");
  const p = new PromptInput(text.replace("|", ""), true, []);
  const t = mentionAt(p.chars, cursor);
  return t && [t.query, p.chars.slice(t.start, t.end).join("")];
};

test("the @ at the caret: what was typed up to it, and the whole word it replaces", () => {
  expect(at("veja @src/in|")).toEqual(["src/in", "@src/in"]);
  expect(at("veja @sr|c/a.ts agora")).toEqual(["sr", "@src/a.ts"]);
  expect(at("@|")).toEqual(["", "@"]);
  expect(at("(@a|")).toEqual(["a", "@a"]);
  expect(at('abra @"my no| agora')).toEqual(["my no", '@"my no']);
  expect(at('abra @"my no|tes.md" agora')).toEqual(["my no", '@"my notes.md"']);
  expect(at('@"|')).toEqual(["", '@"']);
  for (const none of ["ana@a|", "@a |", "|@a", 'abra @"a b" e|', "linha @a\nb|", "a|"]) expect(at(none)).toBeUndefined();
});

const PATHS = ["docs/", "src/", "src/cli/", ".github/", "src/cli/tui.ts", "src/cli/input.ts", "src/cli/mention-menu.ts", "test/", "test/input.test.ts", "README.md", "README.pt-BR.md", ".gitignore", "docs/kli.md", "src/HttpServer.ts"];

test("the search: the name before the path, starts of words, and what is at the top when nothing was typed", () => {
  expect(searchPaths(PATHS, "")).toEqual(["docs/", "src/", "test/", "README.md", "README.pt-BR.md", ".github/", ".gitignore"]);
  expect(searchPaths(PATHS, "input")).toEqual(["src/cli/input.ts", "test/input.test.ts"]);
  expect(searchPaths(PATHS, "README")).toEqual(["README.md", "README.pt-BR.md"]);
  expect(searchPaths(PATHS, "src/")[0]).toBe("src/");
  expect(searchPaths(PATHS, "src/").slice(1)).toContain("src/cli/");
  expect(searchPaths(PATHS, "srctui")).toEqual(["src/cli/tui.ts"]);
  expect(searchPaths(PATHS, "menu")).toEqual(["src/cli/mention-menu.ts"]);
  expect(searchPaths(PATHS, "httserv")).toEqual(["src/HttpServer.ts"]);
  // a person's name is not a file: Enter would put one in its place
  for (const word of ["joao", "alexandre", "maria"]) expect(searchPaths(PATHS, word)).toEqual([]);
  expect(initials("src/cli/tui.ts", "sct")).toBe(true);
  expect(initials("src/cli/tui.ts", "ui")).toBe(false);
});

const OFFERED: Offered = {
  servers: [{ kind: "server", value: "docs:", detail: "MCP server · 2 resources" }],
  resources: [
    { kind: "resource", value: "docs:docs://kli/install", detail: "Installing Kli" },
    { kind: "template", value: "docs:db://rows/", detail: "db://rows/{id} · row" },
  ],
};
const values = (query: string, root: string, paths: string[] | undefined = PATHS, o = OFFERED) => suggest(query, root, paths, o).map((s) => s.value);

test("files and resources in one menu; a place on the disk is listed folder by folder", () => {
  const root = folder({ "ignored/x.ts": "", "ignored/.hidden": "", "a b/c.txt": "", "Ação.md": "" });
  expect(values("", root)[0]).toBe("docs:");
  expect(values("", root)).toContain("src/");
  // a file called so comes before the resources; one only in a folder called so, after
  expect(values("doc", root)).toEqual(["docs/", "docs:", "docs:docs://kli/install", "docs:db://rows/", "docs/kli.md"]);
  expect(values("docs:", root)).toEqual(["docs:docs://kli/install", "docs:db://rows/"]);
  // by what it is called, too
  expect(values("installing", root)).toEqual(["docs:docs://kli/install"]);
  // an address with blanks, typed up to the blank, is the person's to fill in
  expect(values("docs:db://rows/", root)).toEqual([]);
  // not in the project's list (.gitignore leaves it out): by its place
  expect(values("ignored/", root)).toEqual(["ignored/x.ts"]);
  expect(values("ignored/.", root)).toEqual(["ignored/.hidden"]);
  expect(values("./", root)).toEqual(["./", "./a b/", "./ignored/", "./Ação.md"]);
  expect(values("./aç", root)).toEqual(["./Ação.md"]);
  expect(values("~", root).every((v) => v.startsWith("~/"))).toBe(true);
  expect(values("/no/such/place/", root)).toEqual([]);
  // while the list is being made, the folder itself answers
  expect(suggest("ign", root, undefined, OFFERED).map((s) => s.value)).toEqual(["ignored/"]);
});

test("what goes in the prompt: quotes for a path with spaces, still open when the person goes on from it", () => {
  expect(mentionText("src/a.ts")).toBe("@src/a.ts");
  expect(mentionText("my notes.md")).toBe('@"my notes.md"');
  expect(mentionText("my folder/", true)).toBe('@"my folder/');
  const p = new PromptInput("veja @sr agora", true, []);
  p.replace(5, 8, "@src/a.ts");
  expect(p.text).toBe("veja @src/a.ts agora");
  expect(p.cursor).toBe(14);
  p.undo();
  expect(p.text).toBe("veja @sr agora");
});

test("the folder's files: without .git, node_modules and what .gitignore leaves out, hidden ones too; never the home folder", async () => {
  const root = folder({ "src/deep/a.ts": "", "my notes.md": "", ".env.example": "", "node_modules/x/i.js": "", "out/b.js": "", ".gitignore": "out/\n" });
  Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  expect((await projectPaths(root)).sort()).toEqual([".env.example", ".gitignore", "my notes.md", "src/", "src/deep/", "src/deep/a.ts"]);
  expect(await projectPaths(homedir())).toEqual([]);
  expect(await projectPaths("/")).toEqual([]);
});

test("the MCP servers' part of the menu: the connected ones, their resources and addresses with blanks", async () => {
  const root = folder();
  const hub = await docs(root);
  const o = offered(hub.list());
  expect(o.servers).toEqual([{ kind: "server", value: "docs:", detail: "MCP server · 4 resources" }]);
  expect(o.resources.map((r) => [r.kind, r.value])).toEqual([["resource", "docs:file:///notes.md"], ["resource", "docs:multi://both"], ["resource", "docs:blob://logo.png"], ["template", "docs:db://rows/"]]);
  expect(o.resources[0]!.detail).toBe("notes.md · The notes");
  expect(offered((await docs(root, {}, { FAKE_MCP_MODE: "crash" })).list())).toEqual({ servers: [], resources: [] });
});

test("the menu's rows: the one chosen marked, the list following it, and what Enter does", () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ kind: "file" as const, value: `src/f${i}.ts` }));
  const rows = menuRows({ typed: { start: 0, end: 2, query: "f" }, items, index: 9 }, 80, 9, false);
  expect(rows).toHaveLength(9);
  expect(rows.filter((r) => r.includes("❯"))).toEqual(["   ❯ src/f9.ts"]);
  expect(rows.at(-1)).toBe("   ↑/↓ choose · Enter or Tab takes it · Esc closes · 4 more");
  const whole = { typed: { start: 0, end: 5, query: "src/" }, items: [{ kind: "folder" as const, value: "src/" }], index: 0 };
  expect(complete(whole)).toBe(true);
  expect(menuRows(whole, 80, 5, false).at(-1)).toContain("Enter sends");
  // a short screen keeps the one chosen; a long path loses its start
  expect(menuRows({ typed: { start: 0, end: 2, query: "f" }, items, index: 9 }, 80, 1, false)).toEqual(["   ❯ src/f9.ts"]);
  const long = menuRows({ typed: { start: 0, end: 2, query: "x" }, items: [{ kind: "file", value: `${"folder/".repeat(20)}end.ts` }], index: 0 }, 60, 3, false);
  expect(long[0]).toMatch(/… ?.*end\.ts$/);
  expect(Bun.stringWidth(long[0]!)).toBeLessThan(60);
});

test("what each key does in the menu, for the terminal and for the page", () => {
  const menuOf = (text: string, items: Parameters<typeof menuWith>[2]) => [menuWith(undefined, typedIn([...text], text.length)!, items)!, [...text]] as const;
  const [menu, chars] = menuOf("see @my", [{ kind: "folder", value: "my notes/" }, { kind: "file", value: "my.ts" }]);
  expect(menuDoes(menu, "up", chars)).toEqual({ index: 1 });
  expect(menuDoes({ ...menu, index: 1 }, "down", chars)).toEqual({ index: 0 });
  // Enter takes a folder; Tab looks inside it, its quotes still open
  expect(menuDoes(menu, "enter", chars)).toEqual({ write: { start: 4, end: 7, text: '@"my notes/" ', on: false } });
  expect(menuDoes(menu, "tab", chars)).toEqual({ write: { start: 4, end: 7, text: '@"my notes/', on: true } });
  // typed whole: Enter sends, the quotes closed first
  const [inside, open] = menuOf('@"my notes/', [{ kind: "folder", value: "my notes/" }, { kind: "file", value: "my notes/a.md" }]);
  expect(menuDoes(inside, "enter", open)).toEqual({ send: { start: 0, end: 11, text: '@"my notes/"', on: false } });
  expect(menuDoes(inside, "tab", open)).toEqual({ index: 1 });
  const [whole, text] = menuOf("@a.ts", [{ kind: "file", value: "a.ts" }]);
  expect(menuDoes(whole, "enter", text)).toEqual({ send: undefined });
  // a server goes on to its resources, whatever the key
  const [server, docs] = menuOf("@do", [{ kind: "server", value: "docs:" }]);
  expect(menuDoes(server, "enter", docs)).toEqual({ write: { start: 0, end: 3, text: "@docs:", on: true } });
  // the one chosen stays while the text is the same, and goes back to the first when it changes
  const files = ["a.ts", "ab.ts"].map((value) => ({ kind: "file" as const, value }));
  const at = { typed: typedIn([..."@a"], 2)!, items: files, index: 1 };
  expect(menuWith(at, at.typed, [{ kind: "file", value: "aa" }, ...files])!.index).toBe(2);
  expect(menuWith(at, typedIn([..."@ab"], 3)!, files)!.index).toBe(0);
  expect(menuWith(at, at.typed, [])).toBeUndefined();
  // a ! or a / command has no menu
  expect(typedIn([..."!ls @a"], 6)).toBeUndefined();
  expect(typedIn([..."/model @a"], 9)).toBeUndefined();
});
