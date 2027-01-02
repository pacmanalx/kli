import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pastEntries, timeMachineOverlay, when } from "../src/cli/timemachine.ts";
import { Router } from "../src/core/router.ts";
import { mergedPast, mergeOf, pastOf, sessionSummaries, type SessionSummary } from "../src/core/resume.ts";
import { Session } from "../src/core/session.ts";
import { readTrace, Trace, type EventTags, type TraceEvent } from "../src/core/trace.ts";
import { TurnLog } from "../src/core/turns.ts";
import type { Message } from "../src/core/types.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "kli-timemachine-")));
const config = { locations: { laptop: { type: "machine" as const, providers: { ollama: { type: "server" as const, port: 11434 } } } }, model: "laptop/ollama/qwen3" };
const before = process.env.KLI_CONFIG;
writeFileSync(join(base, "config.json"), JSON.stringify(config));
process.env.KLI_CONFIG = join(base, "config.json");
for (const d of ["site", "api"]) mkdirSync(join(base, d));
afterAll(() => {
  if (before === undefined) delete process.env.KLI_CONFIG;
  else process.env.KLI_CONFIG = before;
  rmSync(base, { recursive: true, force: true });
});

let n = 0;
const folder = () => join(base, `sessions-${++n}`);
/** A session's trace with these events (with their tags). */
function write(dir: string, id: string, events: (TraceEvent & EventTags)[], root: string | undefined = join(base, "site"), content = true): void {
  const t = new Trace(dir, { user: "ana", surface: "tui", ...(root && { root }) }, content, id);
  for (const e of events) t.record(e);
}
const asked = (content: string): TraceEvent => ({ type: "prompt", content });
const request: TraceEvent = { type: "request", provider: "laptop/ollama", model: "qwen3", messages: 2 };
const said = (content: string): TraceEvent => ({ type: "response", provider: "laptop/ollama", model: "qwen3", ms: 10, inputTokens: 7, outputTokens: 3, content });
const turn = (q: string, a: string) => [asked(q), request, said(a)];
const past = (dir: string, id: string) => pastOf(readTrace(dir, id));

test("the list has the sessions with a conversation, the last used first, with every prompt", async () => {
  const dir = folder();
  write(dir, "20270101-100000-aaaa", [...turn("first", "one"), ...turn("second", "two")]);
  await Bun.sleep(5);
  write(dir, "20270101-090000-bbbb", turn("older id, used later", "ok"), join(base, "api"));
  write(dir, "20270101-110000-cccc", [{ type: "runbook", name: "x", phase: "start" }]); // a run alone
  write(dir, "20270101-120000-dddd", [{ ...asked("a node's"), stack: "s", node: "a" }]);
  const list = sessionSummaries(dir);
  expect(list.map((s) => s.id)).toEqual(["20270101-090000-bbbb", "20270101-100000-aaaa"]);
  expect(list[1]).toMatchObject({ root: join(base, "site"), prompts: ["first", "second"], turns: 2, model: "laptop/ollama/qwen3" });
  expect(sessionSummaries(join(base, "none"))).toEqual([]);
});

test("the conversation comes back with the tools, their input and output", () => {
  const dir = folder();
  write(dir, "s", [
    asked("what is in a.txt?"),
    request,
    said("Let me look."),
    { type: "tool", name: "Read", detail: "Read(a.txt)", ok: true, ms: 1, summary: "1 line", content: '{"file_path":"a.txt"}', output: "hello" },
    { type: "tool", name: "Glob", detail: "Glob(*)", ok: true, ms: 1, summary: "2 files", content: '{"pattern":"*"}' },
    request,
    said("It says hello."),
  ]);
  const p = past(dir, "s");
  expect(p.messages).toEqual([
    { role: "user", content: "what is in a.txt?" },
    { role: "assistant", content: "Let me look.", toolCalls: [{ id: "past_1", name: "Read", input: { file_path: "a.txt" } }, { id: "past_2", name: "Glob", input: { pattern: "*" } }] },
    { role: "tool", content: "hello", toolCallId: "past_1", toolName: "Read" },
    { role: "tool", content: "(what it gave back was not kept: 2 files)", toolCallId: "past_2", toolName: "Glob" },
    { role: "assistant", content: "It says hello." },
  ]);
  expect(p.tokens).toBe(20);
  expect(p.exchanges).toEqual([{ prompt: "what is in a.txt?", answer: "It says hello.", who: "laptop/ollama/qwen3" }]);
});

