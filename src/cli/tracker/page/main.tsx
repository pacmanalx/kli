import { memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Mark as Asked, Step, Turn } from "../../../core/turns.ts";
import type { JobOutput, LiveAsk, LiveJob, LiveJobs, LiveState, LiveTerminal } from "../live.ts";
import { keysOf, menuDoes, menuWith, typedIn, type Menu as Mentioning, type MenuKey, type Typed, type Written } from "../../mention-text.ts";
import { fold, places, QUERY_MAX, QUERY_MIN, type Found, type Hit } from "../search.ts";
import type { Mentions, TrackerMessage } from "../server.ts";
import { Code, Markdown } from "./markdown.tsx";
import { Stage } from "./stage.tsx";
import { askedLines, at, average, brief, clickKeys, color, count, folderName, jobStatus, menuParts, nameParts, opensMenu, paint, pieces, readInput, recall, secs, seen, short, tabTitle, terminalKey, themeCookie, themeIn, THEMES, tint, toolName, type Recall, type Sample, type Shown, type Theme } from "./view.ts";

/** The tracker: the open session beside its terminal, live, and each turn to look into. */

const query = new URLSearchParams(location.search);
const token = query.get("t") ?? "";
/** An older session, to read. */
const past = query.get("s");
const headers = { "content-type": "application/json", "x-kli-token": token };

/** Posts to the session; gives why it was not taken, if so. */
async function post(path: string, body: unknown = {}): Promise<string | undefined> {
  try {
    const r = await fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
    return r.ok ? undefined : ((await r.json()) as { error: string }).error;
  } catch {
    return "kli is not answering: is the session still open?";
  }
}

// ---------- the session, as its server tells it ----------

interface Session {
  id: string;
  folder?: string;
  version: string;
  past: boolean;
  turns: Turn[];
  live: LiveState;
  terminal: LiveTerminal;
  texts: Record<string, string>;
  /** The prompts and commands sent, here or in the terminal: what ↑ brings back. */
  sent: string[];
  /** What is in the background; none in an older session. */
  jobs?: LiveJobs;
}
/** ended: Kli left and said so; lost: it stopped answering. */
type Link = { state: "connecting" | "open" | "lost" | "ended"; error?: string };
/** What was seen arriving in each turn, by its start: the trace keeps only each call's total. */
const samples = new Map<number, Sample[]>();

function take(s: Session | undefined, m: TrackerMessage): Session | undefined {
  if (m.type === "hello") {
    paint(m.turns);
    return { id: m.session, folder: m.folder, version: m.version, past: m.past, turns: m.turns, live: m.live, terminal: m.terminal, texts: m.texts, sent: m.sent, jobs: m.jobs };
  }
  if (m.type === "tick" || m.type === "bye" || !s) return s;
  const next = { ...s };
  if (m.turns) {
    next.turns = [...s.turns];
    for (const t of m.turns) next.turns[t.id - 1] = t;
    paint(next.turns);
  }
  if (m.live) next.live = m.live;
  if (m.terminal) next.terminal = m.terminal;
  if (m.jobs) next.jobs = m.jobs;
  if (m.sent) next.sent = [...s.sent, ...m.sent];
  if (m.begin) next.texts = {};
  if (m.text) {
    next.texts = { ...next.texts };
    for (const { node, text } of m.text) next.texts[node] = (next.texts[node] ?? "") + text;
  }
  return next;
}

function useSession(): [Session | undefined, Link] {
  const [session, dispatch] = useReducer(take, undefined);
  const [link, setLink] = useState<Link>({ state: "connecting" });
  useEffect(() => {
    const stop = new AbortController();
    let last: Turn | undefined;
    const hear = (m: TrackerMessage) => {
      if (m.type === "hello") last = m.turns.at(-1);
      if (m.type === "change") {
        for (const t of m.turns ?? []) if (!last || t.id >= last.id) last = t;
        const chars = m.text?.reduce((n, x) => n + x.text.length, 0);
        if (chars && last?.status === "running") {
          if (!samples.has(last.at)) samples.set(last.at, []);
          samples.get(last.at)!.push({ t: (Date.now() - last.at) / 1000, chars });
        }
      }
      dispatch(m);
    };
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const r = await fetch(`/api/events${past ? `?s=${encodeURIComponent(past)}` : ""}`, { headers, signal: stop.signal });
          if (!r.ok) return setLink({ state: "lost", error: ((await r.json()) as { error: string }).error });
          setLink({ state: "open" });
          const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
          let rest = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            const lines = (rest + value).split("\n");
            rest = lines.pop()!;
            for (const l of lines) {
              const m = JSON.parse(l) as TrackerMessage;
              if (m.type === "bye") return setLink({ state: "ended" });
              hear(m);
            }
          }
        } catch {}
        if (stop.signal.aborted) return;
        setLink({ state: "lost" });
        await new Promise((ok) => setTimeout(ok, 2000));
      }
    })();
    return () => stop.abort();
  }, []);
  return [session, link];
}

/** The same function at every draw, that calls the newest: what is memoized does not draw again for it. */
function useSteady<A extends unknown[]>(f: (...args: A) => void): (...args: A) => void {
  const last = useRef(f);
  last.current = f;
  return useMemo(() => (...args: A) => last.current(...args), []);
}

/** The time, again every so often while `on`; `win`: the window it shows in, since a browser slows the clock of a hidden one. */
function useNow(on: boolean, win: Window = window): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = win.setInterval(() => setNow(Date.now()), 100);
    return () => win.clearInterval(id);
  }, [on, win]);
  return on ? Math.max(now, Date.now()) : now;
}

// ---------- the page ----------

function dress(doc: Document, theme: Theme): void {
  if (theme === "system") delete doc.documentElement.dataset.theme;
  else doc.documentElement.dataset.theme = theme;
}

/** A window of its own (the turns', the jobs'): a page of this one, drawn from here, so it knows what this one knows. */
interface Side { body?: HTMLElement; blocked: boolean; open: () => Promise<void> }

/** `down`: how far below the page's top it opens, so one does not cover the other. */
function useSide(theme: Theme, title: string, down = 0): Side {
  const [body, setBody] = useState<HTMLElement>();
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (body) dress(body.ownerDocument, theme);
  }, [body, theme]);
  useEffect(() => {
    if (body) body.ownerDocument.title = title;
  }, [body, title]);
  useEffect(() => {
    const win = body?.ownerDocument.defaultView;
    if (!win) return;
    const close = () => win.close();
    const closed = () => setBody(undefined);
    // without this page it would be a list that does nothing
    addEventListener("pagehide", close);
    win.addEventListener("pagehide", closed);
    return () => {
      removeEventListener("pagehide", close);
      win.removeEventListener("pagehide", closed);
    };
  }, [body]);
  const open = async () => {
    const before = body?.ownerDocument.defaultView;
    if (before && !before.closed) return before.focus();
    const win = window.open("", "_blank", `popup,width=440,height=${Math.min(820, screen.availHeight)},left=${screenX + outerWidth},top=${screenY + down}`);
    setBlocked(!win);
    if (!win) return;
    const doc = win.document;
    doc.title = title;
    doc.documentElement.lang = "en";
    const styles: Promise<unknown>[] = [];
    for (const node of document.querySelectorAll<HTMLElement>("link[rel=stylesheet], style")) {
      const copy = doc.importNode(node, true);
      if (node instanceof HTMLLinkElement) {
        copy.setAttribute("href", node.href);
        styles.push(new Promise((ok) => (copy.onload = copy.onerror = ok)));
      }
      doc.head.append(copy);
    }
    // drawn before its style, the list would scroll to the wrong place
    await Promise.all(styles);
    if (!win.closed) setBody(doc.body);
  };
  return { body, blocked, open };
}

const ENDED = "The session ended in the terminal: you can close this tab.";

function App() {
  const [session, link] = useSession();
  const [theme, setTheme] = useState(() => themeIn(document.cookie));
  const side = useSide(theme, tabTitle("turns", session));
  const jobs = useSide(theme, tabTitle("jobs", session), 60);
  const title = tabTitle("tracker", session);
  useEffect(() => void (document.title = title), [title]);
  const ended = link.state === "ended";
  useEffect(() => {
    if (!ended) return;
    for (const s of [side, jobs]) s.body?.ownerDocument.defaultView?.close();
    // a browser may keep a tab it did not open from a page: then the page stays, and says the session ended
    window.close();
  }, [ended]);
  const wear = (t: Theme) => {
    document.cookie = themeCookie(t);
    dress(document, t);
    setTheme(t);
  };
  // it stays open over a first turn and a /new
  const jobsWindow = jobs.body && session?.jobs && createPortal(<Jobs jobs={session.jobs} lost={link.state !== "open"} win={jobs.body.ownerDocument.defaultView!} />, jobs.body);
  if (session?.turns.length) return <><Tracker session={session} link={link} theme={theme} onTheme={wear} side={side} jobs={jobs} />{jobsWindow}</>;
  return (
    <><div className="empty">
      {side.body && createPortal(<p className="none muted">No turns yet.</p>, side.body)}
      <Name version={session?.version} />
      {session?.folder && <p className="muted" title={session.folder}>{folderName(session.folder)}</p>}
      {ended ? (
        <p>{ENDED}</p>
      ) : !session || (link.state === "lost" && !session.past) ? (
        <p>{link.state === "lost" ? (link.error ?? "Kli is not answering. This page lives while the session is open in the terminal: type /tracker there again.") : "Connecting to the session…"}</p>
      ) : (
        <>
          <p>This session has no turns yet. Ask something in the terminal or here, and it shows up.</p>
          {!session.past && <p><JobsButton jobs={session.jobs} side={jobs} /></p>}
          {!session.past && <Foot session={session} />}
        </>
      )}
    </div>{jobsWindow}</>
  );
}

