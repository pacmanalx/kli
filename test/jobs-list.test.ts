import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobsList, PAGE_OUTPUT, type BackgroundRunbook } from "../src/cli/jobs-list.ts";
import { runbookView } from "../src/cli/runbook-view.ts";
import { Job, type RunbookResult } from "../src/core/index.ts";
import type { CliJobLike } from "../src/core/providers/provider.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-jobs-list-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function command(text: string, id: string): Job {
  const job = new Job(text, dir);
  job.id = id;
  return job;
}

/** A CLI agent whose end the test decides. */
function agent(id: string, started: number, said: string): CliJobLike {
  const job: CliJobLike & { ended?: number; code?: number | null } = {
    id, provider: "mac/claude", command: "claude", asked: "review the docs", started,
    get running(): boolean {
      return job.ended === undefined;
    },
    output: () => said,
    status: () => (job.ended === undefined ? "running for 1s" : "stopped after 1s"),
    stop: async () => {
      job.ended = Date.now();
      job.code = null;
    },
  };
  return job;
}

const result = (more: Partial<RunbookResult>) => ({ ok: true, ms: 2000, inferences: 3, lines: [], ...more }) as unknown as RunbookResult;
function runbook(started: number): BackgroundRunbook {
  const view = runbookView("docs", "topic=x", started);
  view.background = "r1";
  return { view, stop: new AbortController() };
}

test("the three kinds are one list: what runs first, in the order it started, then what ended, and it stays", async () => {
  const quick = command("echo one; echo; echo two; echo three; echo four", "b1");
  await quick.done;
  const long = command("echo up; sleep 30", "b2");
  const cli = agent("a1", long.started + 1, "It is **done**");
  const rb = runbook(long.started + 2);
  const list = new JobsList({ jobs: new Map([["b1", quick], ["b2", long]]), agents: new Map([["a1", cli]]) }, new Map([["r1", rb]]));
  await Bun.sleep(150);
  expect(list.live()).toEqual([
    { id: "b2", kind: "command", what: "echo up; sleep 30", started: long.started, state: "running", tail: ["up"] },
    { id: "a1", kind: "agent", what: "mac/claude (CLI agent)", asked: "review the docs", started: cli.started, state: "running", tail: ["It is done"] },
    { id: "r1", kind: "runbook", what: "runbook docs (topic=x)", started: rb.view.started, state: "running", tail: [] },
    { id: "b1", kind: "command", what: quick.command, started: quick.started, state: "ok", status: expect.stringMatching(/^exited with code 0 after/), tail: ["two", "three", "four"] },
  ]);

  expect(list.stop("b1")).toEqual([]); // it ended already
  expect(list.stop("b9")).toEqual([]);
  expect(list.stop("all")).toEqual(["b2", "a1", "r1"]);
  expect(rb.stop.signal.aborted).toBe(true);
  await long.done;
  rb.result = result({ ok: false, interrupted: true });
  expect(Object.fromEntries(list.live().map((j) => [j.id, j.state]))).toEqual({ b1: "ok", b2: "stopped", a1: "stopped", r1: "stopped" });
  expect(list.stop("all")).toEqual([]);
});

test("a command told to stop was stopped, whatever code it leaves with, and one that fails failed", async () => {
  const polite = command("trap 'exit 0' TERM; while true; do sleep 0.05; done", "b1");
  const bad = command("exit 3", "b2");
  await bad.done;
  await Bun.sleep(150);
  await polite.stop();
  const list = new JobsList({ jobs: new Map([["b1", polite], ["b2", bad]]), agents: new Map() }, new Map());
  expect(list.live().map((j) => [j.id, j.state])).toEqual([["b1", "stopped"], ["b2", "failed"]]);
});

test("a runbook that ended says what it returned, or the line that stopped it", () => {
  const rb = runbook(Date.now());
  const list = new JobsList({ jobs: new Map(), agents: new Map() }, new Map([["r1", rb]]));
  const going = list.get("r1")!.page();
  expect(going.text).toBeUndefined();
  rb.result = result({ value: "42" });
  const ended = list.get("r1")!;
  expect(ended.page()).toMatchObject({ text: "42" });
  expect(ended.page().version).not.toBe(going.version);
  expect(ended.status(0)).toBe("ended after 2.0s · 3 inferences");
  rb.result = result({ ok: false, error: { message: "no answer", at: { line: 7 } } as RunbookResult["error"] });
  expect(list.get("r1")).toMatchObject({ running: false, code: 1 });
  expect(list.get("r1")!.page().text).toBe("line 7: no answer");
});

test("the page gets the end of a long output, from the start of a line, and is told the start is missing", async () => {
  const job = command("seq 1 60000", "b1");
  await job.done;
  const page = new JobsList({ jobs: new Map([["b1", job]]), agents: new Map() }, new Map()).get("b1")!.page();
  expect(page.cut).toBe(true);
  expect(page.text!.length).toBeLessThanOrEqual(PAGE_OUTPUT);
  expect(page.text!.split("\n")[0]).toMatch(/^\d{5}$/);
  expect(page.text).toEndWith("59999\n60000\n");
  expect(job.end(1_000_000)).toEqual({ text: job.output(), cut: false });
});
