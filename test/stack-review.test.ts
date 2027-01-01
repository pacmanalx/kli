import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeLine } from "../src/cli/output.ts";
import { missingMentions, readMentions } from "../src/core/mentions.ts";
import type { ChatRequest, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { StackRunner } from "../src/core/stack-run.ts";
import { carriesText, reviewers, stackOutputs, stackProblems, verdictPrompt } from "../src/core/stack.ts";
import { Workspace } from "../src/core/tools.ts";
import { Trace } from "../src/core/trace.ts";
import { ProviderError, type Config, type StackConfig } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-review-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const config: Config = { locations: { mac: { type: "machine", providers: { o: { type: "server", port: 1, model: "a" } } } } };
const sessions = join(dir, "sessions");
const trace = () => new Trace(sessions, { user: "test", surface: "test" });
const copiesOf = (t: Trace) => {
  const d = t.file.replace(/\.jsonl$/, ".copies");
  return existsSync(d) ? readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
};

function project(name: string): string {
  const path = join(dir, name);
  mkdirSync(path);
  const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: path });
  git("init", "-q");
  writeFileSync(join(path, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  writeFileSync(join(path, "a.txt"), "one\ntwo\n");
  return path;
}

/** "read-…" reads a.txt and says what it has; "slow-read" does it 150 ms later; "touch" tries to write; "fail" falls. */
function fakes(onCall?: (model: string) => void) {
  const calls: { model: string; request: ChatRequest; root?: string; at: number }[] = [];
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      const m = cfg.model;
      calls.push({ model: m, request: { ...request, messages: request.messages.map((x) => ({ ...x })) }, root: request.workspace?.root, at: performance.now() });
      onCall?.(m);
      const last = request.messages.at(-1)!;
      if (m.startsWith("fail")) throw new ProviderError(name, "cannot connect");
      if (last.role === "user") {
        if (m.startsWith("slow")) await Bun.sleep(150);
        if (m === "touch") return { text: "", toolCalls: [{ id: "w", name: "Write", input: { file_path: "a.txt", content: "changed" } }] };
        if (m.includes("read")) return { text: "", toolCalls: [{ id: "r", name: "Read", input: { file_path: "a.txt" } }] };
      }
      const text = `${m} saw ${last.role === "tool" ? last.content.replace(/\s+/g, " ") : "the message"}`;
      request.onDelta?.(text);
      return { text, inputTokens: 1, outputTokens: 1 };
    },
  }));
  return { router, calls };
}
const review = (a: string, b: string, verdict = "read-v"): StackConfig => ({
  nodes: { a: { model: `mac/o/${a}` }, b: { model: `mac/o/${b}` }, v: { model: `mac/o/${verdict}`, role: "verdict", from: ["a", "b"] } },
});
const lastUser = (r: ChatRequest) => r.messages.findLast((m) => m.role === "user")!.content;

test("the shape: a verdict needs reviewers, they never write, and the verdict is the only answer", () => {
  expect(stackProblems("r", { nodes: { a: { model: "x/y" }, v: { model: "x/y", role: "verdict" } } })).toEqual(['stack "r": node "v": to give a verdict, it needs "from" (the nodes that review)']);
  const stack = review("a", "b");
  expect(stackProblems("r", stack)).toEqual([]);
  expect(stackOutputs(stack)).toEqual(["v"]);
  expect([...reviewers(stack)]).toEqual(["a", "b"]);
  stack.nodes.a!.tools = "write";
  expect(stackProblems("r", stack)[0]).toContain("a review changes nothing");
  // one that writes, and then the review of what it did, is fine; the reviewers are found through a grounding node
  const after: StackConfig = { nodes: { w: { model: "x/y", tools: "write" }, a: { model: "x/y", from: ["w"] }, g: { role: "ground", sources: ["d"], from: ["a"] }, v: { model: "x/y", role: "verdict", from: ["g"] } } };
  expect(stackProblems("r", after)).toEqual([]);
  expect([...reviewers(after)]).toEqual(["a"]);
});

