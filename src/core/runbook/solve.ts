import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Fence } from "../fence.ts";
import { cutMiddle } from "../jobs.ts";
import type { Value } from "./ask.ts";

/**
 * solve("horario", problema): a solver of the person's, named in the config's "solvers", runs the problem. The
 * contract is JSON both ways (docs/kli.md): {"problem", "seed", "limit"?} on its input, one object with a "status" on
 * its output. The runbook never writes the command, so it runs without asking, in a fence: it writes only in the
 * temporary folders, reaches no network and reads no keys.
 */

/** What a solver says of its answer. */
export const STATUSES = ["optimal", "feasible", "infeasible", "limit"] as const;
export type SolveStatus = (typeof STATUSES)[number];

/**
 * The contract's fields that come only with some statuses (no solution when infeasible, no conflict when it is): a
 * place's struct may have them, and the ones the solver leaves out hold their zero, as a declared variable's fields.
 */
export const SOMETIMES = ["solution", "objective", "conflict", "duals"];

/** What goes to a solver on its input: the runbook's problem, a seed from the run's, and the time limit the runbook gives. */
export interface SolveInput {
  problem: Value;
  seed: number;
  /** Milliseconds; the solver stops itself and answers "limit". Kli puts none. */
  limit?: number;
}

/** How a solver ran: its exit code (null when a signal stopped it), its output and its errors, and how long. */
export interface SolverRun {
  code: number | null;
  out: string;
  err: string;
  ms: number;
}

/** The fence a solver runs in, or why there is none: it writes only in the temporary folders and the tools' caches. */
export function solverFence(): Fence | { none: string } {
  return Fence.for([]);
}

/**
 * Runs a solver's command line by bash, in a temporary folder of its own (gone after), in the fence when there is
 * one, with `input` on its standard input. No time limit (the runbook gives one in the input); Esc stops it, and
 * everything it started.
 */
export async function runSolver(command: string, input: string, fence: Fence | undefined, signal?: AbortSignal): Promise<SolverRun> {
  signal?.throwIfAborted();
  const started = performance.now();
  const cwd = mkdtempSync(join(tmpdir(), "kli-solve-"));
  const argv = ["bash", "-c", command];
  const proc = Bun.spawn(fence ? fence.wrap(argv) : argv, { cwd, stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
  const kill = (sig: NodeJS.Signals) => {
    try {
      process.kill(-proc.pid, sig);
    } catch {
      // it ended already
    }
  };
  const stop = () => {
    kill("SIGTERM");
    setTimeout(() => kill("SIGKILL"), 2000).unref();
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    // read while writing: a solver may answer before it has read all of a large problem
    const reading = Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    try {
      proc.stdin.write(input);
      await proc.stdin.end();
    } catch {
      // a solver that ends without reading its input: what it wrote says why
    }
    const [out, err, code] = await reading;
    return { code: proc.signalCode ? null : code, out, err, ms: Math.round(performance.now() - started) };
  } finally {
    signal?.removeEventListener("abort", stop);
    rmSync(cwd, { recursive: true, force: true });
  }
}

/**
 * A solver's output read by the contract: one JSON object whose "status" is one of STATUSES (any case: CP-SAT names
 * them in capitals), given back in lower case. Anything else is a problem, said with what came.
 */
export function readSolution(out: string): { value: { [field: string]: Value } } | { problem: string } {
  const text = out.trim();
  if (!text) return { problem: "the solver wrote nothing on its output: it answers with one JSON object, as {\"status\": \"optimal\", \"solution\": …}" };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { problem: `the solver's output is not JSON (${cutMiddle(text, 200)}): it answers with one JSON object, and writes anything else (its log) on its errors` };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { problem: `the solver's output is not an object (${cutMiddle(text, 200)}): it answers as {"status": "optimal", "solution": …}` };
  const o = v as { [field: string]: Value };
  const status = typeof o.status === "string" ? o.status.toLowerCase() : undefined;
  if (!status || !(STATUSES as readonly string[]).includes(status))
    return { problem: `the solver's status is ${o.status === undefined ? "missing" : JSON.stringify(o.status)}: it is one of ${STATUSES.join(", ")}` };
  return { value: { ...o, status } };
}

/** A run that ended badly, in a line: the exit code and the end of what it said on its errors. */
export function solverFailed(r: SolverRun): string {
  const said = r.err.trim() || r.out.trim();
  return `${r.code === null ? "it was stopped" : `it ended with ${r.code}`}${said ? `: ${cutMiddle(said, 1500)}` : ", saying nothing"}`;
}
