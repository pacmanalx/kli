import { expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_PRESETS } from "../src/core/presets.ts";
import { agentTool, CliJob, cliWhy, HarnessProvider, harnessPrompt, LATER, lastMessage, SYSTEM_ARGUMENT_MAX } from "../src/core/providers/harness.ts";
import type { AgentToolEvent, LaterTurn } from "../src/core/providers/provider.ts";
import { Workspace } from "../src/core/tools.ts";
import type { HarnessProviderConfig, Message } from "../src/core/types.ts";

const fake = join(import.meta.dir, "fixtures", "fake-harness.ts");
const harness = (mode: string, extra: Partial<HarnessProviderConfig> = {}) =>
  new HarnessProvider("fake", { type: "harness", command: process.execPath, model: "fake", args: [fake, mode], format: "text", ...extra });
const ask = [{ role: "user" as const, content: "oi" }];

test("the conversation becomes one prompt: instructions, earlier turns, then the new message", () => {
  expect(harnessPrompt(ask)).toBe("oi");
  expect(
    harnessPrompt([
      { role: "system", content: "Be brief." },
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ]),
  ).toBe("<instructions>\nBe brief.\n</instructions>\n\n<conversation>\nUser: a\n\nAssistant: b\n</conversation>\n\nc");
});

test("Claude Code stream-json: text deltas, non-JSON lines skipped, tokens include the cache, cost kept", async () => {
  const deltas: string[] = [];
  const r = await harness("claude", { format: "claude" }).chat({ messages: ask, onDelta: (t) => deltas.push(t) });
  expect(deltas).toEqual(["Hel", "lo"]);
  expect(r).toEqual({ text: "Hello", inputTokens: 2712, outputTokens: 4, costUsd: 0.0005 });
});

test("without partial messages the whole answer comes from the result; the prompt went through stdin", async () => {
  const r = await harness("claude-whole", { format: "claude" }).chat({ messages: [{ role: "user", content: "12345" }] });
  expect(r.text).toBe("got 5 chars");
});

test("Antigravity stream-json: only agent_response deltas; its output tokens have the thinking in them already", async () => {
  const r = await harness("agy", { format: "antigravity" }).chat({ messages: ask });
  expect(r).toEqual({ text: "ok", inputTokens: 6027, outputTokens: 3, thinkingTokens: 2, costUsd: undefined });
});

test("text mode streams stdout; {prompt} puts the prompt in the arguments", async () => {
  const r = await harness("text", { args: [fake, "text", "{prompt}"] }).chat({ messages: ask });
  expect(r.text).toBe("echo: oi");
});

test("a failing harness reports its exit code and last stderr line; an error result is reported as such", async () => {
  await expect(harness("fail").chat({ messages: ask })).rejects.toThrow(/exited with code 3: boom: not logged in/);
  await expect(harness("claude-error", { format: "claude" }).chat({ messages: ask })).rejects.toThrow("Credit balance is too low");
});

test("a CLI's error in a box comes as one line, with its title, not the box's bottom edge", async () => {
  await expect(harness("boxed").chat({ messages: ask })).rejects.toThrow(
    /exited with code 2: Error: Invalid value for --output-format: Output format is only supported for print UI$/,
  );
});

test("why a CLI failed: the line that says what went wrong, not a pointer after it nor a stack frame", () => {
  // Kimi Code 2.8.1 without a login (30/11/2026)
  expect(cliWhy("error: failed to run prompt: provider managed:kimi-code has no credential configured\nSee log: /home/me/.kimi-code/logs/kimi-code.log\n")).toBe(
    "error: failed to run prompt: provider managed:kimi-code has no credential configured",
  );
  expect(cliWhy("login expired\nSee log: /var/log/errors.log\n")).toBe("login expired");
  expect(cliWhy("Error: boom\n    at run (/app/x.js:1:1)\n    at handleError (/app/y.js:2:2)\n")).toBe("Error: boom");
  expect(cliWhy('Traceback (most recent call last):\n  File "x.py", line 1, in <module>\nValueError: bad value\nbye\n')).toBe("ValueError: bad value");
  expect(cliWhy("starting\nboom: not logged in\n")).toBe("boom: not logged in");
  expect(cliWhy("╭──────╮\n│ just this │\n╰──────╯\n")).toBe("just this");
  expect(cliWhy("x".repeat(400))).toHaveLength(300);
  expect(cliWhy("\n  \n")).toBeUndefined();
});

