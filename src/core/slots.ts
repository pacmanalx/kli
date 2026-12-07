import { isMachine, resolveRef } from "./locations.ts";
import type { Config } from "./types.ts";

/** How many requests an API takes at once from a runbook's parallel foreach, without a word from the config. */
export const API_SLOTS = 4;

/**
 * The server a model's requests go to, and how many it answers at once: a machine's server, its "slots" in the config
 * (llama.cpp's --parallel, which kli init and kli check read from its /props), 1 without them; a CLI, 1; an API, 4.
 * Undefined for what is not one model of the config (a stack).
 */
export function slotsOf(config: Config, ref: string): { server: string; slots: number } | undefined {
  try {
    const t = resolveRef(config, ref);
    const l = config.locations[t.location]!;
    if (!isMachine(l)) return { server: t.location, slots: API_SLOTS };
    const p = l.providers[t.provider!]!;
    return { server: t.label, slots: p.type === "server" ? (p.slots ?? 1) : 1 };
  } catch {
    return undefined;
  }
}

/**
 * The slots of each server a run asks: a request waits for a free one of its server, in the order it came, and frees
 * it when it ends. Outside a parallel foreach a runbook asks one thing at a time, and nothing waits.
 */
export class Slots {
  private readonly servers = new Map<string, { busy: number; waiting: (() => void)[] }>();
  /** How many requests are in their slots now, and who wants the most at once (a parallel foreach, while it runs). */
  private now = 0;
  private readonly watchers = new Set<{ most: number }>();

  /** Starts counting the most requests in their slots at once, until stop(). */
  watch(): { most: number; stop: () => void } {
    const w = { most: 0, stop: () => this.watchers.delete(w) };
    this.watchers.add(w);
    return w;
  }

  /** Runs `work` in a slot of `server`, which has `slots`; the Esc stops the wait too. */
  async in<T>(server: string, slots: number, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let s = this.servers.get(server);
    if (!s) this.servers.set(server, (s = { busy: 0, waiting: [] }));
    const here = s;
    if (here.busy >= slots) {
      await new Promise<void>((take, stop) => {
        const go = () => {
          signal?.removeEventListener("abort", abort);
          take();
        };
        const abort = () => {
          here.waiting.splice(here.waiting.indexOf(go), 1);
          stop(signal!.reason);
        };
        if (signal?.aborted) return stop(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        here.waiting.push(go);
      });
    } else here.busy++;
    this.now++;
    for (const w of this.watchers) w.most = Math.max(w.most, this.now);
    try {
      return await work();
    } finally {
      this.now--;
      // the slot goes to the next one waiting, or is free
      const next = here.waiting.shift();
      if (next) next();
      else here.busy--;
    }
  }
}
