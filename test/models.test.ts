import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Core } from "../src/core/index.ts";
import { fileModelName, listModels } from "../src/core/providers/models.ts";
import type { Config } from "../src/core/types.ts";

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/v1/models")
      return Response.json({ data: [{ id: "lfm3:latest", owned_by: "library" }, { id: "/m/qwen.gguf", owned_by: "llamacpp", meta: { n_params: 7.6e9, size: 4.7e9, ftype: "Q4_K - Medium" } }] });
    // llama-server with one model, started with its file's path (-m) and no --alias
    if (path === "/one/v1/models")
      return Response.json({ data: [{ id: "/data/models/gpt-oss-20b-MXFP4.gguf", owned_by: "llamacpp", meta: { n_params: 20.9e9, size: 12.1e9, ftype: "MXFP4 MoE" } }] });
    if (path === "/v1beta1/publishers/google/models")
      return req.headers.get("x-goog-api-key") === "gk"
        ? Response.json({ publisherModels: [{ name: "publishers/google/models/gemini-3.5-flash", launchStage: "GA" }, { name: "publishers/google/models/gemini-embedding-2" }, { name: "publishers/google/models/gemini-4-pro", launchStage: "PUBLIC_PREVIEW" }] })
        : new Response("no key", { status: 401 });
    if (path === "/v1beta1/publishers/deepseek-ai/models")
      return Response.json({ publisherModels: [{ name: "publishers/deepseek-ai/models/deepseek-v4.1-flash-maas", launchStage: "EXPERIMENTAL" }, { name: "publishers/deepseek-ai/models/deepseek-v4" }] });
    if (path === "/api/tags") return Response.json({ models: [{ name: "lfm3:latest", size: 1.1e9, details: { parameter_size: "1.7B", quantization_level: "Q4_K_M" } }] });
    return new Response("nope", { status: 404 });
  },
});
afterAll(() => server.stop());

test("an OpenAI-compatible server lists its models, with Ollama's and llama.cpp's details", async () => {
  expect(await listModels({ type: "openai", url: `http://127.0.0.1:${server.port}/v1`, model: "x" })).toEqual([
    { id: "lfm3:latest", detail: "1.7B · Q4_K_M · 1.1 GB" },
    { id: "/m/qwen.gguf", detail: "7.6B · Q4_K - Medium · 4.7 GB" },
  ]);
  await expect(listModels({ type: "openai", url: "http://localhost:1/v1", model: "x" })).rejects.toThrow(/cannot connect/);
});

test("llama.cpp serving one model: its file's name, not its path (it answers to any name); several keep theirs", async () => {
  expect(await listModels({ type: "openai", url: `http://127.0.0.1:${server.port}/one/v1`, model: "x" })).toEqual([
    { id: "gpt-oss-20b-MXFP4", detail: "20.9B · MXFP4 MoE · 12.1 GB", anyName: true },
  ]);
  expect(fileModelName("/m/Qwen3-235B-A22B-Q4_K_M-00001-of-00003.gguf")).toBe("Qwen3-235B-A22B-Q4_K_M");
  expect(fileModelName("C:\\models\\phi-4.GGUF")).toBe("phi-4");
  expect(fileModelName("ggml-org/gemma-3-4b-it-GGUF:Q4_K_M")).toBe("gemma-3-4b-it-GGUF:Q4_K_M");
  expect(fileModelName("qwen2.5-7b")).toBe("qwen2.5-7b");
});

test("kli check: a llama.cpp that serves another model than the config's name says which (it answers to any name)", async () => {
  // a llama-server changed to gpt-oss while the config still calls it qwen2.5-7b (03/12/2026)
  const llama = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/v1/models") return Response.json({ data: [{ id: "/data/models/gpt-oss-20b-MXFP4.gguf", owned_by: "llamacpp" }] });
      if (path === "/v1/chat/completions") return Response.json({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });
      return new Response("nope", { status: 404 });
    },
  });
  try {
    const config: Config = { locations: { box: { type: "machine", providers: { "llama.cpp": { type: "server", port: llama.port!, model: "qwen2.5-7b" } } } }, model: "box/llama.cpp" };
    const core = new Core(config);
    expect(await core.check("box/llama.cpp")).toMatchObject({ ok: true, serves: "gpt-oss-20b-MXFP4" });
    // named as it is (or by its path, as kli init 0.3.1 wrote it), nothing to say
    expect((await core.check("box/llama.cpp/gpt-oss-20b-MXFP4")).serves).toBeUndefined();
    expect((await core.check("box/llama.cpp//data/models/gpt-oss-20b-MXFP4.gguf")).serves).toBeUndefined();
  } finally {
    llama.stop();
  }
  // Ollama serves many and checks the name: nothing to say
  const ollama: Config = { locations: { box: { type: "machine", providers: { ollama: { type: "server", port: server.port!, model: "lfm3:latest" } } } }, model: "box/ollama" };
  const r = await new Core(ollama).check("box/ollama");
  expect(r.serves).toBeUndefined();
});

