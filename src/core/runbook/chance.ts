import { createHmac } from "node:crypto";

/**
 * A runbook's luck: one master seed per run, and every draw of Kli's (random, pick, shuffle, a from list's order)
 * derived from it by HMAC-SHA-256. A draw depends only on the seed, on its place in the runbook and on how many
 * times that place drew before in the run: with the seed, anyone redoes the same draws, in Kli or anywhere else, and
 * a model that answers differently somewhere else does not move them.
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
 * The luck of one run, shared with the runbooks it calls: the master seed, how many draws there were, and how many
 * times each place drew.
 */
export class Chance {
  /** How many draws the run made. */
  draws = 0;
  private readonly places = new Map<string, number>();

  /** `given`: the seed came with kli run --seed, and env.seed does not change it. */
  constructor(
    public seed: string = newSeed(),
    readonly given = false,
  ) {}

  /**
   * The next draw at a place of a runbook (its name, and the line and column where the draw is written): its
   * numbers. The draw's message is "draw:<runbook>:<line>:<column>:<k>", k counting the place's draws from 1.
   */
  draw(runbook: string, at: { line: number; col: number }): () => number {
    const place = `${runbook}:${at.line}:${at.col}`;
    const k = (this.places.get(place) ?? 0) + 1;
    this.places.set(place, k);
    this.draws++;
    return numbers(this.seed, `draw:${place}:${k}`);
  }
}
