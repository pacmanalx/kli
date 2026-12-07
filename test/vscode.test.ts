import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TOKEN_TYPES } from "../src/cli/lsp.ts";
import { builderPage, frameAddress, readAddress, themeOf } from "../editors/vscode/src/builder.ts";
import { kliCommand, SESSION_ID } from "../editors/vscode/src/command.ts";

const ext = join(import.meta.dir, "..", "editors", "vscode");
const manifest = JSON.parse(readFileSync(join(ext, "package.json"), "utf8"));
const grammar = JSON.parse(readFileSync(join(ext, "syntaxes", "runbook.tmLanguage.json"), "utf8"));

test("the extension goes up with Kli, and what its manifest names is there", () => {
  const kli = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"));
  expect(manifest.version).toBe(kli.version);
  expect(Object.keys(manifest.dependencies)).toEqual(["vscode-languageclient"]);
  expect(Object.keys(manifest.devDependencies)).toEqual(["@types/vscode"]);
  expect(manifest.contributes.languages[0]).toMatchObject({ id: "runbook", extensions: [".runbook"] });
  for (const path of [manifest.contributes.languages[0].configuration, manifest.contributes.grammars[0].path, "src/extension.ts", "README.md"]) expect(existsSync(join(ext, path))).toBe(true);
  expect(grammar.scopeName).toBe(manifest.contributes.grammars[0].scopeName);
  // the colors the server sends that are not the protocol's own are declared, and given a scope a theme colors
  const custom = manifest.contributes.semanticTokenTypes.map((t: { id: string }) => t.id);
  expect(custom).toEqual(["question", "task"]);
  for (const t of custom) expect(TOKEN_TYPES).toContain(t);
  expect(manifest.contributes.semanticTokenScopes[0].scopes.question).toEqual(["entity.name.function.question.runbook"]);
  expect(manifest.contributes.commands.map((c: { command: string }) => c.command)).toEqual(["kli.runbook.run", "kli.runbook.dry", "kli.runbook.replay", "kli.runbook.builder"]);
  expect(manifest.contributes.menus["editor/title"].map((m: { command: string }) => m.command)).toEqual(["kli.runbook.builder", "kli.runbook.dry", "kli.runbook.run", "kli.runbook.replay"]);
  // a builder's panel that VS Code opens again wakes the extension up
  expect(manifest.activationEvents).toEqual(["onWebviewPanel:kli.runbookBuilder"]);
  expect(readFileSync(join(ext, "src/extension.ts"), "utf8")).toContain('registerWebviewPanelSerializer(PANEL');
  // Open builder: first on a runbook's title, on a .runbook in the explorer, and in the palette with a folder open
  expect(manifest.contributes.menus["editor/title"][0]).toEqual({ command: "kli.runbook.builder", when: "editorLangId == runbook", group: "navigation@0" });
  expect(manifest.contributes.menus["explorer/context"]).toEqual([{ command: "kli.runbook.builder", when: "resourceExtname == .runbook", group: "navigation@9" }]);
  // F5 and Ctrl+F5 run the runbook open (until kli dap), and only there; Run and Dry go as a task of type kli
  expect(manifest.contributes.keybindings).toEqual([
    { command: "kli.runbook.run", key: "f5", when: "editorLangId == runbook && !inDebugMode" },
    { command: "kli.runbook.run", key: "ctrl+f5", when: "editorLangId == runbook && !inDebugMode" },
  ]);
  expect(manifest.contributes.taskDefinitions[0]).toMatchObject({ type: "kli", required: ["file"] });
  expect(Object.keys(manifest.contributes.taskDefinitions[0].properties)).toEqual(["file", "dry", "replay"]);
  expect(readFileSync(join(ext, "src/extension.ts"), "utf8")).toContain('const definition = { type: "kli", file, dry: mode === "dry"');
});

test("the builder's panel: the address kli runbookbuilder --json says, the page in a frame of its origin, VS Code's theme", () => {
  expect(readAddress('{"url":"http://127.0.0.1:53123/?t=0f8e-aa","root":"/w"}')).toEqual({ port: 53123, token: "0f8e-aa" });
  // anything else is not the builder's address: another host, no key, no JSON
  for (const line of ['{"url":"http://example.com:80/?t=x"}', '{"url":"http://127.0.0.1:5000/"}', "runbook builder is up: http://127.0.0.1:5000/?t=x", "{}"]) expect(readAddress(line)).toBeUndefined();
  expect(frameAddress("http://localhost:61000", "k", "runbooks/a b.runbook", "dark")).toBe("http://localhost:61000/?t=k&f=runbooks%2Fa%20b.runbook&theme=dark");
  expect(frameAddress("http://127.0.0.1:5000", "k", undefined, "light")).toBe("http://127.0.0.1:5000/?t=k&theme=light");
  expect([1, 2, 3, 4].map(themeOf)).toEqual(["light", "dark", "dark", "light"]);
  const page = builderPage("http://127.0.0.1:5000/?t=k&f=x.runbook&theme=dark", "http://127.0.0.1:5000", "n0nce", { folder: "/w/</script>", file: "x.runbook" });
  // the policy lets in the page's frame and the panel's own script, nothing else
  expect(page).toContain(`content="default-src 'none'; frame-src http://127.0.0.1:5000; style-src 'nonce-n0nce'; script-src 'nonce-n0nce';"`);
  expect(page).toContain('<iframe src="http://127.0.0.1:5000/?t=k&amp;f=x.runbook&amp;theme=dark"');
  // what the extension says goes on to the page's origin only, and what the page says does not come back as the extension's
  expect(page).toContain('frame.contentWindow?.postMessage(e.data, "http://127.0.0.1:5000")');
  expect(page).toContain("if (e.source === frame.contentWindow) {");
  // what VS Code keeps to open the panel again, in the script without closing it; the page's next runbook updates it
  expect(page).toContain('let state = {"folder":"/w/\\u003c/script>","file":"x.runbook"};');
  expect(page).toContain('if (e.data?.type === "kli-file" && typeof e.data.path === "string") vscode.setState((state = { ...state, file: e.data.path }));');
});

