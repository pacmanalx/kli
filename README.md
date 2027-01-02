# Kli (כלי)

[![Release](https://img.shields.io/github/v/release/pacmanalx/kli)](https://github.com/pacmanalx/kli/releases/latest)
[![Test](https://github.com/pacmanalx/kli/actions/workflows/test.yml/badge.svg)](https://github.com/pacmanalx/kli/actions/workflows/test.yml)
![macOS and Linux](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE.md)

**One terminal for every inference source you have** (local servers, other machines over SSH, APIs and coding CLIs
such as Claude Code), **model stacks**: graphs of models that answer as one, **and runbooks**: programs with C's
structure where Kli runs the loops and the counting, and a model only decides where judgment is needed.

[Português](README.pt-BR.md) · [What it does](#what-it-does) · [Install](#install) · [Quickstart](#quickstart) ·
[Stacks](#stacks) · [Runbooks](#runbooks) · [Commands](#commands) · [Measured, not guessed](#measured-not-guessed)

![The stack builder: two models answer, Gemini joins them, a verifier judges the result](landing/assets/stackbuilder.jpg)

*Kli* is Hebrew for "instrument", "tool", "vessel". In the Kabbalah, the *kelim* are the vessels that receive and
carry the light. The mascot is a clay golem, made of the same clay as the vessel.

## What it does

- **Every source in one place.** Claude Code, Antigravity, OpenCode and Kimi Code as agents; Ollama, llama.cpp,
  LM Studio and vLLM on this machine or on another one over SSH (Kli opens the tunnels); Anthropic, Vertex AI and any
  OpenAI-compatible API (OpenAI, OpenRouter, Gemini, Groq, DeepSeek…). A model is named `location/provider/model`:
  `local/ollama/qwen3:4b`, `gpubox/llama.cpp/qwen2.5-7b`, `local/claude/sonnet`, `anthropic/claude-sonnet-5-5`.
- **A harness that works like Claude Code.** Read, Glob, Grep, Write, Edit and Bash with permission prompts, Shift+Tab
  for accept-edits and plan mode, `!command`, Ctrl+B to background a command (the model is woken when it ends, and the
  prompt stays free meanwhile), `AGENTS.md`, `CLAUDE.md` and `CLAUDE.local.md`. The prompt edits like Claude Code's:
  it wraps and grows up to 8 lines, Option+←/→ moves by word, Ctrl+K/U/Y cut and paste back, Ctrl+_ undoes.
  `@src/a.ts` puts a file in your message (`@src/` what a folder has), completed by a menu as you type, in the terminal and on the `/tracker` page. In VS Code's
  terminal it links to the editor, as Claude Code does: its edits open there as diffs to accept or reject, the file
  and the lines you selected go with your message, and the editor's problems are a tool.
- **MCP servers.** The config's `mcpServers` and the folder's `.mcp.json`, as in Claude Code: servers Kli starts
  (stdio) and servers on the network (HTTP), with the OAuth sign-in in the browser (Google's Workspace servers take an
  OAuth client you make, marked for an AI agent). Each tool asks before it runs, unless the server's `allow` lists it.
  A server's resources are read with `ListMcpResourcesTool` and `ReadMcpResourceTool` (reading asks too), and its
  prompts are commands: `/mcp__docs__review a.ts`. `@docs:docs://kli/install` puts a resource in your message.
  When a server needs something from you in the middle of a call, it asks with a form or a page to open (elicitation).
  `kli mcp` adds, lists and signs in; `/mcp` shows them in a session.
- **Fallback, traces and stats.** When something fails (a model, a stack or a runbook), the `fallback` takes it:
  with `effort` on it does the work (answers in the model's place, answers a stack's prompt alone, finishes a runbook
  from where it stopped); with it off, it explains what failed and where. `/fallback` chooses it. Every step goes to a
  JSONL trace, and `kli stats` draws outcomes, latency and tokens per model.
- **Model stacks.** The same request to two or more models side by side, an aggregator that joins their answers, a
  verifier that judges each one against the request, a choice made by you or by a model, a review by two models with
  a verdict, and agents that change the
  code each in its own copy of the folder while you apply the one you choose. Each step is measured.
- **Runbooks.** A program in a `.runbook` (or `.rb`) file: Kli runs the variables, the loops, the `switch` and the sums,
  and a model only answers each marker: a small local model can take the yes-or-no questions and a stronger one the
  writing. `kli run` runs it, `--dry` shows where it would ask a model without asking, and you write it in the browser
  (`kli runbookbuilder`) or in VS Code, where F5 debugs it.
- **The session in the browser too.** `/tracker` opens a page beside the terminal: the turn as it happens, and each
  earlier one step by step, with what went into and came out of every tool, and a search over all of it. Use the
  terminal, the page or both at once: it is one session, and a prompt, a `/` or `!` command, a stop or a permission
  answer given in either shows up in the other. The page lives while the terminal is open, on `127.0.0.1` only. Its
  address can run commands: keep it to yourself.

## Install

A single binary for macOS and Linux (arm64 and x64), with no runtime to install:

```sh
mkdir -p ~/.local/bin
curl -fL "https://github.com/pacmanalx/kli/releases/latest/download/kli-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')" -o ~/.local/bin/kli
chmod +x ~/.local/bin/kli
```

`~/.local/bin` must be on your `PATH`. Or build it from the source with [Bun](https://bun.sh) 1.4.4+:

```sh
git clone https://github.com/pacmanalx/kli.git && cd kli
bun install && bun test && bun run build      # dist/kli
```

Prefer to let your AI do it? Tell Claude Code or Antigravity: *"Read docs/instalacao.md from
https://github.com/pacmanalx/kli and install Kli for me."* (The guide is in Portuguese; your AI will cope.)

The VS Code extension is in each release too: `code --install-extension kli-runbook-<version>.vsix`. It links VS Code
to a `kli` in its terminal and brings the runbook language and debugger.

## Quickstart

You need at least one source: a logged-in coding CLI (`claude`, `agy`, `opencode`, `kimi`), a local server with a
model (`ollama pull qwen3:4b`), or an API key in `~/.kli/.env`. For stacks, two models.

```sh
kli init                                    # finds what this machine has and writes ~/.kli/config.json
kli check                                   # says "ok" to each model and measures it
kli --stack compare "what is a golem?"      # two models, side by side
kli                                         # a session in this folder: /model, /stack, /runbook, /help
kli stackbuilder                            # draw, test and save stacks in the browser
kli runbookbuilder                          # write, try and run runbooks in the browser
```

`kli init` looks for the CLIs on your `PATH`, the servers on their usual ports (with their models) and the API keys
you have set, and writes a config with the strongest model as the default and the stacks below wired to what it
found:

```
On this machine
  ✓ Claude Code (claude)
  ✓ Antigravity (agy)
  ✓ Ollama on :11434 · qwen3:4b, gemma3:4b
  · LM Studio on :1234: not running
  · ANTHROPIC_API_KEY: not set

Wrote ~/.kli/config.json
  model   local/claude/sonnet
  stacks  compare, review, choose, agents
```

| Stack | What it does |
|---|---|
| `compare` | the same prompt to two models, their answers side by side |
| `review` | two models review the same thing, each alone and changing nothing; a third (or the stronger of the two, when there is no third one fit for it) checks what they found and gives the verdict, with a plan when there is something to fix |
| `choose` | two models answer; you choose one on the full screen, or a model (a third one, when there is one fit for it) chooses when no one can (`kli -p`) |
| `agents` | with two CLIs: each changes the code in its own copy of the folder; a judge (a third model, when there is one fit for it) compares them and you apply the one you choose |

## Stacks

A stack is a graph in the config. Each node has a model and a role; `from` says whose answers it gets.

```json
"stacks": {
  "review": {
    "description": "two models review the same thing, each alone; a last one gives the verdict",
    "nodes": {
      "qwen":    { "model": "local/ollama/qwen3:4b" },
      "gemma":   { "model": "local/ollama/gemma3:4b" },
      "verdict": { "model": "local/claude/opus", "role": "verdict", "from": ["qwen", "gemma"] }
    }
  }
}
```

| Role | What the node does |
|---|---|
| `answer` (default) | answers the prompt, or the answers it gets |
| `aggregate` | joins the answers it gets into one, and says how much came from each |
| `verify` | only judges: lists the request's requirements and marks each answer (✓ ~ ✕), giving its adherence |
| `choose` | picks one answer, by a `model`, by the `person` on the full screen, or both in order (`by`) |
| `verdict` | ends a review: waits for the nodes that review, checks their findings in the files and says approved, with reservations or rejected |
| `ground` | no model: brings context from data sources (files) to the next step, to enrich or to restrict it |

Nodes with no inputs start together, and each node starts as soon as its inputs end. The models see the answers by
letter, never by name. A review reads a copy of the folder, made when it starts and gone when it ends, so every
model sees the same version even if you go on working: `kli --stack review "review @src/a.ts"`. A long text that
comes in the message itself, pasted or piped in (a diff), is reviewed without a copy; and when the folder cannot be
copied, the review reads the folder itself and says so.

A run with two local models on Ollama, one that joins their answers (`aggregate`) and one that judges them (`verify`),
with `kli -p`:

```
✓ lfm3  local/ollama/lfm3 · 4.1s · first token 3.5s · 1065→196 tokens
✓ qwen  local/ollama/qwen3:14b · 59.2s · first token 54.4s · 1051→238 tokens · 49.7 tok/s
✓ join  local/ollama/qwen3:14b · 47.0s · used qwen 70% · lfm3 30%
✓ judge local/ollama/qwen3:14b · 213.1s in 3 rounds · adherence lfm3 75 · qwen 100 · join 100

 ◇ adherence to the request · judged by judge
                                                       lfm3      qwen      join
 1. Explanation of what a CSV file is (content)        ~         ✓         ✓
 2. Exactly two sentences (format)                     ✓         ✓         ✓
 3. Concise and accurate (length)                      ~         ✓         ✓
 4. In the same language as the request (English)      ✓         ✓         ✓
```

More:

- **Nodes that write** (`"tools": "write"`): one node edits your folder; two or more each get a copy of it (an APFS
  clone on macOS, a reflink where Linux has one), run the project's check there, and you apply the changes you
  choose. Their commands run in a fence (`sandbox-exec` on macOS, `bwrap` on Linux): they write only in the copy and
  reach no network but this machine's.
- **Triage:** with any stack on, a model reads each message first and sends what is not the stack's work
  ("thanks", "push it") to the model alone, so the stack can stay on. What its nodes do says its work (changing files,
  reviewing, answering), or you write it in `purpose`. The one that reads is your `model`, unless `"triage": { "model": … }` names another (a
  small one is faster); `"triage": false` turns it off.
- **`/stackbuilder`:** a page served by Kli on `127.0.0.1` (React Flow) to draw the graph, test it with a prompt and
  save it to the config. The config stays the truth.
- **No clock:** no node has a time or step limit. Esc stops them all.

## Runbooks

A runbook is a program with C's structure and plain language inside its markers. Kli runs the variables, the loops
and the counting; a model only answers each `?("…")`, and the place of the marker says what it answers: yes or no in
an `if`, one of the cases in a `switch`, a number in an `int`, a text elsewhere. Every decision goes to the trace,
with the exact message the model got.

```c
text main(text quem = "mundo") {
    list<text> idiomas = ["português", "inglês", "hebraico", "klingon"];
    text saida = "";
    foreach (idioma in idiomas) {
        if (?("\"$idioma\" é uma língua de um povo de verdade?"))
            saida += ?("escreva 'olá, $quem' em $idioma, só a frase") + "\n";
        else
            print("pulei $idioma");
    }
    write("hello.txt", saida);
    return saida;
}
```

```sh
curl -fLO https://raw.githubusercontent.com/pacmanalx/kli/main/examples/hello.runbook
kli run --dry hello.runbook                                   # where it asks a model, which one, how often
kli run hello.runbook quem=Ana --permission-mode acceptEdits  # the run on stderr, the return on stdout
```

A real run, with a small local model deciding (`env.decide`) and an API model writing (`env.model`):

```
hello.runbook · main(quem = "mundo") · tools: write (asks)
  L14  ?("\"$idioma\" é uma língua de um povo de verdade?")  bool  laptop/ollama/qwen2.5:7b             per idioma
  L15  ?("escreva 'olá, $quem' em $idioma, só a frase")      text  vertex/google/gemini-3.5-flash-lite  per idioma · if L14 is yes
2 points where a model is asked; nothing was asked now

● runbook hello (quem=Ana)
  L14 ?("\"$idioma\" é uma língua de um povo de verdade?") → yes · qwen2.5:7b · 0.2s
  L15 ?("escreva 'olá, $quem' em $idioma, só a frase") → "olá, Ana" · gemini-3.5-flash-lite · 1.9s
  L14 ?("\"$idioma\" é uma língua de um povo de verdade?") → yes · qwen2.5:7b · 0.2s
  L15 ?("escreva 'olá, $quem' em $idioma, só a frase") → "Hello, Ana" · gemini-3.5-flash-lite · 1.1s
  L14 ?("\"$idioma\" é uma língua de um povo de verdade?") → yes · qwen2.5:7b · 0.2s
  L15 ?("escreva 'olá, $quem' em $idioma, só a frase") → "שלום, אנה" · gemini-3.5-flash-lite · 1.0s
  L14 ?("\"$idioma\" é uma língua de um povo de verdade?") → no · qwen2.5:7b · 0.1s
  pulei klingon
  ● Write(hello.txt) ⎿ Wrote 3 lines to hello.txt
by line
  L14  bool  4×  0.2s each  yes 3 · no 1 · 316→8 tokens
  L15  text  3×  1.3s each  text 3 · 204→12 tokens
✓ runbook hello · 4.7s · 7 inferences · 520→20 tokens
```

**The markers.** The place of a marker says what comes back and who answers it:

| The marker | What the model returns | Who answers |
|---|---|---|
| `?("…")` in an `if`, a `while`, next to `and`, `or`, `not` | yes or no | `env.decide` |
| `?("…")` as a `switch` | one of the `case` labels | `env.decide` |
| `?("…")` into an `int` or a `num` | a number | `env.decide` |
| `?("…")` into a `list<T>` or a `struct` | JSON of that form | `env.model` |
| `?("…")` anywhere else | a text | `env.model` |
| `!("…")` | a task: the model works in the folder with the tools (Kli's loop, or a CLI as an agent), and its last message is the value | `env.model` |

`env.decide` is the model you chose for the triage, if any (a small one that answers with one word), and
`env.model` otherwise; a runbook can set both (`env.decide = "local/ollama/qwen3:14b";`). A text
alone in a condition is a question, and alone on a line a task: `if ("does $doc have a broken link?")`, `"fix the
broken links in $doc";`. A question can carry examples (`ex("ECONNRESET while downloading bun", "instavel")`), ask
for a few lines of reasoning first (`?("…") think`), go to a model of its own (`model forte = "…";` and then
`?forte("…")`), or choose one item of a list known only as it runs (`?("…") from lista`).

**Composition.** `#include <skill>` forces a skill on the tasks and on what the model writes; `#include
"achar-codigo.runbook"` brings another runbook in as a function; `run(?("…") from runbooks("ops/*.runbook"))` runs
one chosen as it goes; and a stack can answer a marker (`model banca = stack("revisao");`).

**The project's check.** `check()` runs the project's own check (the tests Kli finds in `package.json`, `go.mod` and
the like) without asking, behind the same fence as a stack's writing node, so a runbook calls a strong model only
when the tests fail, with no model in the middle of that decision.

**Luck you can repeat.** `random()`, `pick(list)`, `shuffle(list)` and the order of a `from` list's options all come
from one master seed per run, each draw derived from it by HMAC-SHA-256. With `env.temperature` above 0, each request
to a model goes with a seed derived the same way, and a local server (llama.cpp, vLLM, Ollama) gives the same answer
again. The seed goes to the trace and to the end of `kli run`; `kli run x.runbook --seed <hex>` repeats the draws, and
the answers where the server honors a seed; `env.seed = "…";` fixes it in the text. A model that answers otherwise
somewhere does not move the draws elsewhere.

**How sure a decision was.** `p(x)` of a yes or no (or a `from` list's option) is the probability of the answer, read
from the logprobs of its first word, where the server gives them (llama.cpp, vLLM, Ollama); the `if` still decides by
the answer, and `if (p(x) < 0.8)` can ask a bigger model. `sample(?("…"), n)` asks the same question n times, each
with its own seed, and `p`, `entropy` and `minentropy` (in bits) read how the answers spread.

**A seed no one chose.** `env.seed = pulse("nist");` takes the seed from NIST's Randomness Beacon, a signed public
pulse a minute; Kli checks its certificate, signature and output, and the trace keeps it whole for anyone to check.
`kli prereg x.runbook --pulse 14:00` writes, before that pulse exists, what the run will be: its files by SHA-256, its
arguments, its models and the pulse's time. Commit and push it before then; `kli run x.runbook --prereg
x.prereg.json` waits for the pulse, refuses a run that differs, and runs with its seed: an experiment anyone can
redo, whose seed no one could pick.

**A physical source.** For a draw that is only yours, `env.seed = pulse("lab");` takes 32 bytes from an rfentropy you
run (on this machine or one you reach), named in the config's `"entropy"` with its API's address: `/entropy
http://gpubox:8787` points at it, and `kli init` finds one on this machine. Kli asks its health first and takes no seed
from a source failing one of its own checks; the trace keeps those checks and the source's tests. A source that gives no
seed stops the runbook, unless a `??` says what takes its place: `pulse("lab") ?? pulse("nist") ?? pulse("system")`,
the last one this machine's generator, which is always there. The screen and the trace say when it happened.

**Orders, joint answers and worlds.** `?("…") from list orders 4` asks in four orders of the options, each option once
in each place, and keeps the answer most orders gave; `p()` is that share, and the trace says when the place decided.
`(kind, urgent) = ?("…");` sets two variables with one answer. `superpose (question) { case "a": … case "b": … }
collapse ?("…");` runs each case as a world from the same variables, in a copy of the folder when it changes files, and
a model chooses the one that stays: only its files come to the folder, asked as an edit. `chi2(answers, categories)` is
Pearson's χ² p-value against equal shares; `examples/dado.runbook` tells Kli's die from a model's.

**Experiment designs.** `factor tone = ["dry", "polite", "angry"];` declares a factor, and `design d =
pairwise(intent, tone, length) exclude (…) repeat 5;` makes the cases: every combination (`product`), every pair of
levels in some case (`pairwise`, or `cover(t, …)` for every combination of `t` factors), a Latin square's orders
(`latin`) or `n` even cases (`stratified`). `exclude` takes out in code the combinations that make no sense, and the
generator covers the rest. The runs go in a drawn order, and the generator's ties come from the seed too: no one picks
the cases by hand, and the same seed makes them again. `foreach (c in d)` goes over the cases (`c.tone`, `c.case`,
`c.repeat`), and `--dry` counts the cases, the runs and the inferences before spending. `analyze(d, results)` reads
each run's result (yes or no, or a number): each level's rate or mean with its 95% interval, a test per factor that
says whether the level matters, and the pairs of levels apart from the whole, in markdown where a text goes, or as
numbers for the runbook to decide with. `solve("horario", problem)` hands a problem to a solver of yours, named with
its command in the config's `"solvers"`: the model turns a request in text into constraints, the solver (CP-SAT, for
instance) finds the plan, and the model explains it. JSON goes in and out, with a seed from the run's for the ties, and
the solver runs without asking, in a fence (it writes only in the temporary folders, with no network and no keys).
`examples/solvers/mochila.ts`, a knapsack in TypeScript run by Bun, shows the contract running, and
`examples/o-que-cabe.runbook` uses it to choose what fits in a week.

**Conversations.** Each question stands alone, and what one passes to the next is in the variables. To have a model
rewrite its own text, `thread t;` opens a conversation and `?("shorten it") in t` asks in it, with the turns before it.
It takes only questions that give a text, and ends with its block. `--dry` marks them, since the input grows each turn.

**Votes.** `?[a, b, c]("…")` asks the same question of several models, one after another, and keeps the answer more
than half of them gave: for yes or no, a case, a number or an item of a list. With no majority, the `??` value
decides: `?? ?strong("…")` asks a stronger model only when the others disagree. A vote helps among models of similar
accuracy; voting the same model again mostly repeats its mistakes.

**At once.** `parallel foreach (f in files) { … }` runs a list's items at the same time, each waiting for a slot on
the server it asks: `"slots": 4` on a server in the config (llama.cpp's `--parallel`, which `kli init` and `kli check`
read from `/props`), 1 without it, 1 for a CLI and 4 for an API. A variable from outside only takes what adds to it
(`n++`, `found += [f]`), applied in the list's order when the last item ends, as a `foreach` would leave it; tasks
run in the items too, and a replay follows each item's steps.

**Replay.** `kli run x.runbook --replay` follows the trace of its last run (or of a session: `--replay 20261206-1828`)
and gives back what that run got, without asking a model again, until the first step that differs: a question with
another value, another model, a file read that changed. From there it runs for real, and the screen marks the line.
In the stretch given back, what changes the folder (writes, commands, `check()`, solvers, tasks) is not done again;
only reads run. A run stopped by Esc or by an error picks up where it stopped, without paying again for what was done.
In VS Code, it is the extension's Replay button.

**Before spending.** `kli run --dry` reads the runbook and lists where it asks a model, which one and how often,
without asking any. A one-character typo in the code never creates or deletes a question: Kli tried every one of them
on the runbooks that exist, and the parser and `check` refuse the ones that did.

**Where to write them.** `kli runbookbuilder` (or `/runbookbuilder`) opens a page on `127.0.0.1`: the editor, the
flow drawn from the program, and each question tried alone in models side by side, with the request `kli run` sends.

![The runbookbuilder: hello.runbook in the editor, with the last run's measures above each marker, and its flow with the model of each question](landing/assets/runbookbuilder.jpg)

In VS Code, the extension (`kli-runbook-<version>.vsix`, a release asset) colors the text and, through `kli lsp`,
shows the problems as you type, who answers each marker, the completion and the last run's measures above each line;
Run, Dry and Replay run `kli run` as a VS Code task, and Open runbook builder shows the same page in a panel, in VS
Code's theme, which comes back when VS Code opens again.

**Debugging.** In VS Code, F5 debugs the runbook open with `kli dap`: breakpoints, the variables and the call stack,
each question's request before it is asked and its answer with the P, an answer forced in its place ("and if it had
said no?"), and Step Back, which runs the run again from its own trace, without asking a model, to the statement
before. Any editor that speaks the language server and debug adapter protocols can use `kli lsp` and `kli dap`. In a
session, `/runbook` lists the runbooks of `runbooks/` here and of `~/.kli/runbooks/` and runs one, with its tree on
screen (Esc stops it, Ctrl+B sends it to the background). `examples/docs-em-dia.runbook` checks whether the docs
still say what the code does, and fixes the details. The rest comes slice by slice.

## Commands

| Command | What it does |
|---|---|
| `kli` | a session in this folder |
| `kli "prompt"` · `cat x \| kli "prompt"` | answer and exit; piped input becomes context |
| `kli init` | find the CLIs, local servers and API keys on this machine and write a config with example stacks |
| `kli locations` | where inference runs: locations, their providers, credentials |
| `kli models [where]` | the models a location or provider offers |
| `kli check [where]` | a one-word prompt to each provider's model (or to one), measured |
| `kli run <file> [a=b…]` | run a runbook; with `--dry`, list where it asks a model, without asking; with `--seed <hex>`, draw as an earlier run did; with `--prereg <file>`, run as pre-registered; with `--replay [session]`, follow an earlier run's trace up to the first step that differs |
| `kli prereg <file> [a=b…] --pulse <time>` | pre-register a run: its files, arguments and models, and the NIST pulse its seed comes from |
| `kli stackbuilder` · `kli runbookbuilder [file]` | the two pages in the browser |
| `kli lsp` | the runbook language server, for an editor (the VS Code extension starts it) |
| `kli dap` | the runbook debugger, for an editor (F5 in the VS Code extension starts it) |
| `kli sessions [id]` | recent sessions, or one session's trace |
| `kli stats [--days N]` | outcomes, latency and tokens by model, answers per day |
| `kli mcp [list\|get\|add\|remove\|login\|logout\|approve]` | the MCP servers: how each is and its tools; add one (`kli mcp add rag -- uvx rag-mcp`, `kli mcp add --transport http web https://example.com/mcp`), sign in to one that asks for OAuth, approve one of the folder's `.mcp.json` |
| `kli golem` | the mascot and its poses |

Options: `-m, --model <location/provider/model>` (this time only), `--stack <name>`, `-p, --print` (never a
session), `--permission-mode default|acceptEdits|plan` and `--json` (machine-readable output). Exit codes: 0 ok,
1 the provider failed, 2 usage or config, 130 interrupted.

## Configuration

`$KLI_CONFIG`, `./kli.json` or `~/.kli/config.json`. API keys go in `~/.kli/.env` (mode 600), and the config only
names the variable (`apiKeyEnv`). Ready-made configs:

| File | Sources |
|---|---|
| [`examples/ollama.json`](examples/ollama.json) | Ollama only: two small local models (`ollama pull qwen3:4b`, `ollama pull gemma3:4b`) |
| [`examples/clis.json`](examples/clis.json) | Claude Code, Antigravity and OpenCode, with a planning stack and two agents writing |
| [`examples/apis.json`](examples/apis.json) | Anthropic, Gemini (AI Studio key, OpenAI-compatible endpoint) and OpenRouter |
| [`kli.example.json`](kli.example.json) | one location of each kind: this machine, machines over SSH with tunnels and a jump host, Vertex AI, Anthropic, an OpenAI-compatible API |

MCP servers go in `"mcpServers"`, in the format of Claude Code's `.mcp.json` (`command`, `args`, `env`; or `"type":
"http"`, `url`, `headers`), plus `allow` (the tools that run without asking; `ReadMcpResourceTool` reads its
resources without asking) and `oauth` (`clientId`,
`clientSecretEnv`) for a server that asks for a sign-in and registers no clients. `${VAR}` reads `~/.kli/.env`.

Inside a session, `/model` then **a** adds a source without editing the file; adding a machine finds its CLIs and
servers by itself, here or over SSH.

## In a session

| Key or command | What it does |
|---|---|
| `/model [name]` | choose the model, or add, edit and delete sources |
| `/stack [name]` | a stack answers instead of the model (`/stack off`) |
| `/stack again` | the last message the triage gave to the model alone runs on the whole stack |
| `/triage [name]` | the model that reads each message before a stack: yours, unless you choose another (`/triage default` goes back to it, `/triage off`) |
| `/fallback [name]` | what answers when the model, a stack or a runbook fails (`/fallback effort on` does the work, `off` explains it; `/fallback off`) |
| `/entropy [url]` | where a runbook's `pulse()` takes a seed: NIST's beacon, this machine's generator and the rfentropy APIs you point at, with their health (`/entropy lab http://gpubox:8787`; `/entropy lab off`) |
| `/runbook [name]` | the runbooks of `runbooks/` and `~/.kli/runbooks/`; with a name (and `name=value…`), runs one; `--dry` lists where it asks a model |
| `/stackbuilder` · `/runbookbuilder` | the two pages in the browser |
| `/tracker [id]` | this session on a page beside the terminal: live, each turn step by step, a runbook's questions and tasks line by line, a search over the whole session (⌘K or Ctrl+K), a **Jobs** window to follow and stop what runs in the background, and what you type in the terminal works there too: prompts, `/` and `!` commands, menus, permissions; an id opens an older session, to read |
| `/trackmode [on\|off]` | `on`: the `/tracker` page opens by itself with each session, from now on; `off`: only when you ask |
| `/jobs [id]` | the commands, CLI agents and runbooks in the background; `/jobs b1` follows one live, with its whole output (`/jobs stop b1`, `/jobs stop all`) |
| `/folder [path]` | go to another folder: a list to walk through (→ looks inside, ← goes up, Enter chooses), and Kli starts again there with a new session, as if you had run it in that folder; `/folder ~/dev/site` goes at once |
| `/timemachine [id]` | the sessions of every folder, the last one used first: type to find one by anything you wrote in it, and Enter goes on with it where it stopped, in its folder, with its conversation (`m` merges it into the session on screen instead; → opens it in the browser, to read); an id goes at once |
| `/ide [off]` | link to VS Code (with Kli's extension): edits open there as diffs to accept or reject, the file and the lines selected go with your message, its problems are the Diagnostics tool; in its terminal Kli links by itself |
| `/mcp` | the MCP servers: how each is; Enter signs in, approves or connects again |
| `/mcp__<server>__<prompt> [args]` | a prompt of an MCP server goes to the model, with its arguments (`/help` lists them) |
| `/stats`, `/status`, `/new`, `/help`, `/exit` | as you would expect |
| Shift+Tab | default → accept edits → plan mode |
| `@path` · `@server:address` | puts a file (`@src/a.ts`, `@src/a.ts#L10-20`, `@"my notes.md"`), a folder's list (`@src/`) or a resource of an MCP server in your message; a menu completes it (↑/↓, Enter or Tab). Outside the folder, and for a resource, it asks first |
| `!command` | you run a command yourself, with the terminal (a password or a login works); the model gets what it showed |
| Esc | stops the answer (every node of a stack) |
| Ctrl+B | sends a running command, runbook or CLI agent to the background |
| `\` + Enter, Ctrl+J, Option+Enter | a new line in the prompt, which wraps and grows up to 8 lines |
| Option+←/→ · Ctrl+A, Ctrl+E · ↑/↓ | a word back or on · the start and the end of the line · the prompt's lines, then the prompts you sent |
| Ctrl+W, Option+Delete, Alt+D · Ctrl+U, Ctrl+K · Ctrl+Y, Alt+Y · Ctrl+_ | erase to the space, the word, the word after · to the start, to the end of the line · paste it back · undo (Claude Code's keys) |

The coding CLIs work as agents in the folder where `kli` runs, with their own tools, permissions and logins (Claude
Code and Antigravity with `--dangerously-skip-permissions`; in plan mode they only read). The local models and the
APIs use Kli's own tools, which ask before writing or running anything.

## Measured, not guessed

Kli is also a lab: a behavior that depends on a model is measured before it ships, and the numbers stay in
[`docs/kli.md`](docs/kli.md), next to the decision they made.

| The question | What was measured | What Kli does |
|---|---|---|
| Should Kli or the model run a runbook? (03/12/2026) | The same triage runbook over 30 CI logs with an answer key, three runs each. Through Kli, a cheap model got 28 or 29 causes and all 30 counts, and the totals matched its lines every time. Handed the whole runbook, the same model got 13 to 15 causes and 5 to 11 counts, and its own sums were wrong. A frontier model got it all, at 8 times the cost and with no trace of each decision. | Kli runs the structure; a model only answers the markers. |
| How should a marker ask? (29/11/2026, 50 models) | An English system line, the values in `<var>` blocks, the question as written and the format. The same request all in Portuguese dropped a 1.7B model from 59 to 46 of 88. | Every marker sends that request. |
| The value in place of `$name`, or in a block? (03/12/2026, 5 models, 855 decisions) | 725 right with the block, 680 with the value loose in the question, 696 with it in quotes; the small models lost the most. | The value stays in the block, and a name that is also a word goes in quotes (`"$idioma"`). |
| Can a typo become an inference? (30/11/2026, about 121 thousand one-character typos) | Without guards, 14 typos made a new task (an `=` typed as `;`) and 12 deleted a question. | Four rules in the parser and in `check` took both to zero. |
| A whole skill in a yes or no? (29/11/2026) | The whole skill dropped qwen2.5-7b from 61 to 53 of 70; the right section did as well as the whole skill, with a fifth of the tokens. | Skills go in the tasks and in what the model writes; in decisions, only a named section, when asked. |
| Which model reads each message for a stack? (03/11/2026, 78 messages) | qwen2.5-7b on a `llama-server`: 74 right in 0.3 s; Gemini 3.5 Flash Lite: 75 in 1 s. | A small local model does the triage, with a one-word answer cut at 32 tokens. |

## Status

macOS and Linux; Windows only through WSL, untested. Text only for now: an image or audio from an MCP tool
is described to the model, not sent. Of MCP: tools, resources (with `@server:resource` too), prompts and
elicitation (a server's questions to you); sampling is left out, as in Claude Code.

The docs that describe every behavior and the reasons behind it are in Portuguese:
[`docs/kli.md`](docs/kli.md). The program itself, its messages and its code are in English.

## Development

TypeScript on Bun, with no runtime dependencies except those of the pages, bundled into the binary: React, React
Flow for the stack builder, and CodeMirror and Lezer for the runbookbuilder's editor. Providers are spoken to
over plain HTTP (no SDKs); the agent loop and the terminal UI are Kli's own.

```sh
bun test               # no network, no real CLIs; your config, keys and sessions are left alone
bun run typecheck
bun run build          # dist/kli
bun run dev "prompt"   # straight from the source
bun run release        # dist/release: the four binaries, the VS Code extension and SHA256SUMS
```

A tag `v<version>` builds the binaries and publishes the GitHub release.

### Where Kli is developed

Kli is written in a private repository, `pacmanalx/kli-lab`: the code, the tests, the docs, the development issues and
the experiments that measure each behavior before it ships. What is approved there comes to this repository, one
delivery at a time, with the same files, and the tags and the releases come out of here. The two hold the same Kli;
only the lab keeps the experiments, the learnings and the design notes that are still being measured.

## License

[MIT](LICENSE.md) © 2026 Alexandre Pereira

The portrait `/jobs` shows (`src/cli/portrait.ts`) is drawn in text from the photo
[Steve Jobs Headshot 2010](https://commons.wikimedia.org/wiki/File:Steve_Jobs_Headshot_2010-CROP_(cropped_2).jpg) by
Matt Yohe, licensed [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). That drawing is shared under the
same license, CC BY-SA 3.0, not under MIT.
