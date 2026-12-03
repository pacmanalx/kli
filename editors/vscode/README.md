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

Everything but the colors comes from `kli lsp`, so Kli must be installed: the `kli` in the PATH, or set `kli.path`.
Run uses `kli.runbook.permissionMode` (`kli run` has no one to ask: `default` refuses what needs permission).

The extension is a release asset of Kli: `code --install-extension kli-runbook-<version>.vsix`.
