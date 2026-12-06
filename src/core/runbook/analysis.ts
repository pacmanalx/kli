/**
 * The combinatorial engine's analysing side (docs/kli.md, "Runbooks"): a design's results, one per run, read by
 * factor and by pair of levels. Yes or no is a rate, with Wilson's 95% interval and Pearson's χ² of independence for
 * each factor; numbers are a mean, with Student's t interval and the one-way analysis of variance's F. A level or a
 * pair of levels is apart from the whole when the whole's value is outside its interval. Pure and without
 * dependencies: the distributions are the incomplete gamma (uncertainty.ts) and the incomplete beta, as Numerical
 * Recipes writes them.
 */
import { gammaQ, lnGamma } from "./uncertainty.ts";

/** The normal distribution's 97.5% point: a 95% interval has this many standard errors on each side. */
const Z95 = 1.959963984540054;

/** A rate or a mean, of the runs of the whole, a level or a pair of levels. */
export interface Stat {
  /** How many runs. */
  n: number;
  /** The rate (0 to 1) or the mean. */
  value: number;
  /** A rate's: how many said yes. */
  yes?: number;
  /** A mean's standard deviation (n − 1). */
  sd?: number;
  /** The 95% interval; none with one run, or a mean whose runs all gave the same. */
  lo?: number;
  hi?: number;
  /** Whether the whole's value is above the interval (below) or under it (above). */
  side?: "below" | "above";
}

export interface FactorStat {
  name: string;
  /** Whether the levels differ beyond luck: χ² of independence for a rate, F for a mean; none with one level. */
  test?: { name: "chi2" | "F"; stat: number; df: number[]; p: number };
  levels: (Stat & { level: string })[];
}

export interface Analysis {
  /** The results' name, as the runbook wrote it. */
  result: string;
  kind: "rate" | "mean";
  /** The design, when the cases came straight from one. */
  design?: { name: string; how: string; cases: number; repeat: number };
  whole: Stat;
  factors: FactorStat[];
  /** Every pair of levels of two factors some run had; the ones apart from the whole. */
  pairs: { examined: number; apart: (Stat & { levels: Record<string, string> })[] };
}

/** One run: its level of each factor, as text, and its result (a yes or no as 1 or 0). */
export interface Row {
  levels: Record<string, string>;
  result: number;
}

/**
 * The analysis of `rows`, a result each, by `factors` (each with its levels in the order to show them) and by each
 * pair of them.
 */
export function analyse(rows: Row[], factors: { name: string; levels: string[] }[], kind: "rate" | "mean", about: Pick<Analysis, "result" | "design">): Analysis {
  const whole = statOf(rows.map((r) => r.result), kind);
  // apart only by more than the sums' rounding
  const slack = 1e-9 * Math.max(1, Math.abs(whole.value));
  const side = (s: Stat): Stat => {
    if (s.hi !== undefined && s.hi < whole.value - slack) return { ...s, side: "below" };
    if (s.lo !== undefined && s.lo > whole.value + slack) return { ...s, side: "above" };
    return s;
  };
  const out: FactorStat[] = factors.map((f) => {
    const groups = f.levels.map((level) => rows.filter((r) => r.levels[f.name] === level).map((r) => r.result));
    const levels = f.levels.flatMap((level, i) => (groups[i]!.length ? [{ level, ...side(statOf(groups[i]!, kind)) }] : []));
    const test = (kind === "rate" ? independence : variance)(groups.filter((g) => g.length));
    return { name: f.name, ...(test && { test }), levels };
  });
  const apart: Analysis["pairs"]["apart"] = [];
  let examined = 0;
  for (let i = 0; i < factors.length; i++)
    for (let j = i + 1; j < factors.length; j++) {
      const [a, b] = [factors[i]!, factors[j]!];
      for (const la of a.levels)
        for (const lb of b.levels) {
          const results = rows.filter((r) => r.levels[a.name] === la && r.levels[b.name] === lb).map((r) => r.result);
          if (!results.length) continue;
          examined++;
          const s = side(statOf(results, kind));
          if (s.side) apart.push({ levels: { [a.name]: la, [b.name]: lb }, ...s });
        }
    }
  // the farthest first, the ones below before the ones above
  apart.sort((x, y) => (x.side === y.side ? (x.side === "below" ? x.value - y.value : y.value - x.value) : x.side === "below" ? -1 : 1));
  return { ...about, kind, whole, factors: out, pairs: { examined, apart } };
}

