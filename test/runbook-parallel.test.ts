import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dryRun, runbookLine } from "../src/cli/runbook-view.ts";
import type { ChatRequest, ChatResponse, Provider } from "../src/core/providers/provider.ts";
import { Router } from "../src/core/router.ts";
import { numbers } from "../src/core/runbook/chance.ts";
import { checkRunbook } from "../src/core/runbook/check.ts";
import { parseRunbook } from "../src/core/runbook/parser.ts";
import { readTape, type Tape } from "../src/core/runbook/replay.ts";
import { mainArguments, RunbookRunner, type RunbookEvent } from "../src/core/runbook/run.ts";
import { API_SLOTS, slotsOf, Slots } from "../src/core/slots.ts";
import { validateConfig } from "../src/core/config.ts";
import { Workspace } from "../src/core/tools.ts";
import { readTrace, Trace, type StoredEvent } from "../src/core/trace.ts";
import { ProviderError, type Config } from "../src/core/types.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-parallel-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Two servers on the laptop (one with 2 slots, one without the field), a CLI, and an API. */
const base: Config = {
  locations: {
    laptop: {
      type: "machine",
      providers: {
        two: { type: "server", port: 1, model: "a", slots: 2 },
        one: { type: "server", port: 2, model: "b" },
        cli: { type: "cli", command: "claude" },
      },
    },
    cloud: { type: "api", url: "http://127.0.0.1:9/v1", model: "c" },
  },
  model: "laptop/two/a",
};

/** A model's answer to a request, after a wait (ms): what makes the items end in another order than they started. */
type Answerer = (model: string, request: ChatRequest) => { text: string; ms?: number };

const check = (source: string) => {
  const router = new Router(base, (name, cfg): Provider => ({ name, model: cfg.model, chat: async () => ({ text: "" }) }));
  return checkRunbook(parseRunbook(source, "t.runbook"), (ref) => router.target(ref).ref);
};
const problems = (source: string) => check(source).errors.map((e) => e.message);

async function run(source: string, answer: Answerer, o: { replay?: Tape; sessions?: string; seed?: string; root?: string; args?: Record<string, string>; ask?: Workspace["ask"] } = {}) {
  const root = o.root ?? realpathSync(mkdtempSync(join(dir, "folder-")));
  const sessions = o.sessions ?? `${root}.sessions`;
  const config: Config = { ...base, sessions: { dir: sessions } };
  // how many requests each model has at once, and the most it had
  const now = new Map<string, number>();
  const most = new Map<string, number>();
  const router = new Router(config, (name, cfg): Provider => ({
    name,
    model: cfg.model,
    async chat(request) {
      const m = cfg.model!;
      now.set(m, (now.get(m) ?? 0) + 1);
      most.set(m, Math.max(most.get(m) ?? 0, now.get(m)!));
      try {
        const a = answer(m, request);
        // as a server's request does, the wait stops with the request's signal
        if (a.ms)
          await new Promise<void>((done, stop) => {
            const timer = setTimeout(done, a.ms);
            request.signal?.addEventListener("abort", () => (clearTimeout(timer), stop(request.signal!.reason)), { once: true });
          });
        if (a.text === "down") throw new ProviderError(name, "cannot connect");
        return { text: a.text, inputTokens: 10, outputTokens: 2 } as ChatResponse;
      } finally {
        now.set(m, now.get(m)! - 1);
      }
    },
  }));
  const checked = checkRunbook(parseRunbook(source, join(root, "t.runbook")), (ref) => router.target(ref).ref);
  if (checked.errors.length) throw checked.errors[0];
  const workspace = new Workspace(root);
  workspace.mode = "acceptEdits";
  workspace.alone = "no one is asked in this test";
  workspace.ask = o.ask;
  const trace = new Trace(sessions, { user: "test", surface: "run" }, true);
  const events: RunbookEvent[] = [];
  const runner = new RunbookRunner(checked, { router, trace, workspace, config, onEvent: (e) => events.push(e), ...(o.replay && { replay: o.replay }), ...(o.seed && { seed: o.seed }) });
  const r = await runner.run(mainArguments(checked.main!, o.args ?? {}), o.args ?? {});
  await workspace.close();
  return { r, events, most, root, sessions, trace: readTrace(sessions, trace.id) };
}

const of = <T extends StoredEvent["type"]>(trace: StoredEvent[], type: T) => trace.filter((e): e is Extract<StoredEvent, { type: T }> => e.type === type);
/** A number the question cites: <var name="n">3</var> → 3. */
const numberIn = (request: ChatRequest, name = "n") => Number(new RegExp(`<var name="${name}">(\\d+)</var>`).exec(String(request.messages.at(-1)!.content))?.[1] ?? NaN);