test("a prompt with no answer stays out of the conversation, as in the session; one the fallback answered is in", () => {
  const dir = folder();
  const failure: TraceEvent = { type: "failure", provider: "laptop/ollama", model: "qwen3", ms: 1, error: "down", afterText: false };
  write(dir, "s", [
    asked("stopped"), request, { type: "interrupted", provider: "laptop/ollama", model: "qwen3", ms: 1, afterText: false },
    asked("failed"), request, failure,
    asked("covered"), request, failure, { type: "fallback", from: "a", to: "b", reason: "down" }, request, said("by the other"),
    asked("explained"), request, failure, { type: "rescue", of: "model", mode: "explain", to: "b", where: "a", reason: "down" }, { ...request, rescue: "explain" }, { ...said("the server is down"), rescue: "explain" },
    asked("the kli died here"), request,
  ]);
  const p = past(dir, "s");
  expect(p.messages.map((m) => m.content)).toEqual(["covered", "by the other"]);
  expect(p.turns.map((t) => t.status)).not.toContain("running");
});

test("what happened between the prompts goes with the next one, or waits for it", () => {
  const dir = folder();
  write(dir, "s", [
    ...turn("one", "1"),
    { type: "shell", command: "git push", code: 1, ms: 5, content: "rejected" },
    { type: "prompt", content: "read @a.txt", mentions: [{ what: "@a.txt", ok: true, summary: "3 lines" }] }, request, said("2"),
    { type: "tool", name: "Bash", detail: "Bash(sleep 9)", ok: true, ms: 0, summary: "", agent: true },
    { type: "later", provider: "laptop/claude", content: "it ended" },
  ]);
  const p = past(dir, "s");
  expect(p.messages[2]!.content).toMatch(/^<note from="kli">\nThe person ran this command[\s\S]*rejected[\s\S]*@a\.txt[\s\S]*<\/note>\n\nread @a\.txt$/);
  expect(p.messages).toHaveLength(4);
  expect(p.notes).toHaveLength(1);
  expect(p.notes[0]).toContain("laptop/claude went on");
  expect(p.notes[0]).toContain("Bash(sleep 9)");
  expect(p.notes[0]).toContain("it ended");
});

test("a stack's turn is its answers, and not what each node did", () => {
  const dir = folder();
  const node = (id: string, content: string) => ({ type: "node", model: "m", status: "ok", ms: 1, steps: 1, tools: 0, toolFailures: 0, content, stack: "duo", node: id }) as TraceEvent & EventTags;
  const tag = { stack: "duo", node: "a" };
  write(dir, "s", [
    { ...asked("compare"), stack: "duo" },
    { type: "stack", name: "duo", phase: "start", graph: [{ id: "a", model: "m", output: true }, { id: "b", model: "m", output: true }] },
    { ...asked("compare"), ...tag }, { ...request, ...tag }, { ...said("A"), ...tag },
    // b ended first: the answers still come in the order the screen had them
    node("b", "B"), node("a", "A"),
    { type: "stack", name: "duo", phase: "end", ok: true, ms: 3 },
    ...turn("which is better?", "b"),
  ]);
  const p = past(dir, "s");
  expect(p.messages.slice(0, 2)).toEqual([{ role: "user", content: "compare" }, { role: "assistant", content: "[a]\nA\n\n[b]\nB" }]);
  // the model's answer about them: they are still in reach of the triage
  expect(p.exchanges[1]!.since?.answers).toHaveLength(2);
  expect(p.exchanges[0]!.who).toBe("the stack duo");
  expect(p.exchanges[0]!.answers).toEqual([{ from: "a", text: "A" }, { from: "b", text: "B" }]);
});

