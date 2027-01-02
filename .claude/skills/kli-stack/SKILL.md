---
name: kli-stack
description: A stack do Kli, travada (TypeScript no Bun, sem dependência de execução, HTTP direto, laço e tela próprios). Use antes de adicionar dependência, SDK, framework, linguagem ou pacote, de mudar versão, de criar arquivo ou pasta nova, ou de escolher "como fazer" algo que a stack já decide.
---

# Kli · Stack travada

Vale para todos, pessoas e agentes de IA. A stack existe para que o que se aprende no Kli valha fora dele: cada
provedor por HTTP direto, o laço do agente escrito à mão. Mudar a stack é decisão do Alexandre.

## 1. O que a stack é

| Camada | Travado em | Onde está |
|---|---|---|
| Linguagem | TypeScript estrito (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`), imports com `.ts` | `tsconfig.json` |
| Runtime e ferramentas | **Bun**: runtime, `bun test` e `bun build --compile`; o `tsc` só confere os tipos. O `bun test` roda só a pasta `test/` (`root` no `bunfig.toml`): uma pasta de experimentos pode trazer testes que falham de propósito | `package.json`, `bunfig.toml` |
| Dependências | só as das páginas, empacotadas no binário: as do `/stackbuilder` (`react`, `react-dom`, `@xyflow/react`) e, no `/runbookbuilder`, também o CodeMirror 6 (`@codemirror/*`) e o Lezer (`@lezer/lr`, `@lezer/highlight`, `@lezer/common`), aprovados em 29/11; o resto do Kli não usa nenhuma; desenvolvimento: `@types/bun`, `@types/react`, `@types/react-dom`, `typescript` e o `@lezer/generator` (`bun run grammar`). A extensão do VS Code é um pacote à parte, com as dela (aprovadas em 29/11): `vscode-languageclient`, empacotado no `.vsix`, e `@types/vscode`; o binário do Kli não ganha nenhuma | `package.json`, `editors/vscode/package.json` |
| Provedores | HTTP direto com `fetch` e o leitor de SSE próprio, **sem SDK** | `src/core/providers/` |
| Laço do agente | próprio (`Session.send`, sem teto de passos nem de tempo: só o Esc para), **sem framework de agente** | `src/core/session.ts` |
| Tela | renderizador próprio, **na tela normal do terminal** (sem a tela alternativa), como o Claude Code: o que terminou vai uma vez para o histórico de rolagem do terminal, e só a parte viva de baixo é redesenhada; **sem Ink, OpenTUI ou blessed** | `src/cli/tui.ts` |
| Login do Google | ADC por HTTP direto (o refresh token do `gcloud` ou o JWT de uma conta de serviço) | `src/core/providers/google-auth.ts` |
| Comandos | `Bun.spawn`; o Bash do modelo roda em `bash -c`, num grupo de processos próprio | `src/core/jobs.ts` |
| Rastro | JSONL por sessão | `src/core/trace.ts` |
| Configuração | JSON em `$KLI_CONFIG`, `./kli.json` ou `~/.kli/config.json`; as chaves em `~/.kli/.env` | `src/core/config.ts`, `src/core/secrets.ts` |
| Entrega | um binário só, o `dist/kli`; no release, um por sistema (macOS e Linux, arm64 e x64) | `bun run build`, `bun run release` |
| Página do `/stackbuilder` | **React** e **React Flow** (`@xyflow/react`, MIT), aprovados pelo Alexandre em 31/10/2026 só para essa página. O Bun embute a página no binário (`Bun.serve` com import de `.html`). O build define `process.env.NODE_ENV="production"`, senão o React de desenvolvimento vai no binário, e por isso o `tsconfig.json` raiz tem `"jsx": "react-jsx"`: sem ele, o `bun build --compile` gera `jsxDEV`, que não existe no React de produção, e a página abre em branco (31/10/2026; o `test/stackbuilder.test.ts` compila o binário e confere). A página tem o próprio `tsconfig` (DOM e JSX); o `src/core` e o resto do CLI não importam React | `src/cli/stackbuilder/` (`server.ts`, `graph.ts`, `page/`) |

**O núcleo fica separado do terminal.** O `src/core` não desenha nada e não importa nada de `src/cli`. O que é de tela
fica em `src/cli`. O CLI usa o núcleo de preferência pelo `src/core/index.ts`. Assim, o que der certo pode ir para
outro lugar sem arrastar o terminal junto.

## 2. O que não entra sem o Alexandre

- **Dependência de execução**, mesmo "só para testar", e **SDK** de provedor (OpenAI, Anthropic, Google...).
- **Framework de agente** (LangChain, AI SDK...), **de tela** (Ink, OpenTUI, blessed) ou **de CLI** (commander,
  yargs). Os argumentos são lidos em `src/cli/args.ts`.
- **Outra linguagem no produto.** Python e shell só em experimentos (fora deste repositório) ou em ferramenta de teste.
- **Segredo em arquivo do repositório.** Chave vai para `~/.kli/.env`; a configuração guarda só o nome da variável
  (skill `kli-fontes`).
- **Algo que dependa das máquinas do Alexandre** (skill `kli-produto`).

Para pedir uma dependência: diga o problema, por que a stack não resolve, e a licença. Espere o sim antes de instalar.

## 3. Onde cada coisa mora

| O quê | Onde |
|---|---|
| Protocolo novo | `src/core/providers/<nome>.ts`, registrado em `providers/index.ts`, com teste de servidor falso em `test/<nome>.test.ts` |
| CLI novo | preset em `src/core/presets.ts`, leitor em `providers/harness.ts`, caso no `test/fixtures/fake-harness.ts` |
| Ferramenta do modelo | `src/core/tools.ts`, com as regras de comando em `src/core/shell.ts` as palavras como o bash as abre em `src/core/expand.ts` e os links que saem da pasta em `src/core/links.ts` (skill `kli-ferramentas`) |
| Servidores MCP | `src/core/mcp/` (transportes, cliente JSON-RPC, OAuth, o estado e o `McpHub`), escritos à mão, sem SDK; na tela, `src/cli/mcp-view.ts` e `src/cli/mcp-command.ts` (skill `kli-ferramentas`, seção 9) |
| Subcomando (`kli xyz`) | `src/cli/args.ts` e `src/cli/main.ts` |
| Tela cheia | `src/cli/tui.ts`, mais `picker`, `form`, `overlay`, `permission`, `model-browser`, `output` (`clip` e `wrap`), `markdown` (a resposta do modelo, na tela e nas colunas da stack) e `input` (o prompt e os campos de texto, com as teclas do Claude Code) |
| Página no navegador | `src/cli/stackbuilder/`: só em `127.0.0.1`, com token no endereço e conferência do `Host`; a lógica pura fica fora do React (`graph.ts`), testada em `test/` |
| O que está em segundo plano (`/jobs` e a janela **Jobs** do `/tracker`) | `src/cli/jobs-list.ts`: os comandos, os CLIs e os runbooks numa lista só (`Background`), com o que a vista do `/jobs b1` (`job-view.ts`) e a página pedem; um tipo novo de job entra ali |
| Trocar de pasta (`/folder`) | `src/cli/folder.ts` (a lista e o que impede a troca) e o `sessions` do `src/cli/main.ts`, que começa a sessão seguinte |
| Continuar uma sessão (`/timemachine`) | `src/core/resume.ts` (a lista e a conversa refeita do rastro, sem escrever nada), `src/cli/timemachine.ts` (a tela) e o `resume` do `Moved`, no mesmo caminho do `/folder`. Um evento novo no rastro que o modelo ouve na sessão precisa ser refeito no `pastOf`; o texto das notas fica em `src/core/notes.ts`, um só para os dois. O `m` junta outra sessão à atual (`mergeOf`, `mergedPast` e o evento `merge`, que leva os eventos da outra dentro dele: quem lê o rastro não os conta como desta) |
| Triagem antes da stack | `src/core/triage.ts` (o texto medido), chamada pelo `StackRunner.triage` (skill `kli-stacks`, 2e) |
| Fontes de entropia (o farol do NIST) | `src/core/entropy.ts`: o pulso e a conferência dele, com o `node:crypto` do Bun, sem dependência (skill `kli-runbooks`) |
| Runbooks (`kli run`) | `src/core/runbook/` (`parser.ts`, `check.ts`, `ask.ts`, `run.ts`) e a tela em `src/cli/runbook-view.ts` (skill `kli-runbooks`); as vagas de cada servidor, para o `parallel foreach`, em `src/core/slots.ts`; exemplos em `examples/*.runbook`, e um solver de exemplo, em TypeScript, em `examples/solvers/` |
| O que o Kli faz | `docs/kli.md`, com as decisões e as medidas que as justificam; a porta de entrada é o `README.md` (e o `README.pt-BR.md`) |
| Configuração inicial (`kli init`) | `src/core/starter.ts` (o que achou → configuração e stacks), testada em `test/starter.test.ts` |
| Configurações prontas | `examples/*.json` e `kli.example.json`, conferidas por `test/examples.test.ts` |
| Página do runbookbuilder | `src/cli/runbookbuilder/` (`server.ts`, `flow.ts`, `page/` com o próprio `tsconfig`), nas regras da página do stackbuilder; a gramática Lezer em `page/runbook.grammar` e o parser gerado ao lado (skill `kli-runbooks`, seção 8) |
| Página da sessão (`/tracker`) | `src/core/turns.ts` (os turnos montados do rastro, sem ler arquivo), `src/cli/tracker/` (`live.ts`, o que a tela faz agora; `server.ts`; `search.ts`, a busca, que roda no Kli porque a página não tem as entradas e saídas longas: um texto novo no turno ou no passo entra nela também; `page/` com o próprio `tsconfig`, só com o React), nas regras da página do stackbuilder. **A página é uma casca do terminal** (31/12/2026: "todos os comandos que temos no terminal devem funcionar pelo tracker"): o que se digita entra pelo mesmo `enter()` do `tui.ts`, e a página recebe as linhas já desenhadas (`Live.shows`) e devolve teclas (`/api/keys`). Nunca refaça um comando ou um menu em React. Um menu é desenhado duas vezes por quadro, para o terminal e na largura da página (`Overlay.rows`, com `page`; Kli 1.18.1): desenhar não pode mudar o que o outro lado mostra nem o que o filtro acha, e quem rola guarda um lugar para cada um (`job-view.ts`, `pageQuestion`). Quem tem o endereço manda prompts, aprova e roda comandos: toda chamada nova passa pelo `guard`. **A exceção é a janela Jobs** (Kli 1.12.0, aprovada pelo Alexandre em 01/01/2027): o `/jobs b1` pela casca é recusado durante uma resposta, ocupa o prompt e segura o aviso do fim. Nela o React só desenha a lista; quem lista, lê a saída, para e manda para o segundo plano é o código do terminal (`src/cli/jobs-list.ts` e o `toBackground` da `tui.ts`). **O menu do `@` também é desenhado em React** (Kli 1.19.0), porque o campo da página tem o próprio rascunho: as sugestões vêm do Kli (`/api/mentions`), e o que cada tecla faz está no `src/cli/mention-text.ts`, que a página e o terminal importam (nada de Node nem de Bun nele). Num efeito do React, ponha o `scrollIntoView` entre chaves: o Chrome novo devolve uma Promise, o React a toma pela limpeza do efeito e a página fica em branco |
| Servidor de linguagem (`kli lsp`) | `src/cli/lsp.ts`, sobre o motor de linguagem `src/core/runbook/lang.ts` (skill `kli-runbooks`, seção 7) |
| Depurador (`kli dap`) | `src/cli/dap.ts`, o protocolo, sobre o `Debugger` de `src/core/runbook/debug.ts`, que o runner chama (skill `kli-runbooks`, seção 9) |
| Extensão do VS Code | `editors/vscode/` (manifesto, gramática TextMate, `src/extension.ts`, a linha do `kli run` de cada botão em `src/command.ts`, o painel do runbookbuilder em `src/builder.ts`, a ligação com o `kli` do terminal em `src/link.ts` e `src/ide.ts`, com o próprio `tsconfig` e `bun.lock`); o `.vsix` sai de `scripts/vsix.ts` (`bun run vsix`) |
| Editor ligado (`/ide`, `KLI_IDE`) | `src/core/editor.ts` (o lado do Kli: a trava, a ligação, o contexto da mensagem) e `editors/vscode/src/link.ts` (o da janela, sem `vscode`), os dois com o `node:net`, sem dependência; a pergunta nas duas pontas no `Workspace.answer` (`src/core/tools.ts`) e o `/ide` na `tui.ts` (skill `kli-ferramentas`, seção 8) |
| Binários do release | `scripts/release.ts` (`bun run release`, que também faz o `.vsix`) e `.github/workflows/release.yml` (tag `v<versão>`); os testes de cada PR em `.github/workflows/test.yml` |
| Como instalar numa máquina nova | `docs/instalacao.md`, escrito para a IA da pessoa seguir; mudou o build, o link, a configuração ou um pré-requisito, atualize |

## 4. Código

- **Como o código em volta:** comentários curtos em inglês, que dizem o porquê; nomes que dizem o que a coisa é; sem
  abstração antes da segunda vez.
- **Testes** com `bun:test`, nomeados como frases do comportamento ("a line is split into its parts…"), em
  `test/<área>.test.ts`.
- **Sem rede de verdade nos testes:** servidor falso com `Bun.serve`, `test/fixtures/fake-harness.ts` no lugar dos
  CLIs e `KLI_SSH` no lugar do ssh.

## 5. Comandos que valem como verdade

```
bun test               # todos os testes
bun run typecheck      # tsc --noEmit, no Kli e nas páginas do /stackbuilder e do /runbookbuilder
bun run build          # dist/kli (o kli do PATH aponta para ele)
bun run vsix           # a extensão do VS Code, com os tipos dela (antes: bun install --cwd editors/vscode)
bun run grammar        # o parser da gramática do runbookbuilder, depois de mudá-la
bun run dev "pergunta" # roda direto do código
```

Uma entrega só está pronta com os três primeiros verdes (skill `kli-entrega`).
