/**
 * The combinatorial engine's generating side (docs/kli.md, "Runbooks"): the cases a design covers. Pure and in
 * indexes: a factor is how many levels it has, a case one level of each, and what `exclude` takes out comes as the
 * level tuples it forbids. Every choice the generator makes among equally good ones comes from `next`, the run's draws
 * (chance.ts): the same seed gives the same cases, and no one picked them by hand.
 *
 * The cover of strength t is IPOG (Lei et al., 2007), written by hand, with the constraints kept as the rows grow
 * (IPOG-C, Yu et al., 2013): a partial case is kept only if some full case that exclude allows completes it, so every
 * t-tuple that appears in an allowed case is covered, and no case breaks a constraint.
 */

import { below, shuffled } from "./chance.ts";

/** How a design chooses its cases. */
export type How = "product" | "pairwise" | "cover" | "latin" | "stratified";

export const HOWS: readonly How[] = ["product", "pairwise", "cover", "latin", "stratified"];

/** What one exclude forbids: the levels (by index, in `factors`' order) of the factors it names. */
export interface Constraint {
  /** The factors it names, by index, ascending. */
  factors: number[];
  /** The level tuples it takes out, as keys (`levelKey`). */
  forbidden: Set<string>;
}

/** At most this many cases in a product, or in the combinations of the factors one exclude names. */
export const PRODUCT_MAX = 100_000;

/** A level tuple as a key: 0,2,1. */
export const levelKey = (levels: readonly number[]): string => levels.join(",");

/** A case being built: a level for each factor, or undefined while it is still open. */
type Row = (number | undefined)[];

/** How many cases all the combinations make. */
export function productSize(levels: readonly number[]): number {
  return levels.reduce((n, l) => n * l, 1);
}

/**
 * Whether a case, whole or partial, can stand: some full case that the constraints allow completes it. The constraints
 * that share factors are searched together, each group on its own (a group's answer for an assignment is kept).
 */
export class Validity {
  private readonly groups: { factors: number[]; constraints: Constraint[] }[] = [];
  private readonly memo = new Map<string, boolean>();

  constructor(
    private readonly levels: readonly number[],
    constraints: readonly Constraint[],
  ) {
    // factors joined by a constraint are in one group (union-find over the factors)
    const parent = levels.map((_, i) => i);
    const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
    for (const c of constraints) for (const f of c.factors.slice(1)) parent[root(f)] = root(c.factors[0]!);
    const byRoot = new Map<number, { factors: Set<number>; constraints: Constraint[] }>();
    for (const c of constraints) {
      if (!c.factors.length) continue;
      const r = root(c.factors[0]!);
      const g = byRoot.get(r) ?? { factors: new Set<number>(), constraints: [] };
      c.factors.forEach((f) => g.factors.add(f));
      g.constraints.push(c);
      byRoot.set(r, g);
    }
    for (const g of byRoot.values()) this.groups.push({ factors: [...g.factors].sort((a, b) => a - b), constraints: g.constraints });
  }

  /** No constraint at all: every case stands. */
  get free(): boolean {
    return !this.groups.length;
  }

  ok(row: readonly (number | undefined)[]): boolean {
    for (const [i, g] of this.groups.entries()) {
      const key = `${i}:${g.factors.map((f) => row[f] ?? "").join(",")}`;
      let known = this.memo.get(key);
      if (known === undefined) {
        const values: Row = [...row];
        known = this.search(g, values);
        this.memo.set(key, known);
      }
      if (!known) return false;
    }
    return true;
  }

  /** Depth first over the group's open factors, cutting where a constraint with all its factors set forbids. */
  private search(g: { factors: number[]; constraints: Constraint[] }, values: Row): boolean {
    for (const c of g.constraints) {
      const set = c.factors.map((f) => values[f]);
      if (set.every((v) => v !== undefined) && c.forbidden.has(levelKey(set as number[]))) return false;
    }
    const open = g.factors.find((f) => values[f] === undefined);
    if (open === undefined) return true;
    for (let v = 0; v < this.levels[open]!; v++) {
      values[open] = v;
      if (this.search(g, values)) {
        values[open] = undefined;
        return true;
      }
    }
    values[open] = undefined;
    return false;
  }
}

/** Every combination of `levels` (by index), the first factor changing slowest. */
export function* combos(levels: readonly number[]): Generator<number[]> {
  if (!levels.length) {
    yield [];
    return;
  }
  const at = levels.map(() => 0);
  if (levels.some((l) => l <= 0)) return;
  for (;;) {
    yield [...at];
    let i = levels.length - 1;
    while (i >= 0 && ++at[i]! === levels[i]) at[i--] = 0;
    if (i < 0) return;
  }
}

