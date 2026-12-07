import { pointModels, shortModel, tokenLabel, type Analysis, type Point, type Span, type Stmt } from "../../core/index.ts";
import { markerLabel } from "../runbook-view.ts";

/**
 * The runbookbuilder's flow: a view drawn from the program's tree, not a place to edit it (the text is the truth). Each
 * question, task and call to another runbook is a node, colored by what it is; an if or a switch opens its branches
 * side by side; a loop goes back to its head; the code that asks no model is folded in one node per run of lines.
 * Positions are in columns and rows: the page multiplies them.
 */

/** `pass`: a point the way that skips a branch or a loop goes through, beside it, so it does not cross its nodes. */
export type FlowKind = "start" | "end" | "question" | "task" | "call" | "branch" | "loop" | "code" | "return" | "pass";

export interface FlowNode {
  id: string;
  kind: FlowKind;
  /** What the node shows: a marker as ?("…"), a branch as its condition, code as its first line. */
  label: string;
  line: number;
  /** A marker's token and who answers: "bool · qwen3:14b". */
  detail?: string;
  /** A text alone (the free line), read as a marker. */
  free?: boolean;
  col: number;
  row: number;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  /** Back to a loop's head. */
  back?: boolean;
}

type Exit = { id: string; label?: string };
type Placed = { exits: Exit[]; rows: number; cols: number; first?: string };

/** Code that asks no model: folded, shown by its first line. */
const PLAIN = new Set<Stmt["kind"]>(["var", "assign", "step", "expr"]);

