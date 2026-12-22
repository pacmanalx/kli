import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";

/** Longer than Bun's limit below, which its timers only look at every four seconds. */
const QUIET_MS = 10_000;

const pieces: Record<string, (text: string) => object> = {
  openai: (text) => ({ choices: [{ delta: { content: text } }] }),
  anthropic: (text) => ({ type: "content_block_delta", delta: { type: "text_delta", text } }),
  vertex: (text) => ({ candidates: [{ content: { role: "model", parts: [{ text }] } }] }),
};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const where = path.split("/")[1];
    if (path.endsWith("/mcp")) {
      await Bun.sleep(QUIET_MS);
      return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
    }
    const piece = pieces[path.endsWith("/messages") ? "anthropic" : path.endsWith(":streamGenerateContent") ? "vertex" : "openai"]!;
    const line = (text: string) => `data: ${JSON.stringify(piece(text))}\n\n`;
    if (where === "before") await Bun.sleep(QUIET_MS);
    const body = new ReadableStream({
      async start(c) {
        c.enqueue(where === "middle" ? line("slow, ") : ": the headers go now\n\n");
        if (where !== "before") await Bun.sleep(QUIET_MS);
        c.enqueue(line("but here"));
        c.close();
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  },
});
afterAll(() => server.stop(true));

test("a model or an MCP server that says nothing for longer than Bun's limit is waited for", async () => {
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "quiet-model.ts"), server.url.origin], {
    env: { ...process.env, BUN_CONFIG_HTTP_IDLE_TIMEOUT: "4" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  expect(err).toBe("");
  const { bare, ...kli } = JSON.parse(out) as Record<string, string>;
  // without NO_LIMIT the same silence drops the request: if Bun stops doing it, this test proves nothing
  expect(bare).toContain("TimeoutError");
  expect(kli).toEqual({
    "openai before": "but here",
    "anthropic before": "but here",
    "vertex before": "but here",
    "openai headers": "but here",
    "anthropic headers": "but here",
    "vertex headers": "but here",
    "openai middle": "slow, but here",
    "anthropic middle": "slow, but here",
    "vertex middle": "slow, but here",
    mcp: '{"jsonrpc":"2.0","id":1,"result":{}}',
  });
}, 60_000);