/** The page's name, with the version of the Kli it belongs to. */
function Name({ version }: { version?: string }) {
  return <span className="name"><b>kli tracker</b>{version && <span className="muted" title={`Kli ${version}, the one open in the terminal`}> {version}</span>}</span>;
}

type Replay = { t: number; playing: boolean; speed: number };

function Tracker({ session, link, theme, onTheme, side, jobs }: { session: Session; link: Link; theme: Theme; onTheme: (t: Theme) => void; side: Side; jobs: Side }) {
  const { turns, live, texts } = session;
  /** null: follow what runs. */
  const [picked, setPicked] = useState<number | null>(null);
  const [replay, setReplay] = useState<Replay | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** The question or task open, in a runbook's turn. */
  const [asked, setAsked] = useState<string | null>(null);
  /** What is searched for; null: the search is closed. */
  const [query, setQuery] = useState<string | null>(null);
  const [hit, setHit] = useState<Hit | null>(null);
  useEffect(() => {
    setPicked(null);
    setReplay(null);
    setOpen(null);
    setAsked(null);
    setQuery(null);
    setHit(null);
  }, [session.id]);

  const newest = turns.at(-1)!;
  const following = picked === null;
  const turn = turns[(picked ?? newest.id) - 1] ?? newest;
  const running = turn.status === "running";
  const now = useNow(turns.some((t) => t.status === "running") && link.state === "open");
  const t = running ? Math.max(turn.dur, (now - turn.at) / 1000) : (replay?.t ?? turn.dur);
  // the tools at work are not in the trace until they end
  const whole = useMemo<Step[]>(() => {
    if (!running || turn.kind === "runbook") return turn.steps;
    return [...turn.steps, ...live.tools.map((x): Step => ({ id: `live${x.id}`, kind: "tool", name: x.name, detail: x.detail, ...(x.node && { node: x.node }), start: Math.max(0, (x.started - turn.at) / 1000), dur: 0, ok: true, running: true }))];
  }, [turn, running, live.tools]);
  const steps = useMemo(() => at(whole, t), [whole, t]);
  const waiting = turn === newest && live.busy && live.asking !== undefined;
  const lastTool = turn.steps.reduce((m, s) => (s.kind === "tool" ? Math.max(m, s.start) : m), -1);
  const toolNow = steps.some((s) => s.running && s.kind === "tool");
  const answering = running
    ? !toolNow && seen(samples.get(turn.at) ?? [], t) > 0
    : t < turn.dur && !toolNow && t > lastTool && steps.some((s) => s.running && s.kind === "model");

  const pick = (id: number | null) => {
    setPicked(id === newest.id ? null : id);
    setReplay(null);
    setOpen(null);
    setAsked(null);
    setHit(null);
  };
  /** Shows where a hit is. The newest turn stays too: the next one does not take the page from who is reading. */
  const go = (h: Hit) => {
    setPicked(h.turn);
    setReplay(null);
    setOpen(h.kind === "step" ? h.id! : null);
    setAsked(h.kind === "mark" ? h.id! : null);
    setHit({ ...h });
  };
  const seek = () => {
    if (query === null) setQuery("");
    else document.querySelector<HTMLInputElement>(".find input")?.select();
  };
  const unseek = () => (setQuery(null), setHit(null));
  const page = useRef<HTMLDivElement>(null);
  useFound(page, query, hit);
  const play = () => setReplay((r) => (r?.playing ? { ...r, playing: false } : { t: !r || r.t >= turn.dur ? 0 : r.t, playing: true, speed: r?.speed ?? 4 }));
  useEffect(() => {
    if (!replay?.playing) return;
    let last = performance.now();
    const id = setInterval(() => {
      const n = performance.now();
      const dt = (n - last) / 1000;
      last = n;
      setReplay((r) => r && (r.t + dt * r.speed >= turn.dur ? { ...r, t: turn.dur, playing: false } : { ...r, t: r.t + dt * r.speed }));
    }, 40);
    return () => clearInterval(id);
  }, [replay?.playing, turn.dur]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (searchKey(e)) return e.preventDefault(), seek();
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && turn.id > 1) pick(turn.id - 1);
      else if (e.key === "ArrowRight" && turn.id < newest.id) pick(turn.id + 1);
      else if (e.key === " " && tag !== "BUTTON" && !running) (e.preventDefault(), play());
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });

  const moving = (running && !waiting && link.state === "open") || !!replay?.playing;
  return (
    <div className="app">
      <header className="top">
        <Name version={session.version} />
        <span className="grow muted" title={`${session.folder ? `${session.folder}\n` : ""}session ${session.id}`}>{session.folder ? folderName(session.folder) : "folder not kept"} · {session.id}</span>
        {(side.blocked || jobs.blocked) && <span className="s-warn" role="status">The browser blocked the window: allow pop-ups here</span>}
        <button className="btn" aria-expanded={query !== null} onClick={() => (query === null ? seek() : unseek())} title={`Search the whole session (${MAC ? "⌘K" : "Ctrl+K"})`}>Search</button>
        <button className="btn" onClick={side.open} title="Every prompt of the session, in a window of its own">Turns</button>
        <JobsButton jobs={session.jobs} side={jobs} />
        <select className="btn" aria-label="Colors" title="Colors" value={theme} onChange={(e) => onTheme(e.target.value as Theme)}>
          {Object.entries(THEMES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        {link.state === "ended" ? (
          <span className="muted" role="status">{ENDED}</span>
        ) : session.past ? (
          <span className="muted">older session</span>
        ) : link.state !== "open" ? (
          <span className="s-bad" role="status">✕ kli is not answering</span>
        ) : (
          <button className={`btn live ${following ? "on" : ""} ${live.busy ? "busy" : ""}`} aria-pressed={following} onClick={() => pick(null)} title="Follow the terminal">
            <i />
            {following ? "Following" : live.busy ? "Back to live" : "Latest"}
          </button>
        )}
      </header>
      <Gauges turn={turn} t={t} steps={steps} turns={turns} />
      <div>
        <Trail turns={turns} current={turn.id} now={now} onPick={pick} />
        {query !== null && <Search key={session.id} query={query} rev={`${turns.length} ${turns.filter((x) => x.status === "running").length}`} onQuery={setQuery} onGo={go} onClose={unseek} />}
      </div>
      <div className="turn" key={session.id} ref={page}>
        {/* these stay in view: only what is under them scrolls */}
        <div className="pinned">
          <div className="stage">
            <Stage turn={turn} t={t} steps={steps} moving={moving} waiting={waiting} answering={answering} onPick={setOpen} />
            <div className="player">
              {running ? (
                <span className="time">{waiting ? `Waiting for you: ${live.asking}` : `Live, ${secs(t)}`}</span>
              ) : (
                <>
                  <button className="btn" disabled={turn.dur <= 0} onClick={play}>{replay?.playing ? "Pause" : "Replay"}</button>
                  <input type="range" aria-label="Time in the turn" min={0} max={Math.max(turn.dur, 0.05)} step="any" value={t} onChange={(e) => setReplay({ t: Number(e.target.value), playing: false, speed: replay?.speed ?? 4 })} />
                  <span className="time">{secs(t)} / {secs(turn.dur)}</span>
                  <button className="btn" title="Replay speed" onClick={() => setReplay({ t, playing: replay?.playing ?? false, speed: ({ 1: 4, 4: 16, 16: 60 } as Record<number, number>)[replay?.speed ?? 4] ?? 1 })}>{replay?.speed ?? 4}×</button>
                </>
              )}
            </div>
          </div>
          <section className="q">
            <Prompt turn={turn} whole={hit?.kind === "prompt" && hit.turn === turn.id} />
            <Byline turn={turn} />
          </section>
        </div>
        <main className="scroll">
          <div className="col">
            <div className="work">
              {turn.marks && <Questions key={`q${turn.at}`} turn={turn} t={t} total={running ? Math.max(t, 1) : Math.max(turn.dur, 0.1)} open={asked} onOpen={setAsked} onStep={setOpen} />}
              <Waterfall key={turn.id} turn={turn} steps={steps} total={running ? Math.max(t, 1) : Math.max(turn.dur, 0.1)} t={t} open={open} onOpen={setOpen} />
            </div>
            <section className="a">
              <h2>Answer</h2>
              <Answer turn={turn} texts={turn === newest ? texts : {}} early={!running && t < turn.dur} />
            </section>
          </div>
        </main>
      </div>
      {!session.past && link.state !== "ended" && <Foot session={session} />}
      {side.body && createPortal(<TurnList key={session.id} turns={turns} current={turn.id} now={now} onPick={pick} />, side.body)}
    </div>
  );
}

// ---------- what runs in the background ----------

/** Not in an older session: nothing runs there. */
function JobsButton({ jobs, side }: { jobs?: LiveJobs; side: Side }) {
  if (!jobs) return null;
  const running = jobs.list.filter((j) => j.state === "running").length;
  return <button className="btn" onClick={side.open} title="The commands, CLI agents and runbooks in the background, in a window of their own">Jobs{running > 0 && <b className="n"> {running}</b>}</button>;
}

/** Ctrl+B, here: only while there is something to send. */
function ToBackground({ sendable, onNote }: { sendable?: string; onNote: (n: string) => void }) {
  if (!sendable) return null;
  return <button className="btn" title={`Ctrl+B in the terminal: ${sendable} goes on in the background`} onClick={async () => onNote((await post("/api/background")) ?? "")}>Send to background</button>;
}

const STATE: Record<LiveJob["state"], [string, string]> = { running: ["●", "s-warn"], ok: ["✓", "s-ok"], stopped: ["■", "s-warn"], failed: ["✕", "s-bad"] };
const JobMark = ({ state }: { state: LiveJob["state"] }) => <span className={`${STATE[state][1]} ${state === "running" ? "beat" : ""}`} aria-label={state}>{STATE[state][0]}</span>;

/** What the jobs' window has: the list, or the one that is open. Kli lists and stops them, as /jobs does. */
function Jobs({ jobs: { list, sendable }, lost, win }: { jobs: LiveJobs; lost: boolean; win: Window }) {
  const [open, setOpen] = useState<string>();
  /** Told to stop, and not ended yet. */
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const [sure, setSure] = useState(false);
  const [note, setNote] = useState("");
  const running = list.filter((j) => j.state === "running");
  const now = useNow(running.length > 0 && !lost, win);
  const job = list.find((j) => j.id === open);
  const stop = async (id: string) => {
    setSure(false);
    setNote("");
    const ids = id === "all" ? running.map((j) => j.id) : [id];
    setStopping((s) => new Set([...s, ...ids]));
    const no = await post("/api/job/stop", { id });
    if (!no) return;
    setNote(no);
    setStopping((s) => new Set([...s].filter((x) => !ids.includes(x))));
  };
  const stopOf = (j: LiveJob) => j.state === "running" && <button className="btn" disabled={lost || stopping.has(j.id)} aria-label={`Stop ${j.id}`} onClick={() => stop(j.id)}>{stopping.has(j.id) ? "Stopping…" : "Stop"}</button>;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      setSure(false);
      setOpen(undefined);
    };
    win.addEventListener("keydown", key);
    return () => win.removeEventListener("keydown", key);
  }, [win]);
  useEffect(() => {
    if (!running.length) setSure(false);
  }, [!running.length]);
  const said = lost ? "kli is not answering" : note;
  return (
    <div className="jobs">
      {job ? <JobOpen key={job.id} job={job} now={now} lost={lost} win={win} stop={stopOf(job)} onBack={() => setOpen(undefined)} /> : (
        <>
          <header>
            <span className="grow">{running.length ? `${running.length} running` : "Nothing running"}</span>
            <ToBackground sendable={lost ? undefined : sendable} onNote={setNote} />
            {running.length > 1 && !sure && <button className="btn" disabled={lost} onClick={() => setSure(true)}>Stop all</button>}
          </header>
          {sure && (
            <div className="sure" role="alertdialog" aria-label="Stop all">
              <span>Stop the {running.length} that are running?</span>
              <button className="btn primary" autoFocus onClick={() => stop("all")}>Stop them</button>
              <button className="btn" onClick={() => setSure(false)}>Keep them</button>
            </div>
          )}
          <div className="list">
            {!list.length && <p className="none muted">Nothing in the background. The model starts commands there, and Ctrl+B in the terminal, or “Send to background” here, sends what is at work.</p>}
            {list.map((j) => (
              <div key={j.id} className={`job ${j.state}`}>
                <button className="open" title={j.what} onClick={() => setOpen(j.id)}>
                  <span><JobMark state={j.state} /> <b>{j.id}</b> <span className="when">{jobStatus(j, now)}</span></span>
                  <span className={`what ${j.kind === "command" ? "mono" : ""}`}>{j.what}</span>
                  {j.asked && <span className="asks">› {j.asked}</span>}
                  {!!j.tail.length && <span className="tail">{j.tail.map((l, i) => <span key={i}>{l}</span>)}</span>}
                </button>
                {stopOf(j)}
              </div>
            ))}
          </div>
        </>
      )}
      {said && <div className={`foot ${lost ? "s-bad" : "muted"}`} role="status">{said}</div>}
    </div>
  );
}