test("the session goes on: the model gets what was said, and the same trace grows", async () => {
  const dir = folder();
  write(dir, "s", turn("my name is Ana", "hi Ana"));
  const got: Message[][] = [];
  const router = new Router(config, (label) => ({
    name: label,
    chat: async ({ messages }: { messages: Message[] }) => (got.push(structuredClone(messages)), { text: "Ana", ms: 1 }),
  }) as never);
  const trace = new Trace(dir, { user: "ana", surface: "tui", root: join(base, "site") }, true, "s", true);
  expect(trace.untouched).toBe(true);
  const session = new Session(router, trace, "Be brief.");
  session.restore(past(dir, "s"));
  expect(readTrace(dir, "s")).toHaveLength(4); // opening it writes nothing
  await session.send("what is my name?");
  expect(got[0]!.map((m) => [m.role, m.content])).toEqual([["system", "Be brief."], ["user", "my name is Ana"], ["assistant", "hi Ana"], ["user", "what is my name?"]]);
  expect(readTrace(dir, "s").map((e) => e.type)).toEqual(["start", "prompt", "request", "response", "resume", "prompt", "request", "response"]);
  // and again, from the whole of it
  expect(past(dir, "s").messages.map((m) => m.content)).toEqual(["my name is Ana", "hi Ana", "what is my name?", "Ana"]);
});

test("a trace cut in the middle of a line is read, and what comes next starts on its own line", () => {
  const dir = folder();
  write(dir, "s", turn("one", "1"));
  appendFileSync(join(dir, "s.jsonl"), '{"ts":"2027-01-01T10:00:00.000Z","session":"s","type":"prom');
  expect(readTrace(dir, "s")).toHaveLength(4);
  expect(sessionSummaries(dir)).toHaveLength(1);
  new Trace(dir, { user: "ana", surface: "tui" }, true, "s", true).record(asked("two"));
  expect(readTrace(dir, "s").map((e) => e.type)).toEqual(["start", "prompt", "request", "response", "resume", "prompt"]);
  expect(readFileSync(join(dir, "s.jsonl"), "utf8").endsWith("\n")).toBe(true);
});

test("a runbook that the kli before left running ends when the session goes on", () => {
  const log = new TurnLog();
  const at = { ts: "2027-01-01T10:00:00.000Z", session: "s" };
  log.add({ ...at, type: "runbook", name: "x", phase: "start", runbook: "x" });
  log.add({ ...at, type: "resume", user: "ana", surface: "tui", root: "/b" });
  expect(log.turns[0]!.status).toBe("interrupted");
  expect(log.root).toBe("/b");
});

const DOWN = "\x1b[B";
const now = new Date(2027, 0, 1, 15, 0);
const one = (id: string, more: Partial<SessionSummary> = {}): SessionSummary => ({ id, root: join(base, "site"), prompts: [`about ${id}`], turns: 1, model: "laptop/ollama/qwen3", at: now.getTime(), ...more });
function open(sessions: SessionSummary[], warning?: string) {
  const went: [string, string][] = [];
  const read: string[] = [];
  const merged: string[] = [];
  let closed = 0;
  const overlay = timeMachineOverlay({ sessions, current: "now", here: join(base, "api"), ...(warning && { warning }), go: (s, f) => went.push([s.id, f]), merge: (s) => (s.id === "bad" ? "no way" : void merged.push(s.id)), read: (s) => read.push(s.id), close: () => closed++ });
  return { went, read, merged, closed: () => closed, press: (...keys: string[]) => keys.forEach((k) => overlay.key(k)), rows: (cols = 120) => overlay.rows(cols, 30).rows, text: () => Bun.stripANSI(overlay.rows(140, 30).rows.join("\n")) };
}

