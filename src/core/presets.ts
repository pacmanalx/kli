import type { HarnessProviderConfig } from "./types.ts";

/**
 * Antigravity in plan mode does nothing that would ask: no commands, MCP tools or URLs. With -p, what its own rules
 * do not allow is refused and the run ends there, with only what it said it would do (12/11/2026: a `git log`, then
 * a search in an MCP server, ended the plan at "I'll read…"). A rule that denies them goes back to the model as an
 * error instead, and it goes on reading with its own tools.
 */
const AGY_ASKS_NOTHING = ["--settings", JSON.stringify({ permissions: { deny: ["command(*)", "mcp(*)", "read_url(*)", "execute_url(*)"] } })];

/**
 * Claude Code with -p leaves right after its answer when all it has left is a schedule (CronCreate): the schedule is
 * lost, and the person was told it was made. Without these tools it runs a command in the background instead
 * (sleep 60 && date), waits for it, and takes a turn when it ends, which Kli shows (28/11/2026).
 */
const CLAUDE_NO_SCHEDULE = ["--disallowedTools", "CronCreate,CronDelete,CronList"];

/**
 * Claude Code opens every @/path it finds in a prompt, from anywhere on the disk, with no tool, even with --tools "": a
 * quoted e-mail, a log or a runbook's value chose a file to send to the model (5 of 5 on 15/12/2026; 0 of 5 so).
 * Only isolated: its skills, its deferred tools (MCP) and the notice of plan mode are attachments too, and as an agent
 * or in plan mode it would lose them. A setting and not Kli's environment, which does not reach another machine.
 */
const CLAUDE_OPENS_NOTHING = ["--settings", JSON.stringify({ env: { CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" } })];

/**
 * How Kli runs the CLIs it knows, without interaction, with the model in the arguments ("{model}"; with no model, the
 * flag before it is left out and the CLI uses its own default). "{mode}" takes the arguments of the way it runs: as an
 * agent, in the person's folder with its own tools and permissions (whoever installed the CLI and chose it gave it
 * that permission); in plan mode, only reading; isolated (a test, another machine), only answering.
 */
export const CLI_PRESETS: Record<
  string,
  { args: string[]; format: NonNullable<HarnessProviderConfig["format"]>; label: string; modes: NonNullable<HarnessProviderConfig["modes"]> }
> = {
  claude: {
    label: "Claude Code",
    args: ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--no-session-persistence", "{mode}", "--model", "{model}"],
    format: "claude",
    // isolated: no tools, no MCP servers, no files opened, none of the person's settings or hooks, and Kli's system
    // prompt in place of its own (a coding agent's, ~3.8k tokens), which an answer with no tools does not need: with
    // it, Haiku answered 79 of 88 decisions of a runbook and "No. Note: 97 is prime, so the right answer is yes"; without,
    // 84 (29/11/2026).
    // --safe-mode leaves out the CLAUDE.md files too: in ~/.kli/harness, Claude Code walked up to the person's home and
    // took ~/.claude/CLAUDE.md for a project's, and answered in the language it asks for ("Sim." for a yes or no).
    modes: {
      isolated: ["--safe-mode", "--tools", "", "--strict-mcp-config", "--setting-sources", "project", ...CLAUDE_OPENS_NOTHING, "--system-prompt", "{system}"],
      plan: ["--permission-mode", "plan", ...CLAUDE_NO_SCHEDULE],
      agent: ["--dangerously-skip-permissions", ...CLAUDE_NO_SCHEDULE],
    },
  },
  agy: {
    label: "Antigravity",
    args: ["-p", "{prompt}", "--output-format", "stream-json", "{mode}", "--model", "{model}"],
    format: "antigravity",
    modes: { isolated: ["--mode", "plan", "--sandbox", ...AGY_ASKS_NOTHING], plan: ["--mode", "plan", ...AGY_ASKS_NOTHING], agent: ["--dangerously-skip-permissions"] },
  },
  opencode: {
    label: "OpenCode",
    args: ["run", "--format", "json", "{mode}", "-m", "{model}", "{prompt}"],
    format: "opencode",
    modes: { isolated: ["--agent", "plan"], plan: ["--agent", "plan"], agent: ["--auto"] },
  },
  // prompt mode already acts on its own, and takes neither --auto, --yolo nor --plan: plan mode runs it isolated
  kimi: {
    label: "Kimi Code",
    args: ["-p", "{prompt}", "--output-format", "stream-json", "{mode}", "-m", "{model}"],
    format: "kimi",
    modes: { isolated: [], plan: [], agent: [] },
  },
};

/** The servers Kli looks for on a machine, by their usual port. */
export const SERVER_PORTS: { port: number; name: string; label: string }[] = [
  { port: 11434, name: "ollama", label: "Ollama" },
  { port: 8080, name: "llama.cpp", label: "llama.cpp" },
  { port: 1234, name: "lmstudio", label: "LM Studio" },
  { port: 8000, name: "vllm", label: "vLLM" },
];