test("a CLI's step that failed says its exit code and why, and never takes what it read for the reason", () => {
  const failed = (output: string, name = "Bash") => agentTool({ phase: "end", id: "1", name, input: { command: "x" }, ok: false, output }).summary;
  // Claude Code 2: a long command whose last part failed (31/12/2026)
  expect(failed(`Exit code 1\n${"const a = 1;\n".repeat(20)}Traceback (most recent call last):\n  File "<string>", line 1, in <module>\nModuleNotFoundError: No module named 'websockets'`)).toBe(
    "failed · exit 1 · 23 lines · ModuleNotFoundError: No module named 'websockets'",
  );
  // a grep that found nothing after a cat: no reason to show
  expect(failed("Exit code 1\nfirst\nlast")).toBe("failed · exit 1 · 2 lines");
  expect(failed("Exit code 1")).toBe("failed · exit 1 · 0 lines");
  // an error far from the end is what a file says
  expect(failed(`Exit code 1\nthrow new Error("x")\n${"ok\n".repeat(12)}`)).toBe("failed · exit 1 · 13 lines");
  expect(failed("Exit code 1\n 12 pass\n 1 fail\n 0 errors\nRan 13 tests")).toBe("failed · exit 1 · 4 lines · 1 fail");
  expect(failed("<tool_use_error>File has not been read yet.</tool_use_error>", "Edit")).toBe("failed · 1 line · File has not been read yet.");
  expect(failed(`error: ${"x".repeat(400)}`)!.length).toBeLessThan(190);
});

test("a missing command says so", async () => {
  const p = new HarnessProvider("ghost", { type: "harness", command: "kli-no-such-harness", model: "x" });
  await expect(p.chat({ messages: ask })).rejects.toThrow("command not found: kli-no-such-harness");
});

test("interrupting kills the harness and keeps what already arrived", async () => {
  const controller = new AbortController();
  const started = performance.now();
  const p = harness("slow").chat({ messages: ask, signal: controller.signal, onDelta: () => controller.abort() });
  await expect(p).rejects.toMatchObject({ message: "interrupted", afterText: true });
  expect(performance.now() - started).toBeLessThan(5000);
});

test("trailing line breaks are held back: what streamed is exactly the text returned", async () => {
  const deltas: string[] = [];
  const r = await harness("agy", { format: "antigravity" }).chat({ messages: ask, onDelta: (t) => deltas.push(t) });
  expect(deltas.join("")).toBe(r.text);
  expect(r.text).toBe("ok");
});

test("OpenCode JSON: text parts and the step's tokens; {model} reaches the arguments", async () => {
  const r = await harness("opencode", { format: "opencode" }).chat({ messages: ask });
  expect(r).toEqual({ text: "ok", inputTokens: 900, outputTokens: 2, costUsd: undefined });
  const echo = await harness("text", { model: "gemini-x", args: [fake, "text", "--model={model}"] }).chat({ messages: ask });
  expect(echo.text).toBe("echo: --model=gemini-x");
});

const modes = { isolated: ["--alone"], plan: ["--plan"], agent: ["--yes"] };
const where = (extra: Partial<HarnessProviderConfig> = {}) => harness("where", { args: [fake, "where", "{prompt}", "{mode}"], modes, ...extra });

