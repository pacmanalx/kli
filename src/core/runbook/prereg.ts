import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { git } from "../copies.ts";
import { SOURCES, type Source } from "../entropy.ts";
import type { Checked } from "./check.ts";
import { runbookName } from "./parser.ts";

/**
 * A pre-registration: a run fixed before its seed exists, so that no one, not even who runs it, picks the seed that
 * gives the result they want. It names the files the run reads before it starts (the runbook, the runbooks it
 * includes and the skills, each by its SHA-256), main's arguments, the models the text leaves to the config (env.model,
 * env.decide) and the pulse the seed will come from: NIST's first one from a time on. Committed and pushed before
 * that time, the push's date shows the rule came first; kli run --prereg takes the seed from that pulse and refuses a
 * run that is not the one registered.
 */
export interface Prereg {
  /** What the file is, for whoever finds it. */
  about: string;
  /** The Kli that wrote it. */
  kli: string;
  /** When it was written (ISO). */
  created: string;
  /** The runbook, from the pre-registration's folder. */
  runbook: string;
  /** Each file the run reads before it starts, from the pre-registration's folder, and its SHA-256. */
  files: Record<string, string>;
  /** main's arguments, as given. */
  args: Record<string, string>;
  /** The models the run asks when the text does not name them. */
  models: { model: string; decide: string };
  /** The pulse the seed comes from: the source's first one from `from` (ISO, UTC) on. */
  pulse: { source: Source; from: string };
}

export const PREREG_ABOUT = "A pre-registration of a Kli runbook's run (kli prereg). Commit and push it before pulse.from: the push's date shows it came first. kli run <runbook> --prereg <this file> takes the master seed from NIST's first pulse from pulse.from on (the first 64 hex digits of its output) and refuses a run that differs from it.";

export class PreregError extends Error {
  override name = "PreregError";
}

/** The pre-registration's file for a runbook: next to it, x.runbook → x.prereg.json, x.rb → x.prereg.json. */
export function preregFile(runbook: string): string {
  return resolve(dirname(runbook), `${runbookName(runbook)}.prereg.json`);
}

/** The files a run reads before it starts: the runbook, the runbooks it includes and their skills, all the way down. */
export function runbookFiles(checked: Checked, seen = new Set<string>()): string[] {
  const file = resolve(checked.program.file);
  if (seen.has(file)) return [];
  seen.add(file);
  return [file, ...checked.skills.map((s) => resolve(s.path)).filter((p) => !seen.has(p) && seen.add(p)), ...[...checked.uses.values()].flatMap((c) => runbookFiles(c, seen))];
}

export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** A path as a pre-registration writes it: from its folder; out of that tree, from home (~/…) or whole. */
function shown(path: string, dir: string): string {
  const rel = relative(dir, path);
  if (!rel.startsWith("..") && !isAbsolute(rel)) return rel;
  const home = relative(homedir(), path);
  return !home.startsWith("..") && !isAbsolute(home) ? `~/${home}` : path;
}

function unshown(path: string, dir: string): string {
  return path.startsWith("~/") ? resolve(homedir(), path.slice(2)) : resolve(dir, path);
}

/** What the run is now, as a pre-registration in `dir` writes it. */
function current(checked: Checked, dir: string): { runbook: string; files: Record<string, string> } {
  const files: Record<string, string> = {};
  for (const f of runbookFiles(checked)) files[shown(f, dir)] = sha256(readFileSync(f));
  return { runbook: shown(resolve(checked.program.file), dir), files };
}

/** The pre-registration of a run of a checked runbook, to be written in `dir`. */
export function preregister(checked: Checked, o: { dir: string; args: Record<string, string>; models: { model: string; decide: string }; from: Date; kli: string; now?: Date }): Prereg {
  return {
    about: PREREG_ABOUT,
    kli: o.kli,
    created: (o.now ?? new Date()).toISOString(),
    ...current(checked, o.dir),
    args: o.args,
    models: o.models,
    pulse: { source: "nist", from: o.from.toISOString() },
  };
}

