/**
 * The kli run lines the extension's Run, Dry and Replay send as a task. What is here knows nothing of VS Code, so
 * Kli's tests check it.
 */

/** POSIX shell quotes: Kli runs on macOS and Linux. */
export const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A session's id, or the start of one, as kli sessions lists them and kli run --replay takes them: 20261206-143512-a1b2. */
export const SESSION_ID = /^\d{8}-\d[\w-]*$/;

export interface KliRun {
  /** The kli binary (kli.path). */
  kli: string;
  /** The runbook, from the workspace folder. */
  file: string;
  /** run: with main's arguments; dry: where it asks a model, without asking; replay: following a run from its trace. */
  mode: "run" | "dry" | "replay";
  /** main's arguments, as typed on the command line (name=value …). */
  args?: string;
  /** kli.runbook.permissionMode: what the run may do, since kli run has no one to ask. */
  permissionMode?: string;
  /** The session of the run a replay follows; none: the runbook's last run. */
  session?: string;
}

export function kliCommand(o: KliRun): string {
  const kli = quote(o.kli);
  const file = quote(o.file);
  if (o.mode === "dry") return `${kli} run --dry ${file}`;
  const mode = o.permissionMode && o.permissionMode !== "default" ? ` --permission-mode ${o.permissionMode}` : "";
  // a replay takes main's arguments from the run it follows
  if (o.mode === "replay") return `${kli} run ${file} --replay${o.session ? ` ${quote(o.session)}` : ""}${mode}`;
  return `${kli} run ${file}${o.args ? ` ${o.args}` : ""}${mode}`;
}
