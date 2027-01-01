import { useEffect, useRef, useState } from "react";
import type { Turn } from "../../../core/turns.ts";
import { brief, color, columns, secs, short, tint, toolName, type Shown } from "./view.ts";

/** The turn as a machine: the prompt goes in, the model (or a stack's) works, the tools hang from it, the answer comes out. */

interface Point { x: number; y: number; r: number }
interface Edge { from: Point; to: Point; on: boolean; used: boolean; paint: string }
/** The least height; more tools, or more nodes side by side, ask for more. */
const LOW = 170;
const ROW = 26;
/** Width of a letter in the labels, about. */
const LETTER = 6.6;
/** More tools than this do not fit beside the model: the ones used least are one. */
const TOOLS = 7;

const bend = (e: Edge) => {
  const dx = (e.to.x - e.from.x) * 0.5;
  return [e.from, { x: e.from.x + dx, y: e.from.y }, { x: e.to.x - dx, y: e.to.y }, e.to] as const;
};
const spread = (n: number, i: number, from: number, to: number) => (n === 1 ? (from + to) / 2 : from + ((to - from) * i) / (n - 1));
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function arc(p: Point, r: number, a: number, b: number): string {
  const at = (x: number) => `${(p.x + r * Math.sin(x * 2 * Math.PI)).toFixed(2)},${(p.y - r * Math.cos(x * 2 * Math.PI)).toFixed(2)}`;
  const from = Math.max(0, Math.min(a, 1));
  // a step too short to see still leaves a mark
  const to = Math.min(Math.max(b, from + 0.003), from + 0.9999, 1);
  return `M${at(from)}A${r},${r} 0 ${to - from > 0.5 ? 1 : 0} 1 ${at(to)}`;
}