/** A pre-registration's file, read and checked: what is wrong with it is said. */
export function readPrereg(file: string): Prereg {
  if (!existsSync(file)) throw new PreregError(`pre-registration not found: ${file}`);
  let p: Prereg;
  try {
    p = JSON.parse(readFileSync(file, "utf8")) as Prereg;
  } catch (e) {
    throw new PreregError(`${file} is not JSON: ${(e as Error).message}`);
  }
  const texts = (o: unknown) => !!o && typeof o === "object" && Object.values(o).every((v) => typeof v === "string");
  if (typeof p?.runbook !== "string" || !texts(p.files) || !texts(p.args) || typeof p.models?.model !== "string" || typeof p.models?.decide !== "string" || !p.pulse || typeof p.pulse.from !== "string")
    throw new PreregError(`${file} is not a pre-registration of kli prereg: it needs runbook, files, args, models and pulse`);
  if (!(SOURCES as readonly string[]).includes(p.pulse.source)) throw new PreregError(`${file}: the pulse's source is ${SOURCES.map((s) => `"${s}"`).join(", ")}, not "${p.pulse.source}"`);
  if (Number.isNaN(Date.parse(p.pulse.from))) throw new PreregError(`${file}: the pulse's time, "${p.pulse.from}", is not one`);
  return p;
}

/** What makes a run not the one pre-registered (in `dir`), each thing said; empty when it is that run. */
export function preregDiffers(p: Prereg, checked: Checked, o: { dir: string; args: Record<string, string>; models: { model: string; decide: string } }): string[] {
  const now = current(checked, o.dir);
  const out: string[] = [];
  if (unshown(p.runbook, o.dir) !== unshown(now.runbook, o.dir)) out.push(`it pre-registers ${p.runbook}, and this run is of ${now.runbook}`);
  for (const [f, hash] of Object.entries(p.files)) {
    if (!(f in now.files)) out.push(existsSync(unshown(f, o.dir)) ? `${f} is no longer read by the runbook` : `${f} is gone`);
    else if (now.files[f] !== hash) out.push(`${f} changed since (SHA-256 ${hash.slice(0, 12)}… then, ${now.files[f]!.slice(0, 12)}… now)`);
  }
  for (const f of Object.keys(now.files)) if (!(f in p.files)) out.push(`${f} is read now, and was not then`);
  const args = (a: Record<string, string>) => JSON.stringify(Object.entries(a).sort(([x], [y]) => x.localeCompare(y)));
  const listed = (a: Record<string, string>) => Object.entries(a).map(([k, v]) => `${k}=${v}`).join(" ") || "none";
  if (args(p.args) !== args(o.args)) out.push(`main's arguments were ${listed(p.args)}, and this run's are ${listed(o.args)}`);
  if (p.models.model !== o.models.model) out.push(`env.model was ${p.models.model}, and this run's is ${o.models.model}`);
  if (p.models.decide !== o.models.decide) out.push(`env.decide was ${p.models.decide}, and this run's is ${o.models.decide}`);
  return out;
}

/**
 * What would keep a pre-registration from showing it came before its pulse, if anything: not in a Git repository, not
 * committed as it is, committed after the pulse's time, or in no branch of a remote Kli knows of (the push's date, at
 * the remote, is the witness). Said, not refused: the run is the same, only less of a proof.
 */
export async function witness(file: string, from: Date): Promise<string | undefined> {
  const dir = dirname(file);
  const name = basename(file);
  const inside = await git(dir, ["rev-parse", "--is-inside-work-tree"]).catch(() => undefined);
  if (!inside || inside.code) return `${name} is not in a Git repository: nothing shows it was written before the pulse (commit it, and push it before ${from.toISOString()})`;
  // a repository with no commit yet makes git log fail: no commit either
  const log = await git(dir, ["log", "-1", "--format=%H %cI", "--", name]);
  const [commit, date] = log.code ? [] : log.out.trim().split(" ");
  if (!commit) return `${name} is not in a commit: nothing shows it was written before the pulse (commit it, and push it before ${from.toISOString()})`;
  const status = await git(dir, ["status", "--porcelain", "--", name]);
  if (status.out.trim()) return `${name} changed since its last commit (${commit.slice(0, 7)}): the commit does not show this file`;
  if (date && Date.parse(date) >= from.getTime()) return `${name} was committed at ${date}, not before the pulse's time (${from.toISOString()})`;
  const remote = await git(dir, ["branch", "-r", "--contains", commit]);
  if (!remote.out.trim()) return `the commit of ${name} (${commit.slice(0, 7)}) is in no remote branch Kli knows of: the push's date is what shows it came before the pulse`;
  return undefined;
}
