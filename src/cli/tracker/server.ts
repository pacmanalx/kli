import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { listSessions, readTrace, TurnLog, type Answer, type Trace, type Turn } from "../../core/index.ts";
import { lite } from "../../core/turns.ts";
import type { JobOutput, Live, LiveJobs, LiveState, LiveTerminal } from "./live.ts";
import { heardOrLate } from "../goodbye.ts";
import type { Suggestion } from "../mention-text.ts";
import { QUERY_MAX, QUERY_MIN, search } from "./search.ts";
import page from "./page/index.html";

/**
 * The /tracker page and its API, on this machine only: the open session's turns, from its trace, and what the
 * terminal is doing now. The page is another screen of the session: it writes in it, / and ! commands too, uses its
 * menus, stops it and answers its permissions, so whoever has the address, with its token, can do what the person at
 * the terminal can.
 */

export interface TrackerOptions {
  version: string;
  root: string;
  live: Live;
  /** Sends a prompt or a command to the session, as if typed; a text says why it did not go. */
  send: (text: string) => string | undefined;
  /** Keys for the menu open in the terminal, as its keyboard gives them; a text says why they did not go. */
  keys: (keys: string[]) => string | undefined;
  /** Stops the turn, as Esc does; false when nothing runs. */
  stop: () => boolean;
  /** What runs in the background: what /jobs and Ctrl+B do in the terminal, also during an answer. */
  jobs: {
    list: () => LiveJobs;
    output: (id: string) => JobOutput | undefined;
    /** Stops one, or "all" that run; gives the ids of what it stops. */
    stop: (id: string) => string[];
    /** Ctrl+B; a text says why nothing went. */
    send: () => string | undefined;
  };
  /** What to suggest after an @ in the page's prompt; `opening`: its menu opens now, and the folder is listed again. */
  mentions: (query: string, opening: boolean) => Mentions;
}

export interface Mentions {
  items: Suggestion[];
  /** The folder's files are still being listed: ask again. */
  going: boolean;
}

export interface Tracker {
  url: string;
  /** The page follows this trace from now on (/new starts another). */
  follow(trace: Trace): void;
  /** The page for an older session, by its id or the start of it; undefined when there is none. */
  older(id: string): string | undefined;
  /** The session is over: the pages hear it, to close themselves, and the server goes. */
  stop(): Promise<void>;
}

/** What the page gets, one line of JSON each. */
export type TrackerMessage =
  | { type: "hello"; session: string; folder?: string; version: string; past: boolean; turns: Turn[]; live: LiveState; terminal: LiveTerminal; texts: Record<string, string>; sent: string[]; /** None in an older session. */ jobs?: LiveJobs }
  | { type: "change"; turns?: Turn[]; live?: LiveState; terminal?: LiveTerminal; jobs?: LiveJobs; text?: { node: string; text: string }[]; begin?: boolean; /** Sent since the last message. */ sent?: string[] }
  | { type: "tick" }
  /** Kli left: the page closes. A connection that just drops is a Kli that broke, and the page stays. */
  | { type: "bye" };

