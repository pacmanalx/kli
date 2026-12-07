import { createHmac } from "node:crypto";

/**
 * A runbook's luck: one master seed per run, and two layers derived from it by HMAC-SHA-256. Kli's draws (random,
 * pick, shuffle, a from list's order) always repeat with the seed; the seed of each request to a model (a question
 * asked with a temperature above 0) repeats an answer where the server honors it. Each depends only on the master
 * seed, on its place in the runbook and on how many times that place drew before in the run: with the seed, anyone
 * redoes them, in Kli or anywhere else, and a model that answers differently somewhere else does not move them.
 */

/** A master seed is 32 bytes, written as 64 hex digits. */
export const SEED_DIGITS = 64;

/** A new master seed, from the system's generator. */
export function newSeed(): string {
  return [...crypto.getRandomValues(new Uint8Array(SEED_DIGITS / 2))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A seed as a person gives it (kli run --seed, env.seed): hex digits, up to 64, with zeros put on the left; lower
 * case. Undefined when it is not one.
 */
export function seedOf(text: string): string | undefined {
  const t = text.trim().toLowerCase();
  if (!/^[0-9a-f]{1,64}$/.test(t)) return undefined;
  return t.padStart(SEED_DIGITS, "0");
}

/** What a seed that is not one is told: the same words for kli run --seed and env.seed. */
export const SEED_FORMAT = "hex digits, up to 64 (a run's seed, as kli sessions and the end of kli run show it)";

/**
 * The numbers of one draw, each from 0 to 1 (1 left out): number i (from 0) is the first 53 bits of
 * HMAC-SHA-256(key = the seed's 32 bytes, message = "<draw>:<i>") over 2^53, as a double holds them.
 */
export function numbers(seed: string, draw: string): () => number {
  const key = Buffer.from(seed, "hex");
  let i = 0;
  return () => {
    const d = createHmac("sha256", key).update(`${draw}:${i++}`).digest();
    return (d.readUInt32BE(0) * 2 ** 21 + (d.readUInt32BE(4) >>> 11)) / 2 ** 53;
  };
}

/** The largest seed a request carries, plus one: 31 bits fit every API's (Gemini's is an int32, llama.cpp's a uint32). */
export const REQUEST_SEEDS = 2 ** 31;

/** A whole number from 0 to n - 1. */
export function below(n: number, next: () => number): number {
  return Math.floor(next() * n);
}

/** The items in a drawn order (Fisher–Yates from the end: one number for each item but the first). */
export function shuffled<T>(items: readonly T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = below(i + 1, next);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * The luck of one run, shared with the runbooks it calls: the master seed, how many draws and seeded requests there
 * were, and how many times each place drew.
 */
export class Chance {
  /** How many draws the run made. */
  draws = 0;
  /** How many questions had seeds derived for their requests. */
  asked = 0;
  /** How many answers came from a request that went with its seed (the provider took one). */
  seeded = 0;
  private readonly places = new Map<string, number>();

  /** `given`: the seed came with kli run --seed, and env.seed does not change it. */
  constructor(
    public seed: string = newSeed(),
    readonly given = false,
  ) {}

  /**
   * The next draw at a place of a runbook (its name, and the line and column where the draw is written): its
   * numbers. The draw's message is "draw:<runbook>:<line>:<column>:<k>", k counting the place's draws from 1. In an
   * item of a parallel foreach, the item's place goes after the column (`scope`, "@<runbook>:<line>:<column>:<k>:<j>"),
   * and k counts the place's draws in that item: the items run at the same time, and each draws the same as alone.
   */
  draw(runbook: string, at: { line: number; col: number }, scope = ""): () => number {
    this.draws++;
    return this.next("draw", runbook, at, scope);
  }

  /**
   * The seeds of the requests of the next question at a place (its first request, its asks again): request i goes
   * with the first 31 bits of HMAC-SHA-256(seed, "seed:<runbook>:<line>:<column>:<k>:<i>"), k counting the place's
   * questions from 1.
   */
  seeds(runbook: string, at: { line: number; col: number }, scope = ""): () => number {
    this.asked++;
    const next = this.next("seed", runbook, at, scope);
    return () => below(REQUEST_SEEDS, next);
  }

  /**
   * The draw that breaks a tie between the orders of a question (`orders n`): one of its own, "tie:<runbook>:<line>:
   * <column>:<k>", so the draws of the question's place (a from list's order) do not move with what the model answered.
   */
  tie(runbook: string, at: { line: number; col: number }, scope = ""): () => number {
    this.draws++;
    return this.next("tie", runbook, at, scope);
  }

  /** The time a parallel foreach runs, from 1, in its place: what tells apart the items of two runs of one loop. */
  visit(runbook: string, at: { line: number; col: number }, scope = ""): number {
    const place = `parallel:${runbook}:${at.line}:${at.col}${scope}`;
    const k = (this.places.get(place) ?? 0) + 1;
    this.places.set(place, k);
    return k;
  }

  /** How many times the run used its seed: env.seed may only change it before the first. */
  get used(): number {
    return this.draws + this.asked;
  }

  private next(kind: "draw" | "seed" | "tie", runbook: string, at: { line: number; col: number }, scope: string): () => number {
    const place = `${kind}:${runbook}:${at.line}:${at.col}${scope}`;
    const k = (this.places.get(place) ?? 0) + 1;
    this.places.set(place, k);
    return numbers(this.seed, `${place}:${k}`);
  }
}