test("Enter goes on in the session's own folder, → reads it, Esc leaves", () => {
  const list = open([one("now"), one("x"), one("y")]);
  list.press("\x1b[C", "\r", DOWN, "\r", "\x1b");
  expect(list.read).toEqual(["x"]); // the one on screen is not where it starts
  expect(list.went).toEqual([["x", join(base, "site")], ["y", join(base, "site")]]);
  expect(list.closed()).toBe(1);
  const here = open([one("now")]);
  here.press("\r");
  expect(here.went).toEqual([]);
  expect(here.text()).toContain("this is the session on screen");
});

test("typing finds a session by anything written in it, by its folder or by its id", () => {
  const list = open([one("x", { prompts: ["hello", "fix the login page"] }), one("y", { root: join(base, "api") })]);
  list.press("text:LOGIN");
  expect(list.text()).toContain("hello");
  expect(list.text()).not.toContain("about y");
  list.press("\x15", "text:/api", "\r");
  expect(list.went).toEqual([["y", join(base, "api")]]);
});

test("a session with no folder goes on here; one whose folder is gone asks first; one with no texts cannot", () => {
  const list = open([one("old", { root: undefined }), one("gone", { root: join(base, "nowhere") }), one("bare", { prompts: [] })], "1 job in the background (/jobs) will stop");
  expect(list.text()).toContain("will stop");
  list.press("\r");
  expect(list.went).toEqual([["old", join(base, "api")]]);
  list.press(DOWN, "\r");
  expect(list.went).toHaveLength(1);
  expect(list.text()).toContain("is gone · Enter again");
  list.press("\r");
  expect(list.went[1]).toEqual(["gone", join(base, "api")]);
  list.press(DOWN, "\r");
  expect(list.went).toHaveLength(2);
  expect(list.text()).toContain("has no texts");
});

test("sessions that begin with the same words are told apart by the next ones", () => {
  const list = open([one("x", { prompts: ["where were we?", "fix the login"] }), one("y", { prompts: ["where were we?", "write the docs"] })]);
  expect(list.text()).toContain("where were we? › fix the login");
  expect(list.text()).toContain("where were we? › write the docs");
});

test("the rows fit the width, with long prompts and wide letters", () => {
  const list = open([one("x", { prompts: ["日本語の長い文".repeat(20) + "\nsecond line"], root: join(base, "site") }), one("y")]);
  for (const cols of [60, 80, 120, 200]) for (const row of list.rows(cols)) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(cols);
});

test("drawn for a narrower page, the one marked says it all, and what the filter finds stays the same", () => {
  const sessions = [one("x", { prompts: ["fix the login page\nand the logout one, with its tests and the docs"], turns: 12, at: Date.now() }), one("y", { at: Date.now() })];
  const overlay = timeMachineOverlay({ sessions, current: "now", here: base, go() {}, merge: () => undefined, read() {}, close() {} });
  const plain = (cols: number, page?: boolean) => overlay.rows(cols, 30, page).rows.map((r) => Bun.stripANSI(r));
  const before = plain(160);
  for (const cols of [160, 76, 44]) {
    const rows = plain(cols, true);
    for (const r of rows) expect(Bun.stringWidth(r)).toBeLessThanOrEqual(cols);
    const text = rows.join(" ").replace(/\s+/g, " ");
    for (const part of [when(Date.now()), "site", "12 turns", "qwen3"]) expect(text).toContain(part);
  }
  // at a phone's width, when each one was used still shows
  expect(plain(44, true).find((r) => r.includes("about y"))).toContain("today");
  expect(plain(160)).toEqual(before);
  // what was typed is found whatever the width cuts
  overlay.key("text:page and the logout one, with its tests and the docs");
  for (const rows of [plain(44, true), plain(160)]) expect(rows.join("\n")).toContain("1. fix the login");
});