/** The ways of choosing `t` of `items`, in order. */
export function choose<T>(items: readonly T[], t: number): T[][] {
  if (t === 0) return [[]];
  if (t > items.length) return [];
  const out: T[][] = [];
  const pick = (from: number, chosen: T[]) => {
    if (chosen.length === t) {
      out.push(chosen);
      return;
    }
    for (let i = from; i <= items.length - (t - chosen.length); i++) pick(i + 1, [...chosen, items[i]!]);
  };
  pick(0, []);
  return out;
}

/** Every case the constraints allow, the first factor changing slowest. */
export function product(levels: readonly number[], validity: Validity): number[][] {
  const size = productSize(levels);
  if (size > PRODUCT_MAX) throw new Error(`the product of these factors is ${size} cases, more than ${PRODUCT_MAX}: pairwise or cover(t, …) covers them with far fewer`);
  const out: number[][] = [];
  const row: Row = levels.map(() => undefined);
  const walk = (f: number) => {
    if (f === levels.length) {
      out.push([...(row as number[])]);
      return;
    }
    for (let v = 0; v < levels[f]!; v++) {
      row[f] = v;
      if (validity.ok(row)) walk(f + 1);
    }
    row[f] = undefined;
  };
  walk(0);
  return out;
}

/**
 * Cases where every t-tuple of levels that some allowed case has appears at least once: IPOG with the constraints.
 * The factors go from the one with the most levels; a new factor's level in each row is the one that covers the most
 * tuples still open (the draw breaks a tie), and the tuples left get new rows, or the open places of one that takes
 * them. The places still open at the end get a level the constraints allow, drawn.
 */
export function cover(t: number, levels: readonly number[], validity: Validity, next: () => number): number[][] {
  const k = levels.length;
  if (t < 1) throw new Error("a cover's strength t is 1 or more");
  if (t >= k) return product(levels, validity);
  const order = levels.map((n, i) => ({ n, i })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.i);
  const blank = (): Row => levels.map(() => undefined);
  const rows: Row[] = [];
  const first = order.slice(0, t);
  for (const c of combos(first.map((f) => levels[f]!))) {
    const row = blank();
    first.forEach((f, j) => (row[f] = c[j]));
    if (validity.ok(row)) rows.push(row);
  }
  for (let p = t; p < k; p++) {
    const f = order[p]!;
    // the t-tuples this factor makes with t-1 of the ones before it that some allowed case has: the ones to cover
    const groups = choose(order.slice(0, p), t - 1).map((g) => [...g].sort((a, b) => a - b));
    const key = (gi: number, row: Row) => `${gi}:${levelKey(groups[gi]!.map((x) => row[x]!))}:${row[f]}`;
    const open = new Set<string>();
    const tuples = new Map<string, { gi: number; levels: number[]; v: number }>();
    for (const [gi, g] of groups.entries())
      for (const c of combos(g.map((x) => levels[x]!)))
        for (let v = 0; v < levels[f]!; v++) {
          const row = blank();
          g.forEach((x, j) => (row[x] = c[j]));
          row[f] = v;
          if (!validity.ok(row)) continue;
          const id = key(gi, row);
          open.add(id);
          tuples.set(id, { gi, levels: c, v });
        }
    const coveredBy = (row: Row): string[] =>
      row[f] === undefined ? [] : groups.flatMap((g, gi) => (g.some((x) => row[x] === undefined) ? [] : [key(gi, row)])).filter((id) => open.has(id));
    // horizontal: each row gets the level that covers the most open tuples
    for (const row of rows) {
      let best = -1;
      let choices: number[] = [];
      for (let v = 0; v < levels[f]!; v++) {
        row[f] = v;
        if (!validity.ok(row)) continue;
        const gain = coveredBy(row).length;
        if (gain > best) {
          best = gain;
          choices = [v];
        } else if (gain === best) choices.push(v);
      }
      row[f] = choices.length ? choices[below(choices.length, next)] : undefined;
      for (const id of coveredBy(row)) open.delete(id);
    }
    // vertical: the tuples left go in the first row whose open places take them, or in a new row
    for (const id of [...open]) {
      if (!open.has(id)) continue;
      const tuple = tuples.get(id)!;
      const g = groups[tuple.gi]!;
      const places = [...g, f];
      const values = [...tuple.levels, tuple.v];
      let home: Row | undefined;
      for (const row of rows) {
        if (!places.every((x, j) => row[x] === undefined || row[x] === values[j])) continue;
        const before = [...row];
        places.forEach((x, j) => (row[x] = values[j]));
        if (validity.ok(row)) {
          home = row;
          break;
        }
        before.forEach((v, j) => (row[j] = v));
      }
      if (!home) {
        home = blank();
        places.forEach((x, j) => (home![x] = values[j]));
        rows.push(home);
      }
      for (const covered of coveredBy(home)) open.delete(covered);
      open.delete(id);
    }
  }
  return rows.map((row) => fill(row, levels, validity, next, order));
}