/** How often what a job prints is asked for, while it is open. */
const JOB_MS = 500;

/** The older way to copy, which asks for no permission: from a field that is selected. */
function copyOld(doc: Document, text: string): boolean {
  const back = doc.activeElement as HTMLElement | null;
  const field = doc.createElement("textarea");
  field.value = text;
  field.style.cssText = "position:fixed;opacity:0";
  doc.body.append(field);
  field.select();
  const ok = doc.execCommand("copy");
  field.remove();
  back?.focus();
  return ok;
}

/** One job with its output, as it comes: the view follows the end until it is scrolled up. */
function JobOpen({ job, now, lost, win, stop, onBack }: { job: LiveJob; now: number; lost: boolean; win: Window; stop: React.ReactNode; onBack: () => void }) {
  const [got, setGot] = useState<JobOutput>();
  const [note, setNote] = useState("");
  const [follows, setFollows] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<JobOutput>(undefined);
  const running = job.state === "running";
  // the start of a long output goes as more comes: what is being read would move, so it waits
  const held = !follows && !!got?.cut;
  useEffect(() => {
    if (lost || held) return;
    let on = true;
    let timer = 0;
    const ask = async () => {
      try {
        const r = await fetch(`/api/job?id=${job.id}&have=${last.current?.version ?? ""}`, { headers });
        const x = (await r.json()) as JobOutput & { error?: string };
        if (!on) return;
        if (!r.ok) return setNote(x.error ?? "");
        if (x.version !== last.current?.version) setGot((last.current = x));
      } catch {} // the page says when Kli does not answer
      if (on && running) timer = win.setTimeout(ask, JOB_MS);
    };
    void ask();
    return () => {
      on = false;
      win.clearTimeout(timer);
    };
  }, [job.id, running, lost, held, win]);
  useLayoutEffect(() => {
    if (follows) box.current!.scrollTop = box.current!.scrollHeight;
  }, [got, follows]);
  const copy = async () => {
    const text = [...(got?.rows?.map((r) => pieces(r).map((p) => p.text).join("")) ?? []), ...(got?.text ? [got.text] : [])].join("\n");
    try {
      await win.navigator.clipboard.writeText(text);
      setNote("Copied");
    } catch {
      setNote(copyOld(win.document, text) ? "Copied" : "The browser did not let it copy");
    }
  };
  const empty = got && !got.text?.trim() && !got.rows?.length;
  return (
    <>
      <header>
        <button className="btn" autoFocus onClick={onBack} title="Back to the list (Esc)">‹ Jobs</button>
        <span className="grow"><JobMark state={job.state} /> <b>{job.id}</b> <span className="when">{jobStatus(job, now)}</span></span>
        <span className="muted" role="status">{note}</span>
        <button className="btn" disabled={!got || empty} onClick={copy} title="Copies what is shown here">Copy</button>
        {stop}
      </header>
      <div className="about">
        <div className={job.kind === "command" ? "mono" : ""}>{job.what}</div>
        {job.asked && <div className="asks">› {job.asked}</div>}
      </div>
      <div className="out" ref={box} tabIndex={0} role="log" aria-label={`Output of ${job.id}`} onScroll={(e) => { const b = e.currentTarget; setFollows(b.scrollHeight - b.scrollTop - b.clientHeight < 12); }}>
        {got?.cut && <p className="muted">The start is not here: it is too long.</p>}
        {empty && <p className="muted">{job.kind === "agent" ? (running ? "Nothing said yet: what it says comes when its turn ends." : "It said nothing more.") : running ? "Nothing printed yet." : "It printed nothing."}</p>}
        {!!got?.rows?.length && <div className="tree"><Rows rows={got.rows} /></div>}
        {got?.text && (got.markdown ? <div className="answer"><Markdown text={got.text} /></div> : <div className="text">{got.text}</div>)}
      </div>
      {!follows && running && <div className="foot"><button className="btn" onClick={() => setFollows(true)}>↓ Follow the end</button>{held && <span className="muted"> Paused while you read</span>}</div>}
    </>
  );
}

// ---------- the search ----------

const MAC = /Mac/.test(navigator.platform);
/** Ctrl+K erases to the end of the line in a Mac's text fields: there it is Command. */
const searchKey = (e: KeyboardEvent) => e.key.toLowerCase() === "k" && !e.altKey && !e.shiftKey && (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);

