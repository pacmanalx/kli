import { expect, test } from "bun:test";
import { below, Chance, newSeed, numbers, REQUEST_SEEDS, seedOf, shuffled } from "../src/core/runbook/chance.ts";

const seed = "9f2c" + "0".repeat(56) + "beef";

/** The documented derivation, redone outside Kli (Web Crypto): the first bits of HMAC-SHA-256(seed, message). */
async function first(seedHex: string, message: string, bits: number): Promise<bigint> {
  const key = await crypto.subtle.importKey("raw", Buffer.from(seedHex, "hex"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  let all = 0n;
  for (const b of mac.slice(0, 8)) all = (all << 8n) | BigInt(b);
  return all >> BigInt(64 - bits);
}
/** A draw's number: the first 53 bits over 2^53. */
const redo = async (seedHex: string, message: string) => Number(await first(seedHex, message, 53)) / 2 ** 53;

test("a seed as given: hex digits, up to 64, zeros on the left, lower case; anything else is not one", () => {
  expect(seedOf("9F2C")).toBe("0".repeat(60) + "9f2c");
  expect(seedOf(` ${seed} `)).toBe(seed);
  expect(seedOf("")).toBeUndefined();
  expect(seedOf("xyz")).toBeUndefined();
  expect(seedOf("9f2c-1")).toBeUndefined();
  expect(seedOf("1".repeat(65))).toBeUndefined();
  expect(newSeed()).toMatch(/^[0-9a-f]{64}$/);
  expect(newSeed()).not.toBe(newSeed());
});

test("each number is the documented HMAC-SHA-256 of the seed and the draw's message: anyone redoes it", async () => {
  const next = numbers(seed, "draw:t:3:14:1");
  const ours = [next(), next(), next()];
  expect(ours).toEqual([await redo(seed, "draw:t:3:14:1:0"), await redo(seed, "draw:t:3:14:1:1"), await redo(seed, "draw:t:3:14:1:2")]);
  for (const n of ours) expect(n >= 0 && n < 1).toBe(true);
  // another seed, other numbers
  expect(numbers(seedOf("1")!, "draw:t:3:14:1")()).not.toBe(ours[0]);
});

test("a draw depends on the seed, its place and how many times the place drew: not on what drew elsewhere", () => {
  const a = new Chance(seed);
  const first = a.draw("t", { line: 3, col: 14 })();
  const second = a.draw("t", { line: 3, col: 14 })();
  const b = new Chance(seed);
  // other places drew first: the place's own first and second draws are the same
  b.draw("t", { line: 9, col: 1 })();
  b.draw("outro", { line: 3, col: 14 })();
  expect(b.draw("t", { line: 3, col: 14 })()).toBe(first);
  expect(b.draw("t", { line: 3, col: 14 })()).toBe(second);
  expect(second).not.toBe(first);
  expect([a.draws, b.draws]).toEqual([2, 4]);
  expect(a.given).toBe(false);
  expect(new Chance(seed, true).given).toBe(true);
});

test("shuffled is an order of the same items, the same for the same numbers; below covers 0 to n - 1 evenly", () => {
  const items = Array.from({ length: 20 }, (_, i) => i);
  const one = shuffled(items, numbers(seed, "s"));
  expect(one).toEqual(shuffled(items, numbers(seed, "s")));
  expect(one).not.toEqual(items);
  expect([...one].sort((x, y) => x - y)).toEqual(items);
  expect(items).toEqual(Array.from({ length: 20 }, (_, i) => i));
  expect(shuffled([], numbers(seed, "s"))).toEqual([]);
  const next = numbers(seed, "dado");
  const counts = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 6000; i++) counts[below(6, next)]!++;
  // 1000 each, give or take: a 6-sided die
  for (const c of counts) expect(Math.abs(c - 1000)).toBeLessThan(120);
});

test("a question's requests get seeds of 31 bits, apart from the draws: the first 31 bits of HMAC-SHA-256(seed, \"seed:…:k:i\")", async () => {
  const c = new Chance(seed);
  const at = { line: 3, col: 14 };
  const first3 = c.seeds("t", at);
  const ours = [first3(), first3()];
  expect(ours).toEqual([Number(await first(seed, "seed:t:3:14:1:0", 31)), Number(await first(seed, "seed:t:3:14:1:1", 31))]);
  for (const s of ours) expect(Number.isInteger(s) && s >= 0 && s < REQUEST_SEEDS).toBe(true);
  // the place's second question, other seeds; a draw at the same place keeps its own count
  expect(c.seeds("t", at)()).toBe(Number(await first(seed, "seed:t:3:14:2:0", 31)));
  expect(c.draw("t", at)()).toBe(await redo(seed, "draw:t:3:14:1:0"));
  expect([c.draws, c.asked, c.used]).toEqual([1, 2, 3]);
});
