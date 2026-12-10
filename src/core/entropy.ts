import { createHash, verify, X509Certificate } from "node:crypto";

/**
 * Where a runbook's master seed comes from when it is not the system's generator. Two kinds of source:
 *
 * - NIST's Randomness Beacon (version 2.0), built in as "nist": a pulse a minute, each with 512 random bits (its
 *   output), signed with NIST's certificate and chained to the one before. Kli checks a pulse before it uses it: the
 *   certificate it names, the signature over what it says, and its output, the hash of both. A pulse is public on
 *   purpose (the trace shows it, and so does NIST): it makes a draw auditable by anyone, and is never a key.
 * - A physical source the person runs, named in the config's "entropy": the API of an rfentropy (rfent serve), on
 *   this machine or one it reaches. Its bytes are private and unpredictable, but no one else can check where they came
 *   from: the trace keeps the source's health and its tests at that moment.
 *
 * A source that gives no seed stops the runbook at its line, unless a ?? after the pulse() says what takes its place:
 * pulse("lab") ?? pulse("nist") ?? pulse("system"), the last one this machine's generator, which never fails.
 */

export const NIST_BEACON = "https://beacon.nist.gov/beacon/2.0";

/** The sources a pre-registration takes its pulse from: pulse("nist"). */
export const SOURCES = ["nist"] as const;
export type Source = (typeof SOURCES)[number];

/**
 * pulse("system"): this machine's generator (the system's cryptographic one), the seed a run has when it takes no
 * pulse. Private like a physical source, and always there: what a runbook writes last after ?? to keep its draw its own.
 */
export const SYSTEM = "system";

/** The names built in, which the config's "entropy" cannot take: NIST's beacon and this machine's generator. */
export const BUILT_IN: readonly string[] = [...SOURCES, SYSTEM];

/** What a pulse() with a time is told when its source has no pulses of other times: the same words in check and run. */
export function timeless(source: string): string {
  return `pulse("${source}") takes no time: ${source === SYSTEM ? "this machine's generator" : "a physical source"} gives its bytes now, and only NIST's beacon has pulses of other times`;
}

/** A pulse, as Kli checked it and the trace keeps it. */
export interface Pulse {
  source: Source;
  /** Where the pulse is at NIST: anyone fetches it again there, and checks it. */
  uri: string;
  chain: number;
  index: number;
  /** When NIST published it (ISO, UTC, on the minute). */
  time: string;
  /** Its 512 random bits: 128 hex digits, in lower case. */
  output: string;
  /** 0 is a regular pulse; NIST's other codes say a chain began or a pulse before it is missing. */
  status: number;
  /** The SHA-512 of the certificate that signed it. */
  certificate: string;
}

export class EntropyError extends Error {
  override name = "EntropyError";
}

/** The seed a pulse gives: its output's first 64 hex digits (256 bits), a master seed's size. */
export function pulseSeed(p: Pulse): string {
  return p.output.slice(0, 64);
}

/** How long one request to a source may take (a pulse, a certificate, a seed): not a model's answer, so it has a limit. */
const REQUEST_MS = 30_000;
/** How often Kli asks again for a pulse NIST has not published yet. */
const POLL_MS = 5_000;

export interface PulseOptions {
  signal?: AbortSignal;
  /** NIST's beacon; KLI_NIST_BEACON (a fake server, in the tests) is taken first. */
  beacon?: string;
  now?: () => number;
  /** How Kli waits for a pulse to come (tests make it quick). */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Kli is about to wait for a pulse that is not out yet: from when. */
  onWait?: (from: Date) => void;
}

/** The certificates already fetched and checked, by their id: NIST changes it a few times a year. */
const certificates = new Map<string, X509Certificate>();

/**
 * A pulse of NIST's beacon, checked: the latest one, or the first one from a time on (NIST's /pulse/time/<ms> gives
 * the pulse of that minute, or the next one). A time still ahead is waited for, as long as it takes (Esc stops it).
 */