test("a CLI Kli knows works as an agent in the person's folder; in plan mode it only reads; alone for a test", async () => {
  const root = realpathSync(tmpdir());
  expect((await where().chat({ messages: ask, workspace: { root, mode: "default" } })).text).toBe(`${root} | --yes`);
  expect((await where().chat({ messages: ask, workspace: { root, mode: "acceptEdits" } })).text).toBe(`${root} | --yes`);
  expect((await where().chat({ messages: ask, workspace: { root, mode: "plan" } })).text).toBe(`${root} | --plan`);
  // no folder (kli check) or another machine: isolated, in the neutral folder
  expect((await where().chat({ messages: ask })).text).toEndWith("/.kli/harness | --alone");
  expect(where({ ssh: ["ssh", "desk"] }).how({ root, mode: "default" })).toEqual({ mode: "isolated", args: ["--alone"] });
  // without a plan mode of its own (Kimi in prompt mode), plan mode keeps it away from the folder
  expect((await where({ modes: { ...modes, plan: [] } }).chat({ messages: ask, workspace: { root, mode: "plan" } })).text).toEndWith("/.kli/harness | --alone");
  // $PWD says the same folder, not where the terminal was
  const pwd = harness("pwd", { args: [fake, "pwd", "{prompt}", "{mode}"], modes });
  expect((await pwd.chat({ messages: ask, workspace: { root, mode: "plan" } })).text).toBe(root);
});

test("isolated, a CLI that takes a system prompt gets Kli's in place of its own; as an agent it stays in the prompt", async () => {
  const given = harness("given", { args: [fake, "given", "{mode}"], modes: { isolated: ["--system-prompt", "{system}"], plan: [], agent: ["--yes"] } });
  const read = async (messages: Message[], workspace?: { root: string; mode: "default" }) => JSON.parse((await given.chat({ messages, workspace })).text);
  const withSystem: Message[] = [{ role: "system", content: "Be brief." }, ...ask];
  expect(await read(withSystem)).toEqual({ args: ["--system-prompt", "Be brief."], stdin: "oi" });
  // with no system, the flag still goes, empty: the CLI's own prompt (a coding agent's) stays out too
  expect(await read(ask)).toEqual({ args: ["--system-prompt", ""], stdin: "oi" });
  // one too long for an argument goes in the prompt, and the flag is left out
  const long = "x".repeat(SYSTEM_ARGUMENT_MAX + 1);
  expect(await read([{ role: "system", content: long }, ...ask])).toEqual({ args: [], stdin: `<instructions>\n${long}\n</instructions>\n\noi` });
  // as an agent, with its own tools and the prompt that teaches them, Kli's goes in the prompt
  expect(await read(withSystem, { root: process.cwd(), mode: "default" })).toEqual({ args: ["--yes"], stdin: "<instructions>\nBe brief.\n</instructions>\n\noi" });
  // Claude Code isolated runs so; as an agent and in plan mode it keeps its own
  expect(CLI_PRESETS.claude!.modes.isolated.slice(-2)).toEqual(["--system-prompt", "{system}"]);
  // and without the person's CLAUDE.md, which it finds walking up from ~/.kli/harness
  expect(CLI_PRESETS.claude!.modes.isolated).toContain("--safe-mode");
  expect([...CLI_PRESETS.claude!.modes.agent, ...CLI_PRESETS.claude!.modes.plan]).not.toContain("{system}");
});

