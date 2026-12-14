import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { PREREG_ABOUT, preregDiffers, preregFile, preregister, readPrereg, witness } from "../src/core/runbook/prereg.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-prereg-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const main = '#include "parte.runbook"\n#include <estilo>\n\ntext main(int n) {\n    env.seed = pulse("nist");\n    return parte();\n}\n';
const parte = 'text main() {\n    return pick(["a", "b"]);\n}\n';
const skill = "---\nname: estilo\n---\nEscreva curto.\n";

function setup(folder: string) {
  mkdirSync(join(folder, "skills", "estilo"), { recursive: true });
  writeFileSync(join(folder, "x.runbook"), main);
  writeFileSync(join(folder, "parte.runbook"), parte);
  writeFileSync(join(folder, "skills", "estilo", "SKILL.md"), skill);
}
const checked = (folder: string) => {
  const file = join(folder, "x.runbook");
  const path = join(folder, "skills", "estilo", "SKILL.md");
  return checkRunbook(parseRunbook(readFileSync(file, "utf8"), file), undefined, { skill: (name) => (name === "estilo" ? { path, text: readFileSync(path, "utf8") } : undefined) });
};
const models = { model: "laptop/o/big", decide: "laptop/o/small" };

test("a pre-registration names each file the run reads before it starts, by its SHA-256, main's arguments, the models and the pulse's time", () => {
  const folder = join(dir, "a");
  setup(folder);
  const c = checked(folder);
  expect(c.errors).toEqual([]);
  const p = preregister(c, { dir: folder, args: { n: "8" }, models, from: new Date("2026-12-06T17:00:00Z"), kli: "0.16.0", now: new Date("2026-12-06T15:00:00Z") });
  expect(p).toEqual({
    about: PREREG_ABOUT,
    kli: "0.16.0",
    created: "2026-12-06T15:00:00.000Z",
    runbook: "x.runbook",
    files: { "x.runbook": sha(main), "skills/estilo/SKILL.md": sha(skill), "parte.runbook": sha(parte) },
    args: { n: "8" },
    models,
    pulse: { source: "nist", from: "2026-12-06T17:00:00.000Z" },
  });
  expect(preregFile(join(folder, "x.runbook"))).toBe(join(folder, "x.prereg.json"));
  expect(preregFile(join(folder, "x.rb"))).toBe(join(folder, "x.prereg.json"));
  expect(preregDiffers(p, c, { dir: folder, args: { n: "8" }, models })).toEqual([]);
});

test("a run that is not the one pre-registered says each difference: a file changed, gone or added, the arguments, the models", () => {
  const folder = join(dir, "b");
  setup(folder);
  const p = preregister(checked(folder), { dir: folder, args: { n: "8" }, models, from: new Date("2026-12-06T17:00:00Z"), kli: "0.16.0" });
  writeFileSync(join(folder, "parte.runbook"), parte.replace('"b"', '"c"'));
  writeFileSync(join(folder, "x.runbook"), main.replace("#include <estilo>\n", '#include "outra.runbook"\n'));
  writeFileSync(join(folder, "outra.runbook"), "text main() {\n    return \"\";\n}\n");
  const differs = preregDiffers(p, checked(folder), { dir: folder, args: { n: "9" }, models: { ...models, decide: "laptop/o/big" } });
  expect(differs).toEqual([
    `x.runbook changed since (SHA-256 ${sha(main).slice(0, 12)}… then, ${sha(main.replace("#include <estilo>\n", '#include "outra.runbook"\n')).slice(0, 12)}… now)`,
    "skills/estilo/SKILL.md is no longer read by the runbook",
    `parte.runbook changed since (SHA-256 ${sha(parte).slice(0, 12)}… then, ${sha(parte.replace('"b"', '"c"')).slice(0, 12)}… now)`,
    "outra.runbook is read now, and was not then",
    "main's arguments were n=8, and this run's are n=9",
    "env.decide was laptop/o/small, and this run's is laptop/o/big",
  ]);
});

test("a pre-registration's file that is not one is said: missing, not JSON, without its fields, another source", () => {
  const folder = join(dir, "c");
  mkdirSync(folder, { recursive: true });
  const f = join(folder, "p.json");
  expect(() => readPrereg(f)).toThrow(`pre-registration not found: ${f}`);
  writeFileSync(f, "{");
  expect(() => readPrereg(f)).toThrow(/is not JSON/);
  writeFileSync(f, JSON.stringify({ runbook: "x.runbook" }));
  expect(() => readPrereg(f)).toThrow(`${f} is not a pre-registration of kli prereg: it needs runbook, files, args, models and pulse`);
  const ok = { runbook: "x.runbook", files: {}, args: {}, models, pulse: { source: "rf", from: "2026-12-06T17:00:00Z" } };
  writeFileSync(f, JSON.stringify(ok));
  expect(() => readPrereg(f)).toThrow(`${f}: the pulse's source is "nist", not "rf"`);
  writeFileSync(f, JSON.stringify({ ...ok, pulse: { source: "nist", from: "amanhã" } }));
  expect(() => readPrereg(f)).toThrow(`${f}: the pulse's time, "amanhã", is not one`);
  writeFileSync(f, JSON.stringify({ ...ok, pulse: { source: "nist", from: "2026-12-06T17:00:00Z" } }));
  expect(readPrereg(f).pulse.source).toBe("nist");
});

test("what would keep a pre-registration from showing it came first is said: no repository, no commit, changed, committed late, not pushed", async () => {
  const git = (cwd: string, ...args: string[]) => {
    const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
    if (r.exitCode) throw new Error(r.stderr.toString());
  };
  const repo = join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const f = join(repo, "x.prereg.json");
  writeFileSync(f, "{}\n");
  const from = new Date(Date.now() + 3_600_000);
  expect(await witness(f, from)).toBe(`x.prereg.json is not in a Git repository: nothing shows it was written before the pulse (commit it, and push it before ${from.toISOString()})`);
  git(repo, "init", "-q");
  expect(await witness(f, from)).toBe(`x.prereg.json is not in a commit: nothing shows it was written before the pulse (commit it, and push it before ${from.toISOString()})`);
  git(repo, "add", "x.prereg.json");
  git(repo, "commit", "-q", "-m", "prereg");
  writeFileSync(f, "{ }\n");
  expect(await witness(f, from)).toMatch(/^x\.prereg\.json changed since its last commit \([0-9a-f]{7}\): the commit does not show this file$/);
  git(repo, "checkout", "-q", "--", "x.prereg.json");
  const past = new Date(Date.now() - 3_600_000);
  expect(await witness(f, past)).toMatch(/^x\.prereg\.json was committed at .*, not before the pulse's time/);
  expect(await witness(f, from)).toMatch(/^the commit of x\.prereg\.json \([0-9a-f]{7}\) is in no remote branch Kli knows of: the push's date is what shows it came before the pulse$/);
  const remote = join(dir, "remote.git");
  git(dir, "init", "-q", "--bare", remote);
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "origin", "HEAD:main");
  git(repo, "fetch", "-q", "origin");
  expect(await witness(f, from)).toBeUndefined();
});