test("parallel foreach reads before a foreach, the text comes back whole, and parallel elsewhere says where it goes", () => {
  const source = 'text main() {\n    parallel foreach (int n in [1, 2]) print("$n");\n    return "";\n}';
  const p = parseRunbook(source);
  expect(p.tokens.map((t) => t.text).join("")).toBe(source);
  const loop = (p.functions[0]!.body as { body: { kind: string; parallel?: boolean }[] }).body[0]!;
  expect(loop).toMatchObject({ kind: "foreach", parallel: true });
  expect(() => parseRunbook('text main() { parallel while (true) print("x"); return ""; }')).toThrow("parallel goes before a foreach");
  expect(() => parseRunbook("parallel foreach (x in [1]) {}")).toThrow("parallel foreach goes inside a function");
});

test("in a parallel foreach a variable from outside only takes what adds to it, is not read inside, and break, return, superpose and env's root, mode and seed are refused", () => {
  const ok = `list<bool> certos = []; text saida = ""; int n = 0;
text main() {
    parallel foreach (int x in [1, 2, 3]) {
        text own = "item $x";
        own += "!";
        certos += [?("$x é par?")];
        saida += own;
        n++;
        env.model = "laptop/one/b";
        switch (?("Qual? $x")) { case "a": break; case "b": continue; }
    }
    return saida;
}`;
  expect(problems(ok)).toEqual([]);
  const wrapped = (body: string, before = "") => `${before}text main() {\n    int total = 0;\n    parallel foreach (int x in [1, 2]) {\n        ${body}\n    }\n    return "";\n}`;
  expect(problems(wrapped("total = x;"))).toEqual([expect.stringContaining("total is from outside the parallel foreach at L3, whose items run at the same time: which item's value would stay? Each one may add to it (total += …, total++)")]);
  expect(problems(wrapped("total += x; if (total > 2) print(\"x\");"))).toEqual(["each item of the parallel foreach at L3 adds to total, and the items run at the same time: total is whole only after the loop, so read it there"]);
  expect(problems(wrapped("break;"))).toEqual(["the items of the parallel foreach at L3 run at the same time, with no order to break out of: continue ends this item"]);
  expect(problems(wrapped('return "x";'))[0]).toContain("return inside the parallel foreach at L3");
  expect(problems(wrapped('env.mode = "plan";'))).toEqual(["each item of the parallel foreach at L3 runs with the run's folder, permission and seed: env.mode goes before the loop"]);
  expect(problems(wrapped('superpose (?("Qual?")) { case "a": print("a"); case "b": print("b"); } collapse ?("Qual?");'))[0]).toContain("a superpose inside the parallel foreach at L3");
  expect(problems(wrapped("(a, b) = ?(\"Quais?\");", "bool a; bool b;\n").replace("int total = 0;", ""))[0]).toContain("a is from outside the parallel foreach");
  // a function an item calls: it changes none of the runbook's variables, nor env's root, mode and seed
  expect(problems(wrapped("conta();", 'int vistos = 0;\nvoid conta() { vistos++; }\n'))).toEqual(["conta() changes vistos (L2), a variable of the whole runbook, and the parallel foreach at L5 runs its items at the same time"]);
  expect(problems(wrapped("conta();", "void conta() { int vistos = 0; vistos++; }\n"))).toEqual([]);
  // --dry says it
  const dry = dryRun(check(ok), "t.runbook", { model: "laptop/two/a", decide: "laptop/two/a" }, false);
  expect(dry).toContain("per x, in parallel");
});