export async function nistPulse(from?: Date, o: PulseOptions = {}): Promise<Pulse> {
  const base = (process.env.KLI_NIST_BEACON ?? o.beacon ?? NIST_BEACON).replace(/\/$/, "");
  const now = o.now ?? Date.now;
  const wait = o.wait ?? sleep;
  if (!from) return checkPulse(await get(`${base}/pulse/last`, o.signal), base, undefined, o.signal);
  let told = false;
  for (;;) {
    const ahead = from.getTime() - now();
    if (ahead > 0 && !told) {
      told = true;
      o.onWait?.(from);
    }
    if (ahead > 0) await wait(Math.min(ahead, 60_000), o.signal);
    else {
      const raw = await get(`${base}/pulse/time/${from.getTime()}`, o.signal, true);
      if (raw !== undefined) return checkPulse(raw, base, from, o.signal);
      // NIST publishes a pulse at its minute, or a little after: asked again until it is out
      if (!told) {
        told = true;
        o.onWait?.(from);
      }
      await wait(POLL_MS, o.signal);
    }
  }
}

async function get(url: string, signal?: AbortSignal, absent = false): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]) : AbortSignal.timeout(REQUEST_MS), headers: { accept: "application/json" } });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new EntropyError(`NIST's beacon did not answer (${url}): ${(e as Error).name === "TimeoutError" ? `nothing in ${REQUEST_MS / 1000} s` : (e as Error).message}`);
  }
  // a pulse not published yet: 404 "Pulse Not Available"
  if (absent && res.status === 404) return undefined;
  if (!res.ok) throw new EntropyError(`NIST's beacon answered ${res.status} (${url}): ${(await res.text()).slice(0, 200).trim()}`);
  if (url.includes("/certificate/")) return res.text();
  try {
    return await res.json();
  } catch {
    throw new EntropyError(`NIST's beacon answered something that is not JSON (${url})`);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done, stop) => {
    if (signal?.aborted) return stop(signal.reason ?? new Error("interrupted"));
    const abort = () => {
      clearTimeout(timer);
      stop(signal!.reason ?? new Error("interrupted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      done();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** A pulse as NIST's beacon 2.0 writes it (the fields Kli reads and the signature covers). */
interface RawPulse {
  uri: string;
  version: string;
  cipherSuite: number;
  period: number;
  certificateId: string;
  chainIndex: number;
  pulseIndex: number;
  timeStamp: string;
  localRandomValue: string;
  external: { sourceId: string; statusCode: number; value: string };
  listValues: { type: string; value: string }[];
  precommitmentValue: string;
  statusCode: number;
  signatureValue: string;
  outputValue: string;
}

const HEX = /^[0-9a-fA-F]*$/;

function rawPulse(raw: unknown): RawPulse | undefined {
  const p = (raw as { pulse?: RawPulse } | undefined)?.pulse;
  if (!p || typeof p !== "object") return undefined;
  const texts = [p.uri, p.version, p.timeStamp];
  const hexes = [p.certificateId, p.localRandomValue, p.external?.sourceId, p.external?.value, p.precommitmentValue, p.signatureValue, p.outputValue, ...(Array.isArray(p.listValues) ? p.listValues.map((l) => l?.value) : [undefined])];
  const numbers = [p.cipherSuite, p.period, p.chainIndex, p.pulseIndex, p.external?.statusCode, p.statusCode];
  if (texts.some((t) => typeof t !== "string") || hexes.some((h) => typeof h !== "string" || !HEX.test(h)) || numbers.some((n) => !Number.isSafeInteger(n) || n! < 0)) return undefined;
  return p;
}

/**
 * What NIST signs, as the beacon's format 2.0 lays it out: each field in order, a number in big-endian (4 bytes, the
 * chain and pulse indexes 8), a text or a hex value with its length in 4 bytes before it.
 */
function signed(p: RawPulse): Buffer {
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const u64 = (n: number) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(n));
    return b;
  };
  const bytes = (b: Buffer) => Buffer.concat([u32(b.length), b]);
  const text = (s: string) => bytes(Buffer.from(s, "utf8"));
  const hex = (s: string) => bytes(Buffer.from(s, "hex"));
  return Buffer.concat([
    text(p.uri),
    text(p.version),
    u32(p.cipherSuite),
    u32(p.period),
    hex(p.certificateId),
    u64(p.chainIndex),
    u64(p.pulseIndex),
    text(p.timeStamp),
    hex(p.localRandomValue),
    hex(p.external.sourceId),
    u32(p.external.statusCode),
    hex(p.external.value),
    ...p.listValues.map((l) => hex(l.value)),
    hex(p.precommitmentValue),
    u32(p.statusCode),
  ]);
}

const sha512 = (b: Buffer) => createHash("sha512").update(b).digest("hex");

/**
 * A pulse Kli can use: the certificate it names is the one NIST gives for that id (its SHA-512), valid when the pulse
 * came out; its signature is that certificate's over what it says; its output is the SHA-512 of both; and, asked from
 * a time on, it is not from before it.
 */
async function checkPulse(raw: unknown, base: string, from: Date | undefined, signal?: AbortSignal): Promise<Pulse> {
  const p = rawPulse(raw);
  if (!p) throw new EntropyError("NIST's beacon answered something that is not a pulse of its format 2.0");
  const which = `NIST's pulse ${p.pulseIndex} (${p.timeStamp})`;
  const id = p.certificateId.toLowerCase();
  let cert = certificates.get(id);
  if (!cert) {
    const pem = (await get(`${base}/certificate/${id}`, signal)) as string;
    try {
      cert = new X509Certificate(pem);
    } catch {
      throw new EntropyError(`${which} names a certificate that NIST's beacon does not give as one`);
    }
    if (sha512(cert.raw) !== id) throw new EntropyError(`${which} does not check: the certificate NIST's beacon gave for it is not the one it names`);
    certificates.set(id, cert);
  }
  const at = Date.parse(p.timeStamp);
  if (Number.isNaN(at)) throw new EntropyError(`${which} has no time Kli can read`);
  if (at < Date.parse(cert.validFrom) || at > Date.parse(cert.validTo)) throw new EntropyError(`${which} does not check: its certificate was not valid then (${cert.validFrom} to ${cert.validTo})`);
  const message = signed(p);
  const signature = Buffer.from(p.signatureValue, "hex");
  let ok = false;
  try {
    ok = verify("sha512", message, cert.publicKey, signature);
  } catch {
    ok = false;
  }
  if (!ok) throw new EntropyError(`${which} does not check: its signature is not NIST's certificate's over what it says`);
  if (sha512(Buffer.concat([message, signature])) !== p.outputValue.toLowerCase()) throw new EntropyError(`${which} does not check: its output is not the hash of what it says and its signature`);
  if (from && at < from.getTime()) throw new EntropyError(`${which} is from before ${from.toISOString()}, the time asked`);
  return {
    source: "nist",
    uri: p.uri,
    chain: p.chainIndex,
    index: p.pulseIndex,
    time: new Date(at).toISOString(),
    output: p.outputValue.toLowerCase(),
    status: p.statusCode,
    certificate: id,
  };
}

/**
 * The time a pulse is asked from, as a runbook writes it: a date, a time and a zone, so that it is the same pulse on
 * any machine ("2026-12-06 14:00 -03:00", "2026-12-06T17:00Z", "2026-12-06 17:00 UTC").
 */
export function zonedTime(text: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?\s*(Z|UTC|[+-]\d{2}:?\d{2})$/i.exec(text.trim());
  if (!m) return undefined;
  const zone = m[7]!.toUpperCase() === "UTC" || m[7]!.toUpperCase() === "Z" ? "Z" : m[7]!.length === 5 ? `${m[7]!.slice(0, 3)}:${m[7]!.slice(3)}` : m[7]!;
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}${zone}`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** What a runbook is told when pulse()'s time is not one. */
export const ZONED_FORMAT = 'a date, a time and its zone, so that it is the same pulse anywhere: "2026-12-06 14:00 -03:00" or "2026-12-06 17:00 UTC"';

/**
 * The time a pulse is asked from, as a person gives it on the command line (kli prereg --pulse): a runbook's form, a
 * date and a time here ("2026-12-06 14:00"), a time today ("14:00"), or a while from now ("10min", "2h"). Undefined,
 * with why, when it is not one.
 */
export function givenTime(text: string, now = new Date()): { at: Date } | { why: string } {
  const t = text.trim();
  const zoned = zonedTime(t);
  if (zoned) return { at: zoned };
  const span = /^(\d+)\s*(s|min|h)$/.exec(t);
  if (span) return { at: new Date(now.getTime() + Number(span[1]) * { s: 1000, min: 60_000, h: 3_600_000 }[span[2] as "s" | "min" | "h"]) };
  const local = /^(?:(\d{4})-(\d{2})-(\d{2})[ T])?(\d{2}):(\d{2})$/.exec(t);
  if (local) {
    const [, y, mo, d, h, mi] = local;
    const at = y ? new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi)) : new Date(now.getFullYear(), now.getMonth(), now.getDate(), Number(h), Number(mi));
    if (Number.isNaN(at.getTime()) || Number(h) > 23 || Number(mi) > 59) return { why: `${t} is not a time` };
    if (!y && at.getTime() <= now.getTime()) return { why: `${t} has passed today: give the date too ("${dateText(new Date(now.getTime() + 86_400_000))} ${t}")` };
    return { at };
  }
  return { why: `${t} is not a time: give one as 14:00, 2026-12-06 14:00, 2026-12-06 14:00 -03:00 or 10min` };
}

/** A day as the forms above write it, in local time. */
function dateText(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** A pulse's time for the screen: the local time and, when the zone is not UTC, the UTC one ("2026-12-06 14:00 (17:00 UTC)"). */
export function shownTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const local = `${dateText(d)} ${p(d.getHours())}:${p(d.getMinutes())}`;
  const utc = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
  return d.getTimezoneOffset() === 0 ? `${local} UTC` : `${local} (${utc})`;
}

// ------------------------------------------------------------------ a physical source: an rfentropy's API

/** A seed from a physical source, as Kli took it and the trace keeps it. */
export interface PhysicalPulse {
  /** The source's name in the config's "entropy". */
  source: string;
  /** Its API, as the config gives it. */
  url: string;
  /** When Kli took the seed (ISO, UTC). */
  time: string;
  /** The 32 bytes the source gave, 64 hex digits in lower case: the seed. */
  output: string;
  /** The source's own checks just before (/api/health): all of them passed, or Kli would not have taken the seed. */
  health: { name: string; ok: boolean; detail: string }[];
  /** The source's tests on 64 KB just after (/api/quality): each one's value and verdict (PASS, WEAK, FAIL). */
  quality?: Record<string, { value: number; verdict: string }>;
}

/**
 * A seed from a physical source, the API of an rfentropy (rfent serve): its health first (a source that fails one of
 * its own checks gives no seed), then 32 bytes, then its tests on 64 KB, for the trace. No one else can check where
 * the bytes came from, as anyone checks NIST's pulse: the trace keeps the source's word for it.
 */
export async function physicalPulse(source: string, url: string, o: { signal?: AbortSignal } = {}): Promise<PhysicalPulse> {
  const base = url.replace(/\/+$/, "");
  const said = `the source ${source} (${base})`;
  const health = await physicalHealth(source, base, o);
  const failed = health.checks.filter((c) => !c.ok);
  if (!health.ok || failed.length) throw new EntropyError(`${said} is not healthy, so it gives no seed: ${failed.map((c) => `${c.name}: ${c.detail}`).join("; ") || "it says it is not ok"}`);
  const time = new Date().toISOString();
  const seed = (await sourceGet(`${base}/api/seed?bytes=32&format=hex`, said, o.signal)) as { seed?: unknown } | null;
  const output = typeof seed?.seed === "string" ? seed.seed.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(output)) throw new EntropyError(`${said} answered something that is not 32 bytes in hex from an rfentropy's /api/seed`);
  let quality: PhysicalPulse["quality"];
  try {
    quality = qualityOf(await sourceGet(`${base}/api/quality?bytes=65536`, said, o.signal));
  } catch (e) {
    // the tests are for the trace: without them the seed still stands
    if (o.signal?.aborted) throw e;
  }
  return { source, url: base, time, output, health: health.checks, ...(quality && { quality }) };
}

/** The seed a physical source gave: its 32 bytes. */
export const physicalSeed = (p: PhysicalPulse) => p.output;

/**
 * A physical source's own checks now (/api/health): whether it would give a seed. Throws when it does not answer, or
 * answers something that is not an rfentropy's. `ms`: how long to wait (default REQUEST_MS; /entropy waits less).
 */
export async function physicalHealth(source: string, url: string, o: { signal?: AbortSignal; ms?: number } = {}): Promise<{ ok: boolean; checks: PhysicalPulse["health"] }> {
  const base = url.replace(/\/+$/, "");
  const said = `the source ${source} (${base})`;
  const health = healthOf(await sourceGet(`${base}/api/health`, said, o.signal, o.ms));
  if (!health) throw new EntropyError(`${said} answered something that is not an rfentropy's /api/health`);
  return health;
}

async function sourceGet(url: string, said: string, signal?: AbortSignal, ms = REQUEST_MS): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms), headers: { accept: "application/json" } });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new EntropyError(`${said} did not answer (${url}): ${(e as Error).name === "TimeoutError" ? `nothing in ${ms / 1000} s` : (e as Error).message}`);
  }
  if (!res.ok) throw new EntropyError(`${said} answered ${res.status} (${url}): ${(await res.text()).slice(0, 200).trim()}`);
  try {
    return await res.json();
  } catch {
    throw new EntropyError(`${said} answered something that is not JSON (${url})`);
  }
}