/** A key as the terminal's keys() gives it: a text typed or pasted, a control character, an escape sequence. */
const KEY = /^(?:text:[^\x00-\x1f\x7f]+|paste:[^\x1b]+|[\x01-\x1f\x7f]|\x1b(?:\[[0-9;]*[A-Za-z~]|\r))$/;
const KEYS_MAX = 100_000;
/** No path is longer than this. */
const MENTION_QUERY_MAX = 4096;

/** How often the page hears of changes. */
const FLUSH_MS = 80;
const TICK_MS = 5000;
/** How often what runs in the background is looked at, while a page is open: nothing draws the terminal for it. */
const JOBS_MS = 300;

function logOf(dir: string, id: string): TurnLog {
  const log = new TurnLog();
  for (const e of readTrace(dir, id)) log.add(e);
  return log;
}

export function startTracker(first: Trace, options: TrackerOptions): Tracker {
  const { live } = options;
  const token = randomUUID();
  const dir = dirname(first.file);
  const encoder = new TextEncoder();
  const clients = new Set<(line: Uint8Array) => void>();
  /** Every page open, the older sessions' too: says goodbye and ends its stream. */
  const pages = new Set<() => void>();
  let trace = first;
  let log = new TurnLog();
  const changed = new Set<Turn>();
  let text: { node: string; text: string }[] = [];
  let sent: string[] = [];
  let began = false;
  let liveChanged = false;
  let terminalChanged = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const line = (m: TrackerMessage) => encoder.encode(JSON.stringify(m) + "\n");
  const send = (m: TrackerMessage) => {
    if (!clients.size) return;
    const l = line(m);
    for (const c of clients) c(l);
  };
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!changed.size && !text.length && !sent.length && !liveChanged && !terminalChanged) return;
    send({
      type: "change",
      ...(changed.size && { turns: [...changed].map(lite) }),
      ...(liveChanged && { live: live.state }),
      ...(terminalChanged && { terminal: live.terminal }),
      ...(began && { begin: true }),
      ...(text.length && { text }),
      ...(sent.length && { sent }),
    });
    changed.clear();
    text = [];
    sent = [];
    began = liveChanged = terminalChanged = false;
  };
  const soon = () => void (timer ??= setTimeout(flush, FLUSH_MS));
  /** The jobs as the pages have them. */
  let jobsSaid = "";
  const sayJobs = () => {
    if (!clients.size) return;
    const jobs = options.jobs.list();
    const now = JSON.stringify(jobs);
    if (now === jobsSaid) return;
    jobsSaid = now;
    send({ type: "change", jobs });
  };
  const jobsTimer = setInterval(sayJobs, JOBS_MS);
  const home = (path?: string) => path?.replace(homedir(), "~");
  const hello = (): TrackerMessage => ({ type: "hello", session: trace.id, folder: home(options.root), version: options.version, past: false, turns: log.turns.map(lite), live: live.state, terminal: live.terminal, texts: live.texts, sent: live.sent, jobs: options.jobs.list() });

  const follow = (next: Trace) => {
    trace.onEvent = undefined;
    trace = next;
    log = logOf(dir, trace.id);
    // a session that goes on and was not written to yet: nothing of it runs here
    if (trace.untouched) log.over();
    if (!live.state.busy) log.idle();
    trace.onEvent = (e) => {
      const t = log.add(e);
      if (t) changed.add(t);
      // the turn before ends when the next one starts
      const before = t && log.turns[t.id - 2];
      if (before && t.steps.length === 0) changed.add(before);
      soon();
    };
    changed.clear();
    text = [];
    sent = [];
    send(hello());
  };
  live.onChange = () => {
    if (!live.state.busy) {
      const t = log.idle();
      if (t) changed.add(t);
    }
    liveChanged = true;
    soon();
  };
  live.onTerminal = () => {
    terminalChanged = true;
    soon();
  };
  // what the turn before wrote and did not go yet goes away with it
  live.onBegin = () => {
    text = [];
    began = true;
  };
  live.onSent = (t) => {
    sent.push(t);
    soon();
  };
  live.onText = (node, t) => {
    const last = text.at(-1);
    if (last?.node === node) last.text += t;
    else text.push({ node, text: t });
    soon();
  };
  follow(first);

  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  // every call must come from the page: the token, and an address on this machine (a site renamed to 127.0.0.1 is not)
  const guard = (req: Request): Response | undefined => {
    const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return json({ error: "this page answers on 127.0.0.1 only" }, 403);
    if (req.headers.get("x-kli-token") !== token) return json({ error: "open the address kli printed: it carries the page's key" }, 403);
  };
  const api = (handler: (req: Request, params: URLSearchParams) => Response | Promise<Response>) => async (req: Request) => {
    const no = guard(req);
    if (no) return no;
    try {
      return await handler(req, new URL(req.url).searchParams);
    } catch (e) {
      return json({ error: (e as Error).message }, 400);
    }
  };
  /** An older session's turns; only an id the folder lists, so a name cannot lead out of it. */
  const past = (id: string): TurnLog | undefined => {
    if (id === trace.id || !listSessions(dir, Infinity).includes(id)) return undefined;
    const old = logOf(dir, id);
    old.over();
    return old;
  };

  const stream = (_: Request, params: URLSearchParams): Response => {
    const id = params.get("s");
    const old = id ? past(id) : undefined;
    if (id && !old) return json({ error: `there is no session ${id}` }, 404);
    let push: (l: Uint8Array) => void = () => {};
    let bye: () => void = () => {};
    let tick: ReturnType<typeof setInterval>;
    const leave = () => {
      clearInterval(tick);
      clients.delete(push);
      pages.delete(bye);
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (l) => {
          try {
            controller.enqueue(l);
          } catch {
            leave();
          }
        };
        bye = () => {
          push(line({ type: "bye" }));
          leave();
          try {
            controller.close();
          } catch {}
        };
        pages.add(bye);
        tick = setInterval(() => push(line({ type: "tick" })), TICK_MS);
        if (old) return push(line({ type: "hello", session: id!, folder: home(old.root), version: options.version, past: true, turns: old.turns.map(lite), live: { busy: false, tools: [] }, terminal: {}, texts: {}, sent: [] }));
        // what waits to go is in the hello already
        flush();
        sayJobs();
        push(line(hello()));
        clients.add(push);
      },
      cancel: () => leave(),
    });
    return new Response(body, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    development: false,
    idleTimeout: 60,
    routes: {
      "/": page,
      "/api/events": { GET: api(stream) },
      "/api/step": {
        GET: api((_, params) => {
          const id = params.get("s");
          const turn = (id ? past(id) : log)?.turns[Number(params.get("turn")) - 1];
          // a step's id, or a runbook's mark's
          const step = [...(turn?.steps ?? []), ...(turn?.marks ?? [])].find((s) => s.id === params.get("step"));
          return step ? json({ input: step.input, output: step.output }) : json({ error: "that step is gone" }, 404);
        }),
      },
      "/api/search": {
        GET: api((_, params) => {
          const q = (params.get("q") ?? "").trim();
          if (q.length < QUERY_MIN || q.length > QUERY_MAX) return json({ error: `search for ${QUERY_MIN} to ${QUERY_MAX} characters` }, 400);
          const id = params.get("s");
          const in_ = id ? past(id) : log;
          return in_ ? json(search(in_.turns, q)) : json({ error: `there is no session ${id}` }, 404);
        }),
      },
      "/api/mentions": {
        GET: api((_, params) => {
          const q = params.get("q") ?? "";
          if (q.length > MENTION_QUERY_MAX || /[\0\n]/.test(q)) return json({ error: "that is not a path" }, 400);
          return json(options.mentions(q, params.has("opening")));
        }),
      },
      "/api/prompt": {
        POST: api(async (req) => {
          const { text } = (await req.json()) as { text?: unknown };
          if (typeof text !== "string" || !text.trim()) return json({ error: "write something to send" }, 400);
          const no = options.send(text.trim());
          return no ? json({ error: no }, 409) : json({ ok: true });
        }),
      },
      "/api/keys": {
        POST: api(async (req) => {
          const { keys } = (await req.json()) as { keys?: unknown };
          if (!Array.isArray(keys) || !keys.length || !keys.every((k) => typeof k === "string" && KEY.test(k)) || keys.join("").length > KEYS_MAX) return json({ error: "those are not keys" }, 400);
          const no = options.keys(keys as string[]);
          return no ? json({ error: no }, 409) : json({ ok: true });
        }),
      },
      "/api/width": {
        POST: api(async (req) => {
          const { cols } = (await req.json()) as { cols?: unknown };
          if (typeof cols !== "number" || !Number.isFinite(cols)) return json({ error: "how many characters wide?" }, 400);
          live.wide(cols);
          return json({ ok: true });
        }),
      },
      "/api/stop": { POST: api(() => (options.stop() ? json({ ok: true }) : json({ error: "nothing is running" }, 409))) },
      "/api/job": {
        GET: api((_, params) => {
          const got = options.jobs.output(params.get("id") ?? "");
          if (!got) return json({ error: "that job is gone" }, 404);
          // the page has it already: a long output does not come again for nothing
          return json(got.version === params.get("have") ? { version: got.version } : got);
        }),
      },
      "/api/job/stop": {
        POST: api(async (req) => {
          const { id } = (await req.json()) as { id?: unknown };
          if (typeof id !== "string" || !id) return json({ error: "which job?" }, 400);
          const stopping = options.jobs.stop(id);
          sayJobs();
          return stopping.length ? json({ stopping }) : json({ error: id === "all" ? "nothing is running in the background" : `${id} is not running` }, 409);
        }),
      },
      "/api/background": {
        POST: api(() => {
          const no = options.jobs.send();
          sayJobs();
          return no ? json({ error: no }, 409) : json({ ok: true });
        }),
      },
      "/api/answer": {
        POST: api(async (req) => {
          const { id, answer } = (await req.json()) as { id?: unknown; answer?: unknown };
          if (typeof id !== "number" || !["yes", "always", "no"].includes(answer as string)) return json({ error: "answer yes, always or no" }, 400);
          return live.answer(id, answer as Answer) ? json({ ok: true }) : json({ error: "already answered" }, 409);
        }),
      },
    },
    fetch: () => new Response("not found", { status: 404 }),
  });
  const url = `http://127.0.0.1:${server.port}/?t=${token}`;
  return {
    url,
    follow,
    older: (id) => {
      const found = listSessions(dir, Infinity).find((s) => s.startsWith(id));
      return found === undefined ? undefined : found === trace.id ? url : `${url}&s=${encodeURIComponent(found)}`;
    },
    stop: async () => {
      clearInterval(jobsTimer);
      flush();
      trace.onEvent = undefined;
      live.onChange = live.onTerminal = live.onBegin = live.onSent = live.onText = undefined;
      if (pages.size) {
        for (const bye of [...pages]) bye();
        await heardOrLate(server.stop());
      }
      await server.stop(true);
    },
  };
}
