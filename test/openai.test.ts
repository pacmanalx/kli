import { afterAll, expect, test } from "bun:test";
import { callsInText, OpenAIProvider } from "../src/core/providers/openai.ts";
import { ProviderError } from "../src/core/types.ts";

let receivedBody: Record<string, unknown> = {};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    // Ollama says the context it loaded each model with
    if (url.pathname === "/api/ps") return Response.json({ models: [{ name: "qwen3:14b", model: "qwen3:14b", context_length: 4096 }] });
    receivedBody = (await req.json()) as Record<string, unknown>;
    if (url.pathname === "/error/v1/chat/completions") return new Response("model not loaded", { status: 503 });
    // an API that refuses a field it does not know
    if (url.pathname === "/noseed/v1/chat/completions" && "seed" in receivedBody) return Response.json({ detail: [{ msg: "Extra inputs are not permitted", loc: ["body", "seed"] }] }, { status: 422 });
    // a reasoning model of OpenAI's, which gives no logprobs
    if (url.pathname === "/nologprobs/v1/chat/completions" && receivedBody.logprobs) return Response.json({ error: { message: "logprobs are not supported with reasoning models" } }, { status: 400 });
    // a model that writes its tool call as text, in two pieces
    const written = url.pathname === "/written/v1/chat/completions";
    if (url.pathname === "/full/v1/chat/completions") {
      const used = receivedBody.model === "qwen3:14b" ? { prompt_tokens: 3063, completion_tokens: 3401 } : { prompt_tokens: 1500, completion_tokens: 900 };
      const body = [{ choices: [{ delta: { content: "The fix is…" } }] }, { choices: [], usage: used }].map((l) => `data: ${JSON.stringify(l)}\n\n`).join("") + "data: [DONE]\n\n";
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    }
    const lines = written ? [
      { choices: [{ delta: { content: '{"name": "Bash", ' } }] },
      { choices: [{ delta: { content: '"arguments": {"command": "bun test"}}' } }] },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 9 } },
    ] : [
      { choices: [{ delta: { role: "assistant" } }] },
      // a model that reasons: its reasoning's tokens come in pieces with no content, and are not the answer's
      ...(receivedBody.logprobs ? [{ choices: [{ delta: { content: "", reasoning: "Hmm" }, logprobs: { content: [{ token: "<|channel|>", logprob: 0, top_logprobs: [] }, { token: "Hmm", logprob: -1 }] } }] }] : []),
      // with logprobs asked, each piece carries its tokens and the alternatives
      { choices: [{ delta: { content: "Hello" }, ...(receivedBody.logprobs ? { logprobs: { content: [{ token: "Hello", logprob: -0.1, top_logprobs: [{ token: "Hello", logprob: -0.1 }, { token: "Hi", logprob: -2.5 }] }] } } : {}) }] },
      { choices: [{ delta: { content: ", world" }, ...(receivedBody.logprobs ? { logprobs: { content: [{ token: ",", logprob: -0.01, top_logprobs: [] }, { token: " world", logprob: -0.2 }] } } : {}) }] },
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } },
    ];
    const body = lines.map((l) => `data: ${JSON.stringify(l)}\n\n`).join("") + "data: [DONE]\n\n";
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  },
});
afterAll(() => server.stop(true));

test("reads the stream, joins the text, counts tokens and sends the extra fields", async () => {
  const p = new OpenAIProvider("fake", { type: "openai", url: `${server.url}v1/`, model: "m", extra: { reasoning_effort: "none" } });
  const deltas: string[] = [];
  const r = await p.chat({ messages: [{ role: "user", content: "hi" }], temperature: 0, onDelta: (t) => deltas.push(t) });
  expect(r).toEqual({ text: "Hello, world", inputTokens: 12, outputTokens: 3 });
  expect(deltas).toEqual(["Hello", ", world"]);
  expect(receivedBody).toMatchObject({ model: "m", stream: true, temperature: 0, reasoning_effort: "none", messages: [{ role: "user", content: "hi" }] });
  expect(receivedBody).not.toHaveProperty("max_tokens");
  // one call can cap its answer (the triage reads one word)
  await p.chat({ messages: [{ role: "user", content: "hi" }], maxTokens: 32 });
  expect(receivedBody).toMatchObject({ max_tokens: 32 });
});

test("an HTTP error becomes a ProviderError with the status", async () => {
  const p = new OpenAIProvider("fake", { type: "openai", url: `${server.url}error/v1`, model: "m" });
  await expect(p.chat({ messages: [] })).rejects.toMatchObject({ status: 503, afterText: false });
});

test("nothing listening becomes a connection ProviderError", async () => {
  const p = new OpenAIProvider("dead", { type: "openai", url: "http://127.0.0.1:9/v1", model: "m" });
  const e = await p.chat({ messages: [] }).catch((x) => x);
  expect(e).toBeInstanceOf(ProviderError);
  expect(e.message).toContain("cannot connect");
});

