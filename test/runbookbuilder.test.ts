import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildParserFile } from "@lezer/generator";
import { parser } from "../src/cli/runbookbuilder/page/runbook-parser.ts";
import { flowOf } from "../src/cli/runbookbuilder/flow.ts";
import { startRunbookBuilder, type RunbookBuilder } from "../src/cli/runbookbuilder/server.ts";
import { analyze, Core, loadConfig } from "../src/core/index.ts";
import type { ProviderFactory } from "../src/core/providers/index.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-runbookbuilder-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// ---------- the flow, drawn from the tree ----------

test("the flow: a node per question, task and call, branches side by side, a loop that goes back, the plain code folded", () => {
  const source = `#include "outro.runbook"
text main(text pasta = "docs") {
    env.decide = "laptop/o/small";
    list<text> docs = glob("$pasta/*.md");
    int n = 0;
    foreach (doc in docs) {
        if ("$doc fala de instalação?")
            "atualize a instalação em $doc";
        else
            n++;
        switch (?("$doc é guia ou referência?")) {
            case "guia": print("g"); break;
            case "referência": outro(doc); break;
        }
    }
    return "feito";
}
`;
  writeFileSync(join(dir, "outro.runbook"), 'text main(text x) {\n    return ?("resuma $x");\n}\n');
  const a = analyze(source, join(dir, "f.runbook"), { defaults: { model: "laptop/o/big" } });
  expect(a.problems).toEqual([]);
  const { nodes, edges } = flowOf(a);
  expect(nodes.map((n) => [n.kind, n.line, n.col, n.row])).toEqual([
    ["start", 2, 0, 0],
    ["code", 3, 0, 1],
    ["loop", 6, 0, 2],
    ["question", 7, 0, 3],
    ["task", 8, 0, 4],
    ["code", 10, 1, 4],
    ["question", 11, 0, 5],
    ["code", 12, 0, 6],
    ["call", 13, 1, 6],
    // the ways that skip: the switch's other beside its cases, the loop's done down a column beside its body
    ["pass", 11, 2, 6],
    ["pass", 6, 3, 3],
    ["pass", 6, 3, 6],
    ["return", 16, 0, 7],
    ["end", 17, 0, 8],
  ]);
  const by = Object.fromEntries(nodes.map((n) => [n.id, n]));
  expect(by.n2!.label).toBe('env.decide = "laptop/o/small"; +2');
  expect(by.n4).toMatchObject({ label: '?("$doc fala de instalação?")', detail: "bool · small", free: true });
  expect(by.n5).toMatchObject({ label: '!("atualize a instalação em $doc")', detail: "task · big", free: true });
  expect(by.n7!.detail).toBe("guia | referência · small");
  expect(by.n9).toMatchObject({ label: "outro()", detail: "runbook · 1 point" });
  const shown = edges.map((e) => `${by[e.source]!.kind}:${by[e.source]!.line}→${by[e.target]!.kind}:${by[e.target]!.line}${e.label ? `[${e.label}]` : ""}${e.back ? "↺" : ""}`);
  expect(shown).toEqual([
    "start:2→code:3",
    "code:3→loop:6",
    "loop:6→question:7[each]",
    "question:7→task:8[yes]",
    "question:7→code:10[no]",
    "task:8→question:11",
    "code:10→question:11",
    "question:11→code:12[guia]",
    "question:11→call:13[referência]",
    "question:11→pass:11[other]",
    "code:12→loop:6↺",
    "call:13→loop:6↺",
    "pass:11→loop:6↺",
    "loop:6→pass:6[done]",
    "pass:6→pass:6",
    "pass:6→return:16",
    "return:16→end:17",
  ]);
});

test("the flow of a parallel foreach says so in its loop", () => {
  const a = analyze('int main() {\n    list<text> fs = ["a", "b"];\n    int n = 0;\n    parallel foreach (f in fs) {\n        if (?("$f?")) n++;\n    }\n    return n;\n}\n', join(dir, "p.runbook"), { defaults: { model: "laptop/o/big" } });
  expect(a.problems).toEqual([]);
  expect(flowOf(a).nodes.find((n) => n.kind === "loop")).toMatchObject({ line: 4, label: "parallel foreach (f in fs)" });
});

// ---------- the grammar of the editor ----------

