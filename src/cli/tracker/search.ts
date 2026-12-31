import type { Mark, Step, Turn } from "../../core/turns.ts";
import { readInput, short, toolName } from "./page/view.ts";

/** The search in a session: every text its turns keep, the long ones too, which the page does not have. */

export interface Hit {
  turn: number;
  kind: "prompt" | "answer" | "error" | "step" | "mark";
  /** The step's or the mark's. */
  id?: string;
  /** Where it is, in a few words: "Answer", "Read a.ts", "L7 ?("…")". */
  title: string;
  /** The first place, with what is around it. */
  before: string;
  match: string;
  after: string;
  /** How many times it is there. */
  times: number;
}
export interface Found { hits: Hit[]; total: number; turns: number }

export const QUERY_MIN = 2;
export const QUERY_MAX = 200;
const HITS_MAX = 200;
const BEFORE = 24;
const AFTER = 160;

/** Without case or accents, each character still in its place: an index in it is one in the text. */
export const fold = (text: string) => text.replace(/[^\x00-\x7f]/g, (c) => c.normalize("NFD")[0]!.toLowerCase()[0]!).replace(/[A-Z]+/g, (s) => s.toLowerCase());

/** Where the query, folded, begins in the text. */
export function places(text: string, query: string): number[] {
  const out: number[] = [];
  if (!query) return out;
  const folded = fold(text);
  for (let i = folded.indexOf(query); i >= 0; i = folded.indexOf(query, i + query.length)) out.push(i);
  return out;
}

const flat = (text: string) => text.replace(/\s+/g, " ");
type Around = Pick<Hit, "before" | "match" | "after" | "times">;

/** The query in the texts of one place: the first time, and how many. */
function look(texts: (string | undefined)[], query: string): Around | undefined {
  let first: Around | undefined;
  let times = 0;
  for (const raw of texts) {
    if (!raw) continue;
    // a file name from macOS may come with its accents apart
    const text = raw.normalize("NFC");
    const at = places(text, query);
    if (!at.length) continue;
    times += at.length;
    const from = at[0]!;
    const to = from + query.length;
    first ??= {
      before: (from > BEFORE ? "…" : "") + flat(text.slice(Math.max(0, from - BEFORE), from)),
      match: text.slice(from, to),
      after: flat(text.slice(to, to + AFTER)) + (to + AFTER < text.length ? "…" : ""),
      times: 0,
    };
  }
  return first && { ...first, times };
}

/** As written, or as the page draws it: "a **big** one" is "a big one" there. */
const answerIn = (text: string, query: string) => look([text], query) ?? look([text.replace(/\*\*|~~|`+/g, "")], query);

const stepTitle = (s: Step) => [s.place, s.node, `${s.kind === "model" ? short(s.name) : toolName(s.name)}${s.kind === "tool" && s.detail ? ` ${s.detail}` : ""}`].filter(Boolean).join(" · ");
const markTitle = (m: Mark) => `${m.place} ${m.kind === "task" ? "!" : "?"}("${m.what || "…"}")`;

/** Every place of the session with the query, the newest turn first, each turn from its prompt on. */
export function search(turns: Turn[], text: string): Found {
  const query = fold(text.normalize("NFC").trim());
  const found: Found = { hits: [], total: 0, turns: 0 };
  if (!query) return found;
  for (const t of turns.toReversed()) {
    const before = found.total;
    const add = (at: Pick<Hit, "kind" | "id" | "title">, around: Around | undefined) => {
      if (!around) return;
      found.total++;
      if (found.hits.length < HITS_MAX) found.hits.push({ turn: t.id, ...at, ...around });
    };
    add({ kind: "prompt", title: "Prompt" }, look([t.prompt], query));
    for (const a of t.answers) add({ kind: "answer", title: a.node ? `Answer · ${a.node}` : "Answer" }, answerIn(a.text, query));
    if (t.error && t.status !== "done") add({ kind: "error", title: "Error" }, look([t.error], query));
    for (const m of t.marks ?? []) add({ kind: "mark", id: m.id, title: markTitle(m) }, look([m.input ?? [m.given, m.what].filter(Boolean).join("\n"), m.output ?? m.value, m.error, m.each?.map((x) => x.said ?? "").join("\n"), m.changed?.join("\n")], query));
    // a call's text is the turn's answer or a question's too: it shows once, there
    const said = new Set([...t.answers.map((a) => a.text), t.error, ...(t.marks ?? []).flatMap((m) => [m.output, m.value, m.error])]);
    for (const s of t.steps) {
      if (s.kind === "model") add({ kind: "step", id: s.id, title: stepTitle(s) }, look([s.name, said.has(s.output) ? undefined : (s.output ?? s.detail)], query));
      else add({ kind: "step", id: s.id, title: stepTitle(s) }, look([s.input === undefined ? undefined : readInput(s.name, s.input).text, s.output, `${toolName(s.name)} ${s.detail}`, s.summary], query));
    }
    if (found.total > before) found.turns++;
  }
  return found;
}
