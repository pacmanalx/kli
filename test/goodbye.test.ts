import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRunbookBuilder } from "../src/cli/runbookbuilder/server.ts";
import { startBuilder } from "../src/cli/stackbuilder/server.ts";
import { Core, loadConfig } from "../src/core/index.ts";

const dir = mkdtempSync(join(tmpdir(), "kli-goodbye-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const path = join(dir, "config.json");
writeFileSync(path, JSON.stringify({ locations: { laptop: { type: "machine", providers: { o: { type: "server", port: 1, model: "big" } } } }, model: "laptop/o/big", sessions: { dir: join(dir, "sessions") } }));
const core = new Core(loadConfig(path), path);

const alive = (url: string) => new URL(url.replace("http:", "ws:").replace("/?", "/api/alive?"));
async function page(url: string, answers = true) {
  const socket = new WebSocket(alive(url));
  const heard: unknown[] = [];
  socket.onmessage = (e) => (heard.push(e.data), answers && socket.close());
  const closed = new Promise((resolve) => (socket.onclose = resolve));
  await new Promise((resolve, reject) => ((socket.onopen = resolve), (socket.onerror = reject)));
  return { heard, closed };
}

for (const [name, start] of [
  ["stackbuilder", () => startBuilder(core, { root: dir })],
  ["runbookbuilder", () => startRunbookBuilder(core, { root: dir })],
] as const)
  test(`leaving kli says goodbye to every page of the ${name}, and only to who has its key`, async () => {
    const b = start();
    const wrong = alive(b.url);
    wrong.protocol = "http:";
    wrong.searchParams.set("t", "other");
    expect((await fetch(wrong)).status).toBe(403);
    // more tabs than the HTTP connections a browser opens to one address
    const pages = await Promise.all(Array.from({ length: 8 }, () => page(b.url)));
    const before = performance.now();
    await b.stop();
    expect(performance.now() - before).toBeLessThan(1000);
    await Promise.all(pages.map((p) => p.closed));
    expect(pages.map((p) => p.heard)).toEqual(pages.map(() => ["bye"]));
    expect(fetch(b.url)).rejects.toThrow();
  });

test("a page that hears and does not answer holds the exit for a moment only", async () => {
  const b = startBuilder(core, { root: dir });
  const p = await page(b.url, false);
  const before = performance.now();
  await b.stop();
  expect(performance.now() - before).toBeLessThan(1000);
  expect(p.heard).toEqual(["bye"]);
});

test("with no page open, a builder stops at once", async () => {
  const b = startBuilder(core, { root: dir });
  const before = performance.now();
  await b.stop();
  expect(performance.now() - before).toBeLessThan(200);
});