/** A row's open places, each given a level the constraints allow, drawn among them. */
function fill(row: Row, levels: readonly number[], validity: Validity, next: () => number, order: readonly number[]): number[] {
  for (const f of order) {
    if (row[f] !== undefined) continue;
    const allowed: number[] = [];
    for (let v = 0; v < levels[f]!; v++) {
      row[f] = v;
      if (validity.ok(row)) allowed.push(v);
    }
    row[f] = allowed[below(allowed.length, next)];
  }
  return row as number[];
}

/**
 * `n` cases with each factor's levels as even as they can be (their counts differ by one at most, and the levels
 * that get one more are drawn), combined at random, as a Latin hypercube. A case that exclude takes out swaps one
 * factor's level with another case, which keeps the counts; when no swap saves it, it is said.
 */
export function stratified(n: number, levels: readonly number[], validity: Validity, next: () => number): number[][] {
  if (n < 1) throw new Error("stratified takes how many cases, 1 or more");
  const columns = levels.map((l) => {
    const extra = new Set(shuffled([...Array(l).keys()], next).slice(0, n % l));
    const column = [...Array(l).keys()].flatMap((v) => Array<number>(Math.floor(n / l) + (extra.has(v) ? 1 : 0)).fill(v));
    return shuffled(column, next);
  });
  const rows = [...Array(n).keys()].map((i) => columns.map((c) => c[i]!));
  if (validity.free) return rows;
  for (let pass = 0; pass < 20; pass++) {
    const bad = rows.filter((r) => !validity.ok(r));
    if (!bad.length) return rows;
    for (const r of bad) {
      if (validity.ok(r)) continue;
      swap: for (const f of shuffled([...levels.keys()], next))
        for (const other of shuffled(rows, next)) {
          if (other === r || other[f] === r[f]) continue;
          [r[f], other[f]] = [other[f]!, r[f]!];
          if (validity.ok(r) && validity.ok(other)) break swap;
          [r[f], other[f]] = [other[f]!, r[f]!];
        }
    }
  }
  const left = rows.filter((r) => !validity.ok(r)).length;
  if (left) throw new Error(`stratified: ${left} of the ${n} cases fall on what exclude takes out, and no swap between cases saves them: take more cases, or fewer exclusions`);
  return rows;
}

/**
 * The orders of a Latin square of `n` items: the first drawn, order j the first turned j places. Each item is once in
 * each place, in n orders instead of n! (the same rows as a question's `orders n`).
 */
export function latin(n: number, next: () => number): number[][] {
  const first = shuffled([...Array(n).keys()], next);
  return first.map((_, j) => [...first.slice(j), ...first.slice(0, j)]);
}

/** One run of a design: which case (from 1, in the order generated) and which repeat of it (from 1). */
export interface Run {
  case: number;
  repeat: number;
}

/**
 * The runs of `cases` cases, each repeated `repeat` times, in an order the draws decide: warming up, the cache and
 * the server's slots would otherwise enter the result as if they were the effect of a factor.
 */
export function runs(cases: number, repeat: number, next: () => number): Run[] {
  const all: Run[] = [];
  for (let c = 1; c <= cases; c++) for (let r = 1; r <= repeat; r++) all.push({ case: c, repeat: r });
  return shuffled(all, next);
}

/** The t-tuples some allowed case has that `rows` miss: what a cover must leave none of (the tests' check). */
export function uncovered(t: number, levels: readonly number[], validity: Validity, rows: readonly number[][]): string[] {
  const missing: string[] = [];
  for (const g of choose([...levels.keys()], Math.min(t, levels.length)))
    for (const c of combos(g.map((x) => levels[x]!))) {
      const row: Row = levels.map(() => undefined);
      g.forEach((x, j) => (row[x] = c[j]));
      if (!validity.ok(row)) continue;
      if (!rows.some((r) => g.every((x, j) => r[x] === c[j]))) missing.push(g.map((x, j) => `${x}=${c[j]}`).join(" "));
    }
  return missing;
}
