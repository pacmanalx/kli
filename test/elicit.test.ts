import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answered, arriving, formQuestion, pageQuestion, pageWait, SETTLE_MS } from "../src/cli/elicit-view.ts";
import { elicitRequest, exampleTime, fieldHint, fieldValue, formContent, type ElicitAnswer, type ElicitForm, type ElicitPage, type ElicitRequest } from "../src/core/mcp/elicit.ts";
import { McpHub } from "../src/core/mcp/hub.ts";
import { McpStore } from "../src/core/mcp/store.ts";
import { Workspace, type Answer } from "../src/core/tools.ts";
import type { TraceEvent } from "../src/core/trace.ts";
import type { McpServerConfig } from "../src/core/types.ts";
import { startFakeHttp } from "./fixtures/fake-mcp-http.ts";

const base = mkdtempSync(join(tmpdir(), "kli-elicit-"));
const FAKE = join(import.meta.dir, "fixtures", "fake-mcp.ts");
const hubs: McpHub[] = [];
afterAll(async () => {
  await Promise.all(hubs.map((h) => h.close()));
  rmSync(base, { recursive: true, force: true });
});

const form = (properties: Record<string, unknown>, more: Record<string, unknown> = {}) => elicitRequest("docs", { message: "Tell me", requestedSchema: { type: "object", properties, ...more } }) as ElicitForm;
const page = (url: string, message = "Sign in") => elicitRequest("docs", { mode: "url", url, elicitationId: "e", message }) as ElicitPage;
const plain = (rows: string[]) => rows.join("\n").replace(/\x1b\[[0-9;]*m/g, "");

let n = 0;
async function asking(env: Record<string, string> = {}, server?: McpServerConfig) {
  const log = join(base, `log-${n}`);
  const events: TraceEvent[] = [];
  const hub = new McpHub({
    root: base,
    version: "1.0.0",
    servers: { fake: server ?? { command: "bun", args: [FAKE], env: { FAKE_MCP_ASK: "1", FAKE_MCP_LOG: log, ...env } } },
    project: {},
    store: new McpStore(join(base, `state-${n++}.json`)),
    trace: { id: "t", file: "", record: (e) => void events.push(e) },
  });
  hubs.push(hub);
  hub.start();
  await hub.ready();
  const asked: ElicitRequest[] = [];
  /** Answers every question with the next of `answers` (the last one again and again). */
  const answer = (...answers: ElicitAnswer[]) =>
    (hub.elicitor = {
      ask: async (r) => {
        asked.push(r);
        return answers[Math.min(asked.length, answers.length) - 1]!;
      },
      wait: async () => true,
    });
  const said = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  return { hub, events, asked, answer, said };
}
const until = async (fn: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(20)) if (fn()) return true;
  return false;
};

test("the fields of a form: each kind of the specification, the older enumNames, and a field that may be null", () => {
  const { fields } = form(
    {
      name: { type: "string", title: "Name", description: "Your full name", minLength: 2 },
      email: { type: "string", format: "email", default: "a@b.c" },
      age: { type: "integer", minimum: 18, maximum: 99 },
      news: { type: "boolean", default: true },
      color: { type: "string", enum: ["r", "g"], enumNames: ["Red", "Green"], default: "g" },
      size: { type: "string", oneOf: [{ const: "s", title: "Small" }, { const: "l", title: "Large" }] },
      tags: { type: "array", minItems: 1, items: { anyOf: [{ const: "a", title: "A" }, { const: "b", title: "B" }] }, default: ["b"] },
      nick: { anyOf: [{ type: "string" }, { type: "null" }], title: "Nick", default: null },
      level: { type: ["number", "null"] },
    },
    { required: ["name"] },
  );
  expect(fields).toEqual([
    { key: "name", label: "Name", about: "Your full name", required: true, kind: "text", min: 2 },
    { key: "email", label: "email", required: false, kind: "text", format: "email", start: "a@b.c" },
    { key: "age", label: "age", required: false, kind: "number", whole: true, min: 18, max: 99 },
    { key: "news", label: "news", required: false, kind: "boolean", start: true },
    { key: "color", label: "color", required: false, kind: "one", options: [{ value: "r", label: "Red" }, { value: "g", label: "Green" }], start: "g" },
    { key: "size", label: "size", required: false, kind: "one", options: [{ value: "s", label: "Small" }, { value: "l", label: "Large" }] },
    { key: "tags", label: "tags", required: false, kind: "many", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }], min: 1, start: ["b"] },
    { key: "nick", label: "Nick", required: false, kind: "text" },
    { key: "level", label: "level", required: false, kind: "number", whole: false },
  ]);
  // what a form cannot ask, and a mode Kli does not know, go back to the server as an error
  expect(() => form({ deep: { type: "object", properties: {} } })).toThrow('the field "deep" is not one a form can ask');
  expect(() => elicitRequest("docs", { mode: "voice" })).toThrow('Kli does not know the mode "voice"');
});