test("kli check: a llama.cpp that answers more requests at once than the config's slots says so (total_slots, in /props)", async () => {
  const llama = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/props") return Response.json({ total_slots: 4, default_generation_settings: { n_ctx: 8192 } });
      if (path === "/v1/models") return Response.json({ data: [{ id: "qwen2.5-7b", owned_by: "llamacpp" }, { id: "other", owned_by: "llamacpp" }] });
      if (path === "/v1/chat/completions") return Response.json({ choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });
      return new Response("nope", { status: 404 });
    },
  });
  try {
    const at = (slots?: number): Config => ({ locations: { box: { type: "machine", providers: { "llama.cpp": { type: "server", port: llama.port!, model: "qwen2.5-7b", ...(slots && { slots }) } } } }, model: "box/llama.cpp" });
    expect(await new Core(at()).check("box/llama.cpp")).toMatchObject({ ok: true, slots: { server: 4, config: 1 } });
    expect(await new Core(at(2)).check("box/llama.cpp")).toMatchObject({ ok: true, slots: { server: 4, config: 2 } });
    expect((await new Core(at(4)).check("box/llama.cpp")).slots).toBeUndefined();
  } finally {
    llama.stop();
  }
  // Ollama has no /props: nothing to say
  const ollama: Config = { locations: { box: { type: "machine", providers: { ollama: { type: "server", port: server.port!, model: "lfm3:latest" } } } }, model: "box/ollama" };
  expect((await new Core(ollama).check("box/ollama")).slots).toBeUndefined();
});

test("CLIs: Claude Code's aliases, `agy models` parsed, and a CLI without a list says so", async () => {
  expect((await listModels({ type: "harness", command: "claude", model: "sonnet" })).map((m) => m.id)).toEqual(["sonnet", "opus", "haiku", "fable"]);
  const dir = mkdtempSync(join(tmpdir(), "kli-agy-"));
  const agy = join(dir, "agy");
  writeFileSync(agy, "#!/bin/sh\necho 'Fetching available models...'\nprintf 'gemini-x-high\\tGemini X (High)\\ngemini-x-low\\tGemini X (Low)\\n'\n");
  chmodSync(agy, 0o755);
  expect(await listModels({ type: "harness", command: agy, model: "x" })).toEqual([
    { id: "gemini-x-high", detail: "Gemini X (High)" },
    { id: "gemini-x-low", detail: "Gemini X (Low)" },
  ]);
  await expect(listModels({ type: "harness", command: "my-cli", model: "x" })).rejects.toThrow(/no model list/);
});

test("Google: Gemini's chat models, GA first, and the partners' API models (-maas), with a key", async () => {
  process.env.KLI_TEST_GKEY = "gk";
  try {
    const models = await listModels({ type: "vertex", project: "p", url: `http://127.0.0.1:${server.port}`, apiKeyEnv: "KLI_TEST_GKEY", model: "x" });
    expect(models).toEqual([
      { id: "google/gemini-3.5-flash", detail: "ga" },
      { id: "google/gemini-4-pro", detail: "public preview" },
      { id: "deepseek-ai/deepseek-v4.1-flash-maas", detail: "experimental" },
    ]);
  } finally {
    delete process.env.KLI_TEST_GKEY;
  }
});

test("an exo cluster lists only what it has loaded, once, with the machines it is on", async () => {
  const { listModels } = await import("../src/core/providers/models.ts");
  const card = { quantization: "6bit", storageSize: { inBytes: 7_224_298_496 } };
  const nemotron = "mlx-community/NVIDIA-Nemotron-Nano-9B-v2-6bit";
  const instance = (nodes: string[]) => ({
    MlxRingInstance: {
      shardAssignments: {
        modelId: nemotron,
        nodeToRunner: Object.fromEntries(nodes.map((n, i) => [n, `r${n}${i}`])),
        runnerToShard: Object.fromEntries(nodes.map((n, i) => [`r${n}${i}`, { PipelineShardMetadata: { modelCard: card } }])),
      },
    },
  });
  let state = true;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/v1/models")
        return Response.json({ data: [nemotron, "mlx-community/Qwen3.5-9B-8bit", "mlx-community/gemma-4-26b-a4b-it-6bit"].map((id) => ({ id, object: "model", owned_by: "exo" })) });
      if (path === "/state" && state)
        return Response.json({
          instances: { one: instance(["n1"]), two: instance(["n1", "n2", "n3"]) },
          nodeIdentities: { n1: { friendlyName: "node1" }, n2: { friendlyName: "node2" }, n3: { friendlyName: "node3" } },
        });
      return new Response("not found", { status: 404 });
    },
  });
  try {
    const url = `http://127.0.0.1:${server.port}/v1`;
    expect(await listModels({ type: "openai", url, model: "" })).toEqual([{ id: nemotron, detail: "loaded on node1 + node2 + node3 · 6bit · 7.2 GB" }]);
    // the state cannot be read: the catalog as it came, rather than nothing
    state = false;
    expect((await listModels({ type: "openai", url, model: "" })).map((m) => m.id)).toEqual([nemotron, "mlx-community/Qwen3.5-9B-8bit", "mlx-community/gemma-4-26b-a4b-it-6bit"]);
  } finally {
    server.stop(true);
  }
});