test("Claude Code isolated opens no @/path of the prompt; as an agent and in plan mode it keeps its attachments", async () => {
  const { args, format, modes } = CLI_PRESETS.claude!;
  const given = (extra: Partial<HarnessProviderConfig> = {}) => harness("given", { args: [fake, "given", "{mode}"], modes, ...extra });
  const settings = (a: string[]) => (a.includes("--settings") ? JSON.parse(a[a.indexOf("--settings") + 1]!) : undefined);
  const off = { env: { CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" } };
  const content = "see @/etc/hosts";
  const run = async (p: HarnessProvider, workspace?: { root: string; mode: "default" | "plan" }) => JSON.parse((await p.chat({ messages: [{ role: "user", content }], workspace })).text);
  // the prompt goes as it is: what keeps the file out is the setting
  const alone = await run(given());
  expect(alone.stdin).toBe(content);
  expect(settings(alone.args)).toEqual(off);
  // its skills, its MCP tools and the notice of plan mode are attachments too (15/12/2026)
  for (const mode of ["default", "plan"] as const) expect(settings((await run(given(), { root: process.cwd(), mode })).args)).toBeUndefined();
  // on another machine it goes in the arguments, quoted for the shell there: Kli's environment does not reach it
  const ssh = new HarnessProvider("box/claude", { type: "harness", command: "claude", model: "m", args, format, modes, ssh: ["ssh", "box"] });
  expect(settings(ssh.how({ root: process.cwd(), mode: "default" }).args)).toEqual(off);
});

/** The tool steps a CLI reported, as Kli shows them. */
async function steps(mode: string, format: HarnessProviderConfig["format"]) {
  const seen: string[] = [];
  const r = await harness(mode, { format }).chat({
    messages: ask,
    workspace: { root: process.cwd(), mode: "default" },
    onAgentTool: (e) => seen.push(e.phase === "start" ? `start ${e.label}` : `end ${e.label} ${e.ok ? "✓" : "✕"} ${e.summary}`),
  });
  expect(r.text).toBe("feito");
  return seen;
}

test("each CLI's own tools become steps on screen, in Claude Code's names, paths relative to the folder", async () => {
  expect(await steps("claude-tools", "claude")).toEqual([
    "start Bash(ls -la . && echo oi > oi.txt)",
    "end Bash(ls -la . && echo oi > oi.txt) ✓ 2 lines",
    "start Read(nada.txt)",
    "end Read(nada.txt) ✕ failed · 1 line · File does not exist.",
  ]);
  expect(await steps("agy-tools", "antigravity")).toEqual([
    "start Bash(ls -la)",
    "end Bash(ls -la) ✓ exit 0 · 2 lines",
    "start Write(oi.txt)",
    "end Write(oi.txt) ✓ done",
    // agy says only how much it read; a long output comes after its note, with the exit code inside
    "end Read(package.json) ✓ Read 17 lines",
    "end Bash(bun test) ✕ failed · exit 1 · 5 lines · 3 fail",
  ]);
  expect(await steps("opencode-tools", "opencode")).toEqual(["start Bash(false)", "end Bash(false) ✕ failed · exit 1 · 0 lines"]);
  expect(await steps("kimi-tools", "kimi")).toEqual(["start Bash(ls)", "start Write(oi.txt)", "end Bash(ls) ✓ 2 lines", "end Write(oi.txt) ✓ 1 line"]);
});

test("agy: a refused command is a refused step; a run that ended at a refusal is not an answer", async () => {
  // plan mode's deny rule: the command is refused, the model hears why and goes on
  const ended: AgentToolEvent[] = [];
  const r = await harness("agy-denied", { format: "antigravity" }).chat({ messages: ask, onAgentTool: (e) => e.phase === "end" && ended.push(e) });
  expect(r.final).toBe("feito");
  expect(ended).toMatchObject([{ label: "Bash(git log --oneline -3)", ok: false, refused: true, summary: "refused" }]);
  expect(ended[0]!.output).toContain("Matches user-configured deny rule");
  // no rule for it: agy refused, ended the run as a success, and all it said was what it would do
  await expect(harness("agy-asks", { format: "antigravity" }).chat({ messages: ask })).rejects.toMatchObject({
    message: "stopped at a refused permission (RunCommand): agy ends the run there",
    afterText: true,
  });
  // plan mode and isolated carry the rule; as an agent it runs its commands
  for (const mode of ["plan", "isolated"] as const) {
    const args = CLI_PRESETS.agy!.modes[mode];
    expect(JSON.parse(args[args.indexOf("--settings") + 1]!)).toEqual({ permissions: { deny: ["command(*)", "mcp(*)", "read_url(*)", "execute_url(*)"] } });
  }
  expect(CLI_PRESETS.agy!.modes.agent).not.toContain("--settings");
  // an MCP tool shows its server, its tool and what it asked, as in Claude Code
  const mcp = { id: "agy_5", name: "call_mcp_tool", input: { ServerName: "qdrant-rag", ToolName: "search_rag", Arguments: { query: "stackbuilder" } } };
  expect(agentTool({ phase: "end", ...mcp, ok: false, refused: true })).toEqual({ name: "qdrant-rag - search_rag (MCP)", label: "qdrant-rag - search_rag (MCP)(stackbuilder)", summary: "refused" });
  expect(agentTool({ phase: "start", ...mcp }).label).toBe("qdrant-rag - search_rag (MCP)(stackbuilder)");
});

test("a CLI's last message is the text after its last tool; the text keeps all it said, for the screen", async () => {
  const run = async (mode: string, format: NonNullable<HarnessProviderConfig["format"]>) => {
    let streamed = "";
    const r = await harness(mode, { format }).chat({ messages: ask, onDelta: (t) => (streamed += t), onAgentTool: () => {} });
    expect(streamed).toBe(r.text);
    return r;
  };
  // Claude Code's result is its last message already; agy's response is the whole text, so the steps decide
  expect(await run("claude-narrates", "claude")).toMatchObject({ text: "Vou listar os arquivos.São 2 arquivos .txt.\n\nFINAL: 2", final: "São 2 arquivos .txt.\n\nFINAL: 2" });
  expect(await run("agy-narrates", "antigravity")).toMatchObject({ text: "Vou listar os arquivos.\n\nExistem 2 arquivos .txt.\n\nFINAL: 2", final: "Existem 2 arquivos .txt.\n\nFINAL: 2" });
  expect(await run("kimi-narrates", "kimi")).toMatchObject({ final: "There are 2 .txt files.\n\nFINAL: 2" });
  expect(await run("opencode-narrates", "opencode")).toMatchObject({ text: "Vou listar.São 2.", final: "São 2." });
  // ended on a tool: the message before it
  expect((await run("ends-on-tool", "opencode")).final).toBe("A revisão: o csv.py quebra com 0x81.");
  // no tool, or nothing said before the first: the text is the message
  expect((await run("claude", "claude")).final).toBeUndefined();
  expect((await run("agy-tools", "antigravity")).final).toBeUndefined();
  expect(lastMessage("só isto", [0, 0])).toBeUndefined();
  expect(lastMessage("antes depois", [6])).toBe("depois");
  expect(lastMessage("antes ", [6])).toBeUndefined();
});

test("no clock stops a CLI: it answers however long it takes", async () => {
  const slow = new HarnessProvider("slow", { type: "harness", command: "sh", model: "x", args: ["-c", "sleep 1.5; echo done"], format: "text" });
  expect((await slow.chat({ messages: ask })).text).toBe("done");
});

test("Esc stops a CLI with what it started: a command of its own does not keep the answer waiting", async () => {
  const slow = new HarnessProvider("slow", { type: "harness", command: "sh", model: "x", args: ["-c", "echo started; sleep 30; echo never"], format: "text" });
  const esc = new AbortController();
  setTimeout(() => esc.abort(), 500);
  const started = performance.now();
  await expect(slow.chat({ messages: ask, signal: esc.signal })).rejects.toThrow("interrupted");
  expect(performance.now() - started).toBeLessThan(5000);
});

/** With the wait after a turn shortened: the fake CLIs take 0.8 s to go on. */
async function quick<T>(run: () => Promise<T>): Promise<T> {
  LATER.afterMs = 200;
  try {
    return await run();
  } finally {
    LATER.afterMs = 3000;
  }
}
const here = { root: process.cwd(), mode: "default" as const };

test("a CLI that stays after its answer: the answer comes back now, and its later turn goes to its job", () =>
  quick(async () => {
    let job: CliJob | undefined;
    const turns: LaterTurn[] = [];
    const started = performance.now();
    const r = await harness("claude-later", { format: "claude" }).chat({ messages: ask, workspace: here, onLater: (j) => ((job = j as CliJob), (j.onTurn = (t) => turns.push(t))) });
    expect(r.text).toBe("Rodando em segundo plano.");
    expect(performance.now() - started).toBeLessThan(750); // not the 0.8 s it takes to go on
    expect(job!.running).toBe(true);
    await job!.done;
    expect(turns).toEqual([{ text: "Terminou: 17:23", tools: [expect.objectContaining({ phase: "end", label: "Read(saida.txt)", ok: true, summary: "1 line" })] }]);
    expect(job!.status()).toMatch(/^exited with code 0 after/);
    expect(job!.output()).toBe("Terminou: 17:23");
    // no one holds the prompt (kli -p, a stack's node): the answer waits for it to leave, with both turns
    const whole = await harness("claude-later", { format: "claude" }).chat({ messages: ask });
    expect(whole).toMatchObject({ text: "Rodando em segundo plano.Terminou: 17:23", final: "Terminou: 17:23" });
  }));

test("Kimi with a schedule of its own: the answer comes back, the schedule's turn later; one that is leaving is waited for", () =>
  quick(async () => {
    let job: CliJob | undefined;
    const turns: LaterTurn[] = [];
    const r = await harness("kimi-later", { format: "kimi" }).chat({ messages: ask, workspace: here, onLater: (j) => ((job = j as CliJob), (j.onTurn = (t) => turns.push(t))) });
    expect(r).toMatchObject({ text: "Vou agendar.Agendado para 17:23.", final: "Agendado para 17:23." });
    await job!.done;
    expect(turns).toEqual([{ text: "São 17:23.", tools: [expect.objectContaining({ label: "Bash(date)", summary: "1 line" })] }]);
    // the resume hint says it is leaving: nothing goes to the background, however slow it is to go
    let handed = false;
    const slow = await harness("kimi-slow-exit", { format: "kimi" }).chat({ messages: ask, onLater: () => (handed = true) });
    expect(slow.text).toBe("Pronto.");
    expect(handed).toBe(false);
  }));

test("Ctrl+B on a CLI at work: what it said is the answer, and the rest of its turn, tool included, goes to its job", async () => {
  let job: CliJob | undefined;
  const turns: LaterTurn[] = [];
  const offered: ((() => boolean) | undefined)[] = [];
  let pressed = false;
  const started = performance.now();
  const r = await harness("claude-working", { format: "claude" }).chat({
    messages: ask,
    workspace: here,
    onLater: (j) => ((job = j as CliJob), (j.onTurn = (t) => turns.push(t))),
    onForeground: (hand) => offered.push(hand),
    // the person presses Ctrl+B while its command runs
    onAgentTool: (e) => {
      if (e.phase === "start" && !pressed) pressed = offered.at(-1)!();
    },
  });
  expect(pressed).toBe(true);
  expect(r.text).toBe("Vou rodar os testes.");
  expect(performance.now() - started).toBeLessThan(750); // not the 0.8 s its command takes
  expect(offered.at(-1)).toBeUndefined(); // taken back once the answer is back
  expect(job!.running).toBe(true);
  await job!.done;
  // the tool's end came with only its id: its name and command are from the start, before Ctrl+B
  expect(turns).toEqual([{ text: "Passaram 12.", tools: [expect.objectContaining({ phase: "end", label: "Bash(bun test)", ok: true })] }]);
  expect(job!.status()).toMatch(/^exited with code 0 after/);
  // nowhere to go without someone at the prompt (kli -p, a stack's node): nothing is offered
  const alone: unknown[] = [];
  const whole = await harness("claude-working", { format: "claude" }).chat({ messages: ask, onForeground: (h) => alone.push(h) });
  expect(whole.text).toBe("Vou rodar os testes.Passaram 12.");
  expect(alone).toEqual([]);
});

test("a CLI that stays is stopped with the workspace's other background work (/jobs stop, Kli leaving)", () =>
  quick(async () => {
    const ws = new Workspace(process.cwd());
    let job: CliJob | undefined;
    const r = await harness("claude-stays", { format: "claude" }).chat({ messages: ask, onLater: (j) => (ws.adoptAgent(j), (job = j as CliJob)) });
    expect(r.text).toBe("Fica rodando.");
    expect(job!.id).toBe("a1");
    expect(ws.agents.get("a1")!.running).toBe(true);
    await ws.close();
    expect(job!.status()).toMatch(/^stopped after/);
  }));