function healthOf(raw: unknown): { ok: boolean; checks: PhysicalPulse["health"] } | undefined {
  const h = raw as { ok?: unknown; checks?: unknown } | null;
  if (!h || typeof h.ok !== "boolean" || !Array.isArray(h.checks)) return undefined;
  const checks = h.checks.map((c: { name?: unknown; ok?: unknown; detail?: unknown }) => ({ name: String(c?.name ?? "?"), ok: c?.ok === true, detail: String(c?.detail ?? "") }));
  return { ok: h.ok, checks };
}

function qualityOf(raw: unknown): PhysicalPulse["quality"] {
  const tests = (raw as { tests?: unknown } | null)?.tests;
  if (!tests || typeof tests !== "object") return undefined;
  const out: NonNullable<PhysicalPulse["quality"]> = {};
  for (const [name, t] of Object.entries(tests as Record<string, unknown>)) {
    const x = t as { value?: unknown; verdict?: unknown } | null;
    if (x && typeof x.value === "number" && typeof x.verdict === "string") out[name] = { value: x.value, verdict: x.verdict };
  }
  return Object.keys(out).length ? out : undefined;
}

/** A physical source's tests in a few words: "7 pass, 1 weak". */
export function qualityLine(q: PhysicalPulse["quality"]): string {
  if (!q) return "no tests";
  const n = new Map<string, number>();
  for (const t of Object.values(q)) n.set(t.verdict.toLowerCase(), (n.get(t.verdict.toLowerCase()) ?? 0) + 1);
  return [...n].map(([v, k]) => `${k} ${v}`).join(", ");
}