test("a server's texts come clean: no colors, cursor moves, or characters that hide or turn the text around", () => {
  const r = form({ a: { type: "string", title: "\x1b[31mRed\x1b[0m\nname​" } });
  expect(r.fields[0]!.label).toBe("Red name");
  expect((elicitRequest("docs", { message: "\x1b[2J\x1b[Hhi‮ there" }) as ElicitForm).message).toBe("hi there");
});

test("a page: only http and https; what is odd about the address is said", () => {
  expect(page("https://example.com/x?y=1")).toMatchObject({ host: "example.com", url: "https://example.com/x?y=1", warnings: [] });
  expect(page("http://localhost:3000/a").warnings).toEqual([]);
  expect(page("http://example.com/").warnings).toEqual(["http: what you type there goes without encryption"]);
  // a Cyrillic а in the name of the site
  expect(page("https://exаmple.com/")).toMatchObject({ host: expect.stringContaining("xn--"), warnings: [expect.stringContaining("another alphabet")] });
  expect(page("https://bank.com@evil.example/").warnings).toEqual(["what comes before the @ is not the site: the site is evil.example"]);
  expect(() => page("file:///etc/passwd")).toThrow("Kli opens only http and https");
  expect(() => page("not an address")).toThrow("url is not an address");
  expect(() => elicitRequest("docs", { mode: "url", url: "https://a.b" })).toThrow("elicitationId is missing");
});

test("what was answered, checked against the field: the value the server gets, or what is wrong", () => {
  const [name, email, day, when, age, tags, code] = form(
    {
      name: { type: "string", minLength: 2 },
      email: { type: "string", format: "email" },
      day: { type: "string", format: "date" },
      when: { type: "string", format: "date-time" },
      age: { type: "integer", minimum: 18 },
      tags: { type: "array", minItems: 2, items: { enum: ["a", "b", "c"] } },
      code: { type: "string", pattern: "^[A-Z]+$" },
    },
    { required: ["name"] },
  ).fields;
  expect(fieldValue(name!, "")).toEqual({ problem: "is missing" });
  expect(fieldValue(name!, "é")).toEqual({ problem: "must be 2 or more characters long, not 1" });
  expect(fieldValue(email!, "")).toEqual({});
  expect(fieldValue(email!, "nope")).toEqual({ problem: "must be an email, as name@example.com" });
  expect(fieldValue(day!, "2026-02-30")).toEqual({ problem: "must be a date, as 2026-12-31" });
  expect(fieldValue(day!, "2028-02-29")).toEqual({ value: "2028-02-29" });
  expect(fieldValue(when!, exampleTime())).toEqual({ value: expect.any(String) });
  expect(fieldValue(when!, "tomorrow")).toEqual({ problem: expect.stringContaining("must be a date and time, as 20") });
  expect(fieldValue(age!, "18.5")).toEqual({ problem: "must be a whole number" });
  expect(fieldValue(age!, "17")).toEqual({ problem: "must be 18 or more" });
  expect(fieldValue(age!, " 20 ")).toEqual({ value: 20 });
  // an optional list left empty is left out, whatever its least
  expect(fieldValue(tags!, [])).toEqual({});
  expect(fieldValue(tags!, ["a"])).toEqual({ problem: "takes 2 or more of them, not 1" });
  expect(fieldValue(code!, "abc")).toEqual({ problem: "must match ^[A-Z]+$" });
  expect(fieldHint(age!)).toBe("a whole number, 18 or more");
  // a key as __proto__ is only a key
  const odd = elicitRequest("docs", { requestedSchema: { properties: JSON.parse('{"__proto__":{"type":"string"}}') } }) as ElicitForm;
  const r = formContent(odd.fields, () => "x") as { content: object };
  expect(JSON.stringify(r.content)).toBe('{"__proto__":"x"}');
});

