import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EntropyError, givenTime, nistPulse, pulseSeed, shownTime, zonedTime } from "../src/core/entropy.ts";
import { AT_2200, fakeBeacon, PULSES } from "./fixtures/fake-beacon.ts";

const beacon = fakeBeacon();
afterAll(() => beacon.stop());

test("a pulse of NIST's beacon is checked before it is used: its certificate, its signature and its output; the seed is the output's first 64 hex digits", async () => {
  const p = await nistPulse(undefined, { beacon: beacon.url });
  const raw = PULSES[1]!.pulse;
  expect(p).toEqual({
    source: "nist",
    uri: raw.uri,
    chain: 2,
    index: 2051207,
    time: "2026-12-05T22:01:00.000Z",
    output: raw.outputValue.toLowerCase(),
    status: 0,
    certificate: raw.certificateId,
  });
  expect(pulseSeed(p)).toBe(raw.outputValue.slice(0, 64).toLowerCase());
});

test("from a time on: the pulse of that minute, or the next one", async () => {
  expect((await nistPulse(AT_2200, { beacon: beacon.url })).index).toBe(2051206);
  expect((await nistPulse(new Date(AT_2200.getTime() + 20_000), { beacon: beacon.url })).index).toBe(2051207);
});

test("a pulse that does not check is refused, and says why: its output, a field the signature covers, its certificate, a time before the one asked", async () => {
  const refused = async (edit: (p: Record<string, any>) => void, o: { anyCertificate?: boolean; from?: Date } = {}) => {
    const b = fakeBeacon({ edit, ...(o.anyCertificate && { anyCertificate: true }) });
    try {
      await nistPulse(o.from, { beacon: b.url });
      return "checked";
    } catch (e) {
      expect(e).toBeInstanceOf(EntropyError);
      return (e as Error).message;
    } finally {
      b.stop();
    }
  };
  const which = "NIST's pulse 2051207 (2026-12-05T22:01:00.000Z) does not check";
  expect(await refused((p) => (p.outputValue = "00" + p.outputValue.slice(2)))).toBe(`${which}: its output is not the hash of what it says and its signature`);
  expect(await refused((p) => (p.localRandomValue = "00" + p.localRandomValue.slice(2)))).toBe(`${which}: its signature is not NIST's certificate's over what it says`);
  expect(await refused((p) => (p.timeStamp = "2026-12-05T22:02:00.000Z"))).toBe("NIST's pulse 2051207 (2026-12-05T22:02:00.000Z) does not check: its signature is not NIST's certificate's over what it says");
  const other = createHash("sha512").update("another certificate").digest("hex");
  expect(await refused((p) => (p.certificateId = other), { anyCertificate: true })).toBe(`${which}: the certificate NIST's beacon gave for it is not the one it names`);
  expect(await refused((p) => delete p.signatureValue)).toBe("NIST's beacon answered something that is not a pulse of its format 2.0");
});

test("a time still ahead is waited for, saying so once: NIST publishes a pulse about a minute after its time, and answers 404 until then; Esc stops the wait", async () => {
  let clock = AT_2200.getTime() - 90_000;
  let out = false;
  const b = fakeBeacon({ out: () => out });
  const waits: number[] = [];
  const told: Date[] = [];
  try {
    const p = await nistPulse(AT_2200, {
      beacon: b.url,
      now: () => clock,
      wait: async (ms) => {
        waits.push(ms);
        clock += ms;
        // the pulse comes out 70 s after its time
        out = clock >= AT_2200.getTime() + 70_000;
      },
      onWait: (from) => told.push(from),
    });
    expect(p.index).toBe(2051206);
    expect(told).toEqual([AT_2200]);
    // up to its time a minute at a time, then every 5 s
    expect(waits).toEqual([60_000, 30_000, ...Array(14).fill(5_000)]);
  } finally {
    b.stop();
  }
  const esc = new AbortController();
  const waiting = nistPulse(new Date(Date.now() + 3_600_000), { beacon: beacon.url, signal: esc.signal });
  esc.abort();
  await expect(waiting).rejects.toThrow();
  expect(beacon.asked.filter((a) => a.includes("/pulse/time/")).length).toBe(2);
});

test("NIST's beacon not answering is said, with the address", async () => {
  await expect(nistPulse(undefined, { beacon: "http://127.0.0.1:9/beacon/2.0" })).rejects.toThrow(/^NIST's beacon did not answer \(http:\/\/127\.0\.0\.1:9\/beacon\/2\.0\/pulse\/last\)/);
});

test("a runbook's time has a date and a zone, so it is the same pulse anywhere; the command line also takes a time today and a while from now", () => {
  expect(zonedTime("2026-12-06 14:00 -03:00")?.toISOString()).toBe("2026-12-06T17:00:00.000Z");
  expect(zonedTime("2026-12-06T17:00Z")?.toISOString()).toBe("2026-12-06T17:00:00.000Z");
  expect(zonedTime("2026-12-06 17:00:30 UTC")?.toISOString()).toBe("2026-12-06T17:00:30.000Z");
  expect(zonedTime("2026-12-06 14:00 -0300")?.toISOString()).toBe("2026-12-06T17:00:00.000Z");
  expect(zonedTime("2026-12-06 14:00")).toBeUndefined();
  expect(zonedTime("14:00 UTC")).toBeUndefined();
  const now = new Date(2026, 11, 6, 13, 30);
  expect(givenTime("14:00", now)).toEqual({ at: new Date(2026, 11, 6, 14, 0) });
  expect(givenTime("10min", now)).toEqual({ at: new Date(2026, 11, 6, 13, 40) });
  expect(givenTime("2h", now)).toEqual({ at: new Date(2026, 11, 6, 15, 30) });
  expect(givenTime("2026-12-07 09:00", now)).toEqual({ at: new Date(2026, 11, 7, 9, 0) });
  expect(givenTime("2026-12-06 14:00 -03:00", now)).toEqual({ at: new Date("2026-12-06T17:00:00Z") });
  expect(givenTime("13:00", now)).toEqual({ why: '13:00 has passed today: give the date too ("2026-12-07 13:00")' });
  expect(givenTime("25:00", now)).toEqual({ why: "25:00 is not a time" });
  expect("why" in givenTime("amanhã", now)).toBe(true);
  expect(shownTime(new Date("2026-12-06T17:00:00Z"))).toMatch(/^2026-12-06 \d\d:00( \(17:00 UTC\)| UTC)$/);
});