/** A rate (results of 1 and 0) with Wilson's interval, or a mean with Student's t. */
export function statOf(results: number[], kind: "rate" | "mean"): Stat {
  const n = results.length;
  const sum = results.reduce((a, b) => a + b, 0);
  if (kind === "rate") return { n, value: sum / n, yes: sum, ...wilson(sum, n) };
  const mean = sum / n;
  if (n < 2) return { n, value: mean };
  const sd = Math.sqrt(results.reduce((a, x) => a + (x - mean) ** 2, 0) / (n - 1));
  if (sd === 0) return { n, value: mean, sd };
  const half = (tQuantile(0.975, n - 1) * sd) / Math.sqrt(n);
  return { n, value: mean, sd, lo: mean - half, hi: mean + half };
}

/** Wilson's 95% interval of k yes in n: right where the normal approximation fails, near 0, near 1 and with few runs. */
export function wilson(k: number, n: number): { lo: number; hi: number } {
  const p = k / n;
  const z2 = Z95 * Z95;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  // at 0 and at n the bound is 0 or 1 exactly, which the sum only comes near
  return { lo: k === 0 ? 0 : Math.max(0, center - half), hi: k === n ? 1 : Math.min(1, center + half) };
}

/** Pearson's χ² of independence of the levels (each a group of 1 and 0) and the answer: whether the rate depends on the level. */
export function independence(groups: number[][]): FactorStat["test"] {
  if (groups.length < 2) return undefined;
  const n = groups.reduce((a, g) => a + g.length, 0);
  const yes = groups.reduce((a, g) => a + g.reduce((x, y) => x + y, 0), 0);
  if (yes === 0 || yes === n) return { name: "chi2", stat: 0, df: [groups.length - 1], p: 1 };
  let stat = 0;
  for (const g of groups) {
    const k = g.reduce((x, y) => x + y, 0);
    for (const [observed, share] of [[k, yes / n], [g.length - k, (n - yes) / n]] as const) {
      const expected = g.length * share;
      stat += (observed - expected) ** 2 / expected;
    }
  }
  const df = groups.length - 1;
  return { name: "chi2", stat, df: [df], p: gammaQ(df / 2, stat / 2) };
}

/** The one-way analysis of variance: whether the mean depends on the level, by the F of between and within. */
export function variance(groups: number[][]): FactorStat["test"] {
  const k = groups.length;
  const n = groups.reduce((a, g) => a + g.length, 0);
  if (k < 2 || n - k < 1) return undefined;
  const mean = groups.reduce((a, g) => a + g.reduce((x, y) => x + y, 0), 0) / n;
  let between = 0;
  let within = 0;
  for (const g of groups) {
    const m = g.reduce((x, y) => x + y, 0) / g.length;
    between += g.length * (m - mean) ** 2;
    within += g.reduce((a, x) => a + (x - m) ** 2, 0);
  }
  const df = [k - 1, n - k];
  if (within === 0) return { name: "F", stat: between === 0 ? 0 : Infinity, df, p: between === 0 ? 1 : 0 };
  const f = between / df[0]! / (within / df[1]!);
  return { name: "F", stat: f, df, p: betaI(df[1]! / (df[1]! + df[0]! * f), df[1]! / 2, df[0]! / 2) };
}

/** Student's t distribution's point below which `p` of it lies, with `df` degrees of freedom, by bisection. */
export function tQuantile(p: number, df: number): number {
  let lo = 0;
  let hi = 1e6;
  for (let i = 0; i < 200 && hi - lo > 1e-12 * Math.max(1, lo); i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, df) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function tCdf(t: number, df: number): number {
  const tail = 0.5 * betaI(df / (df + t * t), df / 2, 0.5);
  return t >= 0 ? 1 - tail : tail;
}

/** I_x(a, b), the regularized incomplete beta: its continued fraction (Lentz), on the side where it converges fast. */
export function betaI(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaFraction(x, a, b)) / a : 1 - (front * betaFraction(1 - x, b, a)) / b;
}

function betaFraction(x: number, a: number, b: number): number {
  const EPS = 1e-15;
  const TINY = 1e-300;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < TINY) d = TINY;
  d = 1 / d;
  let h = d;
  for (let m = 1; m < 1000; m++) {
    const m2 = 2 * m;
    let an = (m * (b - m) * x) / ((a + m2 - 1) * (a + m2));
    d = 1 + an * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = 1 + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    h *= d * c;
    an = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + m2 + 1));
    d = 1 + an * d;
    if (Math.abs(d) < TINY) d = TINY;
    c = 1 + an / c;
    if (Math.abs(c) < TINY) c = TINY;
    d = 1 / d;
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < EPS) break;
  }
  return h;
}