test("a question in the middle of a call: the answer goes to the server, and the trace keeps the question, never the answer", async () => {
  const { hub, events, asked, answer, said } = await asking();
  expect(said()).toContain('elicitation {"form":{},"url":{}}');
  answer({ action: "accept", content: { name: "Ana", age: 30 } });
  expect(JSON.parse((await hub.call("mcp__fake__form", {})).output)).toEqual({ action: "accept", content: { name: "Ana", age: 30 } });
  expect(asked[0]).toMatchObject({ mode: "form", server: "fake", message: "Who are you?" });
  expect(JSON.parse((await hub.call("mcp__fake__page", {})).output)).toEqual({ action: "accept", content: { name: "Ana", age: 30 } });
  const kept = events.filter((e) => e.type === "elicit");
  expect(kept).toEqual([
    { type: "elicit", server: "fake", mode: "form", action: "accept", ms: expect.any(Number), fields: ["name", "age"], content: "Who are you?" },
    { type: "elicit", server: "fake", mode: "url", action: "accept", ms: expect.any(Number), host: "example.com", content: "Sign in to go on." },
  ]);
  expect(JSON.stringify(events)).not.toContain("Ana");
  // a form Kli cannot ask is an error for the server, which goes on
  expect((await hub.call("mcp__fake__odd", {})).output).toContain('the field \\"deep\\" is not one a form can ask');
});

test("with no screen (kli -p, kli run) a question is declined, and said; a page a call waits for fails it, with the address", async () => {
  const { hub } = await asking();
  const unasked: string[] = [];
  hub.onUnasked = (r) => unasked.push(r.message);
  expect((await hub.call("mcp__fake__form", {})).output).toBe('{"action":"decline"}');
  await expect(hub.call("mcp__fake__needs_page", {})).rejects.toThrow("the person has to open a page first, and there is no terminal to ask: https://example.com/connect?e=1 (Sign in to go on.)");
  await Bun.sleep(50);
  expect(unasked).toEqual(["Who are you?", "Sign in to go on."]);
});

test("a call that needs a page opened: it goes again once the server says the page is done, or the person does", async () => {
  const { hub } = await asking();
  const seen: string[] = [];
  // the server's word ends the wait by itself
  hub.elicitor = {
    ask: async (r) => (seen.push(`ask ${(r as ElicitPage).host}`), { action: "accept" }),
    wait: (_, signal) => new Promise((resolve) => signal.addEventListener("abort", () => (seen.push("done by itself"), resolve(false)))),
  };
  expect(await hub.call("mcp__fake__needs_page", { done: 100 })).toMatchObject({ ok: true, output: "in" });
  expect(seen).toEqual(["ask example.com", "done by itself"]);

  const two = await asking();
  two.answer({ action: "accept" });
  expect(await two.hub.call("mcp__fake__needs_page", { visit: true })).toMatchObject({ ok: true, output: "in" });

  const three = await asking();
  three.answer({ action: "decline" });
  await expect(three.hub.call("mcp__fake__needs_page", {})).rejects.toThrow("it needs a page opened first (example.com), and the person said no");
  await Bun.sleep(50);
  three.hub.elicitor = { ask: async () => ({ action: "accept" }), wait: async () => false };
  await expect(three.hub.call("mcp__fake__needs_page", {})).rejects.toThrow("they gave up on it");
});

test("a question the server takes back goes off the screen without an answer; Esc on the turn ends it too", async () => {
  const { hub, said } = await asking();
  let gone = 0;
  let open = 0;
  hub.elicitor = {
    ask: (_, signal) => (open++, new Promise((resolve) => signal.addEventListener("abort", () => (gone++, resolve({ action: "cancel" }))))),
    wait: async () => true,
  };
  expect((await hub.call("mcp__fake__impatient", {})).output).toBe("went on without it");
  expect(gone).toBe(1);
  expect(said()).not.toContain("impatient answered");
  const controller = new AbortController();
  const going = hub.call("mcp__fake__form", {}, controller.signal);
  expect(await until(() => open === 2)).toBe(true);
  controller.abort();
  await expect(going).rejects.toMatchObject({ name: "AbortError" });
  expect(await until(() => gone === 2)).toBe(true);
});

test("a server that asks with nothing asked of it is refused; one that insists after three noes is declined without asking", async () => {
  const { hub, asked, answer, said } = await asking();
  answer({ action: "cancel" });
  await hub.call("mcp__fake__later", {});
  expect(await until(() => said().includes("later "))).toBe(true);
  expect(said()).toContain("only while it waits for a call");
  expect(asked).toHaveLength(0);
  expect((await hub.call("mcp__fake__nag", {})).output).toBe("cancel cancel cancel decline decline decline");
  expect(asked).toHaveLength(3);
  // the next call starts over
  await hub.call("mcp__fake__form", {});
  expect(asked).toHaveLength(4);
});