test("the editor's grammar: the parser in the repository is the one the grammar makes, and it reads the examples whole", () => {
  const grammar = readFileSync(join(import.meta.dir, "..", "src", "cli", "runbookbuilder", "page", "runbook.grammar"), "utf8");
  const { parser: built } = buildParserFile(grammar, { typeScript: true });
  const kept = readFileSync(join(import.meta.dir, "..", "src", "cli", "runbookbuilder", "page", "runbook-parser.ts"), "utf8");
  // bun run grammar after a change to the grammar
  expect(kept === built).toBe(true);
  const examples = join(import.meta.dir, "..", "examples");
  for (const f of ["hello.runbook", "docs-em-dia.runbook", "achar-codigo.runbook"]) {
    const text = readFileSync(join(examples, f), "utf8");
    let errors = 0;
    parser.parse(text).iterate({ enter: (n) => void (n.type.isError && errors++) });
    expect([f, errors]).toEqual([f, 0]);
  }
  const names: string[] = [];
  const t = 'if (?forte("a $x") ?? b) !("faça");';
  parser.parse(t).iterate({ enter: (n) => void (["QuestionSign", "TaskSign", "Coalesce", "VarRef", "Keyword"].includes(n.name) && names.push(`${n.name}:${t.slice(n.from, n.to)}`)) });
  expect(names).toEqual(["Keyword:if", "QuestionSign:?forte", "VarRef:$x", "Coalesce:??", "TaskSign:!"]);
  const worlds = 'superpose ("a") { case "b": break; } collapse ?("c") from l orders 2;';
  const words: string[] = [];
  parser.parse(worlds).iterate({ enter: (n) => void (["Keyword", "MarkerWord"].includes(n.name) && words.push(`${n.name}:${worlds.slice(n.from, n.to)}`)) });
  expect(words).toEqual(["Keyword:superpose", "Keyword:case", "Keyword:break", "Keyword:collapse", "MarkerWord:from", "MarkerWord:orders"]);
  // the items of a parallel foreach at once
  const parallel = 'parallel foreach (f in files) { n += 1; }';
  const each: string[] = [];
  parser.parse(parallel).iterate({ enter: (n) => void (n.name === "Keyword" && each.push(parallel.slice(n.from, n.to))) });
  expect(each).toEqual(["parallel", "foreach", "in"]);
  // a vote's sign is one, with its models
  const vote = 'bool ok = ?[a, b, c]("ok?") ?? ?forte("ok?");';
  const signs: string[] = [];
  let wrong = 0;
  parser.parse(vote).iterate({ enter: (n) => void (n.type.isError ? wrong++ : n.name === "QuestionSign" && signs.push(vote.slice(n.from, n.to))) });
  expect([signs, wrong]).toEqual([["?[a, b, c]", "?forte"], 0]);
});

test("the flow and the page's points say a vote's models", () => {
  const source = 'model a = "laptop/o/a";\nmodel b = "laptop/o/b";\ntext main() {\n    bool ok = ?[a, b]("ok?") ?? false;\n    return "$ok";\n}\n';
  const a = analyze(source, join(dir, "voto.runbook"), { defaults: { model: "laptop/o/big" } });
  expect(a.problems).toEqual([]);
  const question = flowOf(a).nodes.find((n) => n.kind === "question")!;
  expect(question).toMatchObject({ label: '?[a, b]("ok?")', detail: "bool · a vote of a, b" });
});

// ---------- the page's server ----------

const root = join(dir, "pasta");
mkdirSync(join(root, "runbooks"), { recursive: true });
mkdirSync(join(root, "node_modules", "x"), { recursive: true });
const sessions = join(dir, "sessions");
const path = join(dir, "config.json");
writeFileSync(path, JSON.stringify({ locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } }, model: "laptop/o/big", sessions: { dir: sessions } }));
const hello = 'text main(text quem = "mundo") {\n    if ("$quem é um nome?")\n        return ?("escreva olá para $quem");\n    return "nada";\n}\n';
writeFileSync(join(root, "runbooks", "ola.runbook"), hello);
writeFileSync(join(root, "node_modules", "x", "nao.runbook"), hello);
writeFileSync(join(dir, "fora.runbook"), hello);

