import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rescueLine, stackFailure } from "../src/cli/output.ts";
import { Core } from "../src/core/index.ts";
import { cascade, coverRunbookMessage, EXPLAIN_SYSTEM, explainFailure, explainMessages, fallbackOf, rescuers, type Failure } from "../src/core/fallback.ts";
import type { ChatRequest, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import type { StackResult } from "../src/core/stack-run.ts";
import { collectStats } from "../src/core/stats.ts";
import { readTrace, Trace } from "../src/core/trace.ts";
import { ProviderError, type Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-fallback-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const config = (fallback?: Config["fallback"]): Config => ({
  locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "main" } } } },
  model: "laptop/o/main",
  ...(fallback && { fallback }),
  sessions: { dir },
});

/** A router whose models answer with their name, and `down` fails before any text. */
function router(c: Config, calls: { model: string; request: ChatRequest }[] = []) {
  return new Router(c, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      calls.push({ model: cfg.model!, request });
      if (cfg.model === "down" || cfg.model === "main") throw new ProviderError(name, "cannot connect");
      request.onDelta?.(`${cfg.model} explains`);
      return { text: `${cfg.model} explains`, inputTokens: 5, outputTokens: 3 };
    },
  }));
}

const failure: Failure = { of: "model", where: "laptop/o/main", errors: ["laptop/o: cannot connect"], request: "olá, tudo bem?" };

test("the fallback as it acts: a list covers; an object covers unless its effort is false; none without models", () => {
  expect(fallbackOf({ fallback: ["a"] as never })).toEqual({ models: ["a"], covers: true });
  expect(fallbackOf({ fallback: { models: ["a", "b"] } })).toEqual({ models: ["a", "b"], covers: true });
  expect(fallbackOf({ fallback: { models: ["a"], effort: false } })).toEqual({ models: ["a"], covers: false });
  expect(fallbackOf({ fallback: { models: [] } })).toBeUndefined();
  expect(fallbackOf({})).toBeUndefined();
  // what a call tries after its own model: the fallback's, only when it covers
  expect(cascade({ fallback: { models: ["a"] } })).toEqual(["a"]);
  expect(cascade({ fallback: { models: ["a"], effort: false } })).toEqual([]);
  expect(rescuers({ models: ["a", "b"], covers: false }, "a")).toEqual(["b"]);
});

test("the explanation: the system line in English, the failure in tagged blocks, a long request cut in the middle", () => {
  const [system, user] = explainMessages({ ...failure, request: "x".repeat(40_000) });
  expect(system).toEqual({ role: "system", content: EXPLAIN_SYSTEM });
  expect(user!.content).toStartWith('<failure of="model">\nWhat failed: a model\'s answer to the person\'s request.\nWhere: laptop/o/main\nError: laptop/o: cannot connect\n</failure>\n<request>\n');
  expect(user!.content).toContain("[… 10000 characters cut …]");
  expect(user!.content.length).toBeLessThan(31_000);
  expect(coverRunbookMessage({ of: "runbook", where: "x.runbook, line 3", errors: ["boom"], context: "<runbook>…</runbook>" })).toContain("Where: x.runbook, line 3\nError: boom");
});

test("explainFailure asks the fallback's first model but the one that failed, streams, and tags the trace", async () => {
  const calls: { model: string; request: ChatRequest }[] = [];
  const c = config({ models: ["laptop/o/main", "laptop/o/down", "laptop/o/small"], effort: false });
  const trace = new Trace(dir, { user: "test", surface: "test" });
  trace.record({ type: "prompt", content: "olá, tudo bem?" });
  const streamed: string[] = [];
  const r = await explainFailure(router(c, calls), c, trace, failure, { failed: "laptop/o/main", onDelta: (t) => streamed.push(t) });
  // main failed (it is not asked), down fails too, small explains
  expect(calls.map((x) => x.model)).toEqual(["down", "small"]);
  expect(r).toMatchObject({ ref: "laptop/o/small", text: "small explains" });
  expect(streamed).toEqual(["small explains"]);
  expect(calls[0]!.request.tools).toBeUndefined();
  const events = readTrace(dir, trace.id);
  expect(events.find((e) => e.type === "rescue")).toMatchObject({ of: "model", mode: "explain", to: "laptop/o/down", where: "laptop/o/main", reason: "laptop/o: cannot connect", rescue: "explain" });
  expect(events.filter((e) => e.rescue).map((e) => e.type)).toEqual(["rescue", "request", "failure", "fallback", "request", "response"]);
  // the prompt failed: the explanation measures the model, and does not make it answered
  const stats = collectStats(dir, { sessions: [trace.id] });
  expect(stats).toMatchObject({ prompts: 1, outcomes: { answered: 0, failed: 1, interrupted: 0 }, fallbacks: 2 });
  expect(stats.providers.find((p) => p.model === "small")).toMatchObject({ answers: 1 });
});

test("no fallback, or only the model that failed: nothing explains", async () => {
  const trace = new Trace(dir, { user: "test", surface: "test" });
  expect(await explainFailure(router(config()), config(), trace, failure)).toBeUndefined();
  const only = config({ models: ["laptop/o/main"], effort: false });
  expect(await explainFailure(router(only), only, trace, failure, { failed: "laptop/o/main" })).toBeUndefined();
  expect(readTrace(dir, trace.id)).toEqual([]);
});

test("the Core: the fallback, its change saved in the file, the session that covers", async () => {
  const path = join(mkdtempSync(join(dir, "core-")), "config.json");
  await Bun.write(path, JSON.stringify(config()));
  const core = new Core(config(), path);
  expect(core.fallback).toBeUndefined();
  expect(core.setFallback({ models: ["laptop/o/small"] })).toEqual({ models: ["laptop/o/small"], covers: true });
  expect(JSON.parse(await Bun.file(path).text()).fallback).toEqual({ models: ["laptop/o/small"] });
  const trace = new Trace(dir, { user: "test", surface: "test" });
  const cover = core.coverSession(undefined, trace, { ...failure, of: "stack", where: "stack s" });
  expect(cover?.session.model).toBe("laptop/o/small");
  expect(cover?.rest).toEqual([]);
  expect(core.setFallback({ effort: false })).toEqual({ models: ["laptop/o/small"], covers: false });
  // one that explains does not cover
  expect(core.coverSession(undefined, trace, failure)).toBeUndefined();
  expect(core.setFallback({ models: [] })).toBeUndefined();
});

test("a stack with no answer, as the fallback reads it; and the line that says who takes it", () => {
  const r = {
    name: "review",
    nodes: [
      { node: "a", model: "laptop/o/a", status: "failed", error: "HTTP 404: model not found" },
      { node: "b", model: "laptop/o/b", answeredBy: "laptop/o/c", status: "ok" },
      { node: "judge", model: "laptop/o/j", status: "skipped", error: "0 of 1 inputs answered" },
    ],
    outputs: [],
  } as unknown as StackResult;
  expect(stackFailure(r, "revise o código")).toEqual({
    of: "stack",
    where: "stack review",
    errors: ["step a (laptop/o/a) failed: HTTP 404: model not found", "step judge (laptop/o/j) skipped: 0 of 1 inputs answered"],
    request: "revise o código",
  });
  expect(rescueLine("stack", "cover", "laptop/o/small", false)).toBe("↷ the fallback laptop/o/small answers alone: no answer came from the stack");
  expect(rescueLine("runbook", "cover", "x", false)).toBe("↷ the fallback x finishes the work, from where the runbook stopped");
  expect(rescueLine("model", "explain", "x", false)).toBe("↷ the fallback x explains what failed");
});