test("a server that cannot read the modes of elicitation (Java's SDK up to 0.17.0) connects with the bare capability", async () => {
  const { hub, answer, said } = await asking({ FAKE_MCP_MODE: "java" });
  expect(hub.list()[0]).toMatchObject({ state: "connected" });
  expect(said()).toContain("elicitation {}");
  answer({ action: "accept", content: { name: "Ana" } });
  expect((await hub.call("mcp__fake__form", {})).output).toContain("Ana");
  // it was offered forms alone
  expect((await hub.call("mcp__fake__page", {})).output).toContain("did not offer this server the mode url");
  // and the next connection goes straight to it
  const before = said().split("elicitation {\"form\"").length;
  await hub.reconnect("fake");
  expect(said().split("elicitation {\"form\"").length).toBe(before);
});

test("over HTTP: the question comes in the stream of the call, and the answer in a request of its own", async () => {
  const http = startFakeHttp();
  try {
    const { hub, answer } = await asking({}, { type: "http", url: http.url });
    answer({ action: "accept", content: { name: "Ana" } });
    expect((await hub.call("mcp__fake__who", {})).output).toBe('{"action":"accept","content":{"name":"Ana"}}');
  } finally {
    http.stop();
  }
});

test("questions wait for one another: a server's goes after the permission on screen", async () => {
  const ws = new Workspace(base);
  const order: string[] = [];
  let allow!: (a: Answer) => void;
  ws.ask = () => new Promise((resolve) => (order.push("permission"), (allow = resolve)));
  const write = ws.run({ id: "1", name: "Write", input: { file_path: "a.txt", content: "a" } });
  expect(await until(() => order.length === 1)).toBe(true);
  const asked = ws.inTurn(async () => void order.push("question"));
  await Bun.sleep(30);
  expect(order).toEqual(["permission"]);
  allow("yes");
  await Promise.all([write, asked]);
  expect(order).toEqual(["permission", "question"]);
});

test("the form on screen: typing, choices, a list; what is missing is said at its field; what goes is typed as the server wants", () => {
  const request = form(
    {
      name: { type: "string", title: "Name", description: "As in your badge" },
      age: { type: "integer" },
      sure: { type: "boolean", title: "Sure?" },
      city: { type: "string", enum: ["Rio", "Recife", "Natal", "Belem", "Manaus", "Santos", "Olinda"] },
      tags: { type: "array", items: { enum: ["a", "b"] } },
    },
    { required: ["name", "sure"] },
  );
  let got: ElicitAnswer | undefined;
  const o = formQuestion(request, (a) => (got = a));
  const shown = () => plain(o.rows(90, 30).rows);
  expect(shown()).toContain("The MCP server docs asks you");
  expect(shown()).toContain("what you send goes to docs · * required");
  expect(shown()).toContain("Tell me");
  expect(shown()).toContain("As in your badge");
  expect(shown()).toContain("optional · a whole number");
  expect(o.rows(90, 30).cursor).toBeDefined();
  const keys = (...k: string[]) => k.forEach((x) => o.key(x));
  // straight to Send: the first field that is missing says so and takes the focus
  keys("\x1b[A", "\x1b[D", "\r");
  expect(got).toBeUndefined();
  expect(shown()).toContain("✕ Name is missing");
  keys("text:Ana", "\r", "text:30", "\r");
  // a required yes or no starts with neither: it is the person who chooses
  expect(shown()).toContain("‹ choose one ›");
  keys("\x1b[C", "\x1b[B", "\r");
  // many choices open as a list, which filters
  expect(shown()).toContain("type to filter");
  keys("text:nat", "\r", "\x1b[B", "\x1b[C", "text: ", "\r", "\r");
  expect(got).toEqual({ action: "accept", content: { name: "Ana", age: 30, sure: true, city: "Natal", tags: ["b"] } });
  expect(plain(answered(request, got!, false).flatMap((b) => [...(b.lines ?? []), ...(b.pairs ?? []).map(([k, v]) => `${k}: ${v}`)]))).toBe("docs asked: Tell me\n→ you sent\nName: Ana\nage: 30\nSure?: yes\ncity: Natal\ntags: b");
});