test("when it was last used, short", () => {
  expect(when(new Date(2027, 0, 1, 9, 5).getTime(), now)).toBe("today 09:05");
  expect(when(new Date(2026, 11, 31, 23, 59).getTime(), now)).toBe("yesterday 23:59");
  expect(when(new Date(2026, 11, 21, 21, 0).getTime(), now)).toBe("Dec 21 21:00");
  expect(when(new Date(2026, 1, 3, 8, 0).getTime(), now)).toBe("Feb 3 2026");
});

test("the screen prints the last turns again, with the tools of each in one line", () => {
  const dir = folder();
  const tool = (name: string): TraceEvent => ({ type: "tool", name, detail: `${name}(x)`, ok: true, ms: 1, summary: "", content: "{}" });
  write(dir, "s", [...Array.from({ length: 11 }, (_, i) => turn(`q${i}`, `a${i}`)).flat(), asked("last"), request, said(""), tool("Bash"), tool("Read"), tool("Bash"), request, said("done")]);
  const shown = pastEntries(past(dir, "s").turns, "s");
  expect(shown[0]!.text).toContain("2 earlier turns");
  expect(shown.filter((e) => e.kind === "user").map((e) => e.text)).toEqual(["q2", "q3", "q4", "q5", "q6", "q7", "q8", "q9", "q10", "last"]);
  expect(shown.at(-2)!.text).toContain("3 tools: Bash 2, Read");
  expect(shown.at(-1)!.text).toContain("session s goes on from here");
});

test("m asks, and Enter merges the session into the one on screen, which stays", () => {
  const list = open([one("now"), one("x"), one("y")]);
  list.press("text:m");
  expect(list.text()).toContain("merge “about x” (1 turn) into this session?");
  expect(list.merged).toEqual([]);
  list.press("\x1b"); // no: the list is still there
  expect(list.closed()).toBe(0);
  list.press("\r");
  expect(list.went.map(([id]) => id)).toEqual(["x"]); // what was asked is forgotten
  list.press(DOWN, "text:m", "\r");
  expect(list.merged).toEqual(["y"]);
  expect(list.went).toHaveLength(1);
  expect(list.closed()).toBe(1);
});

test("m is also the first letter of a search, and a letter like the others in the middle of one", () => {
  const list = open([one("x", { prompts: ["fix the login"] }), one("y", { prompts: ["write the memo"] }), one("z", { prompts: ["memory of it"] })]);
  list.press("text:m", "text:e", "text:m", "text:o");
  expect(list.merged).toEqual([]);
  expect(list.text()).toContain("filter memo▏");
  expect(list.text()).not.toContain("fix the login");
  expect(list.text()).toContain("↑/↓ then m merge");
  list.press(DOWN, "text:m", "\r"); // back in the list, with what was found
  expect(list.merged).toEqual(["z"]);
});

test("m says why not: the session on screen, one with no texts, one that cannot be merged", () => {
  const now = open([one("now")]);
  now.press("text:m");
  expect(now.text()).toContain("this is the session on screen");
  const bare = open([one("bare", { prompts: [] })]);
  bare.press("text:m", "\r");
  expect(bare.text()).toContain("has no texts");
  expect(bare.merged).toEqual([]);
  const bad = open([one("bad")]);
  bad.press("text:m", "\r");
  expect(bad.text()).toContain("no way");
  expect(bad.closed()).toBe(0);
});

const into = (dir: string, id: string) => ({ id, events: readTrace(dir, id) });
const tool = (file: string): TraceEvent => ({ type: "tool", name: "Read", detail: `Read(${file})`, ok: true, ms: 1, summary: "", content: JSON.stringify({ file_path: file }), output: file });

