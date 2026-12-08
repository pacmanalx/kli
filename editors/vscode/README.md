# Kli runbooks

[Kli](https://github.com/pacmanalx/kli) in VS Code: a `kli` in the terminal linked to the window, and the `.runbook`
language. A runbook is a program with C's structure where a model only answers the markers: `?("…")` asks, `!("…")`
does a task, and a text alone in a condition or on a line is one of them.

## A kli in the terminal, linked to the window

As Claude Code's CLI does with its extension, a `kli` started in this window's terminal links to it by itself (in
another terminal, `/ide`; `/ide off` unlinks):

- **Its edits open here as diffs.** A Write or an Edit that would ask for permission opens as a diff (`Kli: Edit
  a.py`), with **Accept** (✓) and **Reject** (✗) on the editor's title. The question stays in the terminal too, and
  the first answer counts: the other place lets it go. "Allow all edits" is only in the terminal.
- **The file in front and the lines selected** go with your next message, when they changed, only for a file inside
  kli's folder. The terminal's footer shows what goes (`⧉ 3 lines selected in a.py`).
- **The problems VS Code shows** are kli's Diagnostics tool: the errors and warnings of a file, or of every file of the
  folder.

The window listens on a socket only you can reach (in `~/.kli/ide`, with a token), and its terminals get its address
in `KLI_IDE`. Set `kli.ide` to `false` to turn the link off. That is why the extension starts with VS Code; `kli lsp`
waits for the first runbook.

## The runbook language

- **Colors**, with the text of a question or a task apart from a plain text, so the eye sees where a model is asked.
- **Problems as you type**, the same `kli run` finds: a model the config does not have, an include that is not there,
  words without quotes, a typo that would make a marker something else.
- **Hover** on a marker: who answers (the model, as your config names it), the type of the answer, how often it runs,
  and its last run's measures.
- **Completion**: your config's models, the skills, `env`'s fields, the functions of the runbooks it includes, the
  variables.
- **Go to definition**: a variable, a function of an included runbook, the runbook or the skill of an `#include`.
- **Lenses** above each line that asked a model: its last run (model, runs, time, answers), from Kli's trace.
- **Run** and **Dry** (the buttons on the editor's title): `kli run` as a task, in a terminal of its own, from the
  workspace folder.
- **Debug** (F5, or Debug runbook in the editor title's run menu): `kli dap` on the runbook open, asking for main's
  arguments as Run does. It stops at the breakpoints, where it fails and at each step, with the call stack and the
  variables (the function's, the globals, `env`). F11 on a question stops before it is asked, with the request as the
  model gets it, and again with the answer, its P and its distribution. Set the question's `answer` (a double click)
  to force one: before the request, no model is asked. **Step Back** and **Reverse Continue** go back in time: the run
  runs again from its own trace, without asking a model or doing again what changed the folder, to the statement
  before (or the last breakpoint before); the files it wrote stay as they are. **Ctrl+F5** runs it with no stops. A
  `launch.json` configuration of type `kli` takes `program`, `args`, `cwd`, `permissionMode`, `stopOnEntry`, `replay`
  and `model`.
- **Replay** (the last button on the editor's title): `kli run --replay` as a task, following the trace of an earlier
  run. It asks for the session (empty: the runbook's last run) and gives back what that run got, without asking a
  model again, until the first step that differs; from there it runs for real.
- **Open runbook builder** (the first button on the editor's title, the explorer's menu on a `.runbook`, or the
  command palette): the page of `kli runbookbuilder` in a panel, the same one the browser shows, for the runbooks of
  the workspace folder: the editor, the flow, each question tried in models side by side, the runbook run line by
  line. It follows VS Code's theme. One panel per folder: another runbook opens in it. What the page saves, VS Code
  sees, and the other way around. When VS Code opens again, the panel comes back on the runbook it had open (what was
  not saved in the page does not: the file is the truth).

Everything but the colors comes from `kli lsp` and `kli dap`, so Kli must be installed: the `kli` in the PATH, or set
`kli.path`. Run, Replay and Debug use `kli.runbook.permissionMode` (no one is asked: `default` refuses what needs
permission).

The extension is a release asset of Kli: `code --install-extension kli-runbook-<version>.vsix`.