export function Stage({ turn, t, steps, moving, waiting, answering, onPick }: { turn: Turn; t: number; steps: Shown[]; moving: boolean; waiting: boolean; answering: boolean; onPick: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [W, setW] = useState(680);
  useEffect(() => {
    const watch = new ResizeObserver(([e]) => setW(Math.max(320, e!.contentRect.width)));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);

  const live = turn.status === "running";
  const total = live ? Math.max(t, 0.5) : Math.max(turn.dur, 0.1);
  const done = !live && t >= turn.dur && turn.status === "done";
  const edges: Edge[] = [];
  const stack = turn.stack;
  const col = columns(stack?.nodes ?? []);
  const tall = Math.max(1, ...[...col.values()].map((c) => [...col.values()].filter((x) => x === c).length));
  /** Many nodes in a column: each one's name goes at its side, not under it. */
  const beside = tall > 2;
  const uses = new Map<string, number>();
  if (!stack) for (const s of turn.steps.length > steps.length ? turn.steps : steps) if (s.kind === "tool") uses.set(s.name, (uses.get(s.name) ?? 0) + 1);
  // the model that failed stays in sight, above the one that took its place
  const failed = !stack && turn.fallback && steps.find((s) => s.kind === "model" && !s.ok && !s.running);
  const above = failed ? 40 : 0;
  const H = stack ? Math.max(150, beside ? tall * 36 + 14 : tall * 76 + 8) : Math.max(LOW + above, Math.min(uses.size, TOOLS) * ROW + 16);
  const prompt: Point = { x: 40, y: stack ? H / 2 : H / 2 - 42, r: 16 };
  const out: Point = stack ? { x: W - 40, y: H / 2, r: 16 } : { x: 40, y: H / 2 + 34, r: 16 };

  const orbs: { p: Point; model: string; steps: Shown[]; label: string; big: boolean; room: number }[] = [];
  const tools: { p: Point; name: string; steps: Shown[] }[] = [];
  if (stack) {
    const last = Math.max(0, ...col.values());
    const at = new Map<string, Point>();
    const gap = (W - 80) / (last + 2);
    for (let c = 0; c <= last; c++) {
      const mine = stack.nodes.filter((n) => col.get(n.id) === c);
      const r = beside ? 13 : Math.max(14, Math.min(24, gap / 2.6));
      mine.forEach((n, i) => at.set(n.id, { x: 40 + gap * (c + 1), y: beside ? spread(mine.length, i, 25, H - 25) : spread(mine.length, i, r + 8, H - r - 24), r }));
    }
    const fed = new Set(stack.nodes.flatMap((n) => n.from ?? []));
    for (const n of stack.nodes) {
      const p = at.get(n.id)!;
      const mine = steps.filter((s) => s.node === n.id);
      const busy = mine.some((s) => s.running);
      const ended = mine.length > 0 && !busy;
      const joining = busy && !mine.some((s) => s.kind === "tool") && t - mine[0]!.start < 2;
      const from = (n.from ?? []).filter((f) => at.has(f));
      if (!from.length) edges.push({ from: prompt, to: p, on: joining, used: mine.length > 0, paint: color(n.model) });
      for (const f of from) edges.push({ from: at.get(f)!, to: p, on: joining, used: mine.length > 0, paint: color(stack.nodes.find((x) => x.id === f)!.model) });
      if (n.output || (!stack.nodes.some((x) => x.output) && !fed.has(n.id))) edges.push({ from: p, to: out, on: busy && answering, used: ended && (done || live), paint: color(n.model) });
      orbs.push({ p, model: n.model, steps: mine, label: stack.nodes.length > 1 ? n.id : short(n.model), big: false, room: Math.max(3, Math.floor((beside ? gap - 2 * p.r - 20 : gap - 8) / LETTER)) });
    }
  } else {
    const hub: Point = { x: W * 0.45, y: (H + above) / 2 - 8, r: Math.min(54, W * 0.13) };
    const now = steps.findLast((s) => s.kind === "model")?.name ?? turn.model;
    edges.push({ from: prompt, to: hub, on: live && steps.length <= 1 && t < 4, used: true, paint: color(now) });
    edges.push({ from: hub, to: out, on: answering, used: answering || done, paint: color(now) });
    orbs.push({ p: hub, model: now, steps, label: !now && turn.kind === "runbook" ? "runbook" : turn.kind === "merge" ? "merged" : short(now), big: true, room: 34 });
    const all = [...uses.keys()];
    const kept = all.length <= TOOLS ? all : new Set([...uses].sort((a, b) => b[1] - a[1]).slice(0, TOOLS - 1).map(([n]) => n));
    const names = all.length <= TOOLS ? all : [...all.filter((n) => (kept as Set<string>).has(n)), ""];
    names.forEach((name, i) => {
      const y = H / 2 + (i - (names.length - 1) / 2) * Math.min(38, (H - 16) / names.length);
      const p: Point = { x: W - Math.min(150, W * 0.31) - Math.abs(y - H / 2) * 0.15, y, r: 10.5 };
      const used = steps.filter((s) => s.kind === "tool" && (name ? s.name === name : !(kept as Set<string>).has(s.name)));
      edges.push({ from: hub, to: p, on: used.some((s) => s.running), used: used.length > 0, paint: "var(--ink-2)" });
      tools.push({ p, name: name || `${all.length - TOOLS + 1} others`, steps: used });
    });
  }

  const lost = failed && { p: { x: W * 0.45, y: 18 }, step: failed };

  // the sparks: drawn apart from React, on the wall clock, only while the turn moves
  const scene = useRef({ edges, W, H });
  scene.current = { edges, W, H };
  useEffect(() => {
    if (!moving || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let id = 0;
    const g = canvas.current?.getContext("2d");
    const draw = (now: number) => {
      id = requestAnimationFrame(draw);
      const c = canvas.current;
      if (!c || !g) return;
      const { edges, W, H } = scene.current;
      const d = devicePixelRatio || 1;
      if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) (c.width = Math.round(W * d)), (c.height = Math.round(H * d));
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, W, H);
      const css = getComputedStyle(c);
      for (const e of edges) {
        if (!e.on) continue;
        const [a, b, m, z] = bend(e);
        g.fillStyle = css.getPropertyValue(e.paint.slice(4, -1)).trim() || "#888";
        for (let i = 0; i < 7; i++) {
          for (let tail = 0; tail < 6; tail++) {
            const u = ((now / 1100 + i / 7) % 1) - tail * 0.012;
            if (u < 0) continue;
            const v = 1 - u;
            const x = v * v * v * a.x + 3 * v * v * u * b.x + 3 * v * u * u * m.x + u * u * u * z.x;
            const y = v * v * v * a.y + 3 * v * v * u * b.y + 3 * v * u * u * m.y + u * u * u * z.y;
            // nothing is drawn inside the circles
            if (Math.hypot(x - a.x, y - a.y) < e.from.r + 4 || Math.hypot(x - z.x, y - z.y) < e.to.r + 4) continue;
            g.globalAlpha = 1 - tail / 6;
            g.beginPath();
            g.arc(x, y, 3.2 - tail * 0.4, 0, 7);
            g.fill();
          }
        }
        g.globalAlpha = 1;
      }
    };
    id = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(id);
      g?.setTransform(1, 0, 0, 1, 0, 0);
      g?.clearRect(0, 0, 1e5, 1e5);
    };
  }, [moving]);

  const doing = (list: Shown[]) => {
    const s = list.findLast((x) => x.running && x.kind === "tool") ?? list.findLast((x) => x.running);
    if (!s) return live ? "working" : turn.status === "interrupted" ? "stopped" : list.length ? turn.status : turn.kind === "merge" ? "another session" : "nothing kept";
    return s.kind === "tool" ? cut(`in ${toolName(s.name)}`, 18) : answering ? "answering" : "thinking";
  };

  return (
    <div ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ height: H }} role="img" aria-label={`Turn ${turn.id} at ${secs(t)}`}>
        {edges.map((e, i) => {
          const [a, b, m, z] = bend(e);
          return <path key={i} d={`M${a.x},${a.y}C${b.x},${b.y} ${m.x},${m.y} ${z.x},${z.y}`} fill="none" stroke={e.on ? e.paint : e.used ? "var(--ink-3)" : "var(--line)"} strokeWidth={e.on ? 2 : 1.4} opacity={e.on || !e.used ? 1 : 0.55} />;
        })}
        {[{ p: prompt, text: "Prompt", on: true, icon: "M-6,-5 L0,0 L-6,5 M1,6 H7" }, { p: out, text: "Answer", on: done, icon: "M-7,-5 H7 M-7,0 H7 M-7,5 H2" }].map((n) => (
          <g key={n.text} transform={`translate(${n.p.x},${n.p.y})`}>
            <circle r={n.p.r} fill={n.on ? "var(--accent)" : "var(--panel)"} stroke={n.on ? "var(--accent)" : "var(--line)"} strokeWidth="1.5" />
            <path d={n.icon} fill="none" stroke={n.on ? "var(--on-accent)" : "var(--ink-3)"} strokeWidth="1.8" strokeLinecap="round" />
            <text y={n.p.r + 13} textAnchor="middle">{n.text}</text>
          </g>
        ))}
        {orbs.map((o, i) => {
          const busy = o.steps.some((s) => s.running);
          const begun = o.steps.reduce((m, s) => Math.min(m, s.start), Infinity);
          const took = o.steps.length ? brief(o.steps.reduce((m, s) => Math.max(m, s.start + s.dur), 0) - begun) : "·";
          // with little room, the name is worth more than the time
          const timed = o.room >= 14;
          return (
            <g key={i} className="hit" onClick={() => o.steps.length && onPick((o.steps.findLast((s) => s.kind === "model") ?? o.steps.at(-1)!).id)}>
              <title>{o.model}</title>
              {busy && <circle className={moving ? "halo" : ""} cx={o.p.x} cy={o.p.y} r={o.p.r} fill="none" stroke={waiting ? "var(--warn)" : color(o.model)} strokeWidth="2" />}
              <circle className="face" cx={o.p.x} cy={o.p.y} r={o.p.r} fill="var(--panel)" stroke="var(--line)" />
              {/* the turn around a clock: each step where and for as long as it was */}
              {o.steps.map((s) => <path key={s.id} d={arc(o.p, o.p.r - (o.big ? 6 : 4), s.start / total, (s.start + s.dur) / total)} fill="none" strokeWidth={o.big ? 7 : 4} stroke={tint(s)} />)}
              {o.big ? (
                <>
                  <text className="big" x={o.p.x} y={o.p.y + 3} textAnchor="middle">{secs(t)}</text>
                  <text className="dim" x={o.p.x} y={o.p.y + 17} textAnchor="middle">{waiting ? "asks you" : doing(o.steps)}</text>
                  <text x={o.p.x} y={o.p.y + o.p.r + 15} textAnchor="middle">{cut(o.label, o.room)}</text>
                </>
              ) : beside ? (
                <text className="over" x={o.p.x + o.p.r + 6} y={o.p.y + 4}>{cut(o.label, timed ? o.room - took.length - 1 : o.room)}{timed && <tspan className="dim"> {took}</tspan>}</text>
              ) : (
                <>
                  <text className="dim" x={o.p.x} y={o.p.y + 4} textAnchor="middle">{took}</text>
                  <text className="over" x={o.p.x} y={o.p.y + o.p.r + 14} textAnchor="middle">{cut(o.label, o.room)}</text>
                </>
              )}
            </g>
          );
        })}
        {lost && (
          <g className="hit" onClick={() => onPick(lost.step.id)}>
            <path d={`M${lost.p.x},${lost.p.y + 11}V${orbs[0]!.p.y - orbs[0]!.p.r - 3}`} stroke="var(--bad)" strokeWidth="1.5" strokeDasharray="3 4" />
            <circle className="face" cx={lost.p.x} cy={lost.p.y} r="11" fill="var(--panel)" stroke="var(--bad)" strokeWidth="2" />
            <text x={lost.p.x} y={lost.p.y + 4} textAnchor="middle" style={{ fill: "var(--bad)", fontWeight: 700 }}>✕</text>
            <text x={lost.p.x + 20} y={lost.p.y + 4}>{cut(short(lost.step.name), 24)}</text>
          </g>
        )}
        {tools.map((n) => {
          const busy = n.steps.some((s) => s.running);
          const bad = n.steps.filter((s) => !s.ok && !s.running).length;
          const paint = busy ? "var(--ink)" : !n.steps.length ? "var(--line)" : bad === n.steps.length ? "var(--bad)" : bad ? "var(--warn)" : "var(--good)";
          const times = n.steps.length > 1 ? ` ×${n.steps.length}` : "";
          const room = Math.floor((W - n.p.x - n.p.r - 8) / LETTER) - times.length;
          return (
            <g key={n.name} className="hit" onClick={() => n.steps.length && onPick(n.steps.at(-1)!.id)}>
              <title>{`${n.name}: ${n.steps.length}${bad ? `, ${bad} failed` : ""}`}</title>
              {busy && moving && <circle className="halo" cx={n.p.x} cy={n.p.y} r={n.p.r} fill="none" stroke="var(--ink)" strokeWidth="2" />}
              <circle className="face" cx={n.p.x} cy={n.p.y} r={n.p.r} fill="var(--panel)" stroke={paint} strokeWidth="2" />
              <text x={n.p.x} y={n.p.y + 4} textAnchor="middle" style={{ fill: n.steps.length ? paint : "var(--ink-3)", fontWeight: 700 }}>{busy ? "…" : !n.steps.length ? "·" : bad === n.steps.length ? "✕" : bad ? "!" : "✓"}</text>
              <text x={n.p.x + n.p.r + 6} y={n.p.y + 4}>{cut(toolName(n.name), room)}{times}</text>
            </g>
          );
        })}
      </svg>
      <canvas ref={canvas} style={{ height: H }} aria-hidden />
    </div>
  );
}