/** Searches every text of the session, in Kli: what went in and out of the steps is not on the page. `rev`: it searches again when it changes. */
function Search({ query, rev, onQuery, onGo, onClose }: { query: string; rev: string; onQuery: (q: string) => void; onGo: (h: Hit) => void; onClose: () => void }) {
  const [found, setFound] = useState<Found & { q: string }>();
  const [error, setError] = useState("");
  const [on, setOn] = useState(-1);
  const box = useRef<HTMLElement>(null);
  const q = query.trim();
  const enough = q.length >= QUERY_MIN;
  useEffect(() => setOn(-1), [q]);
  useEffect(() => {
    setError("");
    if (!enough) return setFound(undefined);
    const stop = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(`/api/search?q=${encodeURIComponent(q)}${past ? `&s=${encodeURIComponent(past)}` : ""}`, { headers, signal: stop.signal });
        const got = (await r.json()) as Found & { error?: string };
        if (stop.signal.aborted) return;
        if (r.ok) setFound({ ...got, q });
        else setError(got.error ?? "the search failed");
      } catch {
        if (!stop.signal.aborted) setError("kli is not answering");
      }
    }, 150);
    return () => (clearTimeout(timer), stop.abort());
  }, [q, enough, rev]);
  useEffect(() => {
    box.current?.querySelector(".hits .on")?.scrollIntoView({ block: "nearest" });
  }, [on]);
  // the hits of what was typed before are not this query's
  const hits = found?.q === q ? found.hits : [];
  const go = (i: number) => {
    const h = hits[i];
    if (h) (setOn(i), onGo(h));
  };
  const said = error || (!enough ? "" : found?.q !== q ? "…" : !found.total ? "Nothing found" : `${found.total > hits.length ? `the newest ${hits.length} of ` : ""}${found.total} ${found.total === 1 ? "place" : "places"} in ${found.turns} ${found.turns === 1 ? "turn" : "turns"}`);
  return (
    <section className="find" role="search" ref={box} onKeyDown={(e) => {
      if (e.nativeEvent.isComposing) return;
      // Esc closes the search, and stops nothing in the session
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowDown") go(Math.min(on + 1, hits.length - 1));
      else if (e.key === "ArrowUp") go(Math.max(on - 1, 0));
      else if (e.key === "Enter" && e.target instanceof HTMLInputElement) go(Math.max(on, 0));
      else return;
      e.preventDefault();
      e.stopPropagation();
    }}>
      <div className="line">
        <input type="search" autoFocus aria-label="Search the session" placeholder="Search prompts, answers, and what went in and out of each step" maxLength={QUERY_MAX} spellCheck={false} value={query} onChange={(e) => onQuery(e.target.value)} />
        <span className={error ? "s-bad" : "muted"} role="status">{said}</span>
        <button className="btn" aria-label="Close the search" onClick={onClose}>✕</button>
      </div>
      {!!hits.length && (
        <div className="hits">
          {hits.map((h, i) => (
            <button key={`${h.turn} ${h.kind} ${h.id ?? i}`} className={i === on ? "on" : ""} aria-current={i === on} onClick={() => go(i)}>
              <b>{h.turn}</b>
              <span className="where" title={h.title}>{h.title}</span>
              <span className="text">{h.before}<mark>{h.match}</mark>{h.after}</span>
              <small>{h.times > 1 ? `×${h.times}` : ""}</small>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

// Bun's bundler does not know ::highlight, so this rule is not in style.css
if ("highlights" in CSS) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync("::highlight(found) { background-color: color-mix(in srgb, var(--warn) 38%, transparent); }");
  document.adoptedStyleSheets.push(sheet);
}

/** Where a hit is on the page. */
const SPOT: Record<Hit["kind"], string> = { prompt: ".q .ask", answer: ".a .answer", error: ".a .error", step: ".steps .detail", mark: ".asked .detail" };

/** Paints what is searched for in the turn on the page, and brings the hit into view, in a long output too. */
function useFound(page: React.RefObject<HTMLElement | null>, query: string | null, hit: Hit | null): void {
  const wanted = useRef<{ hit: Hit; until: number }>(undefined);
  useEffect(() => {
    // what went in and out comes after the step opens
    wanted.current = hit ? { hit, until: Date.now() + 3000 } : undefined;
  }, [hit]);
  useEffect(() => {
    const q = fold((query ?? "").normalize("NFC").trim());
    const el = page.current;
    // a browser without it (Firefox before 140) still goes to the place
    const paints = "highlights" in CSS;
    if (!el || q.length < QUERY_MIN) return;
    const draw = () => {
      const all: Range[] = [];
      for (const box of el.querySelectorAll(".q .ask, .answer, .error, .detail")) {
        const ranges = rangesIn(box, q);
        all.push(...ranges);
        const w = wanted.current;
        if (!w || !ranges.length || !box.matches(SPOT[w.hit.kind])) continue;
        wanted.current = undefined;
        if (Date.now() < w.until) show(ranges[0]!);
      }
      if (paints) CSS.highlights.set("found", new Highlight(...all));
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => void (timer ??= setTimeout(() => ((timer = undefined), draw()), 120));
    const watch = new MutationObserver(soon);
    watch.observe(el, { childList: true, subtree: true, characterData: true });
    soon();
    return () => {
      clearTimeout(timer);
      watch.disconnect();
      if (paints) CSS.highlights.delete("found");
    };
  }, [query, hit]);
}

/** The query in what an element says, even when it is cut in pieces by its colors. */
function rangesIn(box: Element, q: string): Range[] {
  const nodes: { node: Text; from: number }[] = [];
  let text = "";
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    nodes.push({ node: n, from: text.length });
    text += n.data;
  }
  let k = 0;
  /** The node an index is in; they come in order. */
  const find = (i: number) => {
    while (k + 1 < nodes.length && nodes[k + 1]!.from <= i) k++;
    return nodes[k]!;
  };
  return places(text, q).map((i) => {
    const range = document.createRange();
    const a = find(i);
    range.setStart(a.node, i - a.from);
    const b = find(i + q.length - 1);
    range.setEnd(b.node, i + q.length - b.from);
    return range;
  });
}

/** Scrolls to a range: first the box of its own it is in, then the part of the page that scrolls. */
function show(range: Range): void {
  const center = (box: HTMLElement) => {
    const [r, b] = [range.getBoundingClientRect(), box.getBoundingClientRect()];
    if (r.top < b.top + 8 || r.bottom > b.bottom - 8) box.scrollTo({ top: box.scrollTop + r.top - b.top - b.height / 2, behavior: "instant" });
  };
  const at = range.startContainer.parentElement;
  for (const box of [at?.closest("pre"), at?.closest<HTMLElement>(".q, .scroll")]) if (box) center(box);
}

/** What the turns' window has: each prompt, to click; the page shows the turn. */
function TurnList({ turns, current, now, onPick }: { turns: Turn[]; current: number; now: number; onPick: (id: number) => void }) {
  const box = useRef<HTMLElement>(null);
  const pick = useSteady(onPick);
  const place = useSteady((by: number) => current + by >= 1 && current + by <= turns.length && onPick(current + by));
  useEffect(() => {
    const sel = box.current!.querySelector<HTMLElement>(".sel");
    sel?.scrollIntoView({ block: "nearest" });
    // the focus goes along with the arrows
    if (box.current!.contains(box.current!.ownerDocument.activeElement)) sel?.focus();
  }, [current, turns.length]);
  useEffect(() => {
    const doc = box.current!.ownerDocument;
    const key = (e: KeyboardEvent) => {
      const by = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key];
      if (!by || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      place(by);
    };
    doc.addEventListener("keydown", key);
    return () => doc.removeEventListener("keydown", key);
  }, []);
  return (
    <nav className="turns" ref={box} aria-label="Turns">
      {turns.map((x) => <Line key={x.id} turn={x} selected={x.id === current} t={x.status === "running" ? Math.max(x.dur, (now - x.at) / 1000) : x.dur} onPick={pick} />)}
    </nav>
  );
}

const Line = memo(({ turn: x, selected, t, onPick }: { turn: Turn; selected: boolean; t: number; onPick: (id: number) => void }) => {
  const mark = MARK[x.status];
  return (
    <button className={selected ? "sel" : ""} aria-current={selected} title={x.prompt.slice(0, 1000)} onClick={() => onPick(x.id)}>
      <b>{x.id}</b>
      <span className="said">{promptOf(x)}</span>
      <span className="when">
        {new Date(x.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {brief(t)}
        {x.status === "running" && <span className="s-ok"> ● running</span>}
        {mark && <span className={mark[1]}> {mark[0]} {x.status === "failed" ? "failed" : "stopped"}</span>}
      </span>
    </button>
  );
});

function Gauges({ turn, t, steps, turns }: { turn: Turn; t: number; steps: Shown[]; turns: Turn[] }) {
  const running = turn.status === "running";
  const arrived = samples.get(turn.at);
  const span = running ? Math.max(t, 4) : Math.max(turn.dur, 0.1);
  const n = 90;
  const rate = (x: number) => (arrived?.length ? seen(arrived, x) : average(turn.steps, x));
  const points = Array.from({ length: n + 1 }, (_, i) => (i / n) * span).filter((x) => x <= t).map((x) => ({ x, y: rate(x) }));
  const top = Math.max(20, ...points.map((p) => p.y)) * 1.1;
  const path = points.map((p, i) => `${i ? "L" : "M"}${((p.x / span) * 300).toFixed(1)},${(42 - (p.y / top) * 38).toFixed(1)}`).join("");
  const spoken = steps.filter((s) => s.kind === "model" && s.outTokens && !s.running);
  const outTokens = spoken.reduce((a, s) => a + s.outTokens!, 0);
  const mean = outTokens / (spoken.reduce((a, s) => a + s.dur, 0) || 1);
  const inTokens = steps.reduce((a, s) => a + (s.running ? 0 : (s.inTokens ?? 0)), 0);
  const cost = turns.reduce((a, x) => a + (x.costUsd ?? 0), 0);
  const ended = !running && t >= turn.dur;
  const rated = arrived?.length ? "About how many tokens arrived each second, from the text seen here" : "Each call's average, from the trace (a CLI agent's has its tools' time in it)";
  return (
    <section className="gauges" aria-label="Instruments">
      <span className="tile" title="What the providers counted, when each call ends">
        <small>Tokens</small> <strong>{inTokens ? count(inTokens) : "–"}</strong> <small>{inTokens || outTokens ? `in, ${count(outTokens)} out` : running ? "when it ends" : "not counted"}</small>
      </span>
      <span className="tile" title={rated}><strong>{ended && !outTokens ? "–" : Math.round(ended ? mean : rate(t))}</strong> <small>{!ended && arrived?.length ? "tokens/s, about" : "tokens/s"}</small></span>
      <svg viewBox="0 0 300 44" preserveAspectRatio="none" role="img" aria-label="Tokens per second along the turn">
        <title>{rated}</title>
        <line x1="0" x2="300" y1="42.5" y2="42.5" stroke="var(--line)" />
        {path && <path d={`${path}L${((points.at(-1)!.x / span) * 300).toFixed(1)},42L0,42Z`} fill={color(turn.model)} opacity=".16" />}
        <path d={path} fill="none" stroke={color(turn.model)} strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <span className="tile"><small>Turn</small> <strong>{secs(t)}</strong> <small>{steps.length} {steps.length === 1 ? "step" : "steps"}</small></span>
      <span className="tile"><small>Session</small> <strong>{cost ? `$${cost.toFixed(2)}` : "–"}</strong> <small>{turns.length} {turns.length === 1 ? "turn" : "turns"}</small></span>
    </section>
  );
}

const MARK: Partial<Record<Turn["status"], [string, string]>> = { interrupted: ["■", "s-warn"], failed: ["✕", "s-bad"] };

function Trail({ turns, current, now, onPick }: { turns: Turn[]; current: number; now: number; onPick: (id: number) => void }) {
  const box = useRef<HTMLElement>(null);
  const pick = useSteady(onPick);
  useEffect(() => {
    box.current?.querySelector(".sel")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current, turns.length]);
  return (
    <nav className="trail" ref={box} aria-label="Turns">
      {turns.map((x) => <Block key={x.id} turn={x} selected={x.id === current} t={x.status === "running" ? Math.max(x.dur, (now - x.at) / 1000) : x.dur} onPick={pick} />)}
    </nav>
  );
}

const Block = memo(({ turn: x, selected, t, onPick }: { turn: Turn; selected: boolean; t: number; onPick: (id: number) => void }) => {
  const running = x.status === "running";
  const dur = Math.max(t, running ? 1 : 0.1);
  const mark = MARK[x.status];
  const lanes = x.stack?.nodes.map((n) => n.id) ?? [];
  return (
    <button className={`block ${selected ? "sel" : ""} ${running ? "running" : ""} ${mark || x.fallback ? "marked" : ""}`} style={{ flexGrow: dur }} aria-current={selected} onClick={() => onPick(x.id)}
      title={`${x.prompt.slice(0, 300)}\n${x.stack ? `stack ${x.stack.name}` : x.model}, ${secs(t)}${mark ? `, ${x.status}` : ""}${x.fallback ? `, fallback from ${x.fallback.from}` : ""}`}>
      <div className="bar">
        {at(x.steps, t).map((s) => {
          const lane = s.node ? lanes.indexOf(s.node) : -1;
          const n = lane < 0 ? 1 : lanes.length;
          return <i key={s.id} style={{ left: `${(s.start / dur) * 100}%`, width: `max(1px, calc(${(s.dur / dur) * 100}% - 1px))`, height: `${(s.kind === "model" ? 100 : 45) / n}%`, bottom: `${(Math.max(0, lane) * 100) / n}%`, background: tint(s) }} />;
        })}
      </div>
      <div className="cap">
        {x.id}
        {mark && <span className={`mark ${mark[1]}`}>{mark[0]}</span>}
        {x.fallback && <span className="mark s-warn">↪</span>}
        <span>{brief(t)}</span>
      </div>
    </button>
  );
});

const promptOf = (turn: Turn) => (turn.kind === "later" ? "It went on in the background after its answer" : turn.prompt || "(the prompt was not kept)");

/** A long prompt opens in part: three lines. */
function Prompt({ turn, whole }: { turn: Turn; whole: boolean }) {
  const [all, setAll] = useState(false);
  const [over, setOver] = useState(false);
  const box = useRef<HTMLParagraphElement>(null);
  const text = promptOf(turn);
  // a search that found it here shows it all
  useEffect(() => setAll(whole), [turn.at, whole]);
  // whether something is hidden depends on the width
  useEffect(() => {
    if (all) return;
    const watch = new ResizeObserver(() => box.current && setOver(box.current.scrollHeight > box.current.clientHeight + 2));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, [all, text]);
  return (
    <>
      <p ref={box} className={`ask ${all ? "" : "cut"}`}>{text}</p>
      {(over || all) && <button className="more" onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}
    </>
  );
}

function Byline({ turn }: { turn: Turn }) {
  const models = [...new Set(turn.stack ? turn.stack.nodes.map((n) => n.model).filter(Boolean) : [turn.model].filter(Boolean))];
  return (
    <div className="by">
      <span>Turn {turn.id}{turn.stack ? `, stack ${turn.stack.name}` : ""}, {new Date(turn.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      {models.map((m) => <span className="key" key={m}><i style={{ background: color(m) }} />{m}</span>)}
      {turn.status === "interrupted" && <span className="s-warn">■ stopped</span>}
      {turn.status === "failed" && <span className="s-bad">✕ failed</span>}
      {turn.fallback && <span className="s-warn">↪ {short(turn.fallback.from)} failed: {turn.fallback.reason}</span>}
      {turn.status !== "running" && <span>{turn.costUsd ? `$${turn.costUsd.toFixed(3)}` : "no cost reported"}</span>}
    </div>
  );
}

type Row = { step: Shown; group?: undefined } | { group: Shown[]; id: string };

function Waterfall({ turn, steps, total, t, open, onOpen }: { turn: Turn; steps: Shown[]; total: number; t: number; open: string | null; onOpen: (id: string | null) => void }) {
  const [wide, setWide] = useState<Set<string>>(new Set());
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (open) box.current?.querySelector(".step.open")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open]);
  // four or more of the same tool in a row are one line, that opens
  const rows: Row[] = [];
  for (let i = 0; i < steps.length; ) {
    let j = i;
    while (j < steps.length && steps[j]!.kind === "tool" && steps[j]!.name === steps[i]!.name && steps[j]!.node === steps[i]!.node) j++;
    if (j - i >= 4) {
      const group = steps.slice(i, j);
      const id = `g${group[0]!.id}`;
      rows.push({ group, id });
      if (wide.has(id) || group.some((s) => s.id === open)) for (const step of group) rows.push({ step });
      i = j;
    } else rows.push({ step: steps[i++]! });
  }
  const grouped = new Set(rows.flatMap((r) => r.group?.map((s) => s.id) ?? []));
  const bar = (s: Shown) => <i key={s.id} style={{ left: `${(s.start / total) * 100}%`, width: `calc(${(s.dur / total) * 100}% - 1px)`, background: tint(s) }} />;
  const head = <i className="head" style={{ left: `${Math.min(100, (t / total) * 100)}%` }} />;
  return (
    <section ref={box} className="steps">
      <h2>Steps <span>click one to see what went in and out</span></h2>
      {!steps.length && <p className="muted">None yet.</p>}
      {rows.map((row) => {
        if (row.group) {
          const g = row.group;
          const shown = wide.has(row.id);
          return (
            <button key={row.id} className="step" aria-expanded={shown} onClick={() => (onOpen(null), setWide((w) => { const n = new Set(w); if (!n.delete(row.id)) n.add(row.id); return n; }))}>
              <Mark ok={g.every((s) => s.ok)} running={g.some((s) => s.running)} />
              <span className="what">{shown ? "▾" : "▸"} {toolName(g[0]!.name)} <em>×{g.length}</em></span>
              <span className="track">{g.map(bar)}{head}</span>
              <span className="secs">{secs(g.reduce((a, s) => a + s.dur, 0))}</span>
            </button>
          );
        }
        const s = row.step;
        return (
          <div key={s.id}>
            <button className={`step ${open === s.id ? "open" : ""} ${grouped.has(s.id) ? "in" : ""}`} aria-expanded={open === s.id} onClick={() => onOpen(open === s.id ? null : s.id)}>
              <Mark ok={s.ok} running={s.running} stopped={s.stopped} />
              <span className="what">{s.place ? `${s.place} · ` : ""}{s.node ? `${s.node} · ` : ""}{s.kind === "model" ? short(s.name) : toolName(s.name)} <em>{s.detail}</em></span>
              <span className="track">{bar(s)}{head}</span>
              <span className="secs">{secs(s.dur)}</span>
            </button>
            {open === s.id && <Detail turn={turn} step={s} />}
          </div>
        );
      })}
    </section>
  );
}

/** What went in and out of a step or a mark: it can be long, so it comes when it is opened, and once it is kept; `running`: it comes again at the end. */
function useWhole(turn: Turn, id: string, settled: boolean, running = false) {
  const [got, setGot] = useState<{ input?: string; output?: string; error?: string }>();
  useEffect(() => {
    if (!settled) return;
    let on = true;
    fetch(`/api/step?turn=${turn.id}&step=${id}${past ? `&s=${encodeURIComponent(past)}` : ""}`, { headers })
      .then((r) => r.json())
      .then((x) => on && setGot(x as typeof got), () => on && setGot({ error: "kli is not answering" }));
    return () => void (on = false);
  }, [turn.at, id, settled, running]);
  // it opened below the edge: once it has its size, it comes into view
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (got) box.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [got]);
  return [got, box] as const;
}

const signed = (m: { kind: Asked["kind"]; what: string }) => (m.kind === "task" ? `!("${m.what || "…"}")` : `?("${m.what || "…"}")`);
const percent = (x: number) => `${Math.round(x * 100)}%`;

/** A runbook's questions and tasks, line by line: what was asked, what came back, and when. */
function Questions({ turn, t, total, open, onOpen, onStep }: { turn: Turn; t: number; total: number; open: string | null; onOpen: (id: string | null) => void; onStep: (id: string) => void }) {
  const [wide, setWide] = useState<Set<string>>(new Set());
  const flip = (id: string) => setWide((w) => { const n = new Set(w); if (!n.delete(id)) n.add(id); return n; });
  const paintOf = (m: Asked) => (m.stopped ? "var(--warn)" : !m.ok ? "var(--bad)" : m.model ? color(m.model) : "var(--ink-3)");
  const bar = (m: Asked) => <i key={m.id} style={{ left: `${(m.start / total) * 100}%`, width: `calc(${(m.dur / total) * 100}% - 1px)`, background: paintOf(m) }} />;
  const head = <i className="head" style={{ left: `${Math.min(100, (t / total) * 100)}%` }} />;
  const answer = (m: Asked) => (m.running ? "…" : m.stopped ? "stopped" : (m.value ?? (m.ok ? m.notes.at(-1) : "no answer")));
  const lines = askedLines(turn, t);
  return (
    <section className="asked">
      <h2>Questions and tasks <span>line by line; click one to see it whole</span></h2>
      {!lines.length && <p className="muted">{t < turn.dur || turn.status === "running" ? "None yet." : "This run asked nothing of a model."}</p>}
      {lines.map((l) => {
        const many = l.marks.length > 1;
        const shown = many && (wide.has(l.id) || l.marks.some((m) => m.id === open));
        return (
          <div key={l.id}>
            {many && (
              <button className="step" aria-expanded={shown} title={l.what} onClick={() => {
                // one open from a search holds its line open: closing the line closes it
                if (shown !== wide.has(l.id)) return onOpen(null);
                onOpen(null);
                flip(l.id);
              }}>
                <Mark ok={l.marks.every((m) => m.ok)} running={l.marks.some((m) => m.running)} stopped={l.marks.some((m) => m.stopped)} />
                <span className="what">{shown ? "▾" : "▸"} <b>{l.line}</b> {signed(l)}</span>
                <span className="came">{l.came}</span>
                <span className="track">{l.marks.map(bar)}{head}</span>
                <span className="secs">{secs(l.marks.reduce((a, m) => (m.kind === "vote" || m.kind === "orders" ? a : a + m.dur), 0))}</span>
              </button>
            )}
            {shown && l.tally.length > 1 && <Shares rows={l.tally.map(([a, n]) => [a, n / l.tally.reduce((s, x) => s + x[1], 0), String(n)])} />}
            {(!many || shown) && l.marks.map((m) => (
              <div key={m.id}>
                <button className={`step ${open === m.id ? "open" : ""} ${many ? "in" : ""}`} aria-expanded={open === m.id} title={[m.what, m.given].filter(Boolean).join("\n")} onClick={() => onOpen(open === m.id ? null : m.id)}>
                  <Mark ok={m.ok} running={!!m.running} stopped={m.stopped} />
                  <span className="what"><b>{m.place}</b> {many ? <>{m.given} <em>{[m.kind === "vote" ? "the vote" : m.kind === "orders" ? "the orders" : short(m.model), ...m.notes].filter(Boolean).join(" · ")}</em></> : signed(m)}</span>
                  <span className={`came ${!m.ok ? "s-bad" : ""}`}>{answer(m)}</span>
                  <span className="track">{bar(m)}{head}</span>
                  <span className="secs">{secs(m.dur)}</span>
                </button>
                {open === m.id && <Asking turn={turn} mark={m} onStep={onStep} />}
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
}

/** How much each answer had, as bars. */
const Shares = ({ rows }: { rows: [string, number, string][] }) => (
  <div className="shares">
    {rows.map(([name, share, text]) => (
      <div key={name}><span title={name}>{name}</span><i><b style={{ width: percent(share) }} /></i><small>{text}</small></div>
    ))}
  </div>
);

function Asking({ turn, mark: m, onStep }: { turn: Turn; mark: Asked; onStep: (id: string) => void }) {
  // a question being answered is not in the trace yet
  const kept = !m.id.startsWith("open");
  const [got, box] = useWhole(turn, m.id, kept, m.running);
  const steps = m.steps.flatMap((id) => turn.steps.find((s) => s.id === id) ?? []);
  return (
    <div className="detail" ref={box}>
      <span className="muted">{[m.kind === "vote" ? "what the models of the vote said" : m.kind === "orders" ? "the same question, in several orders" : m.model, m.token, ...m.notes].filter(Boolean).join(" · ")}</span>
      {m.error && <p className={m.ok ? "s-warn" : "s-bad"}>{m.error}</p>}
      {m.each && <div><small>Each answer</small><table><tbody>{m.each.map((x, i) => <tr key={i}><td>{x.who}</td><td>{x.said ?? <span className="s-bad">no answer</span>}</td></tr>)}</tbody></table></div>}
      {m.spread && !m.running && <div><small>How likely each answer was</small><Shares rows={Object.entries(m.spread).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([a, p]) => [a, p, percent(p)])} /></div>}
      {!m.each && kept && <div><small>{m.kind === "task" ? "The task, as the model got it" : "The question, as the model got it"}</small>{!got ? <pre>…</pre> : got.input ? <Code text={got.input} /> : <p className="muted">{got.error ?? "Not kept in the trace."}</p>}</div>}
      {!m.running && (got?.output ?? m.value) !== undefined && !m.each && <div><small>{m.kind === "task" ? "It ended saying" : "The runbook got"}</small><pre>{got?.output ?? m.value}</pre></div>}
      {!!m.changed?.length && <div><small>Files it changed</small><pre>{m.changed.join("\n")}</pre></div>}
      {!!steps.length && <div className="its"><small>Its steps</small>{steps.map((s) => <button key={s.id} className="btn" onClick={() => onStep(s.id)}>{s.kind === "model" ? short(s.name) : toolName(s.name)} {secs(s.dur)}</button>)}</div>}
    </div>
  );
}

function Detail({ turn, step: s }: { turn: Turn; step: Shown }) {
  const settled = !turn.steps.find((x) => x.id === s.id)?.running && !s.id.startsWith("live");
  const [got, box] = useWhole(turn, s.id, settled);
  const input = got?.input !== undefined ? readInput(s.name, got.input) : { text: s.detail, diff: false };
  const rate = s.outTokens && s.dur > 0 ? `, ${Math.round(s.outTokens / s.dur)}/s` : "";
  return (
    <div className="detail" ref={box}>
      {s.kind === "tool" ? (
        <>
          <span className="muted">{[toolName(s.name) !== s.name && s.name, s.summary].filter(Boolean).join(" · ")}</span>
          <div><small>Went in</small><Code text={input.text || "–"} diff={input.diff} /></div>
          <div><small>Came out</small>{!settled || !got ? <pre>…</pre> : got.output !== undefined ? <Code text={got.output} /> : <p className="muted">{got.error ?? "Not kept in the trace."}</p>}</div>
        </>
      ) : (
        <>
          <span className="muted">{s.name}{s.inTokens ? `, ${count(s.inTokens)} tokens in` : ""}{s.outTokens ? `, ${count(s.outTokens)} out${rate}` : ""}</span>
          {got?.output && <div><small>{s.ok ? "It said" : "Error"}</small><pre>{got.output}</pre></div>}
        </>
      )}
    </div>
  );
}

const Mark = ({ ok, running, stopped }: { ok: boolean; running: boolean; stopped?: boolean }) =>
  stopped ? <span className="s-warn" aria-label="stopped">■</span> : running ? <span aria-label="running">●</span> : ok ? <span className="s-ok" aria-label="ok">✓</span> : <span className="s-bad" aria-label="failed">✕</span>;

/** The answer; while it comes, what the terminal has so far. `early`: the replay is before the turn's end. */
function Answer({ turn, texts, early }: { turn: Turn; texts: Record<string, string>; early: boolean }) {
  if (early) return <p className="muted">Not yet, at this point of the turn.</p>;
  const running = turn.status === "running";
  const coming = Object.entries(texts).filter(([, x]) => x.trim()).map(([node, text]) => ({ node: node || undefined, text }));
  // what was written before a stop is not in the trace: the page still has it
  const answers = running || (!turn.answers.length && coming.length) ? coming : turn.answers;
  return (
    <>
      {turn.error && turn.status !== "done" && <p className="s-bad error">{turn.error}</p>}
      {!answers.length && !turn.error && <p className="muted">{running ? "Not yet: the model is still working." : turn.status === "interrupted" ? "Stopped before the answer." : "No answer was kept."}</p>}
      {answers.map((a, i) => (
        <div key={a.node ?? i} className={`answer ${running ? "coming" : ""}`}>
          {a.node && (answers.length > 1 || running) && <h3 className="node">{a.node}</h3>}
          <Markdown text={a.text} />
        </div>
      ))}
    </>
  );
}

// ---------- writing in the session ----------

/** Keys go one call at a time: two in the air could arrive out of order. */
let pressing: Promise<unknown> = Promise.resolve();
const waitingKeys: string[] = [];
function press(keys: string[]): void {
  waitingKeys.push(...keys);
  pressing = pressing.then(() => {
    const now = waitingKeys.splice(0);
    // a menu that closed meanwhile takes no more keys, and the page sees it go
    if (now.length) return post("/api/keys", { keys: now });
  });
}

/** Rows as the terminal drew them; with `onRow`, they are a menu's options. */
const Rows = memo(function Rows({ rows, onRow }: { rows: string[]; onRow?: (row: number) => void }) {
  return rows.map((r, i) => (
    <div key={i} className={`line ${onRow && clickKeys(rows, i) ? "pickable" : ""}`} onClick={onRow && (() => onRow(i))}>
      {pieces(r).map((p, j) => (
        <span key={j} style={{ color: p.color ?? (p.dim ? "var(--ink-3)" : undefined), background: p.back, fontWeight: p.bold ? 650 : undefined, fontStyle: p.italic ? "italic" : undefined, textDecoration: [p.underline && "underline", p.strike && "line-through"].filter(Boolean).join(" ") || undefined }}>{p.text}</span>
      ))}
    </div>
  ));
});

/** The menu open in the terminal, here too: the keys and the clicks go to it. */
function Menu({ menu }: { menu: NonNullable<LiveTerminal["menu"]> }) {
  const keys = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // it does not take the focus from who is writing here
    const at = document.activeElement;
    if (!((at instanceof HTMLTextAreaElement && at.value) || at?.closest(".find"))) keys.current?.focus();
    return () => document.querySelector<HTMLTextAreaElement>(".compose textarea")?.focus();
  }, []);
  // the terminal's window is taller than this box: what the menu is at is brought into view here too
  const box = useRef<HTMLDivElement>(null);
  const { from, to, at, end, place } = menuParts(menu.rows);
  const options = menu.rows.slice(from, to);
  useLayoutEffect(() => {
    const b = box.current!;
    const row = b.querySelector<HTMLElement>(".line")!.offsetHeight;
    const [head, foot] = [from * row, (menu.rows.length - to) * row];
    // the title and the keys stay in view around the options, when they leave room for them
    const held = head + foot <= b.clientHeight / 2;
    b.classList.toggle("held", held);
    if (at === undefined) return;
    const top = at * row - (held ? head : 0);
    const bottom = end! * row + (held ? foot : 0) - b.clientHeight;
    if (b.scrollTop > top) b.scrollTop = top;
    else if (b.scrollTop < bottom) b.scrollTop = bottom;
  }, [place]);
  const type = (el: HTMLTextAreaElement) => {
    const text = el.value.replace(/[\x00-\x1f\x7f]+/g, " ");
    el.value = "";
    if (text) press([`text:${text}`]);
  };
  return (
    <div className="term menu" role="dialog" aria-label="Menu" onClick={() => getSelection()?.isCollapsed !== false && keys.current?.focus()}>
      <div className="rows" ref={box}>
        {from > 0 && <div className="head"><Rows rows={menu.rows.slice(0, from)} /></div>}
        <Rows rows={options} onRow={(i) => { const k = clickKeys(options, i); if (k && getSelection()?.isCollapsed !== false) press(k); }} />
        {to < menu.rows.length && <div className="tail"><Rows rows={menu.rows.slice(to)} /></div>}
        {menu.cursor && <i className="caret" style={{ left: `${menu.cursor[1]}ch`, top: `calc(${menu.cursor[0]} * var(--row))` }} />}
      </div>
      <textarea ref={keys} className="keys" aria-label="Keys for the menu" autoCapitalize="off" autoCorrect="off" spellCheck={false}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const k = terminalKey(e);
          if (k === undefined) return;
          e.preventDefault();
          e.stopPropagation();
          press([k]);
        }}
        onInput={(e) => { if (!(e.nativeEvent as InputEvent).isComposing) type(e.currentTarget); }}
        onCompositionEnd={(e) => type(e.currentTarget)}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData("text").replaceAll("\x1b", "");
          if (text) press([`paste:${text}`]);
        }}
      />
      <div className="acts">
        {([["↑", "\x1b[A", "Up"], ["↓", "\x1b[B", "Down"], ["Tab", "\t", "Tab"], ["Enter", "\r", "Enter"], ["Esc", "\x1b", "Escape"]] as const).map(([name, key, label]) => (
          <button key={name} className="btn" aria-label={label} onClick={() => press([key])}>{name}</button>
        ))}
        <span className="muted">Also open in the terminal</span>
      </div>
    </div>
  );
}

/** Tells Kli how many characters fit in a row here: at the start, when it answers again, and when the page changes. */
function useWidth(session: string): React.RefObject<HTMLElement | null> {
  const foot = useRef<HTMLElement>(null);
  useEffect(() => {
    let said = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tell = () => {
      const pen = document.createElement("canvas").getContext("2d")!;
      pen.font = `12px ${getComputedStyle(document.documentElement).getPropertyValue("--mono")}`;
      // the box's borders and margins, and the button that closes it
      const cols = Math.floor((foot.current!.clientWidth - 24 - 18 - 30) / pen.measureText("0").width);
      if (cols !== said) void post("/api/width", { cols: (said = cols) });
    };
    const watch = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(tell, 150);
    });
    watch.observe(foot.current!);
    tell();
    return () => (clearTimeout(timer), watch.disconnect());
  }, [session]);
  return foot;
}

function Foot({ session: { id, live, terminal, sent, jobs } }: { session: Session }) {
  const foot = useWidth(id);
  const [note, setNote] = useState("");
  /** What Kli said, closed here: the next command's opens again. */
  const [closed, setClosed] = useState<number>();
  const { said, menu, lent } = terminal;
  useEffect(() => setNote(""), [live.busy, said?.id, !menu, lent]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      // a menu gets the Esc, as in the terminal, wherever the page's focus is
      if (menu) press(["\x1b"]);
      else if (live.busy || lent !== undefined) void post("/api/stop");
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });
  return (
    <footer className="bottom" ref={foot}>
      {live.ask && <Permit key={live.ask.id} ask={live.ask} onNote={setNote} />}
      {said && said.id !== closed && !menu && (
        <section className="term" aria-label="What Kli said">
          <button className="btn shut" aria-label="Close" onClick={() => setClosed(said.id)}>✕</button>
          <div className="rows" key={said.id} role="log"><Rows rows={said.rows} /></div>
        </section>
      )}
      {menu && <Menu menu={menu} />}
      {lent !== undefined && <div className="permit" role="status"><b className="mono">! {lent}</b><div className="muted">Running in the terminal. A password or a question of its own is answered there; what it prints comes here when it ends.</div></div>}
      <Compose sent={sent} busy={live.busy || lent !== undefined} sendable={jobs?.sendable} onNote={setNote} />
      <div className="hint" role="status">{note}</div>
    </footer>
  );
}

function Permit({ ask, onNote }: { ask: LiveAsk; onNote: (n: string) => void }) {
  const [sent, setSent] = useState(false);
  const answer = async (a: "yes" | "always" | "no") => {
    setSent(true);
    const no = await post("/api/answer", { id: ask.id, answer: a });
    if (no) onNote(no);
  };
  return (
    <div className="permit" role="alertdialog" aria-label="Permission">
      <b>{ask.title}</b> <span className="muted">{ask.tool} needs your permission</span>
      {ask.command && <Code text={ask.command} />}
      {ask.input && <Code text={ask.input} />}
      {ask.diff && <Code text={ask.diff} diff />}
      {ask.why && <div className="muted">Asks every time: {ask.why}</div>}
      <div className="acts">
        <button className="btn primary" disabled={sent} onClick={() => answer("yes")}>Yes</button>
        {ask.always && <button className="btn wrap" disabled={sent} onClick={() => answer("always")}>{ask.always}</button>}
        <button className="btn" disabled={sent} onClick={() => answer("no")}>No</button>
        <span className="muted">Also open in the terminal: the first answer counts</span>
      </div>
    </div>
  );
}

/** Whether the caret is on the first and on the last row of a field, where its text wraps: a copy of it is measured. */
function caretRow(field: HTMLTextAreaElement): { first: boolean; last: boolean } {
  const css = getComputedStyle(field);
  const copy = document.createElement("div");
  for (const p of ["font", "letter-spacing", "tab-size", "padding", "line-height"]) copy.style.setProperty(p, css.getPropertyValue(p));
  Object.assign(copy.style, { position: "absolute", top: "0", visibility: "hidden", boxSizing: "border-box", width: `${field.clientWidth}px`, whiteSpace: "pre-wrap", overflowWrap: "break-word" });
  const mark = () => Object.assign(document.createElement("span"), { textContent: "\u200b" });
  const [start, caret, end] = [mark(), document.createElement("span"), mark()];
  const at = field.selectionStart;
  copy.append(start, field.value.slice(0, at), caret, field.value.slice(at), end);
  document.body.append(copy);
  const [a, c, z] = [start, caret, end].map((m) => m.getBoundingClientRect().bottom) as [number, number, number];
  copy.remove();
  // half a row of slack
  const slack = parseFloat(css.fontSize) / 2;
  return { first: c - a < slack, last: z - c < slack };
}

/** The field as tall as its text, wrapped rows included; the style sheet has the least and the most. */
function fit(field: HTMLTextAreaElement) {
  const around = field.parentElement!;
  const top = field.scrollTop;
  // what is above must not move while the field is measured, nor a scrollbar take room from the text
  around.style.height = `${around.offsetHeight}px`;
  Object.assign(field.style, { height: "0", minHeight: "0", overflow: "hidden" });
  const height = field.scrollHeight + 2; // its borders
  Object.assign(field.style, { height: `${height}px`, minHeight: "", overflow: "" });
  around.style.height = "";
  field.scrollTop = top;
}

/** How often a folder still being listed is asked about. */
const LISTING_MS = 200;
const MENTION_KEYS: Record<string, MenuKey> = { ArrowUp: "up", ArrowDown: "down", Enter: "enter", Tab: "tab" };

/** What Kli suggests after an @; undefined when it does not answer. */
async function suggestions(q: string, opening: boolean): Promise<Mentions | undefined> {
  try {
    const r = await fetch(`/api/mentions?${new URLSearchParams({ q, ...(opening && { opening: "1" }) })}`, { headers });
    return r.ok ? ((await r.json()) as Mentions) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The menu of @ of the page's prompt. Kli searches; what the keys do is the terminal's code (mention-text.ts), on this
 * field. `send` gets the message when Enter finds the mention typed whole.
 */
function useMentions(field: React.RefObject<HTMLTextAreaElement | null>, send: () => void) {
  const [menu, setMenu] = useState<Mentioning>();
  // the keys come faster than the draws: what they act on is here
  const now = useRef<{ menu?: Mentioning; /** Closed with Esc on the @ at this place. */ closed?: number; /** What is being looked for, and its first answer. */ looking?: { typed: Typed; first: Promise<void> }; writing?: boolean }>({}).current;
  const show = (m: Mentioning | undefined) => setMenu((now.menu = m));
  const close = () => {
    now.looking = undefined;
    show(undefined);
  };
  const look = (opens: boolean) => {
    const f = field.current!;
    const typed = f.selectionStart === f.selectionEnd ? typedIn(f.value.split(""), f.selectionStart) : undefined;
    if (typed?.start !== now.closed) now.closed = undefined;
    if (!typed || now.closed !== undefined || !(opens || now.menu || now.looking)) return close();
    const at = now.looking?.typed ?? now.menu?.typed;
    if (at && at.start === typed.start && at.end === typed.end && at.query === typed.query) return;
    let heard = () => {};
    const mine = { typed, first: new Promise<void>((r) => (heard = r)) };
    const opening = !now.menu && !now.looking;
    now.looking = mine;
    void (async () => {
      for (let first = true; ; first = false) {
        const got = await suggestions(typed.query, first && opening);
        if (now.looking !== mine) break;
        if (!got) {
          close();
          break;
        }
        show(menuWith(now.menu, typed, got.items));
        if (!got.going) {
          now.looking = undefined;
          break;
        }
        heard();
        await new Promise((r) => setTimeout(r, LISTING_MS));
        if (now.looking !== mine) break;
      }
      heard();
    })();
  };
  /** Writes in the field as typing does, so that the browser's undo takes it back. */
  const write = (w: Written) => {
    const f = field.current!;
    f.focus();
    f.setSelectionRange(w.start, w.end);
    now.writing = true;
    if (!document.execCommand("insertText", false, w.text)) {
      f.setRangeText(w.text, w.start, w.end, "end");
      f.dispatchEvent(new Event("input", { bubbles: true }));
    }
    now.writing = false;
  };
  const wrote = (w: Written) => {
    close();
    write(w);
    if (w.on) look(true);
  };
  const act = (key: MenuKey) => {
    const does = menuDoes(now.menu!, key, field.current!.value.split(""));
    if ("index" in does) show({ ...now.menu!, index: does.index });
    else if ("write" in does) wrote(does.write);
    else {
      close();
      if (does.send) write(does.send);
      send();
    }
  };
  /** The suggestions shown, if any, are for what was there before the last key. */
  const behind = () => !!now.looking && now.menu?.typed.query !== now.looking.typed.query;
  /** The menu's keys, before the field's; says whether the key was the menu's. */
  const key = (e: React.KeyboardEvent): boolean => {
    if (e.nativeEvent.isComposing || e.shiftKey || e.altKey || e.metaKey) return false;
    if (e.key === "Escape" && now.menu) {
      now.closed = now.menu.typed.start;
      close();
      // it closes the list, and does not stop the answer
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    const k = e.ctrlKey ? ({ p: "up", n: "down" } as const)[e.key as "p" | "n"] : MENTION_KEYS[e.key];
    if (!k || !(now.menu || now.looking)) return false;
    // typed faster than Kli answers: the key is for the suggestions of what is there now, not for the ones before
    const waits = behind();
    if (!waits && !now.menu) return false;
    e.preventDefault();
    if (!waits) act(k);
    else
      void (async () => {
        for (let l = now.looking; l; l = now.looking === l ? undefined : now.looking) await l.first;
        if (now.menu) act(k);
        else if (k === "enter") send();
      })();
    return true;
  };
  const take = (index: number, inside: boolean) => {
    if (behind()) return;
    show({ ...now.menu!, index });
    const does = menuDoes(now.menu!, inside ? "tab" : "enter", field.current!.value.split(""));
    // a click never sends: on what is typed whole already, it only closes the list
    if ("write" in does) wrote(does.write);
    else close();
  };
  /** The field's text changed by a key, a paste, an undo. */
  const changed = (e: Event) => void (now.writing || look(opensMenu((e as InputEvent).inputType)));
  return { menu, key, take, changed, moved: () => void (now.writing || look(false)), close };
}

const MENTIONS = "mentions";

/** The suggestions over the field: a click takes one, and › looks inside a folder, as Tab does. */
function MentionList({ menu, onTake }: { menu: Mentioning; onTake: (index: number, inside: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // in braces: newer browsers give a promise back, which React would take for the effect's cleanup
    box.current!.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }, [menu]);
  return (
    // the field keeps the focus
    <div className="mentions" onMouseDown={(e) => e.preventDefault()}>
      <div className="list" ref={box} id={MENTIONS} role="listbox" aria-label="Files, folders and resources">
        {menu.items.map((s, i) => {
          const [folders, name] = nameParts(s.value);
          return (
            <div key={`${s.kind} ${s.value}`} id={`${MENTIONS}-${i}`} className={`one ${i === menu.index ? "on" : ""}`} role="option" aria-selected={i === menu.index} title={s.detail ? `${s.value}\n${s.detail}` : s.value} onClick={() => onTake(i, false)}>
              <span className="value"><span className="folders">{folders}</span><span className="name">{name}</span></span>
              {s.detail && <span className="about">{s.detail}</span>}
              {s.kind === "folder" && <button className="inside" tabIndex={-1} aria-label={`Look inside ${s.value}`} onClick={(e) => (e.stopPropagation(), onTake(i, true))}>›</button>}
            </div>
          );
        })}
      </div>
      <div className="does">{keysOf(menu)}</div>
    </div>
  );
}

function Compose({ sent, busy, sendable, onNote }: { sent: string[]; busy: boolean; sendable?: string; onNote: (n: string) => void }) {
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  /** The prompt ↑ brought back; undefined: what is being typed. */
  const [place, setPlace] = useState<Recall>();
  useLayoutEffect(() => fit(field.current!), [text]);
  // another width wraps the text elsewhere
  useEffect(() => {
    let width = field.current!.clientWidth;
    const watch = new ResizeObserver(() => {
      const f = field.current;
      if (!f || f.clientWidth === width) return;
      fit(f);
      width = f.clientWidth;
    });
    watch.observe(field.current!);
    return () => watch.disconnect();
  }, []);
  // a prompt brought back has the caret at its end, as in the terminal
  useLayoutEffect(() => {
    const f = field.current;
    if (!f || document.activeElement !== f) return;
    f.setSelectionRange(f.value.length, f.value.length);
    f.scrollTop = f.scrollHeight;
  }, [place]);
  /** ↑/↓ go over the rows, and from the first or the last through the prompts sent; the rest is the browser's. */
  const arrow = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const direction = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    const f = e.currentTarget;
    if (!direction || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || f.selectionStart !== f.selectionEnd) return;
    const row = caretRow(f);
    if (!(direction < 0 ? row.first : row.last)) return;
    e.preventDefault();
    const next = recall(sent, place, direction, text);
    if (!next) return;
    mentions.close();
    setText(next.text);
    setPlace(next.place);
  };
  const [sending, setSending] = useState(false);
  const send = async () => {
    // the field's own: what the menu of @ wrote may not have been drawn yet
    const text = field.current!.value;
    if (busy || sending || !text.trim()) return;
    mentions.close();
    setSending(true);
    const no = await post("/api/prompt", { text });
    setSending(false);
    // what was not taken stays, to be sent again
    if (no) onNote(no);
    // nor does what was typed meanwhile go
    else {
      setText((now) => (now === text ? "" : now));
      setPlace(undefined);
    }
  };
  const mentions = useMentions(field, useSteady(() => void send()));
  const { menu } = mentions;
  // the caret moved with no key or click here (dragged on a phone): React does not tell
  const moved = useSteady(mentions.moved);
  useEffect(() => {
    const at = () => void (document.activeElement === field.current && moved());
    document.addEventListener("selectionchange", at);
    return () => document.removeEventListener("selectionchange", at);
  }, []);
  return (
    <div className="compose">
      {menu && <MentionList menu={menu} onTake={mentions.take} />}
      <textarea ref={field} aria-label="Prompt" title="Goes to the same session as the terminal. Shift+Enter breaks the line; ↑ brings back what was sent." placeholder={busy ? "One turn at a time: Esc stops it" : "Ask, or / and ! commands"} value={text}
        aria-autocomplete="list" aria-controls={menu && MENTIONS} aria-activedescendant={menu && `${MENTIONS}-${menu.index}`}
        onChange={(e) => { setText(e.target.value); mentions.changed(e.nativeEvent); }} onSelect={mentions.moved} onBlur={mentions.close}
        onKeyDown={(e) => { if (mentions.key(e)) return; if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), void send()); else arrow(e); }} />
      {busy && <ToBackground sendable={sendable} onNote={onNote} />}
      {busy ? <button className="btn" onClick={async () => { const no = await post("/api/stop"); if (no) onNote(no); }}>Stop</button> : <button className="btn primary" disabled={sending || !text.trim()} onClick={send}>Send</button>}
    </div>
  );
}

dress(document, themeIn(document.cookie));
createRoot(document.getElementById("root")!).render(<App />);
