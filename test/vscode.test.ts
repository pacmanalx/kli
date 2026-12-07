import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TOKEN_TYPES } from "../src/cli/lsp.ts";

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
  expect(manifest.contributes.commands.map((c: { command: string }) => c.command)).toEqual(["kli.runbook.run", "kli.runbook.dry"]);
  // F5 and Ctrl+F5 run the runbook open (until kli dap), and only there; Run and Dry go as a task of type kli
  expect(manifest.contributes.keybindings).toEqual([
    { command: "kli.runbook.run", key: "f5", when: "editorLangId == runbook && !inDebugMode" },
    { command: "kli.runbook.run", key: "ctrl+f5", when: "editorLangId == runbook && !inDebugMode" },
  ]);
  expect(manifest.contributes.taskDefinitions[0]).toMatchObject({ type: "kli", required: ["file"] });
  expect(readFileSync(join(ext, "src/extension.ts"), "utf8")).toContain('new vscode.Task({ type: "kli", file, dry }');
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