test("Run, Dry and Replay: the kli run line each sends as a task, every name quoted for the shell", () => {
  const base = { kli: "/opt/kli", file: "runbooks/o'la.runbook" };
  expect(kliCommand({ ...base, mode: "dry", permissionMode: "acceptEdits" })).toBe("'/opt/kli' run --dry 'runbooks/o'\\''la.runbook'");
  expect(kliCommand({ ...base, mode: "run", args: "quem=Ana", permissionMode: "default" })).toBe("'/opt/kli' run 'runbooks/o'\\''la.runbook' quem=Ana");
  expect(kliCommand({ ...base, mode: "run", permissionMode: "acceptEdits" })).toBe("'/opt/kli' run 'runbooks/o'\\''la.runbook' --permission-mode acceptEdits");
  // a replay follows the runbook's last run, or the one in a session; main's arguments come from that run
  expect(kliCommand({ ...base, mode: "replay", args: "quem=Ana" })).toBe("'/opt/kli' run 'runbooks/o'\\''la.runbook' --replay");
  expect(kliCommand({ ...base, mode: "replay", session: "20261206-143512-a1b2", permissionMode: "plan" })).toBe("'/opt/kli' run 'runbooks/o'\\''la.runbook' --replay '20261206-143512-a1b2' --permission-mode plan");
  // the session's id as kli run --replay takes it (the start of one too), so what is typed never becomes main's argument
  for (const id of ["20261206-143512-a1b2", "20261206-1435"]) expect(SESSION_ID.test(id)).toBe(true);
  for (const id of ["ontem", "2026-12-06", "20261206-143512 x=1", "20261206"]) expect(SESSION_ID.test(id)).toBe(false);
});

/** Every expression of the grammar, with where it is. */
function expressions(node: unknown, where = "grammar"): [string, string][] {
  if (!node || typeof node !== "object") return [];
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(node)) {
    if ((k === "match" || k === "begin" || k === "end") && typeof v === "string") out.push([`${where}.${k}`, v]);
    else out.push(...expressions(v, `${where}.${k}`));
  }
  return out;
}

const rule = (name: string, key: "match" | "begin" = "match") => new RegExp(grammar.repository[name][key], "u");
const first = (re: RegExp, s: string) => re.exec(s)?.[0];

test("the grammar's expressions compile, and each one takes what it should and leaves what it should not", () => {
  const all = expressions(grammar.repository);
  expect(all.length).toBeGreaterThan(20);
  for (const [, src] of all) expect(() => new RegExp(src, "u")).not.toThrow();

  const question = rule("question", "begin");
  expect(first(question, 'if (?("ok?"))')).toBe("?(");
  expect(first(question, 'x = ?forte("ok?")')).toBe("?forte(");
  expect(first(question, "x ?? (y)")).toBeUndefined();
  expect(first(question, "x ??(y)")).toBeUndefined();
  const vote = rule("vote", "begin");
  expect(vote.exec('x = ?[a, b, c]("ok?")')?.slice(1)).toEqual(["?", "[", "a, b, c", "]", "("]);
  expect(first(vote, "x ??[y]")).toBeUndefined();
  const task = rule("task", "begin");
  expect(first(task, '!("faça")')).toBe("!(");
  expect(first(task, "a != (b)")).toBeUndefined();
  expect(rule("directive").exec("#include <kli-stacks#junção> for decisions")?.slice(1)).toEqual(["#include", "<kli-stacks#junção>", "for decisions"]);
  expect(rule("directive").exec('#include "achar-codigo.runbook"')?.[2]).toBe('"achar-codigo.runbook"');
  expect(first(rule("member"), "env.model")).toBe("model");
  expect(first(rule("numbers"), "sleep(300ms)")).toBe("300ms");
  expect(first(rule("numbers"), "x = 2.5")).toBe("2.5");
  const keywords = grammar.repository.keywords.patterns.map((p: { match: string }) => new RegExp(p.match, "u"));
  expect(keywords.some((k: RegExp) => k.test("foreach (x in l)"))).toBe(true);
  expect(keywords.some((k: RegExp) => k.test("ifá = 1"))).toBe(false);
  expect(keywords.some((k: RegExp) => k.test("} collapse ?(\"qual?\");"))).toBe(true);
  expect(keywords.some((k: RegExp) => k.test("parallel foreach (f in files)"))).toBe(true);
  // orders is a marker's word before its number; a variable of that name is a variable
  expect(keywords.some((k: RegExp) => k.test('?("x") from l orders 4'))).toBe(true);
  expect(keywords.some((k: RegExp) => k.test("orders = 2;"))).toBe(false);
  const interpolated = new RegExp(grammar.repository.interpolation.patterns[1].match, "u");
  expect(first(interpolated, '"corrija $d.trecho."')).toBe("$d.trecho");
  expect(first(interpolated, '"olá, $quem"')).toBe("$quem");
});
