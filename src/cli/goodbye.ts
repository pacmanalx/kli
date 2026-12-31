import type { ServerWebSocket } from "bun";

/**
 * How the builders' pages hear that kli is leaving, to close themselves. A WebSocket, not a stream: a browser opens
 * only six HTTP connections to one address, and a stream held by each tab would leave none to save with.
 */

/** The most the goodbye may hold kli's exit. */
const BYE_MS = 300;

/** Waits for `heard`, up to the limit; the timer goes with it, or it would hold the process after that. */
export async function heardOrLate(heard: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([heard, new Promise((resolve) => (timer = setTimeout(resolve, BYE_MS)))]);
  clearTimeout(timer);
}

export class Goodbye {
  #pages = new Set<ServerWebSocket<undefined>>();
  #left?: () => void;

  /** For Bun.serve. */
  readonly websocket = {
    open: (page: ServerWebSocket<undefined>) => void this.#pages.add(page),
    message: () => {},
    close: (page: ServerWebSocket<undefined>) => {
      this.#pages.delete(page);
      if (!this.#pages.size) this.#left?.();
    },
  };

  /** Tells every open page, and waits for them to hear it. */
  async say(): Promise<void> {
    if (!this.#pages.size) return;
    const left = new Promise<void>((resolve) => (this.#left = resolve));
    // the page closes the connection when it hears: closed from here, Bun would count it gone before that
    for (const page of this.#pages) page.send("bye");
    await heardOrLate(left);
  }
}