/** Fake models: a yes or no is "yes" for the small one and "no" for the other; a text says who wrote it. */
const asked: { model: string; content: string; turns: string[] }[] = [];
const factory: ProviderFactory = (name, cfg) => ({
  name,
  model: cfg.model,
  async chat(request) {
    const content = request.messages.at(-1)!.content;
    // the turns between the system line and the question: the ex(…) pairs
    asked.push({ model: cfg.model, content, turns: request.messages.slice(1, -1).map((m) => m.content) });
    const text = content.includes("<format>one word: yes or no</format>") ? (cfg.model === "small" ? "yes" : "no") : `olá, de ${cfg.model}`;
    return { text, inputTokens: 5, outputTokens: 1 };
  },
});
const core = new Core(loadConfig(path), path, factory);
const saves: string[] = [];
let builder: RunbookBuilder;
let token = "";
beforeAll(() => {
  builder = startRunbookBuilder(core, { root, onSave: (p) => saves.push(p) });
  token = new URL(builder.url).searchParams.get("t")!;
});
afterAll(() => builder.stop());

const call = (to: string, init: RequestInit = {}) => fetch(new URL(to, builder.url), { ...init, headers: { "content-type": "application/json", "x-kli-token": token, ...init.headers } });
const post = async (to: string, body: unknown) => (await call(to, { method: "POST", body: JSON.stringify(body) })).json() as Promise<any>;

test("the page opens on this machine, and the API answers only with the page's key", async () => {
  expect(builder.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?t=/);
  expect(await (await fetch(builder.url)).text()).toContain('<div id="root">');
  expect((await fetch(new URL("/api/state", builder.url))).status).toBe(403);
  expect((await call("/api/state", { headers: { "x-kli-token": "other" } })).status).toBe(403);
});

test("the state lists the folder's runbooks (not node_modules), the config's models and the permission modes", async () => {
  const s = (await (await call("/api/state")).json()) as any;
  expect(s.files).toContain("runbooks/ola.runbook");
  expect(s.files.some((f: string) => f.includes("node_modules"))).toBe(false);
  expect(s).toMatchObject({ open: s.files[0], model: "laptop/o/big", modes: ["default", "acceptEdits", "plan"] });
  expect(s.models).toContain("laptop/o/big");
});

test("a .rb is a runbook in runbooks/ or with a main() of the language; the other .rb are Ruby's, not listed", async () => {
  const ruby = join(dir, "projeto-ruby");
  mkdirSync(join(ruby, "runbooks"), { recursive: true });
  mkdirSync(join(ruby, "lib"), { recursive: true });
  writeFileSync(join(ruby, "runbooks", "vazio.rb"), "");
  writeFileSync(join(ruby, "lib", "triagem.rb"), hello);
  writeFileSync(join(ruby, "lib", "app.rb"), "class App\n  def main(args)\n    puts args\n  end\nend\n");
  writeFileSync(join(ruby, "Gemfile.rb"), "source 'https://rubygems.org'\n");
  const b = startRunbookBuilder(core, { root: ruby });
  try {
    const t = new URL(b.url).searchParams.get("t")!;
    const s = (await (await fetch(new URL("/api/state", b.url), { headers: { "x-kli-token": t } })).json()) as any;
    expect([...s.files].sort()).toEqual(["lib/triagem.rb", "runbooks/vazio.rb"]);
    // a .rb the person names opens, Ruby or not: what it reads as is said by the problems
    expect((await fetch(new URL("/api/file?path=lib/app.rb", b.url), { headers: { "x-kli-token": t } })).status).toBe(200);
  } finally {
    b.stop();
  }
});

test("a runbook is read and saved as text, with the version before in .bak; a change outside is said, not overwritten", async () => {
  const f = (await (await call("/api/file?path=runbooks/ola.runbook")).json()) as any;
  expect(f).toMatchObject({ path: "runbooks/ola.runbook", source: hello });
  const edited = hello.replace('"nada"', '"ninguém"');
  const ok = await call("/api/file", { method: "PUT", body: JSON.stringify({ path: f.path, source: edited, mtime: f.mtime }) });
  expect(ok.status).toBe(200);
  expect(readFileSync(join(root, "runbooks", "ola.runbook"), "utf8")).toBe(edited);
  expect(readFileSync(join(root, "runbooks", "ola.runbook.bak"), "utf8")).toBe(hello);
  expect(saves).toEqual(["runbooks/ola.runbook"]);
  // saved again with the old time: someone else saved in between
  const stale = await call("/api/file", { method: "PUT", body: JSON.stringify({ path: f.path, source: "x", mtime: f.mtime - 1000 }) });
  expect(stale.status).toBe(409);
  expect(((await stale.json()) as any).source).toBe(edited);
  // nothing outside the folder, nothing but runbooks
  expect((await call("/api/file?path=../fora.runbook")).status).toBe(400);
  expect((await call("/api/file", { method: "PUT", body: JSON.stringify({ path: "notas.txt", source: "x" }) })).status).toBe(400);
  // a new runbook in the folder
  expect((await call("/api/file", { method: "PUT", body: JSON.stringify({ path: "runbooks/novo.runbook", source: hello }) })).status).toBe(200);
  expect(existsSync(join(root, "runbooks", "novo.runbook"))).toBe(true);
  // in a folder that is not there yet
  expect((await call("/api/file", { method: "PUT", body: JSON.stringify({ path: "ops/outro.runbook", source: hello }) })).status).toBe(200);
  expect(existsSync(join(root, "ops", "outro.runbook"))).toBe(true);
});

