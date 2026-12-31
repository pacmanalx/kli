import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  analyze,
  complete,
  configModels,
  decide,
  definition,
  exampleQuestion,
  highlights,
  hover,
  KLI_DIR,
  lastAsked,
  lastRun,
  lenses,
  mainArguments,
  pointModel,
  pointModels,
  RunbookError,
  RunbookRunner,
  runbookChecks,
  runbookName,
  isRunbookFile,
  looksLikeRunbook,
  skillBlock,
  STACK,
  tokenLabel,
  Workspace,
  type Analysis,
  type Ask,
  type AskRequest,
  type Core,
  type LangContext,
  type Point,
  type RunbookLoader,
  type Token,
} from "../../core/index.ts";
import { Goodbye } from "../goodbye.ts";
import { langContext } from "../lsp.ts";
import { markerLabel } from "../runbook-view.ts";
import { flowOf } from "./flow.ts";
import page from "./page/index.html";

/**
 * The /runbookbuilder page and its API, on this machine only (127.0.0.1, the token in the address, the Host checked),
 * as the /stackbuilder's. The .runbook file is the truth: the page reads it, edits it as text and saves it, with the
 * version before in .bak. What the editor shows comes from the runbook language engine (lang.ts), as kli lsp's does;
 * a marker is tried with the request kli run sends (decide), and the runbook runs as kli run runs it.
 */

export interface RunbookBuilderOptions {
  /** The folder kli runs in: the runbooks the page opens and saves are under it (or in ~/.kli/runbooks). */
  root: string;
  /** A runbook to open first (it may be outside the folder: that one file is allowed too). */
  file?: string;
  /** 0 = any free port. */
  port?: number;
  /** A runbook was saved. */
  onSave?: (path: string) => void;
}

export interface RunbookBuilder {
  /** The page's address, with its token. */
  url: string;
  /** Kli is leaving: the pages hear it, to close themselves when all is saved, and the server goes. */
  stop(): Promise<void>;
}

const MODES = ["default", "acceptEdits", "plan"] as const;