test("Esc leaves a question without an answer, Decline says no, and a form without fields is a yes or a no", () => {
  const out: ElicitAnswer[] = [];
  const done = (a: ElicitAnswer) => void out.push(a);
  formQuestion(form({ a: { type: "string" } }), done).key("\x1b");
  const yes = formQuestion(form({}), done);
  expect(plain(yes.rows(80, 20).rows)).toContain("[ Accept ]  [ Decline ]");
  yes.key("\r");
  const no = formQuestion(form({}), done);
  no.key("\x1b[C");
  no.key("\r");
  expect(out).toEqual([{ action: "cancel" }, { action: "accept", content: {} }, { action: "decline" }]);
});

test("a form taller than the screen scrolls to the field with focus, and never takes more rows than it has", () => {
  const many = form(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`field${i + 1}`, { type: "string", description: "what it is" }])));
  many.message = "word ".repeat(400);
  const o = formQuestion(many, () => {});
  for (let i = 0; i < 22; i++) {
    const { rows, cursor } = o.rows(80, 16);
    expect(rows.length).toBeLessThanOrEqual(16);
    const text = plain(rows);
    expect(text).toContain(i < 20 ? `❯ field${i + 1} ` : "[ Send ]");
    if (cursor) expect(plain([rows[cursor[0]]!])).toContain(`❯ field${i + 1}`);
    o.key("\x1b[B");
  }
});

test("the page on screen: who asks, the whole address, what is odd; a long one opens alone, to its last letter", () => {
  let got: ElicitAnswer | undefined;
  const o = pageQuestion(page("https://bank.com@evil.example/in?x=1"), (a) => (got = a));
  const text = plain(o.rows(80, 20).rows);
  expect(text).toContain("The MCP server docs asks you to open a page");
  expect(text).toContain("https://bank.com@evil.example/in?x=1");
  expect(text).toContain("! what comes before the @ is not the site: the site is evil.example");
  expect(text).toContain("Open evil.example in your browser?");
  // the site is what is in bold, not what imitates it
  expect(o.rows(80, 20).rows.join("\n")).toContain("@\x1b[1mevil.example\x1b[0m/in");
  o.key("text:2");
  expect(got).toEqual({ action: "decline" });

  const long = page(`https://example.com/${"a".repeat(3000)}END`);
  const l = pageQuestion(long, (a) => (got = a));
  expect(l.rows(80, 16).rows.length).toBeLessThanOrEqual(16);
  expect(plain(l.rows(80, 16).rows)).toContain("w shows the whole address");
  l.key("text:w");
  let all = "";
  for (let i = 0; i < 60; i++, l.key("\x1b[B")) {
    const rows = l.rows(80, 16).rows;
    expect(rows.length).toBeLessThanOrEqual(16);
    all = plain(rows);
  }
  expect(all).toContain("END");
  l.key("\x1b"); // back to the question, not an answer
  l.rows(80, 16);
  l.key("\r");
  expect(got).toEqual({ action: "accept" });
});

test("the wait for a page: Enter goes on, Esc gives up", () => {
  const out: boolean[] = [];
  pageWait(page("https://example.com/"), (a) => out.push(a)).key("\r");
  pageWait(page("https://example.com/"), (a) => out.push(a)).key("\x1b");
  expect(out).toEqual([true, false]);
});

test("the terminal and the /tracker page each scroll a long address at their own width", () => {
  const o = arriving(pageQuestion(page(`https://example.com/${"a".repeat(700)}END`), () => {}), () => {}, (() => { let t = 0; return () => (t += SETTLE_MS); })());
  // it fits beside the question in the terminal, not on the page: w works all the same
  const wide = o.rows(200, 20).rows;
  expect(plain(wide)).not.toContain("w shows the whole address");
  expect(plain(o.rows(44, 20, true).rows)).toContain("w shows the whole address");
  expect(o.rows(200, 20).rows).toEqual(wide);
  o.key("text:w");
  for (let i = 0; i < 40; i++) {
    expect(plain(o.rows(200, 20).rows)).toContain("END");
    o.rows(44, 20, true);
    o.key("\x1b[B");
  }
  expect(plain(o.rows(44, 20, true).rows).replace(/\s/g, "")).toContain("END");
});

test("keys typed as a question arrives are not its answer; Ctrl+C stops the turn at any time", () => {
  let clock = 1000;
  const got: ElicitAnswer[] = [];
  let stops = 0;
  const o = arriving(pageQuestion(page("https://example.com/"), (a) => got.push(a)), () => stops++, () => clock);
  o.key("\r");
  expect(got).toEqual([]);
  o.key("\x03");
  expect(stops).toBe(1);
  clock += SETTLE_MS;
  o.key("\r");
  expect(got).toEqual([{ action: "accept" }]);
});