test("the items run at the same time, as many as the slots of the server they ask: 2 where the config says so, 1 without it, and 4 on an API", async () => {
  const source = (model: string) => `list<bool> r = [];
text main() {
    model m = "${model}";
    parallel foreach (int n in [1, 2, 3, 4, 5, 6, 7, 8]) r += [?m("O número $n é par?")];
    return join(r, ",");
}`;
  const even: Answerer = (_, q) => ({ text: numberIn(q) % 2 ? "no" : "yes", ms: 30 });
  const two = await run(source("laptop/two/a"), even);
  expect(two.r).toMatchObject({ ok: true, value: "false,true,false,true,false,true,false,true" });
  expect(two.most.get("a")).toBe(2);
  const one = await run(source("laptop/one/b"), even);
  expect(one.most.get("b")).toBe(1);
  const api = await run(source("cloud/c"), even);
  expect(api.most.get("c")).toBe(API_SLOTS);
  expect(slotsOf(base, "laptop/cli")).toEqual({ server: "laptop/cli", slots: 1 });
  expect(slotsOf(base, "stack:x")).toBeUndefined();
  // the screen and the trace: which item a line is of, and the loop's start and end
  const lines = two.events.map((e) => runbookLine(e, false)).filter(Boolean) as string[];
  expect(lines[0]).toBe("  L4 parallel foreach n · 8 items");
  // the loop's start already counts its items running, and each item that ends one less
  const loop = two.events.filter((e) => e.type === "parallel").map((e) => e.type === "parallel" && [e.phase, e.done, e.running]);
  expect(loop[0]).toEqual(["start", 0, 8]);
  expect(loop.at(-2)).toEqual(["item", 8, 0]);
  expect(lines.some((l) => /^ {2}L4 \[\d\/8\] \?\("O número \$n é par\?"\) → (yes|no)/.test(l))).toBe(true);
  expect(lines.at(-1)).toMatch(/^ {2}L4 parallel foreach n → 8 items · at most 2 requests at once · \d+\.\ds$/);
  // a tool of an item says which, since the items' tools come mixed
  expect(runbookLine({ type: "tool", line: 5, label: "Write(owl.txt)", ok: true, summary: "Wrote 1 line to owl.txt", inTask: true, inItem: [2, 3] }, false)).toBe("    ● [2/3] Write(owl.txt) ⎿ Wrote 1 line to owl.txt");
  expect(of(two.trace, "decide").map((e) => e.item).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((j) => `@t:4:5:1:${j}`).sort());
  expect(of(two.trace, "parallel")).toEqual([expect.objectContaining({ name: "n", items: 8, most: 2, line: 4 })]);
});

test("what the items add to a variable from outside comes in the list's order, whichever ended first: as a foreach would leave it", async () => {
  const source = `text main() {
    list<int> pares = [];
    text saida = "";
    int n = 0;
    num soma = 0;
    parallel foreach (int x in [1, 2, 3, 4, 5, 6]) {
        if (?("O número $x é par?")) {
            pares += [x];
            n++;
        }
        saida += "$x;";
        soma += x / 2;
    }
    return "$pares | $saida | $n | $soma";
}`;
  // the first items take the longest: they end last
  const late: Answerer = (_, q) => ({ text: numberIn(q, "x") % 2 ? "no" : "yes", ms: 70 - 10 * numberIn(q, "x") });
  const r = await run(source, late);
  expect(r.r).toMatchObject({ ok: true, value: "2, 4, 6 | 1;2;3;4;5;6; | 3 | 10.5" });
  // the items did end in another order
  const ended = of(r.trace, "decide").map((e) => Number(e.item!.split(":").at(-1)));
  expect(ended).not.toEqual([1, 2, 3, 4, 5, 6]);
});

test("each item draws as it would alone: the draw's place gets the item's, and the same seed draws the same whatever the order they end in", async () => {
  const source = `list<num> r = [];
text main() {
    parallel foreach (int n in [1, 2, 3]) {
        bool par = ?("O número $n é par?");
        r += [random()];
    }
    return join(r, ",");
}`;
  const seed = "7".repeat(64);
  const fast = await run(source, () => ({ text: "yes" }), { seed });
  const slowFirst = await run(source, (_, q) => ({ text: "yes", ms: 40 - 10 * numberIn(q) }), { seed });
  expect(slowFirst.r.value).toBe(fast.r.value);
  // the contract: draw:<runbook>:<line>:<column>@<runbook>:<loop's line>:<loop's column>:<k>:<j>:<k in the item>
  const expected = [1, 2, 3].map((j) => numbers(seed, `draw:t:5:15@t:3:5:1:${j}:1`)()).join(",");
  expect(fast.r.value).toBe(expected);
});

test("an item that fails stops the others, and the loop stops at its line with its error", async () => {
  const source = `list<bool> r = [];
text main() {
    parallel foreach (int n in [1, 2, 3, 4]) r += [?("O número $n é par?")];
    return "ok";
}`;
  const asked: number[] = [];
  const r = await run(source, (_, q) => {
    asked.push(numberIn(q));
    return numberIn(q) === 1 ? { text: "down", ms: 5 } : { text: "yes", ms: 200 };
  });
  expect(r.r.ok).toBe(false);
  expect(r.r.error?.message).toContain("cannot connect");
  expect(r.r.error?.at?.line).toBe(3);
  const end = r.events.find((e) => e.type === "parallel" && e.phase === "end");
  expect(end).toMatchObject({ error: expect.stringContaining("cannot connect") });
  expect(r.r.ms).toBeLessThan(200);
});