export function startRunbookBuilder(core: Core, options: RunbookBuilderOptions): RunbookBuilder {
  const token = randomUUID();
  const root = resolve(options.root);
  const home = join(KLI_DIR, "runbooks");
  const opened = options.file ? resolve(root, options.file) : undefined;
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
  const fail = (e: unknown, status = 400) => json({ error: (e as Error).message }, status);
  /** One trace for what the page tries and runs, as the stackbuilder's tests: surface "builder". */
  let trace: ReturnType<Core["trace"]> | undefined;
  const builderTrace = () => (trace ??= core.trace("builder"));

  // ---------- where the page may read and write: runbooks under the folder, in ~/.kli/runbooks, and the one opened

  const allowed = (abs: string) => isRunbookFile(abs) && (abs.startsWith(root + sep) || abs.startsWith(home + sep) || abs === opened);
  const fileOf = (given: unknown): string => {
    if (typeof given !== "string" || !given) throw new Error("which runbook? (a path)");
    const abs = given.startsWith("~/") ? join(homedir(), given.slice(2)) : resolve(root, given);
    if (!allowed(abs)) throw new Error(`${given}: the page opens the .runbook and .rb files of ${shown(root)} and of ~/.kli/runbooks`);
    return abs;
  };
  const shown = (abs: string) => (abs.startsWith(root + sep) ? relative(root, abs) : abs.startsWith(homedir()) ? "~" + abs.slice(homedir().length) : abs);

  /**
   * A .rb in a folder that is not only the runbooks' is Ruby's as often: it is listed when it is in a runbooks/ folder
   * or reads as one (a main() with a type of the language before it).
   */
  const runbookHere = (rel: string, abs: string): boolean => {
    if (!rel.endsWith(".rb") || /(^|\/)runbooks\//.test(rel)) return true;
    try {
      return statSync(abs).size <= 512 * 1024 && looksLikeRunbook(readFileSync(abs, "utf8"));
    } catch {
      return false;
    }
  };

  function files(): string[] {
    const out = new Set<string>();
    if (opened) out.add(opened);
    for (const f of new Bun.Glob("**/*.{runbook,rb}").scanSync({ cwd: root, onlyFiles: true, followSymlinks: false })) {
      if (/(^|\/)(node_modules|\.git|dist)\//.test(f) || !runbookHere(f, join(root, f))) continue;
      out.add(join(root, f));
      if (out.size > 300) break;
    }
    if (existsSync(home)) for (const f of new Bun.Glob("*.{runbook,rb}").scanSync({ cwd: home })) out.add(join(home, f));
    return [...out].map(shown);
  }

  // ---------- the engine, with what the config knows of the folder

  const contexts = new Map<string, LangContext>();
  const disk: RunbookLoader = (path, from) => {
    const file = resolve(dirname(from), path);
    return existsSync(file) ? { file, source: readFileSync(file, "utf8") } : undefined;
  };
  const context = (abs: string) => {
    const dir = dirname(abs);
    let c = contexts.get(dir);
    if (!c) contexts.set(dir, (c = langContext(core, dir, disk)));
    return c;
  };
  const analysis = (abs: string, source: unknown): Analysis => {
    if (typeof source !== "string") throw new Error("no text to read");
    return analyze(source, abs, context(abs));
  };

  /** What the page shows of a point: where it is, what it asks, who answers, what it cites, its last measures. */
  function pointView(a: Analysis, p: Point, measures: Map<number, string>) {
    const m = p.marker;
    const base = { from: m.span.start, to: m.span.end, line: m.span.line, label: markerLabel(p, a.source, 60), where: p.where, ...(measures.has(m.span.line) && { measure: measures.get(m.span.line) }) };
    if (m.kind === "call") return { ...base, kind: "call" as const, token: "runbook", who: "runbook", model: p.runbook!.file, points: p.runbook!.points };
    const refs = m.parts.flatMap((x) => ("ref" in x ? [x.ref] : []));
    const inline = m.parts.flatMap((x) => ("inline" in x ? [`\${${a.source.slice(x.inline.span.start, x.inline.span.end)}}`] : []));
    return {
      ...base,
      kind: m.kind === "task" ? ("task" as const) : ("question" as const),
      token: tokenLabel(p.token),
      who: p.who,
      model: pointModel(a, p) ?? null,
      // a vote's models: the question is tried in each of them, side by side
      ...(p.voters && { models: pointModels(a, p) }),
      free: !!m.free,
      refs: [...new Set(refs)],
      inline,
      ...(m.kind === "ask" && { examples: m.examples.map((x) => ({ input: x.input, answer: x.answer })), think: !!m.think, choice: !!m.from, ...(m.thread && { thread: m.thread.name }) }),
    };
  }

  function analyzed(abs: string, source: unknown) {
    const a = analysis(abs, source);
    const last = lastRun(core.sessionsDir, abs);
    const lensList = lenses(last);
    const measures = new Map(lensList.map((l) => [l.line, l.text]));
    const main = a.checked?.main;
    return {
      problems: a.problems.map((p) => ({ from: p.start, to: p.end, line: a.lines.at(p.start).line, message: p.message })),
      points: (a.checked?.points ?? []).map((p) => pointView(a, p, measures)),
      marks: highlights(a).filter((h) => h.kind === "question" || h.kind === "task"),
      flow: a.checked ? flowOf(a) : { nodes: [], edges: [] },
      lenses: lensList,
      last: last ? { when: last.when, session: last.session } : null,
      params: main ? main.params.map((p) => ({ name: p.name, type: p.type.name, ...(p.default && { default: a.source.slice(p.default.span.start, p.default.span.end) }) })) : [],
      who: a.who,
    };
  }

  // ---------- trying one question, with the request kli run sends

  async function tryMarker(body: { path?: string; source?: string; at?: number; values?: Record<string, string>; models?: string[] }, signal: AbortSignal) {
    const abs = fileOf(body.path);
    const a = analysis(abs, body.source);
    if (!a.checked) throw new Error(a.problems[0]?.message ?? "the runbook does not read");
    const p = a.checked.points.find((x) => x.marker.kind === "ask" && x.marker.span.start === body.at);
    if (!p) throw new Error("no question there: try a ?(\"…\") or a text alone in a condition");
    const e = p.marker as Ask;
    const values = body.values ?? {};
    let question = "";
    const vars: [string, string][] = [];
    for (const part of e.parts) {
      if ("text" in part) question += part.text;
      else if ("ref" in part) {
        question += `$${part.ref}`;
        if (!vars.some(([n]) => n === part.ref)) vars.push([part.ref, values[part.ref] ?? ""]);
      } else question += values[`\${${a.source.slice(part.inline.span.start, part.inline.span.end)}}`] ?? "";
    }
    let tokenOf: Token = a.checked.tokens.get(e)!;
    if (e.from) {
      const items = (values.options ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
      if (!items.length) throw new Error("from a list: write the options it chooses from, one per line");
      tokenOf = { kind: "choice", options: items };
    }
    const cited = vars[0]?.[0];
    const examples = e.examples.map((x): [string, string] => [exampleQuestion(question, cited, x.input), x.answer]);
    const words = tokenOf.kind !== "text" && tokenOf.kind !== "json";
    const skills = a.checked.skills.filter((s) => !words || s.decisions).map((s) => skillBlock(s.name, s.text)).join("\n");
    const request: AskRequest = { question, vars, examples, token: tokenOf, ...(skills && { skills }), ...(e.think && { think: "cot" as const }) };
    const models = (body.models?.length ? body.models : pointModels(a, p)).slice(0, 6);
    if (!models.length) throw new Error("no model to ask: choose one");
    const sink = builderTrace().tagged({ runbook: runbookName(a.program!.file), line: e.span.line });
    const results = await Promise.all(
      models.map(async (model) => {
        if (model.startsWith(STACK)) return { model, error: "a stack is tried in the stackbuilder" };
        let ref = model;
        try {
          ref = core.router.target(model).ref;
        } catch (err) {
          return { model, error: (err as Error).message };
        }
        const d = await decide(core.router, sink, request, { model: ref, fallback: [], temperature: 0, signal });
        return { model: d.model, value: d.value ?? null, raw: d.raw, asked: d.asked, ms: d.ms, retried: d.retried, inputTokens: d.inputTokens, outputTokens: d.outputTokens, costUsd: d.costUsd, ...(d.thought && { thought: true }), ...(d.error && { error: d.error }) };
      }),
    );
    return { token: tokenLabel(tokenOf), refs: vars.map(([n]) => n), results };
  }

  // ---------- running the runbook, as kli run runs it

  const run = async (req: Request): Promise<Response> => {
    let body: { path?: string; source?: string; args?: Record<string, string>; mode?: string };
    let abs: string;
    let a: Analysis;
    try {
      body = (await req.json()) as typeof body;
      abs = fileOf(body.path);
      a = analysis(abs, body.source);
      if (!a.checked || a.problems.length) throw new Error(`fix the problems first: ${a.problems[0]?.message ?? "the runbook does not read"}`);
    } catch (e) {
      return fail(e);
    }
    const mode = (MODES as readonly string[]).includes(body.mode ?? "") ? (body.mode as (typeof MODES)[number]) : "default";
    const encoder = new TextEncoder();
    let open = true;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (o: unknown) => {
          if (!open) return;
          try {
            controller.enqueue(encoder.encode(JSON.stringify(o) + "\n"));
          } catch {
            open = false;
          }
        };
        const tick = setInterval(() => send({ type: "tick" }), 5000);
        const workspace = new Workspace(root);
        workspace.mode = mode;
        workspace.alone = "the runbookbuilder has no one to ask";
        workspace.editsWay = "choose acceptEdits to let file edits through (as kli run --permission-mode)";
        const t = builderTrace();
        try {
          const values = mainArguments(a.checked!.main!, body.args ?? {});
          const runner = new RunbookRunner(a.checked!, { router: core.router, trace: t, workspace, config: core.config, signal: req.signal, check: runbookChecks(core.config, core.router, root), onEvent: (e) => send(e) });
          send({ type: "run", session: t.id, name: runner.name });
          const r = await runner.run(values, body.args ?? {});
          send({
            type: "result",
            ok: r.ok,
            ...(r.interrupted && { interrupted: true }),
            ...(r.value !== undefined && { value: r.value }),
            ...(r.error && { error: { message: r.error.message, ...(r.error.at && { line: r.error.at.line }), ...(r.error.where && { file: shown(r.error.where.file) }) } }),
            ms: r.ms,
            inferences: r.inferences,
            inputTokens: r.inputTokens,
            outputTokens: r.outputTokens,
            costUsd: r.costUsd,
            lines: r.lines,
            session: t.id,
          });
        } catch (e) {
          send({ type: "result", ok: false, error: { message: (e as Error).message, ...(e instanceof RunbookError && e.at && { line: e.at.line }) } });
        } finally {
          clearInterval(tick);
          await workspace.close();
          if (open) controller.close();
          open = false;
        }
      },
      cancel() {
        open = false;
      },
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
  };

  // ---------- the server

  const guard = (req: Request, key = req.headers.get("x-kli-token")): Response | undefined => {
    const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return json({ error: "this page answers on 127.0.0.1 only" }, 403);
    if (key !== token) return json({ error: "open the address kli printed: it carries the page's key" }, 403);
  };
  const api =
    (handler: (req: Request) => Response | Promise<Response>) =>
    async (req: Request): Promise<Response> => {
      const refused = guard(req);
      if (refused) return refused;
      try {
        return await handler(req);
      } catch (e) {
        return fail(e);
      }
    };
  const body = async <T>(req: Request) => (await req.json()) as T;

  const goodbye = new Goodbye();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    development: false,
    idleTimeout: 60,
    websocket: goodbye.websocket,
    routes: {
      "/": page,
      // open while the page is; a browser sends no headers of ours with it, so the key goes in the address
      "/api/alive": (req, server) => {
        const refused = guard(req, new URL(req.url).searchParams.get("t"));
        if (refused) return refused;
        return server.upgrade(req) ? undefined : json({ error: "a WebSocket goes here" }, 400);
      },
      "/api/state": {
        GET: api(() => {
          let model: string | undefined;
          try {
            model = core.defaultModel();
          } catch {
            model = undefined;
          }
          const list = files();
          return json({ root: root.startsWith(homedir()) ? "~" + root.slice(homedir().length) : root, files: list, open: opened ? shown(opened) : (list[0] ?? null), models: configModels(core.config), model: model ?? null, modes: MODES });
        }),
      },
      "/api/file": {
        GET: api((req) => {
          const abs = fileOf(new URL(req.url).searchParams.get("path"));
          if (!existsSync(abs)) return json({ error: `${shown(abs)} is not there` }, 404);
          return json({ path: shown(abs), source: readFileSync(abs, "utf8"), mtime: statSync(abs).mtimeMs });
        }),
        PUT: api(async (req) => {
          const b = await body<{ path?: string; source?: string; mtime?: number }>(req);
          const abs = fileOf(b.path);
          if (typeof b.source !== "string") throw new Error("no text to save");
          if (existsSync(abs)) {
            const now = statSync(abs).mtimeMs;
            // changed outside since the page read it: the page decides, with what is on the disk
            if (b.mtime !== undefined && b.mtime !== now) return json({ error: `${shown(abs)} changed outside the page`, source: readFileSync(abs, "utf8"), mtime: now }, 409);
            copyFileSync(abs, `${abs}.bak`);
          }
          // a new runbook in runbooks/, say, which may not be there yet
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, b.source);
          contexts.clear();
          options.onSave?.(shown(abs));
          return json({ path: shown(abs), mtime: statSync(abs).mtimeMs });
        }),
      },
      "/api/analyze": {
        POST: api(async (req) => {
          const b = await body<{ path?: string; source?: string }>(req);
          return json(analyzed(fileOf(b.path), b.source));
        }),
      },
      "/api/complete": {
        POST: api(async (req) => {
          const b = await body<{ path?: string; source?: string; at?: number }>(req);
          const abs = fileOf(b.path);
          return json(complete(analysis(abs, b.source), b.at ?? 0, context(abs)));
        }),
      },
      "/api/hover": {
        POST: api(async (req) => {
          const b = await body<{ path?: string; source?: string; at?: number }>(req);
          const abs = fileOf(b.path);
          return json(hover(analysis(abs, b.source), b.at ?? 0, lastRun(core.sessionsDir, abs)) ?? null);
        }),
      },
      "/api/definition": {
        POST: api(async (req) => {
          const b = await body<{ path?: string; source?: string; at?: number }>(req);
          const abs = fileOf(b.path);
          const d = definition(analysis(abs, b.source), b.at ?? 0, context(abs));
          if (!d) return json(null);
          // a runbook the page can open is opened there; anything else is said by its path
          return json({ path: allowed(d.file) ? shown(d.file) : d.file.replace(homedir(), "~"), line: d.start.line, col: d.start.col, here: d.file === abs, opens: allowed(d.file) });
        }),
      },
      "/api/asked": {
        GET: api((req) => {
          const q = new URL(req.url).searchParams;
          return json(lastAsked(core.sessionsDir, fileOf(q.get("path")), Number(q.get("line"))) ?? null);
        }),
      },
      "/api/try": { POST: api(async (req) => json(await tryMarker(await body(req), req.signal))) },
      "/api/run": { POST: (req) => guard(req) ?? run(req) },
    },
    fetch: () => new Response("not found", { status: 404 }),
  });
  return {
    url: `http://127.0.0.1:${server.port}/?t=${token}`,
    stop: async () => {
      await goodbye.say();
      await server.stop(true);
    },
  };
}
