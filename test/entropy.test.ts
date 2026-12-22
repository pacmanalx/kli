import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EntropyError, givenTime, nistPulse, physicalHealth, physicalPulse, physicalSeed, pulseSeed, qualityLine, shownTime, zonedTime } from "../src/core/entropy.ts";
import { AT_2200, fakeBeacon, PULSES } from "./fixtures/fake-beacon.ts";
import { fakeRfentropy, SEED } from "./fixtures/fake-rfentropy.ts";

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

test("a physical source gives a seed only when healthy: its checks first, then 32 bytes in hex, then its tests, all for the trace", async () => {
  const rf = fakeRfentropy();
  try {
    const p = await physicalPulse("lab", rf.url + "/");
    expect(p).toMatchObject({ source: "lab", url: rf.url, output: SEED });
    expect(physicalSeed(p)).toBe(SEED);
    expect(Date.parse(p.time)).toBeGreaterThan(Date.now() - 60_000);
    expect(p.health.map((c) => c.name)).toEqual(["service", "device", "produce", "entropy", "continuity"]);
    // the plain numbers among the tests (mean, std) are not tests
    expect(Object.keys(p.quality!)).toEqual(["shannon", "min_entropy", "chi2", "monobit_p", "runs_p", "corr_lag1", "bias", "compress"]);
    expect(p.quality!.corr_lag1).toEqual({ value: -0.00708, verdict: "WEAK" });
    expect(qualityLine(p.quality)).toBe("7 pass, 1 weak");
    expect(rf.asked).toEqual(["/api/health", "/api/seed?bytes=32&format=hex", "/api/quality?bytes=65536"]);
  } finally {
    rf.stop();
  }
});

test("a physical source that fails one of its own checks, answers a seed that is not 32 bytes, or does not answer gives no seed, and says why", async () => {
  const sick = fakeRfentropy({ sick: true });
  const short = fakeRfentropy({ seed: "abcd" });
  const noTests = fakeRfentropy({ noQuality: true });
  try {
    await expect(physicalPulse("lab", sick.url)).rejects.toThrow(`the source lab (${sick.url}) is not healthy, so it gives no seed: entropy: H=6.120 bias=0.5800`);
    expect(sick.asked).toEqual(["/api/health"]);
    await expect(physicalPulse("lab", short.url)).rejects.toThrow(`the source lab (${short.url}) answered something that is not 32 bytes in hex from an rfentropy's /api/seed`);
    // without its tests, the seed still stands: they are for the trace
    const p = await physicalPulse("lab", noTests.url);
    expect(p.output).toBe(SEED);
    expect(p.quality).toBeUndefined();
    expect(qualityLine(p.quality)).toBe("no tests");
    await expect(physicalPulse("lab", "http://127.0.0.1:9")).rejects.toThrow(/^the source lab \(http:\/\/127\.0\.0\.1:9\) did not answer \(http:\/\/127\.0\.0\.1:9\/api\/health\)/);
    await expect(physicalPulse("lab", sick.url)).rejects.toBeInstanceOf(EntropyError);
  } finally {
    sick.stop();
    short.stop();
    noTests.stop();
  }
});

test("a physical source's health, as /entropy shows it: a sick one says so without throwing; one that is not an rfentropy, or does not answer in time, throws", async () => {
  const sick = fakeRfentropy({ sick: true });
  const slow = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>((r) => setTimeout(() => r(Response.json({ ok: true, checks: [] })), 2000)) });
  try {
    const h = await physicalHealth("lab", sick.url);
    expect(h.ok).toBe(false);
    expect(h.checks.filter((c) => !c.ok)).toEqual([{ name: "entropy", ok: false, detail: "H=6.120 bias=0.5800" }]);
    await expect(physicalHealth("lab", `${sick.url}/nothing`)).rejects.toThrow(/answered 404/);
    await expect(physicalHealth("lab", `http://127.0.0.1:${slow.port}`, { ms: 200 })).rejects.toThrow(/did not answer .*: nothing in 0\.2 s/);
  } finally {
    sick.stop();
    slow.stop(true);
  }
});

