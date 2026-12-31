import { syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { Background, Controls, Handle, MarkerType, Position, ReactFlow, ReactFlowProvider, useReactFlow, useStore, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { goodbyeText, onGoodbye } from "../../stackbuilder/page/goodbye.ts";
import type { FlowEdge, FlowNode } from "../flow.ts";
import { createEditor, goTo, setText, showAnalysis, showRunning, type Analysis as EditorAnalysis } from "./editor.ts";

/**
 * The runbook builder: a runbook's text in a whole editor, the flow drawn from it, each question with who answers it
 * and its last measures, a question tried alone in one or more models, the points where a model is asked, and the
 * runbook run as kli run runs it, its lines lit as they go. The .runbook file is the truth: the page saves it.
 */

// ---------- what the server sends ----------

interface State {
  root: string;
  files: string[];
  open: string | null;
  models: string[];
  model: string | null;
  modes: string[];
}
interface PointView {
  from: number;
  to: number;
  line: number;
  label: string;
  where: string;
  measure?: string;
  kind: "question" | "task" | "call";
  token: string;
  who: string;
  model: string | null;
  /** A vote's models. */
  models?: string[];
  free?: boolean;
  refs?: string[];
  inline?: string[];
  examples?: { input: string; answer: string }[];
  think?: boolean;
  choice?: boolean;
  thread?: string;
  points?: number;
}
interface AnalysisView extends EditorAnalysis {
  points: PointView[];
  flow: { nodes: FlowNode[]; edges: FlowEdge[] };
  last: { when: string; session: string } | null;
  params: { name: string; type: string; default?: string }[];
  who: { model?: string; decide?: string };
}
interface TryResult {
  model: string;
  value?: unknown;
  raw?: string;
  asked?: string;
  ms?: number;
  retried?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  thought?: boolean;
  error?: string;
}
type RunEvent = Record<string, unknown> & { type: string; line?: number; runbook?: string };

const token = new URLSearchParams(location.search).get("t") ?? "";

// ---------- inside an editor ----------

/**
 * The VS Code extension shows this same page in a panel (an iframe in its webview) and says its theme, in the address
 * (`theme=dark|light`) and later in a message: the page's dark rules then hold always or never, and without it they
 * follow the system, as in a browser. The rules are switched where they are (the media of their @media), so the dark
 * colors are written once.
 */
let darkRules: CSSMediaRule[] | undefined;
function applyTheme(theme: unknown): void {
  darkRules ??= [...document.styleSheets].flatMap((sheet) => {
    try {
      return [...sheet.cssRules].filter((r): r is CSSMediaRule => r instanceof CSSMediaRule && r.media.mediaText.includes("prefers-color-scheme: dark"));
    } catch {
      return [];
    }
  });
  const media = theme === "dark" ? "all" : theme === "light" ? "not all" : "(prefers-color-scheme: dark)";
  for (const rule of darkRules) rule.media.mediaText = media;
}
const embedded = window.parent !== window;
/** The theme the editor asked for last: kept in the address, for when the frame loads again. */
let askedTheme = new URLSearchParams(location.search).get("theme");
if (embedded) applyTheme(askedTheme);

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(path, { ...init, headers: { "content-type": "application/json", "x-kli-token": token, ...init.headers } });
  const body = (await r.json()) as T & { error?: string };
  if (!r.ok) throw Object.assign(new Error(body.error ?? r.statusText), { status: r.status, body });
  return body;
}
const post = <T,>(path: string, body: unknown, signal?: AbortSignal) => api<T>(path, { method: "POST", body: JSON.stringify(body), ...(signal && { signal }) });

const shortModel = (ref: string) => (ref.startsWith("stack:") ? `stack ${ref.slice(6)}` : ref.split("/").slice(2).join("/") || ref);

/** A value as the screen shows it: yes and no, a text in quotes and cut, JSON on one line. */
function shown(v: unknown, max = 80): string {
  if (v === undefined || v === null) return "—";
  if (typeof v === "boolean") return v ? "yes" : "no";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** Words as the runbook writes them between quotes, in the run's lines: \ and " escaped. */
const escaped = (s: unknown) => String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** A value written as the answer of an ex(…): a word, a number, or the JSON. */
const asAnswer = (v: unknown) => (typeof v === "boolean" ? (v ? "yes" : "no") : typeof v === "string" ? v : JSON.stringify(v));
/** A text in quotes, as the runbook writes one: \\, " and $ escaped, a new line as \n. */
const quoted = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$").replace(/\n/g, "\\n")}"`;

// ---------- the flow ----------

const COL = 300;
const ROW = 104;

function Step({ data }: NodeProps<Node<{ node: FlowNode; on: boolean }>>) {
  const n = data.node;
  return (
    <div className={`step ${n.kind}${data.on ? " on" : ""}${n.free ? " free" : ""}`}>
      <Handle type="target" position={Position.Top} />
      <div className="step-head">
        <span className="step-kind">{n.kind === "question" ? "?" : n.kind === "task" ? "!" : n.kind === "call" ? "runbook" : n.kind}</span>
        <span className="step-line">L{n.line}</span>
      </div>
      <div className="step-label">{n.label}</div>
      {n.detail && <div className="step-detail">{n.detail}</div>}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}
/** A point the way that skips a branch or a loop goes through, beside it. */
function Pass() {
  return (
    <div className="pass">
      <Handle type="target" position={Position.Top} />
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}
const nodeTypes = { step: Step, pass: Pass };

function Flow({ flow, line, pick }: { flow: AnalysisView["flow"]; line: number | null; pick: (n: FlowNode) => void }) {
  const { setViewport } = useReactFlow();
  const nodes: Node[] = useMemo(
    () =>
      flow.nodes.map((n) =>
        n.kind === "pass"
          ? { id: n.id, type: "pass", position: { x: n.col * COL + 125, y: n.row * ROW + 22 }, data: { node: n, on: false }, draggable: false, selectable: false }
          : { id: n.id, type: "step", position: { x: n.col * COL, y: n.row * ROW }, data: { node: n, on: n.line === line && n.kind !== "code" }, draggable: false },
      ),
    [flow, line],
  );
  const edges: Edge[] = useMemo(
    () =>
      flow.edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        ...(e.label && { label: e.label }),
        type: e.back ? "smoothstep" : "default",
        className: e.back ? "back" : "",
        markerEnd: { type: MarkerType.ArrowClosed },
      })),
    [flow],
  );
  const count = flow.nodes.length;
  // where the flow starts, readable (the whole width when it fits at that size): the rest is a drag away
  const width = useStore((st) => st.width);
  useEffect(() => {
    if (!width) return;
    const cols = Math.max(1, ...flow.nodes.map((n) => n.col + 1));
    const span = cols * COL - (COL - 260);
    const zoom = Math.min(1, Math.max(0.75, (width - 48) / span));
    setViewport({ x: Math.max(24, (width - span * zoom) / 2), y: 24, zoom });
  }, [count, width, setViewport, flow]);
  if (!count) return <p className="hint">The flow shows when the runbook reads (a main, no problem that stops the reading).</p>;
  return (
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodeClick={(_, n) => n.type === "step" && pick((n.data as { node: FlowNode }).node)} nodesConnectable={false} minZoom={0.2} proOptions={{ hideAttribution: true }}>
      <Background gap={18} />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

// ---------- the marker: what it asks, and trying it ----------

function MarkerPanel({ point, path, text, state, view, models, setModels }: { point: PointView | undefined; path: string; text: string; state: State; view: EditorView | undefined; models: string[]; setModels: (m: string[]) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [results, setResults] = useState<TryResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [extra, setExtra] = useState("");
  const [shownAsked, setShownAsked] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const at = point?.from;
  useEffect(() => {
    setResults(null);
    setError(null);
    setFrom(null);
    setShownAsked(null);
  }, [at]);
  if (!point) return <p className="hint">Put the cursor on a question (?("…"), or a text alone in a condition), a task or a call to a runbook to see it here.</p>;
  const isQuestion = point.kind === "question";
  const own = point.models ?? (point.model ? [point.model] : []);
  const chosen = models.length ? models : own;

  const fill = async () => {
    setError(null);
    try {
      const a = await api<{ vars: Record<string, string>; model: string; when: string } | null>(`/api/asked?path=${encodeURIComponent(path)}&line=${point.line}`);
      if (!a) return setError("the trace has no run of this line yet");
      setValues((v) => ({ ...v, ...a.vars }));
      setFrom(`the last run, ${a.when}, ${shortModel(a.model)}`);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const ask = async () => {
    setBusy(true);
    setError(null);
    setResults(null);
    abort.current = new AbortController();
    try {
      const r = await post<{ results: TryResult[] }>("/api/try", { path, source: text, at: point.from, values, models: chosen }, abort.current.signal);
      setResults(r.results);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // a good case becomes an ex("value", "answer") of the marker, with one click
  const toExample = (r: TryResult) => {
    if (!view || !point.refs || point.refs.length !== 1) return;
    const ex = `ex(${quoted(values[point.refs[0]!] ?? "")}, ${quoted(asAnswer(r.value))})`;
    const tree = syntaxTree(view.state);
    let node = tree.resolveInner(point.from, 1);
    while (node.parent && node.name !== "Question" && node.name !== "String") node = node.parent;
    if (node.name === "Question") {
      const close = node.lastChild;
      if (!close || close.name !== ")") return setError("this marker is not closed");
      view.dispatch({ changes: { from: close.from, insert: `, ${ex}` } });
    } else {
      // a text alone becomes the marker it stands for, to take its example
      const original = view.state.sliceDoc(point.from, point.to);
      view.dispatch({ changes: { from: point.from, to: point.to, insert: `?(${original}, ${ex})` } });
    }
  };

  return (
    <div className="marker">
      <div className="marker-head">
        <span className={`badge ${point.kind}`}>{point.kind === "question" ? "question" : point.kind === "task" ? "task" : "runbook"}</span>
        <code>L{point.line}</code>
        {point.free && <span className="badge free">text alone</span>}
        {point.think && <span className="badge">think</span>}
        {point.thread && <span className="badge">in {point.thread}</span>}
      </div>
      <div className="marker-label">{point.label}</div>
      <dl className="facts">
        <dt>{point.kind === "call" ? "runbook" : "answers"}</dt>
        <dd>{point.kind === "call" ? `${point.model} · ${point.points} point${point.points === 1 ? "" : "s"}` : point.models ? `a vote of ${point.models.join(", ") || point.who} (${point.who})` : `${point.model ?? "the config's model"} (${point.who})`}</dd>
        {point.kind !== "call" && (
          <>
            <dt>gives</dt>
            <dd>{point.kind === "task" ? "the model's last message (a text)" : point.token}</dd>
          </>
        )}
        <dt>runs</dt>
        <dd>{point.where}</dd>
        {point.measure && (
          <>
            <dt>last run</dt>
            <dd>{point.measure}</dd>
          </>
        )}
      </dl>
      {!!point.examples?.length && (
        <div className="examples">
          {point.examples.map((x, i) => (
            <div key={i}>
              <code>ex({quoted(x.input)}, {quoted(x.answer)})</code>
            </div>
          ))}
        </div>
      )}
      {point.kind === "task" && <p className="hint">A task works in the folder with the tools: it is tried by running the runbook (Test).</p>}
      {isQuestion && (
        <section className="try">
          <h3>Try it</h3>
          <p className="hint">The same request kli run sends: the values in &lt;var&gt; blocks, the question, the format, the examples.</p>
          {point.thread && <p className="hint">In a run it also goes with the turns before it in {point.thread}; here it is asked alone, without them.</p>}
          {[...(point.refs ?? []), ...(point.inline ?? [])].map((name) => (
            <label key={name} className="field">
              <span>{name.startsWith("${") ? name : `$${name}`}</span>
              <textarea rows={2} value={values[name] ?? ""} onChange={(e) => setValues({ ...values, [name]: e.target.value })} />
            </label>
          ))}
          {point.choice && (
            <label className="field">
              <span>the list's items, one per line</span>
              <textarea rows={3} value={values.options ?? ""} onChange={(e) => setValues({ ...values, options: e.target.value })} />
            </label>
          )}
          <div className="row">
            <button onClick={fill}>Values of the last run</button>
            {from && <span className="meta">from {from}</span>}
          </div>
          <div className="models">
            {[...new Set([...own, ...chosen, ...state.models.filter((m) => !m.endsWith("/"))])].map((m) => (
              <label key={m} className={`chip${chosen.includes(m) ? " on" : ""}`}>
                <input type="checkbox" checked={chosen.includes(m)} onChange={(e) => setModels(e.target.checked ? [...new Set([...chosen, m])] : chosen.filter((x) => x !== m))} />
                {m}
              </label>
            ))}
            <input
              className="add-model"
              placeholder="another model: location/provider/model"
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && extra.trim()) {
                  setModels([...new Set([...chosen, extra.trim()])]);
                  setExtra("");
                }
              }}
            />
          </div>
          <div className="row">
            <button className="primary" disabled={busy || !chosen.length} onClick={ask}>
              {busy ? "Asking…" : `Ask ${chosen.length === 1 ? shortModel(chosen[0]!) : `${chosen.length} models`}`}
            </button>
            {busy && <button onClick={() => abort.current?.abort()}>Stop</button>}
          </div>
          {error && <p className="error">{error}</p>}
          {results && (
            <table className="results">
              <thead>
                <tr>
                  <th>model</th>
                  <th>answer</th>
                  <th>time</th>
                  <th>tokens</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => (
                  <tr key={i} className={r.error || r.value === null ? "bad" : ""}>
                    <td>
                      {shortModel(r.model)}
                      {r.retried && <div className="meta">asked again</div>}
                      {r.thought && <div className="meta">thought: asked with room</div>}
                    </td>
                    <td>
                      {r.error ? <span className="error">{r.error}</span> : r.value === null ? <span className="error">not in the format: {shown(r.raw)}</span> : <b>{shown(r.value)}</b>}
                      {shownAsked === i && <pre className="asked">{r.asked}</pre>}
                    </td>
                    <td>{r.ms !== undefined ? `${(r.ms / 1000).toFixed(1)}s` : ""}</td>
                    <td>
                      {r.inputTokens !== undefined ? `${r.inputTokens}→${r.outputTokens}` : ""}
                      {r.costUsd ? <div className="meta">${r.costUsd.toFixed(4)}</div> : null}
                    </td>
                    <td className="actions">
                      {r.asked && <button onClick={() => setShownAsked(shownAsked === i ? null : i)}>{shownAsked === i ? "hide" : "request"}</button>}
                      {r.value !== null && r.value !== undefined && point.refs?.length === 1 && <button title="add this case to the marker as an example" onClick={() => toExample(r)}>→ ex()</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {point.refs && point.refs.length > 1 && <p className="hint">An ex(…) puts one value in the question; this one cites {point.refs.length}.</p>}
        </section>
      )}
    </div>
  );
}

// ---------- the points, as --dry lists them ----------

function Count({ a, pick }: { a: AnalysisView | undefined; pick: (line: number) => void }) {
  if (!a) return null;
  const free = a.points.filter((p) => p.free).length;
  return (
    <div className="count">
      <p className="meta">
        {a.points.length} point{a.points.length === 1 ? "" : "s"} where a model is asked{free ? ` (${free} from a text alone)` : ""} · env.model {a.who.model ?? "—"} · env.decide {a.who.decide ?? "—"}
      </p>
      <table>
        <tbody>
          {a.points.map((p, i) => (
            <tr key={i} onClick={() => pick(p.line)} className={p.kind}>
              <td>L{p.line}</td>
              <td className="label">{p.label}</td>
              <td>{p.token}</td>
              <td>{p.kind === "call" ? `${p.points} point${p.points === 1 ? "" : "s"}` : p.models ? p.models.map(shortModel).join(", ") : p.model ? shortModel(p.model) : ""}</td>
              <td className="meta">{p.where}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- running it ----------

function eventLine(e: RunEvent): string | null {
  const at = `${e.runbook ? `${e.runbook}:` : ""}L${e.line}`;
  switch (e.type) {
    case "decide":
      return `${at} ?("${shown(escaped(e.question), 50)}") → ${e.value === undefined ? "✕" : shown(e.value, 40)} · ${shortModel(String(e.model))} · ${((e.ms as number) / 1000).toFixed(1)}s${e.retried ? " · asked again" : ""}${e.default ? " · ?? value" : ""}`;
    case "task":
      return e.phase === "start" ? `${at} !("${shown(escaped(e.text), 50)}") · ${shortModel(String(e.model))} · working` : `${at} !(…) → ${e.steps ?? 0} steps · ${(((e.ms as number) ?? 0) / 1000).toFixed(1)}s${(e.changed as string[] | undefined)?.length ? ` · changed ${(e.changed as string[]).join(", ")}` : ""}`;
    case "tool":
      return `${e.inTask ? "    " : ""}${e.ok ? "●" : "✕"} ${e.label} ⎿ ${e.summary}`;
    case "print":
      return `${at} ${e.text}`;
    case "call":
      return e.phase === "start" ? `${at} ${e.name}() · runbook` : `${at} ${e.name}() → ${e.error ? "✕" : `${(((e.ms as number) ?? 0) / 1000).toFixed(1)}s`}`;
    default:
      return null;
  }
}

function Test({ a, path, text, state, view }: { a: AnalysisView | undefined; path: string; text: string; state: State; view: EditorView | undefined }) {
  const [args, setArgs] = useState<Record<string, string>>({});
  const [mode, setMode] = useState("default");
  const [lines, setLines] = useState<string[]>([]);
  const [loop, setLoop] = useState<string | null>(null);
  const [result, setResult] = useState<RunEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const run = async () => {
    setBusy(true);
    setLines([]);
    setResult(null);
    setLoop(null);
    abort.current = new AbortController();
    try {
      const given = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== ""));
      const r = await fetch("/api/run", { method: "POST", headers: { "content-type": "application/json", "x-kli-token": token }, body: JSON.stringify({ path, source: text, args: given, mode }), signal: abort.current.signal });
      if (!r.ok || !r.body) throw new Error(((await r.json()) as { error?: string }).error ?? r.statusText);
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const e = JSON.parse(buf.slice(0, nl)) as RunEvent;
          buf = buf.slice(nl + 1);
          if (e.type === "result") setResult(e);
          else if (e.type === "loop") setLoop(`foreach ${e.name} ${e.index}/${e.total}  ${shown(e.item, 60)}`);
          else {
            const l = eventLine(e);
            if (l) setLines((x) => [...x, l]);
          }
          if (view && typeof e.line === "number" && !e.runbook && (e.type === "decide" || e.type === "task" || e.type === "loop")) showRunning(view, e.line);
        }
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setResult({ type: "result", ok: false, error: { message: (e as Error).message } });
    } finally {
      setBusy(false);
      setLoop(null);
      if (view) showRunning(view, null);
    }
  };
  const err = result?.error as { message: string; line?: number; file?: string } | undefined;
  return (
    <div className="test">
      {a?.params.map((p) => (
        <label key={p.name} className="field inline">
          <span>
            {p.name} <i>{p.type}</i>
          </span>
          <input placeholder={p.default ?? "(required)"} value={args[p.name] ?? ""} onChange={(e) => setArgs({ ...args, [p.name]: e.target.value })} />
        </label>
      ))}
      <label className="field inline">
        <span>permission</span>
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          {state.modes.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </label>
      <p className="hint">The page has no one to ask: default refuses what needs permission, acceptEdits lets file edits through, as kli run --permission-mode.</p>
      <div className="row">
        <button className="primary" disabled={busy || !!a?.problems.length} onClick={run}>
          {busy ? "Running…" : "Run"}
        </button>
        {busy && <button onClick={() => abort.current?.abort()}>Stop</button>}
        {!!a?.problems.length && <span className="error">fix the problems first</span>}
      </div>
      {loop && <div className="loop">{loop}</div>}
      <pre className="log">{lines.join("\n")}</pre>
      {result && (
        <div className={`result ${result.ok ? "ok" : "bad"}`}>
          <b>{result.ok ? "✓ done" : result.interrupted ? "interrupted" : `✕ stopped${err?.line ? ` at line ${err.line}` : ""}`}</b>
          {result.ms !== undefined && (
            <span className="meta">
              {" "}
              · {((result.ms as number) / 1000).toFixed(1)}s · {String(result.inferences)} inferences{result.costUsd ? ` · $${(result.costUsd as number).toFixed(3)}` : ""} · session {String(result.session)}
            </span>
          )}
          {err && <p className="error">{err.file ? `${err.file}: ` : ""}{err.message}</p>}
          {result.value !== undefined && <pre>{typeof result.value === "string" ? result.value : JSON.stringify(result.value, null, 2)}</pre>}
        </div>
      )}
    </div>
  );
}

// ---------- the page ----------

type Tab = "flow" | "marker" | "count" | "test";

function App() {
  const [state, setState] = useState<State | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ source: string; mtime: number } | null>(null);
  const [text, setTextState] = useState("");
  const [a, setA] = useState<AnalysisView>();
  const [cursor, setCursor] = useState(0);
  const [tab, setTab] = useState<Tab>("flow");
  const [notice, setNotice] = useState<{ text: string; actions?: [string, () => void][] } | null>(null);
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const pathRef = useRef<string | null>(null);
  const seq = useRef(0);
  const dirty = !!saved && text !== saved.source;

  // kli left: the page closes when all is saved, and stays with what was not. In the editor's panel, the extension
  // stops the server and closes the panel
  const [ended, setEnded] = useState(false);
  const [copied, setCopied] = useState<{ text: string; failed?: boolean }>();
  const dirtyNow = useRef(dirty);
  dirtyNow.current = dirty;
  useEffect(() => {
    if (embedded) return;
    return onGoodbye(token, () => {
      setEnded(true);
      if (!dirtyNow.current) window.close();
    });
  }, []);

  const analyze = useCallback(async (source: string) => {
    const p = pathRef.current;
    if (!p) return;
    const n = ++seq.current;
    try {
      const r = await post<AnalysisView>("/api/analyze", { path: p, source });
      if (n !== seq.current) return;
      setA(r);
      if (view.current) showAnalysis(view.current, r);
    } catch (e) {
      setNotice({ text: (e as Error).message });
    }
  }, []);

  // the editor, once; what it asks goes to the server with the file it shows
  useEffect(() => {
    if (!host.current || view.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    view.current = createEditor(host.current, "", {
      changed: (t) => {
        setTextState(t);
        clearTimeout(timer);
        timer = setTimeout(() => void analyze(t), 250);
      },
      cursor: setCursor,
      save: () => document.dispatchEvent(new Event("kli-save")),
      complete: (t, at) => (pathRef.current ? post("/api/complete", { path: pathRef.current, source: t, at }) : Promise.resolve({ from: at, items: [] })),
      hover: (t, at) => (pathRef.current ? post("/api/hover", { path: pathRef.current, source: t, at }) : Promise.resolve(null)),
      definition: (t, at) => document.dispatchEvent(new CustomEvent("kli-definition", { detail: { text: t, at } })),
    });
  }, [analyze]);

  const open = useCallback(async (p: string, line?: number) => {
    try {
      const f = await api<{ path: string; source: string; mtime: number }>(`/api/file?path=${encodeURIComponent(p)}`);
      pathRef.current = f.path;
      setPath(f.path);
      setSaved({ source: f.source, mtime: f.mtime });
      setNotice(null);
      if (view.current) {
        setText(view.current, f.source);
        if (line) goTo(view.current, line);
      }
      history.replaceState(null, "", `?t=${token}&f=${encodeURIComponent(f.path)}${askedTheme ? `&theme=${encodeURIComponent(askedTheme)}` : ""}`);
      // the editor's panel keeps the runbook open, to open it again when the editor is (its origin is the editor's own,
      // which the page does not know: what goes is a path of the folder)
      if (embedded) window.parent.postMessage({ type: "kli-file", path: f.path }, "*");
    } catch (e) {
      setNotice({ text: (e as Error).message });
    }
  }, []);

  useEffect(() => {
    void api<State>("/api/state").then((s) => {
      setState(s);
      const wanted = new URLSearchParams(location.search).get("f") ?? s.open;
      if (wanted) void open(wanted);
    });
  }, [open]);

  const save = useCallback(
    async (over = false) => {
      if (!path || !view.current) return;
      const source = view.current.state.doc.toString();
      try {
        const r = await api<{ mtime: number }>("/api/file", { method: "PUT", body: JSON.stringify({ path, source, ...(!over && saved && { mtime: saved.mtime }) }) });
        setSaved({ source, mtime: r.mtime });
        setNotice({ text: `saved ${path} (the version before is in ${path.split("/").pop()}.bak)` });
      } catch (e) {
        const err = e as Error & { status?: number; body?: { source: string; mtime: number } };
        if (err.status === 409 && err.body)
          setNotice({
            text: `${path} changed outside the page since it was opened`,
            actions: [
              ["Save mine over it", () => void save(true)],
              ["Load the disk's", () => void open(path)],
            ],
          });
        else setNotice({ text: err.message });
      }
    },
    [path, saved, open],
  );

  useEffect(() => {
    const onSave = () => void save();
    const onDefinition = async (ev: Event) => {
      const { text: t, at } = (ev as CustomEvent<{ text: string; at: number }>).detail;
      if (!pathRef.current) return;
      const d = await post<{ path: string; line: number; col: number; here: boolean; opens: boolean } | null>("/api/definition", { path: pathRef.current, source: t, at });
      if (!d) return;
      if (d.here && view.current) goTo(view.current, d.line, d.col);
      else if (d.opens) void open(d.path, d.line);
      else setNotice({ text: `declared in ${d.path}, line ${d.line}` });
    };
    document.addEventListener("kli-save", onSave);
    document.addEventListener("kli-definition", onDefinition);
    return () => {
      document.removeEventListener("kli-save", onSave);
      document.removeEventListener("kli-definition", onDefinition);
    };
  }, [save, open]);

  // the file changed outside (the VS Code, a task, git): loaded again, or said, when the page has changes of its own
  useEffect(() => {
    const t = setInterval(async () => {
      if (!path || !saved || document.visibilityState !== "visible") return;
      try {
        const f = await api<{ source: string; mtime: number }>(`/api/file?path=${encodeURIComponent(path)}`);
        if (f.mtime === saved.mtime || f.source === saved.source) return;
        if (!dirty) {
          setSaved({ source: f.source, mtime: f.mtime });
          if (view.current) setText(view.current, f.source);
          setNotice({ text: `${path} changed outside the page: loaded again` });
        } else
          setNotice({
            text: `${path} changed outside the page, and the page has changes of its own`,
            actions: [
              ["Load the disk's", () => void open(path)],
              ["Keep mine", () => setSaved({ source: saved.source, mtime: f.mtime })],
            ],
          });
      } catch {
        /* the server went away: the page says nothing until it is back */
      }
    }, 2500);
    return () => clearInterval(t);
  }, [path, saved, dirty, open]);

  const point = useMemo(() => {
    if (!a || !view.current) return undefined;
    const inside = a.points.filter((p) => p.from <= cursor && cursor <= p.to).sort((x, y) => x.to - x.from - (y.to - y.from));
    if (inside[0]) return inside[0];
    const line = view.current.state.doc.lineAt(Math.min(cursor, view.current.state.doc.length)).number;
    return a.points.find((p) => p.line === line);
  }, [a, cursor]);

  const pickLine = (line: number) => {
    if (view.current) goTo(view.current, line);
  };

  const create = async () => {
    // a name typed with .rb keeps it; any other gets .runbook
    const typed = creating.trim();
    const ext = typed.endsWith(".rb") ? ".rb" : ".runbook";
    const name = typed.replace(/\.(runbook|rb)$/, "");
    if (!/^[\p{L}\p{N}_-]+$/u.test(name)) return setNotice({ text: "a runbook's name: letters, digits, - and _ (and .rb or .runbook)" });
    const p = `runbooks/${name}${ext}`;
    if (state?.files.includes(p)) return open(p);
    const source = `// ${name}${ext}\ntext main(text quem = "mundo") {\n    if ("$quem é o nome de uma pessoa?")\n        return ?("escreva uma saudação curta para $quem");\n    return "olá, $quem";\n}\n`;
    try {
      await api("/api/file", { method: "PUT", body: JSON.stringify({ path: p, source }) });
      const s = await api<State>("/api/state");
      setState(s);
      setCreating("");
      await open(p);
    } catch (e) {
      setNotice({ text: (e as Error).message });
    }
  };

  /** Another runbook in the editor: asked first when this one has changes not saved. */
  const choose = (f: string) =>
    dirty && f !== path ? setNotice({ text: `${path} has changes not saved`, actions: [["Save and open", async () => (await save(), void open(f))], ["Open without saving", () => void open(f)]] }) : void open(f);
  const chooseRef = useRef(choose);
  chooseRef.current = choose;

  // the editor that shows the page: its theme changed, or it opened another runbook of the folder here
  useEffect(() => {
    if (!embedded) return;
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent) return;
      const m = e.data as { type?: string; theme?: string; path?: unknown } | null;
      if (m?.type === "kli-theme") {
        applyTheme(m.theme);
        askedTheme = m.theme === "dark" || m.theme === "light" ? m.theme : null;
      } else if (m?.type === "kli-open" && typeof m.path === "string") {
        chooseRef.current(m.path);
        void api<State>("/api/state").then(setState);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const files = (state?.files ?? []).filter((f) => f.toLowerCase().includes(filter.toLowerCase()));
  const line = point?.line ?? null;

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          Runbook builder <span>· kli</span>
        </div>
        <div className="file">
          {path ?? "no runbook open"}
          {dirty && <span className="dot" title="changes not saved" />}
        </div>
        <button className="primary" disabled={ended || !dirty} onClick={() => void save()} title="Cmd/Ctrl+S">
          Save
        </button>
        {a && (
          <span className={`problems${a.problems.length ? " bad" : ""}`}>
            {a.problems.length ? `${a.problems.length} problem${a.problems.length === 1 ? "" : "s"}` : "no problems"}
          </span>
        )}
        {a?.last && <span className="meta">last run {a.last.when}</span>}
        <div className="spacer" />
        <span className="meta">{state?.root}</span>
      </header>
      {ended ? (
        <div className="notice" role="status">
          <span>{goodbyeText(dirty)}</span>
          {dirty && (
            <button onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied({ text }), () => setCopied({ text, failed: true }))}>
              {copied?.text !== text ? "Copy the text" : copied.failed ? "Not copied: select it in the editor and copy" : "Copied"}
            </button>
          )}
        </div>
      ) : notice && (
        <div className="notice">
          <span>{notice.text}</span>
          {notice.actions?.map(([label, act]) => (
            <button key={label} onClick={act}>
              {label}
            </button>
          ))}
          <button className="close" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      )}
      <main className="main">
        <aside className="side">
          <input className="filter" placeholder="filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <ul className="files">
            {files.map((f) => (
              <li key={f} className={f === path ? "on" : ""} onClick={() => choose(f)}>
                {f}
              </li>
            ))}
          </ul>
          <div className="new">
            <input placeholder="new runbook" value={creating} onChange={(e) => setCreating(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void create()} />
            <button onClick={() => void create()}>New</button>
          </div>
        </aside>
        <section className="editor" ref={host} />
        <section className="panel">
          <nav className="tabs">
            {(["flow", "marker", "count", "test"] as Tab[]).map((t) => (
              <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
                {t === "flow" ? "Flow" : t === "marker" ? "Marker" : t === "count" ? `Points${a ? ` ${a.points.length}` : ""}` : "Test"}
              </button>
            ))}
          </nav>
          <div className={`tab-body ${tab}`}>
            {tab === "flow" && a && (
              <ReactFlowProvider>
                <Flow
                  flow={a.flow}
                  line={line}
                  pick={(n) => {
                    pickLine(n.line);
                    if (n.kind === "question" || n.kind === "task" || n.kind === "call") setTab("marker");
                  }}
                />
              </ReactFlowProvider>
            )}
            {tab === "marker" && state && path && <MarkerPanel point={point} path={path} text={text} state={state} view={view.current} models={models} setModels={setModels} />}
            {tab === "count" && <Count a={a} pick={pickLine} />}
            {tab === "test" && state && path && <Test a={a} path={path} text={text} state={state} view={view.current} />}
          </div>
        </section>
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
