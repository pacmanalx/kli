/**
 * Asks a server that goes quiet, over each protocol and in each place it can go quiet, and prints what came of it
 * (test/quiet.test.ts). It runs in a process of its own because Bun reads BUN_CONFIG_HTTP_IDLE_TIMEOUT, which shortens
 * its five minutes, only when it starts.
 */
import { HttpTransport } from "../../src/core/mcp/transport.ts";
import { AnthropicProvider } from "../../src/core/providers/anthropic.ts";
import type { GoogleAuth } from "../../src/core/providers/google-auth.ts";
import { OpenAIProvider } from "../../src/core/providers/openai.ts";
import { VertexProvider } from "../../src/core/providers/vertex.ts";

const base = process.argv[2]!;
const auth = { headers: async () => ({}) } as unknown as GoogleAuth;
process.env.KLI_TEST_QUIET = "sk-test";

const ask = {
  openai: (where: string) => new OpenAIProvider("m", { type: "openai", url: `${base}/${where}/v1`, model: "m" }),
  anthropic: (where: string) => new AnthropicProvider("m", { type: "anthropic", url: `${base}/${where}`, model: "m", apiKeyEnv: "KLI_TEST_QUIET" }),
  vertex: (where: string) => new VertexProvider("m", { type: "vertex", project: "p", location: "global", url: `${base}/${where}`, model: "google/m" }, auth),
};
const said = (p: Promise<string>) => p.catch((e: Error) => `${e.name}: ${e.message}`);
const results: Record<string, Promise<string>> = {
  // Bun's own limit, to know that this run would have caught it
  bare: said(fetch(`${base}/before/v1/chat/completions`, { method: "POST" }).then((r) => r.text())),
};
for (const where of ["before", "headers", "middle"])
  for (const [protocol, provider] of Object.entries(ask)) results[`${protocol} ${where}`] = said(provider(where).chat({ messages: [{ role: "user", content: "hi" }] }).then((r) => r.text));
results.mcp = said(
  (async () => {
    let got = "";
    const t = new HttpTransport(`${base}/before/mcp`);
    await t.open((m) => (got = JSON.stringify(m)));
    await t.send({ jsonrpc: "2.0", id: 1, method: "tools/call" });
    return got;
  })(),
);
console.log(JSON.stringify(Object.fromEntries(await Promise.all(Object.entries(results).map(async ([k, p]) => [k, await p])))));
process.exit(0);