test("a merge: the other conversation goes before this one's, and it comes back the same from the trace alone", async () => {
  const dir = folder();
  write(dir, "other", [asked("the code is BLUE"), request, said(""), tool("b.txt"), request, said("noted")], join(base, "api"));
  write(dir, "s", [asked("my name is Ana"), request, said(""), tool("a.txt"), request, said("hi Ana")]);
  const untouched = readFileSync(join(dir, "other.jsonl"), "utf8");
  const got: Message[][] = [];
  const router = new Router(config, (label) => ({ name: label, chat: async ({ messages }: { messages: Message[] }) => (got.push(structuredClone(messages)), { text: "ok", ms: 1 }) }) as never);
  const trace = new Trace(dir, { user: "ana", surface: "tui", root: join(base, "site") }, true, "s", true);
  const session = new Session(router, trace, "Be brief.");
  session.restore(past(dir, "s"));
  const event = mergeOf(dir, "other", into(dir, "s"));
  trace.record(event);
  session.merge(mergedPast(event));
  await session.send("go on");

  const sent = got[0]!.slice(1);
  expect(got[0]![0]!.content).toBe("Be brief.");
  expect(sent.filter((m) => m.role === "user").map((m) => m.content.split("\n").at(-1))).toEqual(["the code is BLUE", "my name is Ana", "go on"]);
  expect(sent.at(-1)!.content).toContain("merged another session, other, into this one");
  expect(sent.at(-1)!.content).toContain(join(base, "api"));
  const ids = sent.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []);
  expect(new Set(ids).size).toBe(2);

  expect(readFileSync(join(dir, "other.jsonl"), "utf8")).toBe(untouched);
  rmSync(join(dir, "other.jsonl")); // this session needs no other file
  const again = past(dir, "s");
  expect(again.messages.slice(0, -1)).toEqual(sent);
  expect(again.exchanges.map((e) => e.prompt)).toEqual(["my name is Ana", "go on"]);
  expect(again.merged.map((e) => [e.prompt, e.who])).toEqual([["the code is BLUE", "laptop/ollama/qwen3, in the session other (merged into this one),"]]);
  expect(again.tokens).toBe(20); // what this session spent
  expect(again.turns.map((t) => t.kind)).toEqual(["prompt", "merge", "prompt"]);
  expect(again.turns[1]!.answers[0]!.text).toContain("BLUE");
  expect(pastEntries(again.turns, "s").some((e) => e.kind === "info" && e.text.startsWith("Merged the session other"))).toBe(true);
  expect(sessionSummaries(dir)).toMatchObject([{ id: "s", root: join(base, "site"), turns: 3, prompts: ["my name is Ana", "the code is BLUE", "go on"] }]);
});

test("a new session can take another one; the same one does not come twice, nor does this one inside another", () => {
  const dir = folder();
  write(dir, "a", turn("qa", "aa"));
  const b = new Trace(dir, { user: "ana", surface: "tui" }, true, "b");
  b.record(mergeOf(dir, "a", into(dir, "b"))); // nothing was asked in b yet
  for (const e of turn("qb", "ab")) b.record(e);
  expect(past(dir, "b").messages.map((m) => m.content.split("\n").at(-1))).toEqual(["qa", "aa", "qb", "ab"]);
  expect(() => mergeOf(dir, "a", into(dir, "b"))).toThrow("already");
  expect(() => mergeOf(dir, "b", into(dir, "b"))).toThrow("on screen");
  // b has a inside it: only what is b's own comes back into a
  expect(mergedPast(mergeOf(dir, "b", into(dir, "a"))).told.map((t) => t.prompt)).toEqual(["qb"]);
  write(dir, "c", turn("qc", "ac"));
  expect(mergedPast(mergeOf(dir, "b", into(dir, "c"))).told.map((t) => t.prompt)).toEqual(["qa", "qb"]);
  write(dir, "empty", [asked("no answer"), request]);
  expect(() => mergeOf(dir, "empty", into(dir, "c"))).toThrow("nothing was answered");
});

test("a trace that keeps no content keeps none of a merged session's either", () => {
  const dir = folder();
  write(dir, "a", turn("a secret", "kept"));
  const b = new Trace(dir, { user: "ana", surface: "tui" }, false, "b");
  b.record(mergeOf(dir, "a", into(dir, "b")));
  expect(readFileSync(join(dir, "b.jsonl"), "utf8")).not.toContain("secret");
  expect(past(dir, "b").messages).toEqual([]);
});