test("an item that fails takes the question of another off the screen, and what it asked does not run", async () => {
  const source = `text main() {
    parallel foreach (int n in [1, 2, 3]) {
        if (n == 1) bool b = ?("O número $n é par?");
        else x = bash("touch feito$n");
    }
    return "ok";
}`;
  const asked: string[] = [];
  let left = 0;
  const r = await run(source, () => ({ text: "down", ms: 30 }), {
    ask: (request, signal) =>
      new Promise((answer) => {
        asked.push(request.command!);
        // as the screen does: the question goes with the stop
        signal?.addEventListener("abort", () => (left++, answer("yes")), { once: true });
      }),
  });
  expect(r.r.error?.message).toContain("cannot connect");
  // the one still waiting for its turn is never asked
  expect({ asked, left, files: readdirSync(r.root) }).toEqual({ asked: ["touch feito2"], left: 1, files: [] });
});

test("a replay follows each item's steps: what the items did comes back, and an item that differs runs from there while the others are given back", async () => {
  const source = `list<bool> r = [];
text main(list nums) {
    parallel foreach (n in nums) r += [?("O número $n é par?")];
    return join(r, ",");
}`;
  const answer: Answerer = (_, q) => ({ text: numberIn(q) % 2 ? "no" : "yes", ms: 10 });
  const args = { nums: "1,2,3,4" };
  const first = await run(source, answer, { args });
  expect(first.r.value).toBe("false,true,false,true");
  const tape = readTape(first.sessions, { file: "t.runbook" }) as Tape;
  expect(tape.steps.map((s) => s.item).sort()).toEqual([1, 2, 3, 4].map((j) => `@t:3:5:1:${j}`));
  const again = await run(source, answer, { replay: tape, sessions: first.sessions, args });
  expect(again.r).toMatchObject({ ok: true, value: "false,true,false,true", inferences: 0, replayed: { steps: 4 } });
  // the third item is another number: it runs, the others come back
  const other = await run(source, answer, { replay: tape, sessions: first.sessions, args: { nums: "1,2,6,4" } });
  expect(other.r).toMatchObject({ ok: true, value: "false,true,true,true", inferences: 1, replayed: { steps: 3, ended: { line: 3 } } });
  const ended = other.events.find((e) => e.type === "replay")!;
  expect(ended.inItem).toEqual([3, 4]);
});

test("an included runbook that items call at once runs its globals once, and each call keeps its own env", async () => {
  const root = realpathSync(mkdtempSync(join(dir, "folder-")));
  writeFileSync(join(root, "pergunta.runbook"), `text prefixo = "n";\nbool main(int n) {\n    env.decide = "laptop/one/b";\n    return ?("O número $prefixo $n é par?");\n}\n`);
  const source = `#include "pergunta.runbook"
list<bool> r = [];
text main() {
    parallel foreach (int n in [1, 2, 3]) r += [pergunta(n)];
    return join(r, ",");
}`;
  const r = await run(source, (_, q) => ({ text: numberIn(q) % 2 ? "no" : "yes", ms: 10 }), { root });
  expect(r.r).toMatchObject({ ok: true, value: "false,true,false" });
  expect(of(r.trace, "decide").map((e) => e.model)).toEqual(["laptop/one/b", "laptop/one/b", "laptop/one/b"]);
});

test("slots: a whole number from 1 in a server, and a request waits for one in the order it came", async () => {
  expect(() => validateConfig({ locations: { l: { type: "machine", providers: { s: { type: "server", port: 1, slots: 0 } } } } })).toThrow('"slots" is how many requests it answers at once');
  const slots = new Slots();
  const order: string[] = [];
  const work = (name: string, ms: number) => slots.in("s", 1, async () => {
    order.push(`${name} in`);
    await Bun.sleep(ms);
    order.push(`${name} out`);
  });
  await Promise.all([work("a", 20), work("b", 1), work("c", 1)]);
  expect(order).toEqual(["a in", "a out", "b in", "b out", "c in", "c out"]);
  // the Esc stops one that waits
  const stop = new AbortController();
  const busy = slots.in("s", 1, () => Bun.sleep(30));
  const waiting = slots.in("s", 1, async () => "ran", stop.signal);
  stop.abort(new Error("stopped"));
  await expect(waiting).rejects.toThrow("stopped");
  await busy;
  expect(await slots.in("s", 1, async () => "free")).toBe("free");
});