/** A rate as a percent; a mean with three digits that count (a big one whole). */
const percent = (x: number) => `${Math.round(x * 100)}%`;
const figure = (x: number) => (Math.abs(x) >= 1000 ? String(Math.round(x)) : String(Number(x.toPrecision(3))));
const pValue = (p: number) => (p < 0.0001 ? "< 0.0001" : `= ${Number(p.toFixed(4))}`);

/** The analysis as markdown: the whole, a table per factor, and the pairs of levels apart from the whole. */
export function report(a: Analysis): string {
  const rate = a.kind === "rate";
  const shown = rate ? percent : figure;
  const interval = (s: Stat) => (s.lo === undefined || s.hi === undefined ? "—" : rate ? `${Math.round(s.lo * 100)}–${percent(s.hi)}` : `${figure(s.lo)}–${figure(s.hi)}`);
  const mark = (s: Stat) => (s.side === "below" ? "▼" : s.side === "above" ? "▲" : "");
  const cells = (s: Stat) => (rate ? [String(s.n), String(s.yes), percent(s.value), interval(s), mark(s)] : [String(s.n), figure(s.value), s.sd === undefined ? "—" : figure(s.sd), interval(s), mark(s)]);
  const head = rate ? ["runs", "yes", "rate", "95%", ""] : ["runs", "mean", "sd", "95%", ""];
  const table = (first: string[], rows: string[][]) =>
    [`| ${[...first, ...head].join(" | ")} |`, `|${[...first.map(() => "---"), "--:", "--:", "--:", "---", "---"].join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");
  const w = a.whole;
  const whole = rate ? `**${w.yes} of ${w.n} yes: ${percent(w.value)}** (95%: ${interval(w)})` : `**mean ${figure(w.value)}** (95%: ${interval(w)}) · sd ${w.sd === undefined ? "—" : figure(w.sd)} · ${w.n} runs`;
  const design = a.design ? ` · ${a.design.cases} case${a.design.cases === 1 ? "" : "s"}${a.design.repeat > 1 ? ` × ${a.design.repeat} repeats` : ""}, ${a.design.how} of ${a.factors.map((f) => f.name).join(", ")}` : "";
  const out = [`## ${a.result}${a.design ? ` over ${a.design.name}` : ""}`, "", `${whole}${design}`];
  for (const f of a.factors) {
    const test = f.test ? ` · ${f.test.name === "chi2" ? "χ²" : "F"} p ${pValue(f.test.p)}` : "";
    out.push("", `### ${f.name}${test}`, "", table([f.name], f.levels.map((l) => [l.level, ...cells(l)])));
  }
  if (a.pairs.examined) {
    const { examined, apart } = a.pairs;
    const at = shown(w.value);
    out.push("", "### Pairs of levels apart from the whole", "");
    if (!apart.length) out.push(`Of ${examined} pairs of levels, none has the whole's ${at} outside its 95% interval.`);
    else {
      out.push(`Of ${examined} pairs of levels, ${apart.length} ${apart.length === 1 ? "has" : "have"} the whole's ${at} outside ${apart.length === 1 ? "its" : "their"} 95% interval; at 95%, luck alone puts about 1 in 20 there.`, "");
      const names = (p: (typeof apart)[number]) => Object.keys(p.levels);
      // a table for each pair of factors, in the order the factors are
      const groups = new Map<string, typeof apart>();
      for (const p of apart) groups.set(names(p).join("\u0000"), [...(groups.get(names(p).join("\u0000")) ?? []), p]);
      const order = [...groups.keys()].sort((x, y) => a.factors.findIndex((f) => f.name === x.split("\u0000")[0]) - a.factors.findIndex((f) => f.name === y.split("\u0000")[0]) || a.factors.findIndex((f) => f.name === x.split("\u0000")[1]) - a.factors.findIndex((f) => f.name === y.split("\u0000")[1]));
      out.push(order.map((k) => table(k.split("\u0000"), groups.get(k)!.map((p) => [...Object.values(p.levels), ...cells(p)]))).join("\n\n"));
    }
  }
  return out.join("\n");
}