test("the analysis brings what the page shows: problems, points with who answers, the colors of a text alone, the flow, main's arguments", async () => {
  const a = await post("/api/analyze", { path: "runbooks/ola.runbook", source: hello });
  expect(a.problems).toEqual([]);
  expect(a.points.map((p: any) => [p.line, p.kind, p.token, p.model, p.free, p.refs])).toEqual([
    [2, "question", "bool", "laptop/o/big", true, ["quem"]],
    [3, "question", "text", "laptop/o/big", false, ["quem"]],
  ]);
  // the text of a question: the text alone and the marker's
  const alone = hello.indexOf('"$quem é');
  const marker = hello.indexOf('"escreva');
  expect(a.marks).toEqual([
    { start: alone, end: alone + '"$quem é um nome?"'.length, kind: "question" },
    { start: marker, end: marker + '"escreva olá para $quem"'.length, kind: "question" },
  ]);
  expect(a.flow.nodes.map((n: any) => n.kind)).toEqual(["start", "question", "question", "pass", "return", "end"]);
  expect(a.params).toEqual([{ name: "quem", type: "text", default: '"mundo"' }]);
  const broken = await post("/api/analyze", { path: "runbooks/ola.runbook", source: "text main() {\n    corrija tudo;\n}\n" });
  expect(broken.problems).toMatchObject([{ line: 2, message: expect.stringContaining("a line in words is a task in quotes") }]);
  expect(await post("/api/complete", { path: "runbooks/ola.runbook", source: hello, at: hello.indexOf("$quem") + 2 })).toMatchObject({ items: [{ label: "quem", kind: "variable" }] });
  expect((await post("/api/hover", { path: "runbooks/ola.runbook", source: hello, at: hello.indexOf("é um") })).text).toStartWith('**?("…")** question · `bool` · `laptop/o/big` (env.decide)');
  expect(await post("/api/definition", { path: "runbooks/ola.runbook", source: hello, at: hello.indexOf("$quem") + 2 })).toEqual({ path: "runbooks/ola.runbook", line: 1, col: 16, here: true, opens: true });
});

test("a question is tried alone, with the request kli run sends, in one model or several side by side", async () => {
  asked.length = 0;
  const at = hello.indexOf('"$quem é');
  const r = await post("/api/try", { path: "runbooks/ola.runbook", source: hello, at, values: { quem: "Ana" }, models: ["laptop/o/small", "laptop/o/big"] });
  expect(r.token).toBe("bool");
  expect(r.results.map((x: any) => [x.model, x.value, x.retried])).toEqual([
    ["laptop/o/small", true, false],
    ["laptop/o/big", false, false],
  ]);
  expect(r.results[0].asked).toBe('<var name="quem">Ana</var>\n<question>$quem é um nome?</question>\n<format>one word: yes or no</format>');
  expect(asked.map((x) => x.model)).toEqual(["small", "big"]);
  // without a model given, who answers it in the runbook
  expect((await post("/api/try", { path: "runbooks/ola.runbook", source: hello, at, values: { quem: "Ana" } })).results.map((x: any) => x.model)).toEqual(["laptop/o/big"]);
  // a model the config does not have is said on its line
  expect((await post("/api/try", { path: "runbooks/ola.runbook", source: hello, at, models: ["gpubox/x/y"] })).results[0].error).toMatch(/gpubox/);
  expect((await post("/api/try", { path: "runbooks/ola.runbook", source: hello, at: 0 })).error).toMatch(/no question there/);
  // an ex(…) on a name the runbook puts in quotes: the example's value alone in those quotes, as kli run sends it
  asked.length = 0;
  const quoted = hello.replace('if ("$quem é um nome?")', 'if (?("\\"$quem\\" é um nome?", ex("Bia", "yes")))');
  await post("/api/try", { path: "runbooks/ola.runbook", source: quoted, at: quoted.indexOf('?("'), values: { quem: "Ana" }, models: ["laptop/o/big"] });
  expect(asked[0]!.turns).toEqual(['<question>"Bia" é um nome?</question>\n<format>one word: yes or no</format>', "yes"]);
  expect(asked[0]!.content).toBe('<var name="quem">Ana</var>\n<question>"$quem" é um nome?</question>\n<format>one word: yes or no</format>');
});

