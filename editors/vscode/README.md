# Kli runbooks

The `.runbook` language of [Kli](https://github.com/pacmanalx/kli) in VS Code. A runbook is a program with C's
structure where a model only answers the markers: `?("…")` asks, `!("…")` does a task, and a text alone in a condition
or on a line is one of them.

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
  workspace folder. **F5** and **Ctrl+F5** run the runbook open (until Kli debugs one, with `kli dap`).
- **Replay** (the last button on the editor's title): `kli run --replay` as a task, following the trace of an earlier
  run. It asks for the session (empty: the runbook's last run) and gives back what that run got, without asking a
  model again, until the first step that differs; from there it runs for real.
- **Open runbook builder** (the first button on the editor's title, the explorer's menu on a `.runbook`, or the
  command palette): the page of `kli runbookbuilder` in a panel, the same one the browser shows, for the runbooks of
  the workspace folder: the editor, the flow, each question tried in models side by side, the runbook run line by
  line. It follows VS Code's theme. One panel per folder: another runbook opens in it. What the page saves, VS Code
  sees, and the other way around. When VS Code opens again, the panel comes back on the runbook it had open (what was
  not saved in the page does not: the file is the truth).

Everything but the colors comes from `kli lsp`, so Kli must be installed: the `kli` in the PATH, or set `kli.path`.
Run and Replay use `kli.runbook.permissionMode` (`kli run` has no one to ask: `default` refuses what needs
permission).

The extension is a release asset of Kli: `code --install-extension kli-runbook-<version>.vsix`.