test("a server that falls in the middle is a lost connection, not Bun's advice about fetch()", async () => {
  const { createServer } = await import("node:net");
  const falls = createServer((s) => void s.on("data", () => s.resetAndDestroy()).on("error", () => {}));
  await new Promise<void>((ok) => falls.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(falls.address() as { port: number }).port}`;
  const e = await new OpenAIProvider("falls", { type: "openai", url: `${url}/v1`, model: "m" }).chat({ messages: [] }).catch((x) => x);
  falls.close();
  expect(e).toBeInstanceOf(ProviderError);
  expect(e.message).toContain(`lost the connection to ${url}`);
});

test("a server's own instructions go at the end of the system message, or make one", async () => {
  const { openaiMessages } = await import("../src/core/providers/openai.ts");
  const { connectionNow } = await import("../src/core/locations.ts");
  const chat = [
    { role: "system" as const, content: "You are Kli." },
    { role: "user" as const, content: "oi" },
  ];
  expect(openaiMessages(chat, "/no_think")).toEqual([
    { role: "system", content: "You are Kli.\n\n/no_think" },
    { role: "user", content: "oi" },
  ]);
  expect(openaiMessages([{ role: "user", content: "oi" }], "/no_think")).toEqual([
    { role: "system", content: "/no_think" },
    { role: "user", content: "oi" },
  ]);
  expect(openaiMessages(chat)).toEqual(chat.map(({ role, content }) => ({ role, content })));
  // from the config to the provider: the exo cluster on another machine, reached directly
  const config = { locations: { cluster: { type: "machine" as const, host: "192.168.10.232", providers: { exo: { type: "server" as const, port: 52415, model: "mlx-community/NVIDIA-Nemotron-Nano-9B-v2-6bit", instructions: "/no_think" } } } } };
  expect(connectionNow(config, { ref: "cluster/exo/mlx-community/NVIDIA-Nemotron-Nano-9B-v2-6bit", location: "cluster", provider: "exo", model: "mlx-community/NVIDIA-Nemotron-Nano-9B-v2-6bit", label: "cluster/exo" })).toMatchObject({
    url: "http://192.168.10.232:52415/v1",
    instructions: "/no_think",
  });
});

test("a tool call written as text goes on as a call when the tool was offered; the screen hears it once", async () => {
  const p = new OpenAIProvider("fake", { type: "openai", url: `${server.url}written/v1`, model: "m" });
  const tools = [{ name: "Bash", description: "runs", parameters: { type: "object", properties: {} } }];
  const first = await p.chat({ messages: [{ role: "user", content: "test it" }], tools });
  expect(first).toEqual({
    text: "", inputTokens: 20, outputTokens: 9,
    toolCalls: [{ id: "call_0", name: "Bash", input: { command: "bun test" } }],
    notice: "fake: the model wrote its tool calls as text; Kli runs them as calls",
  });
  expect((await p.chat({ messages: [{ role: "user", content: "again" }], tools })).notice).toBeUndefined();
  // with no tools offered, the same text is an answer
  expect(await p.chat({ messages: [{ role: "user", content: "test it" }] })).toEqual({ text: '{"name": "Bash", "arguments": {"command": "bun test"}}', inputTokens: 20, outputTokens: 9 });
});

test("what counts as a call written as text: the whole answer, or each one in tool_call tags; anything else is an answer", () => {
  const offered = ["Bash", "Read"];
  const bash = { id: "call_0", name: "Bash", input: { command: "ls" } };
  expect(callsInText('{"name": "Bash", "arguments": {"command": "ls"}}', offered)).toEqual({ calls: [bash], text: "" });
  expect(callsInText('```json\n{"name": "Bash", "parameters": {"command": "ls"}}\n```', offered)).toEqual({ calls: [bash], text: "" });
  // arguments as a JSON string, as the API sends them
  expect(callsInText('{"name": "Bash", "arguments": "{\\"command\\": \\"ls\\"}"}', offered)).toEqual({ calls: [bash], text: "" });
  expect(callsInText('[{"name": "Bash", "arguments": {"command": "ls"}}, {"name": "Read", "arguments": {"file_path": "a.ts"}}]', offered)?.calls.map((c) => [c.id, c.name])).toEqual([["call_0", "Bash"], ["call_1", "Read"]]);
  // Qwen's tags, with text around them
  expect(callsInText('I will list it.\n<tool_call>\n{"name": "Bash", "arguments": {"command": "ls"}}\n</tool_call>', offered)).toEqual({ calls: [bash], text: "I will list it." });
  // the fix explained, and the call in a block: every block of the answer is a call
  expect(callsInText('The discount comes first.\n\n```json\n{"name": "Bash", "arguments": {"command": "ls"}}\n```\n\nThen the tests.', offered)).toEqual({
    calls: [bash], text: "The discount comes first.\n\n\n\nThen the tests.",
  });
  for (const answer of [
    "The tests pass.",
    // a block that is code, next to one that is a call: an answer
    'Call it so:\n```json\n{"name": "Bash", "arguments": {"command": "ls"}}\n```\nand the code:\n```ts\nconst a = 1;\n```',
    'Run this: {"name": "Bash", "arguments": {"command": "ls"}}',
    '{"name": "Deploy", "arguments": {}}',
    '{"name": "Bash", "arguments": {"command": "ls"}, "why": "to see"}',
    '{"name": "Bash", "arguments": ["ls"]}',
    '{"name": "Bash", "arguments": {"command": "ls"}',
    '<tool_call>{"name": "Bash", "arguments": {"command": "ls"}</tool_call>',
    "",
  ])
    expect(callsInText(answer, offered)).toBeUndefined();
});

test("a conversation that reached the context the server keeps is said once: Ollama drops its start without a word", async () => {
  const p = new OpenAIProvider("mac/ollama", { type: "openai", url: `${server.url}full/v1`, model: "qwen3:14b" });
  const r = await p.chat({ messages: [{ role: "user", content: "fix it" }] });
  expect(r.notice).toBe("mac/ollama: the conversation (6464 tokens) reached the 4096 the server keeps for qwen3:14b, and the start of it was dropped; give it more (Ollama: OLLAMA_CONTEXT_LENGTH, or a model with PARAMETER num_ctx)");
  expect((await p.chat({ messages: [{ role: "user", content: "again" }] })).notice).toBeUndefined();
  // below the context, or 2048 tokens in all, nothing is said; an API with a key is never asked
  expect((await new OpenAIProvider("mac/ollama", { type: "openai", url: `${server.url}full/v1`, model: "other" }).chat({ messages: [] })).notice).toBeUndefined();
  expect((await new OpenAIProvider("api", { type: "openai", url: `${server.url}full/v1`, model: "qwen3:14b", apiKeyEnv: "X_KEY" }).chat({ messages: [] })).notice).toBeUndefined();
});

test("a seed goes in the request and comes back in the response; an API that refuses one answers without it from then on", async () => {
  const p = new OpenAIProvider("fake", { type: "openai", url: `${server.url}v1`, model: "m" });
  const r = await p.chat({ messages: [{ role: "user", content: "hi" }], temperature: 0.8, seed: 123456 });
  expect(receivedBody).toMatchObject({ temperature: 0.8, seed: 123456 });
  expect(r.seed).toBe(123456);
  await p.chat({ messages: [{ role: "user", content: "hi" }] });
  expect(receivedBody).not.toHaveProperty("seed");
  const strict = new OpenAIProvider("api/mistral", { type: "openai", url: `${server.url}noseed/v1`, model: "m" });
  const refused = await strict.chat({ messages: [{ role: "user", content: "hi" }], temperature: 0.8, seed: 7 });
  expect(refused).toMatchObject({ text: "Hello, world" });
  expect(refused.seed).toBeUndefined();
  expect(refused.notice).toStartWith("api/mistral does not take a seed (");
  expect(receivedBody).not.toHaveProperty("seed");
  const after = await strict.chat({ messages: [{ role: "user", content: "hi" }], temperature: 0.8, seed: 8 });
  expect(after.notice).toBeUndefined();
  expect(receivedBody).not.toHaveProperty("seed");
});

test("logprobs are asked with how many alternatives and come back token by token, the answer's only; an API that refuses them answers without from then on", async () => {
  const p = new OpenAIProvider("fake", { type: "openai", url: `${server.url}v1`, model: "m" });
  const r = await p.chat({ messages: [{ role: "user", content: "hi" }], logprobs: 20 });
  expect(receivedBody).toMatchObject({ logprobs: true, top_logprobs: 20 });
  expect(r.logprobs).toEqual([
    { token: "Hello", logprob: -0.1, top: [{ token: "Hello", logprob: -0.1 }, { token: "Hi", logprob: -2.5 }] },
    { token: ",", logprob: -0.01, top: [] },
    { token: " world", logprob: -0.2, top: [] },
  ]);
  const plain = await p.chat({ messages: [{ role: "user", content: "hi" }] });
  expect(receivedBody).not.toHaveProperty("logprobs");
  expect(plain.logprobs).toBeUndefined();
  const reasoning = new OpenAIProvider("api/o5", { type: "openai", url: `${server.url}nologprobs/v1`, model: "m" });
  const refused = await reasoning.chat({ messages: [{ role: "user", content: "hi" }], logprobs: 20 });
  expect(refused).toMatchObject({ text: "Hello, world" });
  expect(refused.logprobs).toBeUndefined();
  expect(refused.notice).toStartWith("api/o5 does not give logprobs (");
  const after = await reasoning.chat({ messages: [{ role: "user", content: "hi" }], logprobs: 20 });
  expect(after.notice).toBeUndefined();
  expect(receivedBody).not.toHaveProperty("logprobs");
});