test("the runbook runs as kli run runs it, with the page's arguments, and streams what it does to the end", async () => {
  const small = hello.replace("{\n", '{\n    env.decide = "laptop/o/small";\n');
  const r = await call("/api/run", { method: "POST", body: JSON.stringify({ path: "runbooks/ola.runbook", source: small, args: { quem: "Ana" } }) });
  const events = (await r.text()).trim().split("\n").map((l) => JSON.parse(l));
  expect(events.filter((e) => e.type !== "tick").map((e) => e.type)).toEqual(["run", "decide", "decide", "result"]);
  expect(events.at(-1)).toMatchObject({ type: "result", ok: true, value: "olá, de big", inferences: 2 });
  expect(events.at(-1).lines.map((l: any) => l.line)).toEqual([3, 4]);
  // what does not read is refused before running
  expect((await call("/api/run", { method: "POST", body: JSON.stringify({ path: "runbooks/ola.runbook", source: "text main() { x; }" }) })).status).toBe(400);
});

test("the compiled kli serves the runbook builder with the editor and the production JSX", async () => {
  const bin = join(dir, "kli");
  const build = Bun.spawnSync([process.execPath, "run", "build", "--", "--outfile", bin], { cwd: join(import.meta.dir, ".."), stderr: "pipe" });
  expect(build.exitCode).toBe(0);
  writeFileSync(join(dir, "open"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const server = Bun.spawn([bin, "runbookbuilder"], { cwd: root, env: { ...process.env, KLI_CONFIG: path, PATH: `${dir}:${process.env.PATH}` }, stdout: "pipe", stderr: "ignore", stdin: "ignore" });
  try {
    const reader = server.stdout.getReader();
    let printed = "";
    while (!/http:\/\/\S+/.test(printed)) printed += new TextDecoder().decode((await reader.read()).value);
    const url = printed.match(/http:\/\/\S+/)![0];
    const script = (await (await fetch(url)).text()).match(/src="([^"]+\.js)"/)![1]!;
    const js = await (await fetch(new URL(script, url))).text();
    expect({ editor: js.includes("cm-editor"), flow: js.includes("react-flow"), developmentJsx: js.includes("jsxDEV") }).toEqual({ editor: true, flow: true, developmentJsx: false });
    // the page follows the theme of the editor that shows it, and opens the runbook it asks for
    expect({ theme: js.includes("kli-theme"), open: js.includes("kli-open"), file: js.includes("kli-file") }).toEqual({ theme: true, open: true, file: true });
  } finally {
    server.kill();
  }

  // for an editor (the VS Code extension): the address as JSON on the first line, no browser, and it stops when its
  // input closes
  writeFileSync(join(dir, "open"), `#!/bin/sh\ntouch ${JSON.stringify(join(dir, "opened"))}\n`, { mode: 0o755 });
  const shown = Bun.spawn([bin, "runbookbuilder", "--json"], { cwd: root, env: { ...process.env, KLI_CONFIG: path, PATH: `${dir}:${process.env.PATH}` }, stdout: "pipe", stderr: "ignore", stdin: "pipe" });
  try {
    const reader = shown.stdout.getReader();
    let printed = "";
    while (!printed.includes("\n")) printed += new TextDecoder().decode((await reader.read()).value);
    const said = JSON.parse(printed.slice(0, printed.indexOf("\n")));
    expect(said.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f-]{36}$/);
    expect(realpathSync(said.root)).toBe(realpathSync(root));
    const token = new URL(said.url).searchParams.get("t")!;
    expect((await fetch(new URL("/api/state", said.url), { headers: { "x-kli-token": token } })).status).toBe(200);
    expect(existsSync(join(dir, "opened"))).toBe(false);
    shown.stdin.end();
    const ended = await Promise.race([shown.exited, Bun.sleep(10_000).then(() => "still up")]);
    expect(ended).toBe(0);
  } finally {
    shown.kill();
  }
}, 60_000);
