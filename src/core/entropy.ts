import { createHash, verify, X509Certificate } from "node:crypto";

/**
 * Where a runbook's master seed comes from when it is not the system's generator: a source of entropy that anyone can
 * check afterwards. Today NIST's Randomness Beacon (version 2.0): a pulse a minute, each with 512 random bits (its
 * output), signed with NIST's certificate and chained to the one before. Kli checks a pulse before it uses it: the
 * certificate it names, the signature over what it says, and its output, the hash of both. A pulse is public on
 * purpose (the trace shows it, and so does NIST): it makes a draw auditable, and is never a key.
 */

export const NIST_BEACON = "https://beacon.nist.gov/beacon/2.0";

/** The sources a runbook can take a seed from: pulse("nist"). */
export const SOURCES = ["nist"] as const;
export type Source = (typeof SOURCES)[number];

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

/** How long one request to the beacon may take (a pulse, a certificate): not a model's answer, so it has a limit. */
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