test("a review: both read the same copy, the verdict waits for both and gets the two whole, and the copy goes away", async () => {
  const folder = project("same");
  // the person changes the file as soon as the first model starts: nobody in the review sees it
  const { router, calls } = fakes(() => writeFileSync(join(folder, "a.txt"), "changed meanwhile\n"));
  const t = trace();
  const runner = new StackRunner(router, t, "r", review("read-a", "slow-read"), { root: folder });
  const doing: string[] = [];
  const r = await runner.send("revise o que mudei", { onEvent: (e) => e.type === "doing" && doing.push(`${e.node}: ${e.what}`) });
  expect(r.outputs.map((o) => o.node)).toEqual(["v"]);
  for (const n of r.nodes) {
    expect(n.text).toContain("two");
    expect(n.text).not.toContain("meanwhile");
  }
  const roots = new Set(calls.map((c) => c.root));
  expect(roots.size).toBe(1);
  expect([...roots][0]).toContain(".copies/review-");
  expect(doing).toContain("a: copying the folder to review");
  const first = calls.find((c) => c.model === "read-v")!;
  const prompt = lastUser(first.request);
  expect(prompt).toContain('<review id="A">\nread-a saw');
  expect(prompt).toContain('<review id="B">\nslow-read saw');
  expect(first.at).toBeGreaterThan(calls.filter((c) => c.model === "slow-read").at(-1)!.at);
  // only the ones that review are told how
  expect(calls[0]!.request.messages[0]!.content).toContain("one of its reviewers");
  expect(first.request.messages[0]!.content).not.toContain("one of its reviewers");
  await runner.close();
  expect(copiesOf(t)).toEqual([]);
  expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("changed meanwhile\n");
});

test("a reviewer changes nothing: no tool writes in its copy, nor in the folder", async () => {
  const folder = project("still");
  const { router, calls } = fakes();
  const runner = new StackRunner(router, trace(), "r", review("touch", "read-b"), { root: folder });
  const r = await runner.send("revise @a.txt");
  expect(r.nodes.find((n) => n.node === "a")!.tools).toMatchObject([{ name: "Write", ok: false }]);
  expect(calls.find((c) => c.model === "read-v" && c.request.messages.at(-1)!.role === "tool")!.request.messages.at(-1)!.content).toContain("two");
  expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\ntwo\n");
  await runner.close();
});

test("a text in the message is reviewed with no copy; the conversation then goes on in a copy, and the next one sees the folder as it is then", async () => {
  const folder = project("pasted");
  const { router, calls } = fakes();
  const t = trace();
  const runner = new StackRunner(router, t, "r", review("read-a", "read-b"), { root: folder });
  await runner.send(`revise:\n${"linha\n".repeat(20)}`);
  expect(new Set(calls.map((c) => c.root))).toEqual(new Set([folder]));
  const before = calls.length;
  await runner.send("agora revise @a.txt");
  const copy = calls[before]!;
  expect(copy.root).toContain(".copies/review-");
  // the same conversation, told where it is now
  expect(copy.request.messages[0]!.content).toContain(`Working directory: ${copy.root}`);
  expect(copy.request.messages.filter((m) => m.role === "user")).toHaveLength(2);
  writeFileSync(join(folder, "a.txt"), "three\n");
  const again = await runner.send("e agora?");
  expect(again.outputs[0]!.text).toContain("three");
  await runner.close();
  expect(copiesOf(t)).toEqual([]);
});