export function flowOf(a: Analysis): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const main = a.checked?.main;
  if (!main) return { nodes, edges };
  const points = a.checked!.points;
  const source = a.source;
  let n = 0;
  const returns: Exit[] = [];
  /** The loops and switches we are in: where a break goes, and where a continue goes back to. */
  const around: { id: string; loop: boolean; breaks: Exit[] }[] = [];

  const add = (kind: FlowKind, label: string, line: number, col: number, row: number, extra: Partial<FlowNode> = {}): string => {
    const id = `n${++n}`;
    nodes.push({ id, kind, label, line, col, row, ...extra });
    return id;
  };
  const link = (from: Exit[], to: string, back = false) => {
    for (const e of from) edges.push({ id: `e${edges.length + 1}`, source: e.id, target: to, ...(e.label && { label: e.label }), ...(back && { back: true }) });
  };
  const text = (s: Span, max = 40) => {
    const t = source.slice(s.start, s.end).replace(/\s+/g, " ").trim();
    return t.length > max ? t.slice(0, max - 1) + "…" : t;
  };
  const inside = (s: Span) => points.filter((p) => p.marker.span.start >= s.start && p.marker.span.end <= s.end);
  const pointNode = (p: Point, col: number, row: number): string => {
    const m = p.marker;
    if (m.kind === "call") return add("call", `${m.callee}()`, m.span.line, col, row, { detail: `runbook · ${p.runbook!.points} point${p.runbook!.points === 1 ? "" : "s"}` });
    const models = pointModels(a, p);
    return add(m.kind === "task" ? "task" : "question", markerLabel(p, source, 44), m.span.line, col, row, {
      detail: `${tokenLabel(p.token)}${p.voters ? ` · a vote of ${models.length ? models.map(shortModel).join(", ") : p.voters.join(", ")}` : models[0] ? ` · ${shortModel(models[0])}` : ""}`,
      ...(m.free && { free: true }),
    });
  };
  /** A head (an if's condition, a loop's): the question it asks, or the code it is. */
  const head = (kind: "branch" | "loop", label: string, span: Span, line: number, col: number, row: number): { id: string; asked: boolean } => {
    const asked = inside(span);
    if (asked.length === 1 && asked[0]!.marker.kind !== "call") return { id: pointNode(asked[0]!, col, row), asked: true };
    return { id: add(kind, label, line, col, row, asked.length ? { detail: `${asked.length} questions` } : {}), asked: false };
  };

  /**
   * The way from a head that skips the rows below it (a branch not taken, a loop done): out to a column beside them,
   * down it, and back, so it crosses none of their nodes. Nothing to skip, nothing beside.
   */
  const passBeside = (from: string, label: string, col: number, top: number, bottom: number, line: number): Exit => {
    if (bottom < top) return { id: from, label };
    const first = add("pass", "", line, col, top);
    link([{ id: from, label }], first);
    if (bottom === top) return { id: first };
    const last = add("pass", "", line, col, bottom);
    link([{ id: first }], last);
    return { id: last };
  };

  const seq = (stmts: Stmt[], incoming: Exit[], col: number, row: number): Placed => {
    let exits = incoming;
    let rows = 0;
    let cols = 1;
    let first: string | undefined;
    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i]!;
      // a run of plain lines that asks no model is one node
      if (PLAIN.has(s.kind) && !inside(s.span).length) {
        let k = i;
        while (k + 1 < stmts.length && PLAIN.has(stmts[k + 1]!.kind) && !inside(stmts[k + 1]!.span).length) k++;
        const more = k - i;
        const id = add("code", `${text(s.span)}${more ? ` +${more}` : ""}`, s.span.line, col, row + rows);
        link(exits, id);
        first ??= id;
        exits = [{ id }];
        rows++;
        i = k;
        continue;
      }
      const p = stmt(s, exits, col, row + rows);
      first ??= p.first;
      exits = p.exits;
      rows += p.rows;
      cols = Math.max(cols, p.cols);
    }
    return { exits, rows, cols, ...(first && { first }) };
  };

  const stmt = (s: Stmt, incoming: Exit[], col: number, row: number): Placed => {
    switch (s.kind) {
      case "block":
        return seq(s.body, incoming, col, row);
      case "if": {
        const h = head("branch", `if (${text(s.cond.span, 36)})`, s.cond.span, s.span.line, col, row);
        link(incoming, h.id);
        const [yes, no] = h.asked && s.cond.kind === "ask" ? ["yes", "no"] : ["then", "else"];
        const then = stmt(s.then, [{ id: h.id, label: yes }], col, row + 1);
        const other = s.else ? stmt(s.else, [{ id: h.id, label: no }], col + then.cols, row + 1) : undefined;
        // without an else, the way that skips the branch goes beside it
        const skip = other ? undefined : passBeside(h.id, no, col + then.cols, row + 1, row + then.rows, s.span.line);
        return {
          exits: [...then.exits, ...(other ? other.exits : [skip!])],
          rows: 1 + Math.max(then.rows, other?.rows ?? 0),
          cols: then.cols + (other?.cols ?? (then.rows ? 1 : 0)),
          first: h.id,
        };
      }
      case "while":
      case "for":
      case "foreach": {
        const span = s.kind === "foreach" ? s.list.span : s.kind === "while" ? s.cond.span : (s.cond?.span ?? s.span);
        const label = s.kind === "foreach" ? `${s.parallel ? "parallel " : ""}foreach (${s.name} in ${text(s.list.span, s.parallel ? 19 : 28)})` : s.kind === "while" ? `while (${text(s.cond.span, 32)})` : `for (${text(s.cond?.span ?? s.span, 32)})`;
        const h = head("loop", label, span, s.span.line, col, row);
        link(incoming, h.id);
        around.push({ id: h.id, loop: true, breaks: [] });
        const body = stmt(s.body, [{ id: h.id, label: s.kind === "foreach" ? "each" : h.asked ? "yes" : "loop" }], col, row + 1);
        const { breaks } = around.pop()!;
        link(body.exits, h.id, true);
        // out of the loop, beside its body
        const done = passBeside(h.id, h.asked ? "no" : "done", col + body.cols, row + 1, row + body.rows, s.span.line);
        return { exits: [done, ...breaks], rows: 1 + body.rows, cols: body.cols + (body.rows ? 1 : 0), first: h.id };
      }
      case "do": {
        around.push({ id: "", loop: true, breaks: [] });
        const body = stmt(s.body, incoming, col, row);
        const h = head("loop", `while (${text(s.cond.span, 32)})`, s.cond.span, s.cond.span.line, col, row + body.rows);
        // a continue goes to the condition
        const me = around.pop()!;
        link(body.exits, h.id);
        if (body.first) link([{ id: h.id, label: h.asked ? "yes" : "again" }], body.first, true);
        return { exits: [{ id: h.id, label: h.asked ? "no" : "done" }, ...me.breaks], rows: body.rows + 1, cols: body.cols, first: body.first ?? h.id };
      }
      case "switch": {
        const h = head("branch", `switch (${text(s.subject.span, 32)})`, s.subject.span, s.span.line, col, row);
        link(incoming, h.id);
        around.push({ id: h.id, loop: false, breaks: [] });
        let offset = 0;
        let rows = 0;
        let falling: Exit[] = [];
        for (const c of s.cases) {
          const label = [...c.labels.map(String), ...(c.isDefault ? ["default"] : [])].join(", ");
          const body = seq(c.body, [{ id: h.id, label }, ...falling], col + offset, row + 1);
          // without a break, a case goes on into the next, as in C
          falling = body.exits;
          offset += body.cols;
          rows = Math.max(rows, body.rows);
        }
        const { breaks } = around.pop()!;
        const other = s.cases.some((c) => c.isDefault) ? [] : [passBeside(h.id, "other", col + offset, row + 1, row + rows, s.span.line)];
        return { exits: [...breaks, ...falling, ...other], rows: 1 + rows, cols: Math.max(1, offset) + other.length, first: h.id };
      }
      case "return": {
        const asked = s.value ? inside(s.value.span) : [];
        const id = asked.length === 1 ? pointNode(asked[0]!, col, row) : add("return", text(s.span), s.span.line, col, row);
        link(incoming, id);
        returns.push({ id });
        return { exits: [], rows: 1, cols: 1, first: id };
      }
      case "break": {
        const target = around.at(-1);
        if (target) target.breaks.push(...incoming);
        return { exits: [], rows: 0, cols: 1 };
      }
      case "continue": {
        const loop = [...around].reverse().find((x) => x.loop && x.id);
        if (loop) link(incoming, loop.id, true);
        return { exits: [], rows: 0, cols: 1 };
      }
      default: {
        // a line with questions or tasks in it: one node each, in the order they are asked; without, a code node
        const asked = inside(s.span);
        if (!asked.length) {
          const id = add("code", text(s.span), s.span.line, col, row);
          link(incoming, id);
          return { exits: [{ id }], rows: 1, cols: 1, first: id };
        }
        let exits = incoming;
        let first: string | undefined;
        asked.forEach((p, i) => {
          const id = pointNode(p, col, row + i);
          link(exits, id);
          first ??= id;
          exits = [{ id }];
        });
        return { exits, rows: asked.length, cols: 1, ...(first && { first }) };
      }
    }
  };

  const args = main.params.map((p) => p.name).join(", ");
  const start = add("start", `main(${args})`, main.span.line, 0, 0);
  const body = stmt(main.body, [{ id: start }], 0, 1);
  const end = add("end", "end", main.body.span.end ? a.lines.at(main.body.span.end).line : main.span.line, 0, 1 + body.rows);
  link([...body.exits, ...returns], end);
  return { nodes, edges };
}