test("a reviewer that fails: the verdict still comes, told that it has one view, and Kli says it too", async () => {
  const folder = project("one-view");
  const { router, calls } = fakes();
  const runner = new StackRunner(router, trace(), "r", review("read-a", "fail-b"), { root: folder });
  const r = await runner.send("revise o que mudei");
  expect(r.outputs[0]!.status).toBe("ok");
  expect(r.outputs[0]!.notice).toBe("1 of 2 reviews came (b did not)");
  expect(nodeLine(r.outputs[0]!, false)).toContain("1 of 2 reviews came (b did not)");
  expect(lastUser(calls.find((c) => c.model === "read-v")!.request)).toContain("Only 1 of the 2 reviews came whole");
  await runner.close();
  // none came: it reviews by itself, and says so
  const none = fakes();
  const alone = new StackRunner(none.router, trace(), "r", review("fail-a", "fail-b"), { root: folder });
  const s = await alone.send("revise o que mudei");
  expect(s.outputs[0]!.notice).toBe("0 of 2 reviews came (a, b did not)");
  expect(lastUser(none.calls.find((c) => c.model === "read-v")!.request)).toContain("No review came: review it yourself");
  await alone.close();
});

test("a folder that cannot be copied is reviewed in place, and the verdict's line says why", async () => {
  const folder = project("in-place");
  // the sessions folder inside the project: a copy would go inside what it copies
  const t = new Trace(join(folder, "sessions"), { user: "test", surface: "test" });
  const { router, calls } = fakes();
  const runner = new StackRunner(router, t, "r", review("read-a", "read-b"), { root: folder });
  const r = await runner.send("revise o que mudei");
  expect(r.outputs[0]!.notice).toContain("read the folder itself, not a copy: the copies would go inside the folder");
  expect(new Set(calls.map((c) => realpathSync(c.root!)))).toEqual(new Set([realpathSync(folder)]));
  await runner.close();
});

test("Esc in the middle of a review takes the copy away", async () => {
  const folder = project("stopped");
  const stop = new AbortController();
  const { router } = fakes((m) => m === "read-a" && stop.abort());
  const t = trace();
  const runner = new StackRunner(router, t, "r", review("read-a", "slow-read"), { root: folder });
  await expect(runner.send("revise o que mudei", { signal: stop.signal })).rejects.toThrow("interrupted");
  await runner.close();
  expect(copiesOf(t)).toEqual([]);
});

test("what the message names with @ must be there, before any model runs; a word with an @ is no file", async () => {
  const folder = project("named");
  const { router, calls } = fakes();
  const runner = new StackRunner(router, trace(), "r", review("read-a", "read-b"), { root: folder });
  await expect(runner.send("revise @src/nada.ts e @a.txt")).rejects.toThrow("there is nothing to review at @src/nada.ts: no such file or folder here");
  expect(calls).toHaveLength(0);
  const ws = new Workspace(folder);
  expect(missingMentions('veja @a.txt, @a.txt#L1-2, @ana, @types/node, @app.route e @docs:guia.md', ws)).toEqual([]);
  expect(missingMentions('veja @nada.md. e @"um arquivo.ts" e @pasta/', ws)).toEqual(["nada.md", "um arquivo.ts", "pasta/"]);
  // any other stack takes it as a word
  const plain = new StackRunner(router, trace(), "c", { nodes: { a: { model: "mac/o/x" } } }, { root: folder });
  expect(plain.reviewProblem("revise @src/nada.ts")).toBeUndefined();
  // named in a long message, the file is in the folder all the same: a copy
  const long = `revise @a.txt\n${"regra\n".repeat(20)}`;
  expect(carriesText(long)).toBe(true);
  await runner.send(long, { mentions: await readMentions(long, ws) });
  expect(calls[0]!.root).toContain(".copies/review-");
  await runner.close();
  await plain.close();
});

test("the verdict's prompt: with no tools it checks against the message, and it never rewrites", () => {
  const p = verdictPrompt("revise", [{ label: "A", text: "x", tools: ["Read(a.txt)"] }, { label: "B", text: "y" }], [], 0, false);
  expect(p).toContain("Check each finding against what the request brings");
  expect(p).toContain('<tools used="1">Read(a.txt)</tools>');
  expect(p).toContain("you do not write the corrected version");
  expect(p).not.toContain("reviews came whole");
});
