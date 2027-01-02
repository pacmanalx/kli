---
name: kli-runbooks
description: As regras dos runbooks do Kli, programas com a estrutura de C em que um modelo só responde os marcadores ?("…") (o token decisório) e faz as tarefas !("…"). Use antes de mexer em src/core/runbook/ (parser, check, ask, run, shape, skills), no kli run, no --dry, nos eventos runbook, decide e task, no pedido ou no leitor de um marcador, no JSON de struct e list<T>, no #include de skills, no think, nos fatores, desenhos, na análise e no solver (design.ts, analysis.ts, solve.ts), no replay (replay.ts, kli run --replay), no voto (?[a, b, c]), no depurador (debug.ts, kli dap), e ao começar uma fatia nova do runbook.
---

# Kli · Runbooks

O que o runbook faz e por quê está no `docs/kli.md` ("Runbooks"). O desenho inteiro, com as sete fatias, as medidas
e as decisões em aberto, é do Alexandre e fica fora deste repositório; aqui ficam as regras que o código já segue.

## 1. Onde mora

| O quê | Onde |
|---|---|
| Ler o texto e montar a árvore | `src/core/runbook/parser.ts` (léxico e parser por descida recursiva, à mão) |
| Conferir nomes, chamadas e modelos; dar a cada marcador o seu token; os pontos do `--dry` | `src/core/runbook/check.ts` |
| O pedido de um marcador, o leitor da resposta, a nova tentativa, o `think` | `src/core/runbook/ask.ts` |
| A forma JSON de `list<T>` e `struct`: o formato e o leitor | `src/core/runbook/shape.ts` |
| Onde uma skill do `#include` mora, o corpo, a seção | `src/core/runbook/skills.ts` |
| Executar: escopos, laços, `env`, as funções do Kli, as tarefas, a stack num marcador, o rastro | `src/core/runbook/run.ts` |
| A semente mestra e os sorteios (`random`, `pick`, `shuffle`, a ordem do `from`) | `src/core/runbook/chance.ts` (`Chance`, `numbers`, `seedOf`) |
| A incerteza: a distribuição dos `logprobs`, as parcelas de uma lista, a entropia, o χ² | `src/core/runbook/uncertainty.ts` (`spreadOf`, `shares`, `entropy`, `minEntropy`, `chiSquare`); as respostas de cada pergunta em `answersOf` (`ask.ts`) |
| As ordens, a medição conjunta e os mundos do `superpose` | `run.ts` (`inOrders`, `joint`, `superpose`, `applyWorld`, `worldReport`); as combinações e o que muda a pasta no `check.ts` (`combinations`, `JOINT_MAX`, `touches`, `Checked.copies`); as cópias são as das stacks (`src/core/copies.ts`) |
| O farol do NIST: buscar, esperar e conferir um pulso; as horas de um pulso | `src/core/entropy.ts` (`nistPulse`, `pulseSeed`, `zonedTime`, `givenTime`); o farol falso dos testes em `test/fixtures/fake-beacon.ts`, com dois pulsos de verdade |
| A fonte física: a saúde, a semente e os testes de um rfentropy; o nome na configuração | `src/core/entropy.ts` (`physicalPulse`, `physicalSeed`, `qualityLine`); `entropySource` no `run.ts` (o `"entropy"` da configuração), `CheckOptions.entropy` e `Checked.pulses` no `check.ts`; o rfentropy falso em `test/fixtures/fake-rfentropy.ts`, com as formas do de verdade |
| Os desenhos de experimento: gerar os casos (`product`, IPOG-C do `pairwise` e do `cover`, `latin`, `stratified`), as restrições do `exclude`, a ordem das rodadas | `src/core/runbook/design.ts` (puro, em índices: `Validity`, `cover`, `stratified`, `latin`, `runs`, `uncovered` para os testes); o `factor` e o `design` no `check.ts` (`factor`, `design`, `pure`, `DesignInfo`, `Checked.designs`, `Checked.looped`) e no `run.ts` (`design`, `designCases`, `pureValue`, `designPreview`, `dryArguments`) |
| A análise dos resultados de um desenho: as taxas e as médias com o intervalo, os testes de cada fator, os pares que se afastam, o relatório | `src/core/runbook/analysis.ts` (puro: `analyse`, `report`, `wilson`, `independence`, `variance`, `tQuantile`, `betaI`; o `lnGamma` e o `gammaQ` vêm do `uncertainty.ts`); o lugar no `check.ts` (`analyze`, `Checked.analyses`) e a chamada no `run.ts` (`analyze`, `designed`, `levelText`) |
| O solver: rodar o comando da configuração na cerca, a entrada e a saída em JSON, o contrato | `src/core/runbook/solve.ts` (`runSolver`, `readSolution`, `solverFence`, `STATUSES`, `SOMETIMES`); o nome no `check.ts` (`solve`, `CheckOptions.solver`, `Checked.solvers`, `Checked.solves`) e a chamada no `run.ts` (`solve`, `solverOf`); o `"solvers"` no `config.ts` (`solverProblems`); o solver falso dos testes em `test/fixtures/fake-solver.ts` |
| O replay: achar a rodada no rastro, os passos e a chave de cada um, seguir e acabar | `src/core/runbook/replay.ts` (`readTape`, `Tape`, `Step`, `Replay`, `TAPE`); onde cada passo é devolvido no `run.ts` (`replayedAnswer`, `replayedEffect`, `replayedPulse`, o `task` e o `solve`); `--replay` no `args.ts` e no `main.ts` (`runRunbook`), `/runbook … --replay` na `tui.ts`; o botão Replay da extensão (`kliCommand` e `SESSION_ID` no `editors/vscode/src/command.ts`); a tela no `runbook-view.ts` (`↺ replayed`, o evento `replay`, o rodapé); testes em `test/runbook-replay.test.ts` |
| O voto `?[a, b, c]("…")`: ler, conferir, perguntar a cada modelo, contar a maioria | o léxico e o `Ask.voters` no `parser.ts` (`voteEnd`, `markerSign`); `vote` no `check.ts` (`Point.voters`); `vote` no `run.ts` (e o `voting` do `decideSeeded`); a tela no `runbook-view.ts` e no `main.ts` (o evento `vote`); `pointModels` no `lang.ts`; testes em `test/runbook-vote.test.ts` |
| O `parallel foreach`: ler, conferir, rodar os itens, as vagas, o que os itens somam | `parallel` no `parser.ts` (`foreach.parallel`); `parallel`, `changes`, `outside` e `unparallel` no `check.ts`; no `run.ts`, `parallel`, `item`, `add`, o `Item` e o `current` (o `AsyncLocalStorage` de cada item: `Local`, `localIn`), o `Tally` das chamadas e o `inSlot`; as vagas em `src/core/slots.ts` (`Slots`, `slotsOf`, `API_SLOTS`); o lugar do item no `chance.ts` (`scope`, `visit`) e no `replay.ts` (`Step.item`, `following`, `endedFor`); o `/props` no `discover.ts` (`serverSlots`, `discoveryScript`) e no `Core.check` (`slotsOff`); a fila das permissões no `Workspace.allowed`; testes em `test/runbook-parallel.test.ts` |
| A `thread`: ler, conferir, os turnos, a tela, o replay | `Ask.thread` no `parser.ts`; `thread` e `stacksInThreads` no `check.ts`; `Turn`, `spoken` e o `turns` do `askMessages` no `ask.ts`; `conversation` e o fim do `ask` no `run.ts`; `historyOf` e `decideKey` no `replay.ts`; `turnsShown` no `runbook-view.ts`; testes em `test/runbook-thread.test.ts` |
| O pré-registro: gravar, ler, conferir uma rodada, o aviso do Git | `src/core/runbook/prereg.ts` (`preregister`, `preregDiffers`, `readPrereg`, `witness`); `kli prereg` e `kli run --prereg` no `main.ts` |
| O que um programa lê e grava, com a permissão das ferramentas | `Workspace.readText`, `writeText`, `files`, `search`, `command` (`src/core/tools.ts`) |
| `kli run` e `--dry` | `src/cli/args.ts`, `src/cli/main.ts` e a tela em `src/cli/runbook-view.ts` |
| `/runbook` na tela cheia (lista, árvore, Esc, Ctrl+B, `/jobs`) | `src/cli/tui.ts` (`runbookCommand`, `runRunbook`) e o desenho em `runbook-view.ts` (`RunbookView`, `runbookRows`) |
| Os runbooks que se rodam pelo nome (`runbooks/`, `~/.kli/runbooks/`) | `listRunbooks` (`run.ts`) |
| O que um editor pergunta: problemas, hover, completar, definição, lentes, cores | `src/core/runbook/lang.ts` (seção 7) |
| `kli lsp`, o servidor de linguagem | `src/cli/lsp.ts` (`LspServer`, `serveLsp`, `langContext`) |
| O depurador: onde para, o que se vê, forçar uma resposta, voltar no tempo | `src/core/runbook/debug.ts` (`Debugger`, `statementLines`); os ganchos no `run.ts` (o `exec` chama `statement`, o `once` chama `marker`; `forced`, `real`, `effect`, `seen`, `answerOf`) (seção 9) |
| `kli dap`, o adaptador de depuração | `src/cli/dap.ts` (`DapServer`, `serveDap`, `fileKey`) |
| A extensão do VS Code e o `.vsix` | `editors/vscode/` (`package.json`, `syntaxes/runbook.tmLanguage.json`, `src/extension.ts`; sem `vscode`, a linha do `kli run` de cada botão em `src/command.ts`, com o `argsOf` do Debug, o painel do runbookbuilder em `src/builder.ts` e a ligação com o `kli` do terminal em `src/link.ts`, sem `vscode`, e `src/ide.ts`, skill `kli-ferramentas`, seção 8) e `scripts/vsix.ts` |
| O runbookbuilder (`kli runbookbuilder`, `/runbookbuilder`) | `src/cli/runbookbuilder/` (`server.ts`, `flow.ts`, `page/`: `main.tsx`, `editor.ts`, `language.ts`, `runbook.grammar` e o `runbook-parser.ts` gerado) (seção 8) |
| Testes | `test/runbook-parser.test.ts`, `runbook-check.test.ts`, `runbook-run.test.ts` (roteador falso), `runbook-view.test.ts`, `runbook-lang.test.ts`, `lsp.test.ts` (o servidor em memória e um `kli lsp` de verdade), `dap.test.ts` (o adaptador em memória, com um roteador falso, e um `kli dap` de verdade), `vscode.test.ts` (o manifesto e a gramática), `runbookbuilder.test.ts` (o fluxo, a gramática Lezer, a API e a página no binário compilado); o `examples/*.runbook` passa no `test/examples.test.ts` |

Sem dependência nova: o parser é escrito à mão (skill `kli-stack`). O núcleo não importa nada de `src/cli`.

## 2. A linguagem

- **O arquivo termina em `.runbook` ou `.rb`** (decisão do Alexandre, 14/12/2026, Kli 1.3.0; o `.c` é do C). Uma
  regra só, no `parser.ts`: `RUNBOOK_EXTENSIONS`, `isRunbookFile`, `runbookName` (o nome sem a extensão, no rastro, na
  tela, nos sorteios e no `.prereg.json`) e `looksLikeRunbook`. Não escreva `endsWith(".runbook")` nem
  `replace(/\.runbook$/…)` de novo: foi assim que o `.rb` ficou pela metade na primeira entrega.
- **O `.rb` também é do Ruby.** Onde a pessoa nomeia o arquivo (`kli run`, `kli prereg`, `/runbook`, `#include`,
  `run()`, `runbooks()`), vale a extensão; um `.rb` sem `main()` de runbook para com a dica de pedir entre aspas. Onde
  o Kli procura numa pasta que não é só dos runbooks (a lista do runbookbuilder, a extensão do VS Code), um `.rb` só
  conta numa pasta `runbooks/` ou com `looksLikeRunbook` (um `main()` com um tipo da linguagem antes). Nunca ponha o
  `.rb` no `extensions` do manifesto do VS Code: o Ruby de quem tem a extensão viraria runbook.
- **C:** `;` obrigatório no fim de cada linha (decidido em 14/12/2026: o fim da linha não vale como `;`); `int` corta o que vem depois do ponto ao ser guardado; `switch` sem `break` segue para o
  próximo `case`; o que é zero, texto vazio ou lista vazia é falso. Escopos de bloco, como no C.
- **Texto sempre entre aspas** (decisão do Alexandre, 30/11/2026, Kli 0.7.0): o texto de um marcador (`?("…")`,
  `!("…")`), os rótulos do `case` (`case "detalhe":`) e o `env.mode` (`env.mode = "plan";`). Uma palavra sem aspas é
  sempre um nome da linguagem ou uma variável. A forma antiga (`?{ … }`, `case detalhe:`, `env.mode = plan`) é
  recusada com a mensagem que diz como escrever. Aspas dentro do texto: as simples (`'olá, $quem'`) ou `\"`. Um texto
  longo vai em **textos lado a lado**, que são um só, como no C (`"a" "b"`), em qualquer lugar.
- **O marcador:** o sinal, o modelo opcional e os parênteses: `?("…")`, `?forte("…")`, `!("…")`. Dentro, o texto (um
  ou mais textos lado a lado; ou uma variável de texto, que vai como está, sem blocos `<var>`) e, numa pergunta, os
  exemplos `ex("o valor", "a resposta")`, textos sem `$`. Depois do `)`: `think`, `from lista`, `?? valor`.
- **`and`, `or`, `not`:** o `!` é das tarefas (`!("…")`); `&&`, `||` e `!` dão erro dizendo o que escrever.
- **`x = valor` declara** `x` no escopo em que está, se ainda não existir.
- **Textos:** `$nome`, `$nome.campo` e `${expressão}`, que pode ter textos dentro (`"${join(l, "+")}"`). `\$` é um `$`.
- **Durações:** `300ms`, `10s`, `5min`, `2h` viram milissegundos.
- **Um campo depois do ponto** pode ser palavra da linguagem (`env.model`).
- **O texto volta igual:** o léxico guarda espaços e comentários como tokens, e o teste confere que juntá-los dá o
  arquivo. Não quebre isso: o editor e a página das próximas fatias dependem dele.
- **`struct Nome { tipo campo; … };`** no topo do arquivo, com o `;` depois da `}`, como no C. O nome vale como tipo em
  qualquer lugar do arquivo (o parser acha os nomes antes). Um `struct` que contém a si mesmo é erro (JSON tem fim).
  `d.campo = x;` muda um campo, com o tipo dele; `==` compara campo a campo; sem valor, cada campo tem o zero do C.
- **`#include <skill>`, `<skill#seção>` e `<skill#seção> for decisions`** no topo. Um comentário depois da diretiva é
  comentário (o léxico corta a diretiva no `//`). O `for decisions` exige uma seção (seção 3).
- **`!("…")` e `!nome("…")`** são uma expressão que dá um texto; não têm `ex(…)` nem `??`.
- **O `??` só vale depois de uma pergunta e de um `pulse()`** (Kli 0.30.0): o da pergunta no `ask` do parser, o do
  `pulse()` no nó `call` (`orElse`, só com `callee` `pulse`), lido com `unary()`, o que encadeia
  (`pulse("lab") ?? pulse("nist") ?? pulse("system")`). Um `??` que sobra no `expr()` é recusado com a mensagem que diz
  onde ele vai; depois de um texto sozinho, o `bare` continua dizendo que é preciso o marcador.
- **`#include "x.runbook"`** ou **`"x.rb"`** (`Program.uses`): o `main` dele vira a função com o nome do arquivo sem
  a extensão (`-` e `.` viram `_`, `runbookFunction`); as outras funções e os `struct` dele vêm junto. O parser aceita como tipo um nome que não
  conhece quando vêm **dois nomes seguidos** (`R r = …`, como no C), e o `check` diz se o tipo não existe (`known`).
- **`?("…") from lista`** depois do marcador (antes do `??`).
- **`?[a, b, c]("…")`, o voto** (fatia 7, parte 2; Kli 0.24.0): as variáveis `model` entre colchetes no lugar do
  modelo, num token `ask` só (`?[a, b, c]`, com `voters` e onde cada nome está), e o texto volta igual. A forma antiga
  `?[a,b,c]{ … }` é recusada com a nova, e um `![a, b](…)` diz que o voto é de uma pergunta.
- **`parallel foreach (x in lista) { … }`** (fatia 7, parte 3; Kli 0.25.0): `parallel` é palavra da linguagem e vai
  só antes de um `foreach` dentro de uma função; em outro lugar, o parser diz onde ele vai. O texto volta igual.
- **A linha livre** (fatia 4, Kli 0.8.0): **um texto sozinho** numa condição (`if`, `while`, `do`, `for`, os lados de
  `and` e `or`, o `not`) ou no `switch` é o `?("…")` daquele lugar, e sozinho numa linha (`"…";`) é o `!("…")`. O
  parser troca o nó (`asked`, `told`, com `free: true` no `Ask` e no `Task`): o `check`, o pedido, o modelo e o rastro
  são os do marcador, e o teste confere que o modelo recebe as mesmas mensagens. Só o texto escrito como texto conta
  (`literals`: tokens de texto, lado a lado ou não); `"a" + x`, `x = "…"`, `return "…"` e `print("…")` seguem texto.
  `think`, `from`, `ex(…)`, `??` e um modelo próprio pedem o marcador (`bare` diz isso). **Entre aspas por decisão do
  Alexandre (30/11/2026)**, para seguir a v0.7: palavras sem aspas são erro com a dica (duas palavras numa condição,
  três numa linha, um `$` fora de um texto, e `corrija tudo;` no `check`), e um erro de digitação nunca vira
  inferência. Por isso não há confirmação na primeira vez. O `--dry` lista as linhas livres como o marcador que são e
  diz quais são.
- **`thread t;` e `?("…") in t`** (Kli 1.7.0; decisão do Alexandre, 28/12/2026): `thread` é um tipo (`TYPES`), e o
  `in` vai depois do marcador e antes do `??` (`Ask.thread`). As regras estão na seção 3.
- **`?("…") … orders N`** (depois do `from`, antes do `??`), **`(a, b) = ?("…");`** e **`superpose (…) { case "x": … }
  collapse ?("…");`** (fatia 5, parte 5; Kli 0.17.0): a sintaxe é a do desenho, com o `orders N` escolhido para as
  várias ordens. O `superpose` só dentro de uma função; o `collapse` fora dele é erro com a dica.
- **`factor x = [níveis];` e `design d = como(fatores) exclude (…) repeat k;`** (fatia 6, parte 1; Kli 0.20.0):
  `factor` e `design` são tipos (`TYPES`), e o parser lê o `design` à parte (`Design`): o jeito, o tamanho primeiro no
  `cover(t, …)` e no `stratified(n, …)`, os fatores só pelo nome, quantos `exclude (…)` vierem e um `repeat`. Os
  níveis são textos, números ou sim e não, sem repetir (`factorLevels`, na hora; o `check` confere o tipo da lista).
  Um fator chamado `repeat`, um fator dentro de um `struct`, um gerador chamado como função e a troca de um campo de
  um caso são recusados com a dica.

## 3. O marcador `?("…")`

- **O tipo do token vem do lugar** (`check.ts`, `Want`): `if`, `while`, `do`, `for` e os lados de `and`, `or` e
  `not` pedem sim ou não; um `switch`, um dos `case` (palavras ou textos, nunca números); uma variável `int` ou `num`,
  um número, com a faixa; ao lado de um número numa comparação, um número; uma `list<T>` ou um `struct`, JSON dessa
  forma (uma `list` sem `<T>` é de textos); o resto, texto.
- **Quem responde:** sim ou não, opção e número → `env.decide` (padrão: o modelo escolhido para a triagem, `chosenTriage`, senão o `env.model`);
  texto e JSON → `env.model` (padrão: o `-m`, senão o modelo da configuração); `?nome{ }` → a variável `model nome`,
  que pode ser uma stack (`stack("x")`, valor `stack:x`).
- **O pedido foi medido** (29/11/2026, 50 modelos): a linha de sistema em inglês (`SYSTEM`), os valores em `<var>`, a
  pergunta como foi escrita (com `$nome`), o formato v2 (`formatOf`). **Mudou o texto do pedido, do formato ou da nova
  tentativa? Meça de novo** antes, com modelos pequenos e grandes: tudo em português derrubou o de 1,7B de 59 para 46
  em 88, e um sistema que explicava as marcas fez um modelo responder `<var>no</var>` em 41 de 88.
- **O valor fica no `<var>`, nunca no lugar do `$nome`** (03/12/2026, 5 modelos, 855 decisões): 725 acertos com o
  bloco, 680 com o valor solto na pergunta, 696 com ele entre aspas e 711 com só os curtos no lugar; os pequenos
  dependem do bloco (o lfm3 vai de 101 para 82). O nome que é palavra vai entre aspas no runbook (`\"$idioma\"`,
  como no `examples/hello.runbook`): um gpt-oss-20b com raciocínio baixo leu `$idioma` como a palavra e errou
  hebraico e espanhol; com aspas, acertou, sem perda medida (578 contra 584 em 655). A tela mostra o texto como foi
  escrito, com `\` e `"` escapados (`markerLabel`, `runbookLine` e a linha do runbookbuilder; um `${…}` com o
  `${` e o `}`).
- **Cortes:** sim ou não, opção e número em 32 tokens, temperatura 0 (ou `env.temperature`); o texto e o JSON sem
  corte. Um valor acima de 30 mil caracteres vai cortado no meio, e o corte é dito.
- **JSON** (`shape.ts`): a lista de textos com o formato medido ("a list of strings, [] when there is none, and nothing
  else"); a lista de objetos e o objeto com a forma do `struct` (`{"trecho": text, "n": integer from 0 to 5}`, como o
  experimento 9 escreveu). O leitor (`readJson`) tira cercas e texto em volta, aceita número em texto, `"yes"` num
  `bool` e `{"itens": […]}` por uma lista, e larga o campo não pedido; campo que falta, item fora da forma ou número
  fora da faixa é fora do formato (nova tentativa, depois `??`). O `ex(…)` de um JSON precisa ser JSON da forma.
- **Skills (`#include`), o escopo medido** (29/11, experimento 3 e "modelos e prompt"): os blocos `<skill name="x">`
  vão antes da linha `SYSTEM` (como o lab mandou), **em tudo o que o `env.model` escreve (texto, JSON) e nas
  tarefas**; nas decisões do `env.decide`, **só** as incluídas `for decisions`, e só a seção. Não ponha a skill inteira
  nas decisões: o `qwen2.5-7b` foi de 61 para 53 em 70, e cada sim ou não pagava até 46 vezes mais entrada. Procura
  (`skills.ts`): `~/.kli/skills`, `~/.claude/skills`, `.claude/skills` de `/` até a pasta do runbook, a mais perto
  vence; só o `SKILL.md`, sem o cabeçalho YAML. A seção é achada sem número, marcas e acentos; ambígua ou ausente é
  erro do `check` com a lista dos títulos.
- **`think`** (`?("…") think`): para quem não raciocina sozinho, o `cot` do lab (`COT`: "First think it through…
  ANSWER: …"), 700 tokens, lido depois do último `ANSWER:`, e a nova tentativa do mesmo desenho ("End with one last
  line, ANSWER: …"). Um modelo visto nesta rodada pensando sozinho (`thinkingTokens` ou `thought`) recebe o pedido
  normal com 32 + 4.096: o `cot` não ajudou os gpt-oss. Isso vale com ou sem `think`, em toda resposta curta dele
  (sim ou não, opção, número), e o rastro marca `think: "own"` (seção "Folga para pensar"). Não vale num texto. O Ollama pelo `/v1` não diz que o modelo
  pensou: lá o gpt-oss recebe o `cot`.
- **`ex("valor", "resposta")`** vira um par de turnos antes da pergunta, com o valor do exemplo **entre aspas no lugar do `$nome`** (como
  o lab mediu), pelo `exampleQuestion`: num nome que o runbook já pôs entre aspas, o valor fica sozinho nelas, sem
  outro par. Só com um valor citado; a resposta do exemplo precisa caber no token (um dos `case`, um número na
  faixa), e o `check` confere.
- **A `thread`** (Kli 1.7.0), a única conversa entre marcadores, e só para perguntas que dão texto: o lab mediu empate
  nas decisões, com mais entrada, e ganho ao reescrever o próprio rascunho (26/12/2026). Não a abra para decisões sem
  medir de novo.
  - **Os turnos são o valor da variável** (`Slot.value`, uma lista de `Turn`): os mundos do `superpose` a copiam e a
    devolvem com as outras, e o bloco a encerra. Cada turno novo é uma lista nova. Ela fica fora do que o juiz lê
    (`w.vars`).
  - **O turno** é o `asked` da decisão e o valor com que o runbook seguiu, também o do `??`. Uma resposta vazia fica na
    lista e não vai ao modelo (`spoken`): há APIs que recusam uma mensagem vazia.
  - **A ordem das mensagens:** o sistema, os `ex(…)`, a conversa, a pergunta.
  - **É da função e do item:** não é parâmetro nem global, e um `parallel foreach` recusa a de fora, no `check` e na
    execução. Depois do `??`, uma pergunta na mesma `thread` é recusada, porque o turno entraria duas vezes.
  - **Uma stack** recebe uma mensagem só: o `check` a recusa quando o texto basta para saber, e a execução, sempre.
  - **O replay** leva o SHA-256 dos turnos na chave da pergunta (`decideKey`, `replay.history` no rastro), vazio sem
    turnos: por isso as rodadas de antes valem, e a primeira pergunta de uma `thread` é igual à mesma sem o `in`.
- **O leitor** (`readAnswer`) tira tags, crases, negrito, aspas e o formato repetido na frente; o sim ou não vale pela
  primeira palavra (ou pela última linha, se for só a palavra), como a triagem; o número, pela última linha quando há
  vários; a opção, pela primeira palavra que for um `case`. Um texto só perde as aspas em volta: o markdown fica.
- **Nova tentativa:** uma, com a frase medida ("That is not in the format asked (…)"). Na segunda falha, ou quando o
  modelo não responde, vale o `??`; sem ele, o runbook para na linha com o modelo e a resposta crua.
- **Folga para pensar** (`THINKING_ROOM`, 30/11/2026): uma resposta vazia que gastou o corte inteiro (ou com
  `thinkingTokens`) é de um modelo que pensa antes de responder (o `gpt-oss-20b` num `llama-server` respondeu vazio
  duas vezes). Ela é pedida de novo, igual, com 32 + 4.096 tokens, antes da nova tentativa de formato, e o
  `decide` ganha `thought`. Daí em diante, as respostas curtas desse modelo na rodada já vão com a folga (`reasoners`
  no `run.ts`), num pedido só: num `foreach`, o gpt-oss-20b pagava os dois pedidos em 10 de 11 decisões (03/12/2026,
  Kli 0.11.1). Não tire o corte de 32 de quem não pensou: sem ele, um modelo pequeno fala por 2 mil tokens (o lfm3 na
  triagem).

## 4. Permissão e segurança

- **As funções do Kli passam pelo `Workspace`,** com a mesma permissão das ferramentas (skill `kli-ferramentas`): ler
  dentro da pasta é livre; gravar pede (ou `acceptEdits`); um comando pede, salvo se só lê; fora da pasta pede sempre.
  O `write` não exige ler antes (o programa diz o que grava), mas a diferença vai no pedido de permissão.
- **Um runbook nunca afrouxa:** `env.mode` só pega o mais restrito entre o que a pessoa deu e o que o texto pede;
  `env.root` só vai para dentro da pasta do `kli`.
- **Aspas de shell sempre:** num `bash("…$x…")`, cada valor entra por `shellQuote`. Um valor escrito por um modelo
  nunca vira outro comando. O teste confere com `a; echo hacked $(id)`.
- **O `bash()` espera o comando acabar** (sem o limite de 120 s do Bash do modelo); o Esc para.
- **`check()` roda a checagem do projeto** (Kli 0.11.0, decisão do Alexandre depois do lab, 03/12/2026): o comando e
  a cerca do `projectHere` (`src/core/project.ts`), os mesmos do nó de uma stack que grava na pasta; nunca um texto do
  runbook ou de um modelo (a função não tem argumento). Não pede, nem no `kli run`, e não roda no `plan`. Sem
  checagem, para com o porquê (`noCheck`). Devolve `code` e `out` pelo `runIn` (até 10 min, a saída cortada no meio
  em 4 mil caracteres) e vai no rastro como o `bash()` (`tool`, nome `Check`). O `--dry` diz o comando ou por que ele
  pararia (`projectCheck`, na pasta onde o `kli` roda). Sem ele, o runbook do lab rodava os testes numa tarefa de um
  modelo que gravava a saída num arquivo: um modelo no meio de uma decisão do código.
- **O Esc também para um laço que nunca pergunta a um modelo:** o `tick()` cede a vez a cada 256 passos.
- **`kli run` não tem a quem perguntar**, como o `kli -p`: o que pede permissão é recusado, com a linha e o motivo.
- **Quando o runbook para num erro** (`RunbookRunner.rescue`, 05/12/2026, decisão do Alexandre), a reserva da
  configuração entra depois dele, no `kli run` e no `/runbook` (no segundo plano, quando ele acaba). O runner guarda o
  que fez (`done`: decisões, tarefas, ferramentas fora de tarefa, `print`, voltas e chamadas, cada uma cortada em 300
  caracteres, as últimas 200) e monta o `Failure` (`failure()`): o runbook numerado com `>` na linha do erro, os
  argumentos (`kli run x.runbook k=v`) e o que fez. Com o `effort` ligado, a reserva termina o trabalho numa `Session`
  no `Workspace` do runbook (a mesma permissão), sem rodar o runbook, sem refazer o que ficou feito e sem inventar o
  que falta para passar do erro (`coverRunbookMessage`; o qwen2.5:7b criava um arquivo vazio no lugar do que faltava,
  e o Haiku achou o de nome parecido); desligado, explica (`explainFailure`). Tudo no stderr, e a saída continua 1 (o
  runbook parou); no `--json`, `rescue`. O runbookbuilder e o `kli dap` não chamam.
- **`env.fallback`** começa em `cascade(config)`: os modelos da reserva quando ela cobre, nenhum quando só explica.
- **Uma tarefa `!("…")`** é uma `Session` do Kli no `Workspace` do runbook (a mesma permissão, o mesmo `env.mode`): o
  prompt de sistema é o da configuração mais as skills, e a sessão põe a pasta e o `AGENTS.md`/`CLAUDE.md`. Sem teto de
  passos nem de tempo (decisão de 03/11). Um CLI como agente segue a própria regra de modo (no normal, age sozinho, como
  no `kli -p`). Uma tarefa não vai para uma stack: a stack trabalha em cópias, e aplicar o que ela mudou pede alguém.
- **Um runbook incluído ou rodado por `run()`** é um `RunbookRunner` filho (`child`, `invoke`), com a semente, os
  totais, as medidas e o contador do Esc do pai. Ele **começa do `env` de quem chama** (uma cópia: o que ele muda
  fica com ele), roda no `Workspace` de quem chama e o `env.mode` dele só restringe o de quem chamou (o modo volta no
  fim da chamada). Um problema dele vira `RunbookError` com `where` (o arquivo e o texto dele), e a tela mostra a
  linha de lá. No `--dry`, a chamada é uma linha com os pontos do incluído e dos que ele inclui (`askedIn`), e a
  contagem do fim soma esses pontos, não a chamada (um incluído só com `check()` dava "1 point"). O `check` confere o
  incluído por inteiro (`chain` acha ciclos), e o `run()` confere na hora, com as
  mesmas opções do `kli run` (`runbookChecks`).
- **O modelo de cada ponto no `--dry`** vem do `env.model`/`env.decide` escrito pelo nome no começo do `main`
  (`Checked.models`, as atribuições em `given`), senão da configuração. Uma troca em outro lugar (num laço, de uma
  variável, numa função) vai em `Checked.models.changed`, e o ponto mostra `…, or as env.model is set`: sem isso, um
  runbook que troca de modelo por caso de um desenho dizia que o modelo caro da configuração responderia tudo.
- **`from lista`** (`choice`): as opções vão uma por linha, como escritas (o formato pede "exactly as written"), numa
  ordem sorteada da semente (`shuffled`, abaixo): o lab viu um modelo escolher pela posição. O leitor aceita a exata ou
  a única citada; o valor é o próprio item. O corte de tokens cresce com a opção mais longa (um caminho não cabe em 32).
- **Os sorteios** (fatia 5, parte 1; Kli 0.13.0; `chance.ts`): `random()`, `pick(lista)`, `shuffle(lista)` e a ordem
  do `from` vêm da semente mestra da rodada. A `Chance` é uma por rodada e vai para os runbooks chamados (`child`),
  como os totais. O número `i` de um sorteio são os primeiros 53 bits de
  `HMAC-SHA-256(semente, "draw:<runbook>:<linha>:<coluna>:<k>:<i>")`, e `k` é a vez daquele lugar na rodada:
  - **não troque por um contador da rodada:** uma resposta diferente de um modelo deslocaria todos os sorteios
    seguintes; pelo lugar e pela vez, só o lugar que sorteou a mais muda;
  - **a mensagem é contrato:** o `docs/kli.md` a publica para quem refaz os sorteios fora do Kli, e o teste a refaz pelo
    Web Crypto. Mudar a mensagem ou o jeito de tirar o número quebra o `--seed` das rodadas antigas;
  - **num item de um `parallel foreach`** (Kli 0.25.0), o lugar do item entra logo depois da coluna
    (`draw:t:5:15@t:3:5:1:2:<k>:<i>`, o mesmo no `seed:`), e `k` conta as vezes daquele lugar naquele item: cada item
    sorteia como sortearia sozinho, em qualquer ordem em que acabem. Fora dos itens o escopo é vazio, e a mensagem é a
    de antes;
  - o `pick` de uma lista vazia para na linha; o `check` dá ao `pick` o tipo do item (um `struct` também) e ao
    `shuffle` o da lista, e um marcador dentro deles é pedido como lista.
- **A semente de cada pedido** (fatia 5, parte 2; Kli 0.14.0): com `env.temperature` acima de 0, cada pedido de uma
  pergunta (o primeiro, o da folga para pensar, a nova tentativa) leva uma `seed`: os primeiros 31 bits de
  `HMAC-SHA-256(semente, "seed:<runbook>:<linha>:<coluna>:<k>:<i>")` (`Chance.seeds`, `decideSeeded`). Com temperatura
  0 nenhuma vai: a resposta não depende dela, e uma API a menos recebe um campo que pode recusar. 31 bits cabem em toda
  API. A resposta diz se a semente foi (`ChatResponse.seed`): o `decide` guarda as `seeds`, e só elas contam em
  `seeded`. As tarefas e a stack num marcador não levam semente. No Ollama, com o qwen2.5:7b a 1,2, a mesma semente
  repetiu a resposta em 8 de 8 pares, e sem ela em 0 de 8 (05/12/2026).
- **O `p()`, a `entropy()` e a `minentropy()`** (fatia 5, parte 3; Kli 0.15.0; `uncertainty.ts`):
  - **de uma variável:** a distribuição por trás da resposta, dos `logprobs` da primeira palavra (a primeira com letra
    ou número: aspas, crases e negrito antes são embrulho). Cada uma das 20 alternativas (`TOP_LOGPROBS`) conta para a
    resposta que ela começa, ou que começa ela, e a que começa duas não conta: a regra do experimento 6 do lab
    (`spreadOf`). A primeira palavra tem de ser a resposta lida, senão não há distribuição;
  - **só o sim ou não e o `from lista`:** um `case` não vai para variável, e um texto, um número ou JSON não cabem numa
    palavra (`unspread`). O `check` recusa o `p()` de um número, de um `struct` ou do que não é variável nem lista;
  - **os `logprobs` só vão quando o runbook lê a distribuição de uma variável** (`Checked.spreads`): as outras
    perguntas não mudam. A variável guarda a distribuição no `Slot.spread` (`answered`, `spreadIn`), que segue numa
    cópia (`b = a`) e num parâmetro de função, e some com um valor novo (`store`);
  - **sem ela, o `p()` para na linha** com o motivo (sem `logprobs`, `think`, o `??`, uma stack, a primeira palavra,
    o tipo) e o jeito de medir por amostras;
  - **de uma lista:** as parcelas de cada resposta (`shares`, por `keyOf`), e o `p()` é a da que mais veio.
- **`sample(?("…"), n)`:** a mesma pergunta `n` vezes, uma depois da outra (um servidor que junta pedidos responde
  diferente), cada uma com a sua semente; na temperatura do runbook, ou 1 sem ela (a distribuição do próprio modelo,
  a que os `logprobs` medem). O tipo de cada resposta vem da lista (`list<bool> r = sample(…)`); fora de uma lista com
  tipo, texto. O primeiro argumento tem de ser um marcador (um texto num argumento é texto). O `--dry` diz `20
  samples`. Cada amostra é uma decisão na tela e no rastro (`sample: [i, n]`), e as medidas da linha as somam.
- **`orders N`** (fatia 5, parte 5; Kli 0.17.0): a pergunta vai em `N` ordens das opções de um `switch`, de um `from`
  ou das combinações de uma medição conjunta (um sim ou não não tem ordem: o `check` recusa, e mais ordens que opções
  também). A ordem `j` é a primeira girada `floor(j·n/N)` lugares, um quadrado latino quando `N = n`; a primeira é a
  do `from` embaralhada pela semente ou a dos `case`. Cada ordem é um pedido e um `decide` (`order`, `position`). O
  valor é o que mais ordens deram, e o empate é sorteado por `Chance.tie`, num lugar próprio (`tie:`), para não mexer
  nos sorteios do lugar. O `p()` é a parcela das ordens (`{probs: shares, mass: respondidas/N}`), e os `logprobs` não
  vão.
- **A medição conjunta** (`joint`): as variáveis declaradas antes, com tipo; as combinações vêm dos tipos (`bool`,
  `int(a..b)`, até `JOINT_MAX` = 50) ou de um `from` de listas, cada valor ajustado ao tipo da variável. É um token
  `choice` com `joint`: uma combinação por linha (`tipo: bug; urgente: yes`), embaralhadas pela semente, o leitor do
  `from`, e o rótulo é o valor no rastro. O `??` é uma combinação. Sem `orders`, não há distribuição
  (`JOINT_UNSPREAD`: as linhas começam iguais); com elas, cada variável recebe a parcela marginal.
- **O `superpose`:** cada caso roda como um mundo, do mesmo retrato das variáveis (`structuredClone`) e do mesmo
  `env`. Um rótulo por caso, sem `default` e sem seguir adiante; o `break` termina o mundo; o `return` e a troca de
  `env.root`, `env.mode` e `env.seed` ficam fora dos mundos (o `check` diz). A pergunta do `superpose` não é feita:
  é o `<var name="decision">` do juiz, e por isso não leva modelo, `think`, `from`, `orders`, `??` nem `ex(…)`.
  - **O juiz (`collapse`)** é um token de opção entre os mundos que terminaram, com um `<var name="world x">` por
    mundo (`worldReport`: o que as tarefas disseram e o que ele imprimiu, até `WORLD_SAID` = 4 mil; as variáveis que
    mudou, com os valores; os arquivos e o diff, até `WORLD_DIFF` = 20 mil). Aceita `orders`, até o número de mundos.
    Com um mundo só de pé, não há pergunta (`by: "alone"`); com nenhum, o runbook para. Ficam as variáveis do
    escolhido.
  - **Um mundo que pode mudar a pasta** (`touches`, sintático: uma tarefa, `write`, `append`, `bash`, `check`, `run`,
    as funções que os chamam e os runbooks incluídos que os têm) trabalha numa `Copy` da pasta, em
    `<rastro>.copies` (`claimCopies`, `removeLeftovers`), com um `Workspace` em `acceptEdits` ali (ou `plan` se a
    pessoa está em `plan`), com o `ask` e o `alone` de quem roda. Só o escolhido chega à pasta, pelo
    `Workspace.permitEdits` (o escopo das edições, com o diff; recusado em `plan` e no `kli run` sem `acceptEdits`, e
    aí o runbook para dizendo onde está o `.patch`). As cópias e o `.snapshots` somem; os `.patch` ficam. hex até 64 dígitos, com zeros à esquerda, iguais no `kli run --seed`, no
  `/runbook … --seed` e no `env.seed`. O `env.seed` só vale antes do primeiro uso da semente, um sorteio ou uma
  pergunta com temperatura (`Chance.used`; depois, o runbook para na linha);
  com o `--seed`, a semente dada fica (`Chance.given`), e o `env.seed` vai para o rastro como deixado de lado. O `check`
  confere uma semente escrita no texto.
- **`pulse("nist")`** (fatia 5, parte 4; Kli 0.16.0; `entropy.ts`): uma semente do farol do NIST (versão 2.0), os
  primeiros 64 hex da saída do pulso, para o `env.seed`. Escolhido pelo Alexandre em 05/12/2026, entre o NIST e o
  drand: a assinatura do NIST (RSA com SHA-512) se confere com o `node:crypto`, sem dependência; a do drand (BLS) não.
  - **o pulso é conferido antes de usar:** o certificado pelo SHA-512 do DER (é o `certificateId`), válido na hora do
    pulso; a assinatura sobre os campos na ordem da versão 2.0 (número em 4 bytes big-endian, os índices em 8, texto e
    hex com o tamanho em 4 bytes antes; `signed`); e a saída, que é o SHA-512 dos campos **com a assinatura crua**
    (sem o tamanho antes). Conferido contra pulsos de verdade: não mude a ordem nem o formato sem conferir de novo;
  - **com hora, o primeiro pulso daquele minuto em diante** (`/pulse/time/<ms>`), e a hora do runbook tem data e fuso
    (`zonedTime`), para ser o mesmo pulso em qualquer máquina. Uma hora à frente é esperada sem limite (o Esc para): o
    NIST publica o pulso cerca de um minuto depois e responde 404 até lá; o Kli pergunta de novo a cada 5 s. Cada
    pedido ao farol tem 30 s (não é a resposta de um modelo);
  - **`KLI_NIST_BEACON`** troca o endereço nos testes (o farol falso); os certificados ficam em memória pelo id;
  - um pulso é público: nunca chave. Função do runbook chamada `pulse` é recusada, como as outras do Kli.
- **`pulse("lab")`, a fonte física** (fatia 5, parte 6; Kli 0.18.0; `entropy.ts`): 32 bytes da API de um rfentropy
  (`rfent serve`) que o `"entropy"` da configuração nomeia (`{ "lab": { "url": "http://gpubox:8787" } }`). O Kli só
  aponta para a API: o rfentropy é da pessoa, nesta máquina ou numa que ela alcança (decisão do Alexandre, 05/12/2026).
  Os papéis: o NIST é a fonte auditável (pública, conferida, a do pré-registro); a física, a privada (ninguém confere
  de onde os bytes vieram, e o rastro guarda a palavra da fonte). Na ordem:
  - **`/api/health` primeiro:** com `ok` falso ou uma verificação falhando, não há semente, e o runbook para na linha
    com o nome e o detalhe de cada uma que falhou;
  - **`/api/seed?bytes=32&format=hex`:** exatamente 64 hex, senão é recusado (a semente mestra tem 32 bytes);
  - **`/api/quality?bytes=65536`:** os testes (cada um com `value` e `verdict`; os números soltos, como `mean`, ficam
    de fora), só para o rastro. Se falhar, a semente vale sem eles.

  Cada pedido tem 30 s (`REQUEST_MS`). **Sem hora:** `pulse("lab", "…")` é recusado no `check` com o nome escrito e
  na execução com o nome de uma variável. O nome `nist` é do farol, e a configuração o recusa. O `check` confere o nome
  pelo `CheckOptions.entropy` (o `runbookChecks` liga ao `entropySource`); sem ele (um editor sem configuração), não. O
  `--dry` diz as fontes (`Checked.pulses`; `""` é um nome que vem de uma variável). O `kli init` olha
  `http://127.0.0.1:8787/api/health` por 1,5 s e grava `"entropy": { "local": … }` (`ENTROPY_URL`, `Found.entropy`);
  na tela cheia, o `/entropy` aponta, lista com a saúde e tira (skill `kli-fontes`).
- **A reserva do `pulse()` e o `pulse("system")`** (Kli 0.30.0; decisão do Alexandre, 09/12/2026: "pode fazer o
  fallback com ?? pulse("nist"), vamos usar um randômico interno quando necessário"). Sem `??`, uma fonte que não dá
  semente para o runbook na linha, como antes. Com ele (`pulse` no `run.ts`):
  - **conta como falha** só o que é da fonte, um `EntropyError` (não saudável, sem resposta em 30 s, resposta que não é
    semente, pulso do NIST que não confere) e a fonte que a configuração não nomeia (com o `??`, o `check` a põe em
    `Checked.unnamed` em vez de dar erro). Um erro do runbook (uma hora numa fonte sem horas, uma hora que não é uma) e
    o Esc param com ou sem `??`;
  - **a falha vai à tela** (`tool` com `ok: false` e `… · the ?? decides`) **e ao rastro** (`pulse` com `failed`), e
    o valor do `??` é avaliado. Nunca troque de fonte sem o `??` escrito: o NIST é público e a física privada, e a
    troca silenciosa tornaria público um sorteio que era só da pessoa;
  - **`pulse("system")`** é o `newSeed()` do `chance.ts` (o gerador criptográfico, o da rodada sem `pulse()`), privado
    e sempre ali; vai ao rastro com os 32 bytes, para o replay. `SYSTEM` e `BUILT_IN` no `entropy.ts`; o `SOURCES`
    continua só com o `nist`, porque é a fonte do pré-registro, que não tem reserva. A configuração recusa `system`
    como recusa `nist`;
  - **depois do `??` vai um texto** (outro `pulse()` ou uma semente escrita); o `check` recusa outro tipo e grava a
    ordem em `Checked.pulseOrders` (`["lab", "nist", "system"]`, `"?? value"` para o que não é `pulse()`), uma vez por
    cadeia (`fallbacks`). O `--dry` a mostra: `pulse (the physical source lab, else NIST's beacon, else this machine's
    generator, on the network)`; só o gerador fica sem `on the network`;
  - **o replay** devolve o pulso que falhou (a chave é a mesma, fonte e hora) e o `??` decide de novo pelo rastro, sem
    perguntar à fonte, mesmo que ela responda agora.
- **O pré-registro** (`prereg.ts`): `kli prereg x.runbook [a=b…] --pulse <hora>` grava o `x.prereg.json` ao lado:
  os arquivos lidos antes de rodar (`runbookFiles`: o runbook, os incluídos e as skills, cada um pelo SHA-256, com o
  caminho a partir da pasta do registro), os argumentos, os modelos de fora do texto (`env.model`, `env.decide`, como
  o `--dry` os acha) e a hora do pulso, arredondada para o minuto seguinte e à frente. Não grava por cima de um que
  existe. O `kli run --prereg` recusa a rodada que difere (`preregDiffers`, cada diferença numa linha), usa os
  argumentos do registro quando a linha de comando não dá nenhum, espera o pulso e roda com a semente dele
  (`Chance.given`: o `env.seed` fica de lado). O `witness` só avisa (fora do Git, sem commit, mudado, commitado depois da
  hora, num commit que nenhuma branch remota tem): quem prova a data é o push. Um `run()` lido na hora não entra.
- **`env.mode` volta no fim:** o `run()` devolve ao `Workspace` o modo da pessoa. Sem isso, na tela cheia, um runbook
  com `env.mode = "plan"` deixaria a tela em plan.
- **Os desenhos** (fatia 6, parte 1; Kli 0.20.0; `design.ts`): os casos são índices de nível, e o `exclude` vira,
  antes de gerar, os conjuntos de níveis proibidos dos fatores que ele cita (`Constraint`), avaliado pelo `pureValue`
  (a parte da linguagem que só calcula: o `check` só deixa entrar operadores, valores e `len`, `split`, `join`,
  `round`). Cada `exclude` cita um fator, e as combinações dos que ele cita vão até `PRODUCT_MAX` (100 mil).
  - **`Validity`:** um caso parcial vale se algum completo que as restrições aceitam o completa (busca em profundidade
    por grupo de restrições ligadas, guardada). O `cover` é o IPOG com ela (IPOG-C): os fatores do que tem mais níveis
    para o que tem menos; o crescimento horizontal fica com o nível que cobre mais tuplas abertas, e o vertical põe
    as que sobram em casos novos ou nos lugares abertos de um que as aceite; os lugares abertos no fim recebem um
    nível permitido, sorteado. Não troque por um gerador que ignora as restrições e filtra depois: ele deixaria pares
    permitidos sem cobrir. O teste de propriedade (`uncovered`) confere 120 configurações sorteadas.
  - **Tudo o que o gerador escolhe entre iguais vem do sorteio** do lugar do `design` (`k = 1`); a ordem das rodadas
    (`runs`: casos × `repeat`, embaralhados) vem do segundo (`k = 2`). A mesma mensagem dos outros sorteios: não
    troque, ou o `--seed` das rodadas antigas deixa de refazer os casos.
  - **O `stratified`** é um hipercubo latino (contagens que diferem em 1, as que ganham um a mais sorteadas) com
    reparo por troca de nível entre casos, que mantém as contagens; sem troca que salve, ele diz. O **`latin`** são as
    rotações de uma primeira ordem sorteada, como o `orders n`.
  - **O caso** é um `struct` com um campo por fator, `case` e `repeat` (`Var.fields` no `check`, que segue pelo
    `foreach`, `pick`, `shuffle` e índice). As perguntas dentro de um laço sobre um desenho levam `Point.design`, e o
    `--dry` multiplica pelas rodadas.
  - **O `--dry` conta pela mesma função da rodada** (`designPreview` chama o `designCases` com o primeiro sorteio do
    lugar): sem `--seed`, com a semente zero e um `~` no `pairwise` e no `cover`; com ele, a conta exata. Os argumentos
    do `main` entram (`dryArguments`: os da linha de comando ou os padrões que só calculam) quando o `main` nunca os
    muda (`changedNames`, `Var.arg`); o resto, e os níveis que precisam de mais que calcular, ficam para a hora, com
    o motivo.
- **`analyze(d, resultados)`** (fatia 6, parte 2; Kli 0.21.0; `analysis.ts`): os resultados vêm um por rodada, na
  ordem de `d`, todos sim ou não (uma taxa, com Wilson) ou todos números (uma média, com o t de Student). Cada fator
  tem o teste dele: o χ² de independência numa taxa, o F de um fator numa média. Um nível ou um par de níveis se
  afasta quando o valor do todo fica fora do intervalo dele, com uma folga de arredondamento (`slack`). Os extremos do
  Wilson em 0 e em `n` são 0 e 1 exatos: a soma só chega perto, e um nível com 100% aparecia abaixo de um todo de 100%.
  - **O lugar decide o que volta,** como o token de um marcador: onde o `check` pede texto (`Want` text, e um `${…}`,
    que pede texto só para o `analyze`), o relatório em markdown (`report`); em outro lugar, os números como valor
    (`Checked.analyses`). O rastro guarda os números nos dois casos.
  - **Os níveis na ordem declarada:** o `design` guarda, num `WeakMap` pela própria lista (`designed`), os fatores, os
    níveis, o jeito e as repetições. Uma lista que não veio direto de um desenho (uma cópia, um `shuffle`) usa a ordem
    em que os níveis aparecem, e o relatório fica sem a linha do desenho.
  - **As contas não têm dependência:** a beta incompleta por fração contínua (Lentz), o quantil do t por bisseção e a
    gama do χ² do `uncertainty.ts`. O teste confere contra os valores das tabelas; mudou uma conta, confira de novo.
- **`solve("nome", problema, limite?)`** (fatia 6, parte 3; Kli 0.22.0; `solve.ts`). Decisão do Alexandre (06/12/2026),
  entre declarar o solver na configuração, no projeto ou rodá-lo pela permissão do `bash()`: **na configuração**
  (`"solvers": { "horario": { "command": "…" } }`), chamado pelo nome, sem pedir e na cerca, como o `check()` e a
  `"entropy"`. O runbook nunca escreve o comando, e um modelo nunca o escolhe.
  - **A cerca é a do `check()`, mais fechada:** `Fence.for([])` (`solverFence`) só deixa gravar nas pastas
    temporárias e nos caches, sem rede e sem as chaves. Roda pelo `bash -c`, numa pasta de `mkdtemp` só dele, apagada
    no fim, com o grupo de processos próprio (o Esc mata tudo o que ele abriu). No `plan`, só roda com a cerca: sem
    ela (Linux sem `bwrap`, o Kli já dentro de uma), o `plan` não o roda. Sem tempo-limite do Kli: o limite é do
    runbook e vai na entrada, e o solver para sozinho.
  - **O contrato** (a tabela da 6.4 do desenho): entra `{"problem", "seed", "limit"?}` pelo `stdin`; sai um objeto
    JSON pelo `stdout`, com `status` entre `optimal`, `feasible`, `infeasible` e `limit` (qualquer caixa, guardado em
    minúsculas: o CP-SAT diz `OPTIMAL`), e `solution`, `objective`, `conflict`, `duals` quando houver. Saída que não é
    um objeto, outro `status` ou código diferente de 0 param na linha com o que ele disse (o fim do `stderr`). O
    leitor é estrito de propósito: o solver é um programa, não um modelo.
  - **O lugar dá a forma:** o `check` guarda o tipo do lugar (`Checked.solves`), e o `fit` da atribuição confere a
    resposta. Os campos do contrato que dependem do `status` (`SOMETIMES`) e faltam ficam com o `zero` do tipo; um
    campo que não é do contrato e falta para o runbook (um nome errado no `struct` não vira lista vazia em silêncio).
  - **A semente** é a de um pedido a um modelo no lugar da chamada (`Chance.seeds`, o primeiro número: `seed:…:k:0`),
    e conta em `seeded` (o fim mostra a semente para o `--seed`).
  - **O `conflict` é um conjunto que basta** (as suposições do CP-SAT), não todas as restrições: no lab, o modelo que
    explicou só com ele disse que a sexta estava livre, e o pedido também a tirava. Os exemplos pedem que se explique
    por que essas, sozinhas, já não fecham.
  - **Um solver de exemplo no produto, em TypeScript** (decisão do Alexandre, 06/12/2026): o
    `examples/solvers/mochila.ts` (a mochila, sem dependência, rodada pelo Bun; os obrigatórios, o `infeasible` com o
    `conflict` que basta, a semente nos empates), usado pelo `examples/o-que-cabe.runbook`; o `test/examples.test.ts`
    roda os dois, o runbook pelo contrato e na cerca. Python não entra (skill `kli-stack`): o horário com o CP-SAT fica
    no lab.
- **O replay** (fatia 7, parte 1; Kli 0.23.0; `replay.ts`): `kli run x.runbook --replay [sessão]` e `/runbook x
  --replay [sessão]` seguem o rastro de uma rodada. Decisões do Alexandre (06/12/2026):
  - **o que muda a pasta não roda de novo no trecho devolvido:** `write`, `append`, `bash()`, `check()`, `solve()`, as
    tarefas e o `pulse()` vêm do rastro (o `ReplayEffect`: o código e a saída de um comando; a última mensagem de uma
    tarefa; a resposta do solver). **Só o que lê roda** (`read`, `glob`, `grep`): um arquivo lido que mudou muda a
    pergunta seguinte, e o replay acaba nela. O `sleep()` não espera enquanto segue (`Replay.following`);
  - **no primeiro passo diferente, segue de verdade** (`Replay.take` → `end`, uma vez), e a tela marca a linha com o
    porquê (o evento `replay`). Não há modo que pare ali: quem quer só ver usa o `kli sessions`.
  - **A chave de cada passo** (`Step.key`) é o tipo, o runbook e o que ele foi chamado com: na pergunta, o modelo
    **pedido** (não quem respondeu: a reserva não muda a chave), a conversa de antes (`in t`) e a mensagem exata (`stackPrompt` numa stack, a
    última mensagem do `askMessages` no resto); na tarefa, o modelo e a mensagem; no `write`/`append`, o arquivo e o
    SHA-256 do conteúdo; no `bash()` e no `check()`, o comando; no `solve()`, o solver e a entrada inteira; no
    `pulse()`, a fonte e a hora pedida. Mudou o que um passo recebe? Mude a chave e o `differs`, que diz o porquê.
  - **A rodada segue a semente da outra** (`new Chance(tape.seed, tape.given)`): cada pergunta devolvida avança o
    `Chance.seeds` do lugar dela e soma as `seeds` dela em `seeded`, e o modelo que pensou volta aos `reasoners`
    (`reasoned`). Sem isso, as perguntas depois do fim levariam outras sementes. Por isso `--seed`, `--dry` e
    `--prereg` são recusados com o `--replay`; os argumentos e o `-m` (o `model` do começo) vêm do rastro quando
    não se dá nenhum.
  - **O último passo de uma rodada que acabou em erro,** quando foi ele que falhou (`failure`), é feito de novo; uma
    rodada interrompida acaba onde o rastro acaba, e o `bash()` ou o `check()` que o Esc cortou no meio (`ok: false` no
    rastro, Kli 1.6.2) também é feito de novo. Um `superpose` cujos mundos mudam a pasta acaba o replay (o rastro
    não guarda as cópias). Os runbooks filhos usam o mesmo `Replay` (`child`).
  - **O que foi devolvido não é inferência:** fica fora dos totais, da reserva e das medidas por linha (`decided`
    pula o `measure`; contadas, as respostas da linha dobravam).
  - **Recusas** (`readTape`): uma rodada sem `tape` (de antes da 0.23.0) ou com um maior; um rastro sem conteúdo
    (`"content": false`: o `Trace.write` tira o `replay` junto com o `content`); uma sessão com dois runbooks ao mesmo
    tempo (`overlaps`). A sessão vale pelo id ou pelo começo dele.
  - **Por item** (Kli 0.25.0, decisão do Alexandre): cada passo de um item de um `parallel foreach` leva o lugar dele
    (`Step.item`, da marca `item`), e cada item segue a própria fila (`take(…, item)`); um item que difere acaba só o
    replay dele (`endedFor`: o vazio acaba todos, um lugar acaba os itens dentro dele), e os outros seguem devolvidos.
- **O voto** (fatia 7, parte 2; Kli 0.24.0): cada modelo responde uma vez, **um depois do outro** (como as ordens e as
  amostras; as vagas da parte 3 servem ao `parallel foreach`, e o voto segue em série), e vale a resposta de **mais da metade dos
  modelos**, não dos que responderam: quem não responde no formato não vota e conta contra. Decisões do Alexandre
  (06/12/2026): sem maioria, vale o `??` do marcador, e sem ele o runbook para na linha com os votos; `?? ?forte("…")`
  é o "discordou, sobe", e a pergunta do `??` recebe o mesmo `want` da do voto (num `switch`, uma opção).
  - **Só o que pode ser igual:** sim ou não, `case`, número, `from lista`, a medição conjunta e o `collapse`. O
    `check` recusa um texto, um JSON, o `orders`, o `sample()` e a pergunta de um `superpose`, cada um com o porquê.
  - **A reserva por um modelo que falhou** nunca é um modelo do voto (`voting` no `decideSeeded`): votaria duas vezes.
    O evento `vote` guarda quem respondeu de fato.
  - **O `p()`** é a parcela dos votos (`shares`, como nas ordens), e os `logprobs` não vão (`spreads` falso).
  - **A ordem do lab:** o voto só ajuda entre modelos de acerto parecido (experimento 4: os mais fracos puxaram o
    Flash Lite de 69 para 64 em 70), e votar no mesmo modelo quase não ajuda. Não troque isso por um voto de amostras.
- **O `parallel foreach`** (fatia 7, parte 3; Kli 0.25.0): os itens rodam ao mesmo tempo, até `PARALLEL_MAX` = 64, e
  o laço acaba quando o último acaba. Decisões do Alexandre (06/12/2026), as três recomendadas:
  - **as vagas** (`Slots.in`, uma fila por ordem de chegada): o `"slots"` do servidor na configuração (o `--parallel`
    do llama.cpp), 1 sem ele; um CLI, 1; uma API, `API_SLOTS` = 4, contadas por local (`slotsOf`: a chave é
    `local/provedor` numa máquina e o local numa API). Cada pedido de uma pergunta (`decideSeeded`) e cada `send` de
    uma tarefa entra pelo `inSlot`; uma stack num marcador não espera (os nós vão aos modelos dela). O `kli init` e o
    **f** leem o `total_slots` do `/props` (`serverSlots`; por ssh, o `curl` do `discoveryScript`), e o `kli check`
    avisa quando difere (`slotsOff`). O Ollama não diz: medido em 06/12, o do dia a dia roda com `-np 1` e não ganhou
    nada com 2, e um com `OLLAMA_NUM_PARALLEL=2` foi de 10,6 s para 5,8 s com `"slots": 2` (o executor MLX, do lfm3,
    não ganhou);
  - **acumular, na ordem:** uma variável de fora só aceita `+=`, `-=`, `*=`, `/=`, `++` e `--`. Cada item guarda o que
    somou (`Item.added`, decidido pelo `Frame.item` de quem é a variável) e o Kli aplica na ordem da lista no fim, como
    um `foreach` deixaria; um item que falha para os outros (o primeiro erro aborta o `AbortSignal` dos itens), e nada
    entra. O `check` recusa `=`, um campo ou um índice de fora, ler dentro do laço o que os itens somam, `break`
    (`continue` termina o item), `return`, `superpose`, a troca de `env.root`, `env.mode` e `env.seed`, e chamar uma
    função que faz um desses ou muda uma global (`unparallel`), cada um com o porquê; a execução confere de novo;
  - **as tarefas valem,** na mesma pasta e com a mesma permissão, ocupando a vaga do modelo delas. As permissões que
    os itens pedem ao mesmo tempo vão uma de cada vez (`Workspace.allowed`, a fila `asking`), e um "always" já vale
    para as que esperam;
  - **o estado de cada item** (`line`, `answered`, `env`, o `Workspace`, o modo dado, o mundo, a profundidade) mora no
    `Local` do item, achado pelo `AsyncLocalStorage` (`current`), copiado do de quem o abriu na primeira vez. Não
    guarde estado da rodada num campo do runner sem passar por ele: dois itens o trocariam um do outro. As globais de
    um runbook incluído se preparam uma vez, fora dos itens (`preparing`), e as inferências de uma chamada contam pelo
    `Tally` dela (a diferença de antes e depois contava as dos outros itens);
  - **o lugar do item** (`scope`: `@<runbook>:<linha>:<coluna>:<k>:<j>`, e num laço dentro de outro, somados) entra nos
    sorteios e nas sementes, no replay e na marca `item` do rastro (abaixo).
- **Uma stack num marcador** (`markerStack`) só com uma resposta; a que dá várias para comparar é recusada no `check`
  e na execução. Cada marcador é uma stack nova (cada um é uma inferência própria); o pedido vai numa mensagem só.
- **`grep()` procura o texto como escrito** (`rg -F`): um termo de um modelo (`bash()`) não é um padrão.
- **Um erro de digitação não cria nem apaga uma inferência** (experimento 5 do lab, 30/11/2026: cada erro de um
  caractere nos runbooks que existem, uns 121 mil no código). Sem as regras abaixo, 14 viravam tarefa (todos um `=`
  digitado como `;`: `env.model ; "…";`) e 12 apagavam uma pergunta. Não tire nenhuma sem medir de novo:
  - o parser recusa um texto sozinho depois de um `;` na mesma linha (a tarefa em palavras vai numa linha só dela);
  - o `check` recusa `("…")` como valor (`paren` no nó de texto: um `?` apagado), uma tarefa onde vai sim ou não, um
    dos `case`, um número ou JSON (um `?` digitado como `!`), e uma pergunta sozinha numa linha, cuja resposta não vai
    para lugar nenhum (um `!` digitado como `?`).

  Sobram o `?` e o `!` trocados onde vai um texto, em que os dois valem.
- **Um nome de runbook com algo colado depois** (`kli run x.runbookcd …`, duas linhas de comando juntas no terminal)
  para no `args.ts` com `runbook not found`, e não vira pedido a um modelo (03/12/2026, Kli 0.11.1). Uma frase sem
  `.runbook` (`kli run the tests`) segue sendo pedido. A guarda é só do `.runbook`: com `.rb` no meio, a palavra é do
  Ruby tantas vezes (`kli run spec/x_spec.rb:12`) que segue sendo pedido.

## 5. Rastro

- **`runbook`** no começo (nome, arquivo, argumentos e a semente mestra, 64 hex, **desde a primeira fatia**, para o
  replay valer sempre; `given` quando veio do `--seed`) e no fim (ok, interrompido ou o erro com a linha; a semente de
  que os sorteios e as respostas com semente vieram, e quantos foram, `draws` e `seeded`; o `return` no `content`).
  Desde a 0.23.0, o do começo traz `tape: 1` (`TAPE`, a forma dos passos para o replay), o `model` do `-m` e, num
  replay, `replays` com a sessão seguida; o do fim, `replayed` (quantos passos vieram do rastro).
- **`replay`** em cada passo que um replay devolve (`ReplayAnswer` no `decide`: o modelo pedido, o valor lido, a
  distribuição e `reasoned`; `{ model, text }` no `task`; `ReplayEffect` no `tool` de `write`, `append`, `bash()` e
  `check()`: a chave e o código e a saída), `asked` no `pulse` do NIST, e `replayed` no evento que veio do rastro. O
  evento **`replay`** diz onde o replay acabou (`of`, `replayed`, `why`, com a linha). A tela mostra `↺ replayed` no
  lugar do tempo.
- **`pulse`** por pulso (o do `pulse()`, com a linha; ou o do pré-registro, logo depois do `runbook` do começo, que
  então traz o `prereg` com o arquivo e o SHA-256): o pulso inteiro como foi conferido (fonte, cadeia, número, hora,
  saída, status, certificado e o `uri` no NIST), para qualquer um conferir de novo. O de uma fonte física tem `url` no
  lugar do `uri` (é assim que os dois se distinguem): o nome, a hora, os 32 bytes (`output`), a `health` (cada
  verificação, com `ok` e `detail`) e a `quality` (os testes), quando veio. O que falhou antes de um `??` tem
  `failed` (o porquê, com a fonte e o endereço) e nenhum `output`; o do `pulse("system")` tem só o `source` e o
  `output`.
- **`seed`** quando um `env.seed` troca a semente (com a linha), e `ignored` quando o `--seed` ou o `--prereg` a manteve. Os sorteios
  em si não vão para o rastro: a semente basta para refazê-los. O `response` leva a `seed` com que o pedido foi, e o
  `decide` as `seeds` das respostas dele. O fim do `kli run` e do `/runbook` mostra a semente inteira quando houve
  sorteio ou resposta com semente (`seedLine`), para o `--seed`.
- **`orders`** por pergunta em várias ordens (as respostas, os lugares, o valor, a parcela, `tie` e `default`), depois
  dos `decide` de cada ordem; a tela diz `the 4 orders agreed` ou `3 of 4 orders · the place decided some`.
- **`design`** por desenho gerado (o nome, o jeito, os fatores, `cases`, `product`, `repeat`, `runs`, os níveis de
  cada caso em `levels` e a ordem das rodadas em `order`, pares `[caso, repetição]`): os casos se auditam sem refazer
  os sorteios. A tela: `L7 design d → 12 cases · pairwise of …, 48 combinations · × 5 = 60 runs · in the order the
  seed drew`.
- **`analysis`** por `analyze()` (a `Analysis` inteira: o resultado, o tipo, o desenho, o todo, cada fator com os
  níveis e o teste, e os pares examinados e os que se afastam). A tela: `L23 analyze certos over d → 83% of 24 (95%:
  64–93%) · intencao p 0.0024 · … · 4 of 25 pairs apart` (`analysisSummary`, também no `kli sessions`).
- **`solve`** por `solve()` (o solver, o comando, a cerca, a semente, o limite, o código de saída, o tempo, o `status`,
  o `objective`, o `error`; e, inteiros, o `input` que foi e o `output` que voltou, com o fim do `stderr` em
  `errors`): o plano se confere e o solver se roda de novo com eles. A tela é uma linha de ferramenta: `Solve(horario)
  ⎿ optimal · seed 1274478558 · 0.4s`.
- **`vote`** por voto, depois dos `decide` dele (cada um com `vote: [i, n]`): os modelos que responderam (a reserva no
  lugar de um que falhou), o que cada um disse (`null`: nada no formato), o `value` e a `share`; sem `value`, não houve
  maioria, e `default` quando o `??` decidiu (a pergunta do `??` vem depois, no rastro e na tela). A tela: `→ yes · the
  3 votes agreed`, `→ horario · 2 of 3 votes`, `→ no majority of 2 (atendimento 1, horario 1) · the ?? decides`.
- **`item`** em cada evento de um item de um `parallel foreach` (o lugar dele, `@t:4:5:1:3`), e **`parallel`** no fim
  do laço (`name`, `items`, `most`, o máximo de pedidos de uma vez que o `Slots.watch` viu, e `ms`). A tela: `L7
  parallel foreach n · 8 items`, `L8 [3/8] ?("…") → yes` (o `inItem` do evento), `● [2/3] Write(owl.txt)` e `→ 8 items
  · at most 2 requests at once · 3.6s`; a árvore do `/runbook`, `├ parallel foreach n 5/8 ended · 2 running`; o `kli
  sessions`, `[item 3]` (`3.2` num laço dentro de outro).
- **`world`** por mundo de um `superpose` (o caso, `ok`, o tempo, as variáveis, os arquivos mudados, acrescentados e
  apagados, o `.patch`, o erro) e **`collapse`** (os mundos, o escolhido, `by: "judge" | "alone"`, os aplicados).
- **A incerteza no `decide`:** `p`, `spread` (cada resposta, seis casas) e `mass` (quanto da primeira palavra foi para
  as respostas) quando o runbook lê a distribuição, ou `unread` com o motivo; `temperature` acima de 0; `sample` numa
  amostra. A linha da tela mostra `p 0.52` e `sample 3/30`.
- **`decide`** por marcador: a linha (marca `line`), o tipo, quem respondeu, o tempo, o valor (um texto não: vai o
  tamanho, e o texto está no `response`), `retried`, `default` (o `??`), o motivo, e no `content` a **mensagem exata**
  que o modelo recebeu, com os valores. Sem ela, não se audita nem se repete uma decisão.
- **`thread` e `turns`** no `decide` de uma pergunta com `in t`: o nome e quantos turnos foram antes dela.
- **`decide` de JSON:** `token` é `json list<D>`, e vai `items` (quantos itens; um objeto conta 1) no lugar do valor;
  com `think`, vai `think: "cot" | "own"`.
- **`task`** por tarefa: o modelo, o tempo, os passos, os arquivos que mudou (`changed`, dos Write e Edit que deram
  certo), o tamanho da última mensagem e, no `content`, a mensagem que o modelo recebeu.
- **`fallbackOf`** no `decide` e no `task` que a reserva respondeu: o modelo pedido, que falhou. O
  `RunbookResult.fallbacks` conta quantos, a linha mostra `qwen3:4b (fallback of sonnet)` em amarelo (`answeredBy`) e
  o rodapé `N answered by the fallback`. A reserva depois do runbook vai no rastro com as marcas `runbook` e `rescue`.
- **Medidas por linha** (`LineMeasure`, `measure`): cada linha que perguntou, fez uma tarefa ou chamou um runbook,
  com execuções, tempo, tokens, custo, as respostas e quantas vezes cada uma (sim ou não como `yes`/`no`; texto e
  JSON pelo tipo), os pedidos de novo e os `??`. A linha de uma chamada a outro runbook não tem respostas: tem
  `inferences`, as que ele fez ao todo (contadas como resposta, uma chamada sem nenhuma aparecia como
  "0 inferences 1"). Vão no `RunbookResult.lines` e no evento `runbook` do fim (`lines`);
  a tela as mostra (`measuresRows`) no `kli run`, no `/runbook` e no `kli sessions`.
- **`print`**, e os `prompt`, `request`, `response` e `tool` (também os da tarefa e os da stack de um marcador) com as
  marcas `runbook` e `line`; um runbook incluído marca com o nome dele e as linhas dele.
- **Eventos da tela** (`RunbookEvent`): `loop` (a volta de um `foreach`, para a árvore do `/runbook`; o `kli run` não
  imprime) e `call` (outro runbook começou ou acabou); o de um runbook filho leva `runbook`, e a linha sai como
  `achar-codigo:L7`. O `Trace.tagged()` devolve um rastro que se marca de novo, e é ele que a stack recebe.
- **Evento novo** entra no `TraceEvent` e no `describeEvent` do `kli sessions` (o typecheck cobra).

- **A página do `/tracker` lê esses eventos** (`src/core/turns.ts`, `Mark`; Kli 1.9.0): o `decide`, o `task`, o `vote`,
  o `orders` e o `prompt` de uma tarefa viram as perguntas e tarefas de cada linha. O texto da pergunta e os valores
  saem da mensagem exata (`<var>`, `<question>`): mudou o formato do pedido no `ask.ts`, mude o `questionIn`, o
  `givenIn` e o `taskIn` junto. Um runbook incluído marca com o nome dele e não tem evento de começo: o turno é o da
  rodada em andamento (`runOf`).

## 6. Fatias

Feitas: a primeira (núcleo, `kli run`, `--dry`; Kli 0.4.0), a segunda (tarefas `!("…")`, skills, JSON, `think` e a
stack como `model`; Kli 0.5.0), a terceira (`#include` de runbooks, `run()`, `from lista`, `/runbook` na tela e as
medidas por linha; Kli 0.6.0) e a quarta (a linha livre, entre aspas, e o que um erro de digitação faz de um marcador;
Kli 0.8.0). Da quinta (incerteza e sorte), as seis partes estão feitas: os sorteios, o `env.seed` e o `--seed` (Kli
0.13.0), a semente de cada pedido a um modelo (Kli 0.14.0), o `p()`, a entropia e as amostras (Kli 0.15.0), e o
pulso do NIST e o pré-registro (Kli 0.16.0); a parte 5, as ordens, a medição conjunta, o `superpose`/`collapse` e o
`chi2()` (Kli 0.17.0); a parte 6, a fonte física (`rfentropy`), declarada na configuração (`"entropy": { … }`; Kli
0.18.0). Com ela, a quinta fatia está completa. Da sexta (o motor combinatório), a parte 1, os fatores e os desenhos
(Kli 0.20.0), a parte 2, a análise por nível e por par (Kli 0.21.0), e a parte 3, o solver da configuração (Kli
0.22.0). Com ela, a sexta fatia está completa. Da sétima, a parte 1, o replay (Kli 0.23.0), a parte 2, o voto (Kli
0.24.0), e a parte 3, o `parallel foreach` com as vagas de cada servidor (Kli 0.25.0). Com ela, a sétima fatia está
completa. Na interface, o editor (Kli 0.9.0, seção 7) e o
runbookbuilder (Kli 0.10.0, seção 8) estão feitos, a página dele no VS Code (Kli 0.26.0, seção 8), o `kli dap`
(Kli 0.27.0, seção 9) e o chat ligado ao editor (Kli 0.28.0, skill `kli-ferramentas`, seção 8). Com ele, as cinco
partes da interface estão feitas.

O que a segunda fatia deixou de fora, por falta do que o Kli sabe de um modelo: o modelo de 2B ou menos sem exemplos e
sem skill (o tamanho), o raciocínio próprio de quem tem chave (o qwen3 com `think`), e a versão compacta de uma skill.

Decisões do desenho que já valem para as próximas (medidas no lab):

- **O Kli é o intérprete** (03/12, 30 logs de CI): pelo Kli, um modelo barato acertou as contas todas as vezes e só
  errou o julgamento de 1 ou 2 itens. O mesmo modelo como intérprete do runbook inteiro errou metade e as próprias
  contas, e um de fronteira acertou por 8 vezes o custo, sem rastro por decisão. Não troque a estrutura do Kli por um
  pedido com o runbook inteiro.
- **Skill nas decisões:** nas tarefas e no que o `env.model` escreve; nas decisões do `env.decide`, só quando pedida e
  só a seção que interessa. Modelo de 2B ou menos, nenhuma.
- **`env.decide` de 7B para cima**, e nunca um CLI (2 a 6 s e 3 a 15 mil tokens por decisão).
- **Opções de `from lista` embaralhadas pela semente;** numa escolha sem resposta certa, várias ordens.
- **O replay lê o rastro,** não pergunta de novo: nem a mesma semente refaz todas as respostas.
- **Sem saída imposta pelo servidor** (JSON schema): neutra no acerto e nem todo servidor aceita.

## 7. No editor (Kli 0.9.0, kli#10)

- **Um motor só** (`lang.ts`), sobre o `parseRunbook` e o `checkRunbook` do `--dry` (com o `runbookChecks` da pasta
  do runbook): o editor mostra o que o `kli run` veria. Regra nova da linguagem não se escreve no editor. O núcleo não
  sabe de protocolo: o `lang.ts` fala em offsets do texto e em `Span`; o `lsp.ts` converte.
- **Posições em UTF-16**, como o protocolo e o JavaScript contam (`positionEncoding: "utf-16"`): não converta para
  bytes nem para pontos de código. O teste confere com acento e emoji.
- **Um problema de um runbook incluído** aparece no `#include` dele (`arquivo:linha: mensagem`). Um incluído aberto
  no editor vale como está na tela (`read` do `LspServer`); a cada mudança, todo runbook aberto é conferido de novo.
- **Os modelos do completar** vêm da configuração, sem rede (`configModels`: o padrão de cada provedor, o começo
  `local/provedor/`, o `model` e o da triagem). Não chame os servidores no editor.
- **Sem configuração**, o `kli lsp` ainda lê e confere o texto (não os modelos nem as stacks) e avisa uma vez
  (`window/showMessage`). O `args.ts` aceita os argumentos que o cliente põe depois de `lsp` (`--stdio`).
- **As lentes** são a última rodada no rastro (`lastRun`): o evento `runbook` do começo guarda o arquivo relativo a
  onde rodou, e o caminho tem de terminar nele. Cada sessão é lida uma vez por `mtime`. O servidor vigia a pasta das
  sessões e pede `workspace/codeLens/refresh` quando o editor aceita.
- **As cores:** o texto de uma pergunta (`question`) e o de uma tarefa (`task`), o de um marcador e o de um texto
  sozinho, à parte do texto comum. A gramática TextMate pinta os marcadores explícitos; o texto sozinho, só o servidor
  sabe (cores semânticas), e a extensão liga `question` e `task` a escopos que os temas pintam (`semanticTokenScopes`).
  Na gramática, fronteira de palavra é `(?<![\p{L}\p{N}_])…(?![\p{L}\p{N}_])`, não `\b`, que no JavaScript é só
  ASCII. O voto tem a regra `vote`, antes da `question`: o `?[`, os modelos (variáveis) e as vírgulas, e o texto
  pintado como o de uma pergunta. O hover de um voto diz os modelos e a regra da maioria (`pointModels`).
- **Run, Dry e Replay são uma task** (`vscode.Task` com `ShellExecution`, tipo `kli` nos `taskDefinitions`), nunca
  texto digitado num terminal (`sendText`): o texto se juntava ao que estava no prompt, e duas linhas viraram uma que
  foi a um modelo como pedido (03/12/2026). A linha de cada um sai do `kliCommand` (`command.ts`, puro e testado no
  `test/vscode.test.ts`), com cada valor entre aspas de shell. **O F5 é do VS Code** desde a 0.27.0: depura com o
  `kli dap` (seção 9), e o Ctrl+F5 roda sem parar; até a 0.26.0, um atalho da extensão fazia dele o Run.
- **Replay** (`kli.runbook.replay`, Kli 0.26.0): uma caixa pede a sessão (vazia, a última rodada do runbook) e só
  aceita o que começa como um id (`SESSION_ID`, como o `SESSION` do `args.ts`); a linha é `kli run <arquivo> --replay
  [sessão]` com o `--permission-mode` do Run, porque depois do primeiro passo diferente o runbook roda de verdade. Os
  argumentos vêm do rastro: não se perguntam. Mudou o formato do id ou do `--replay`? Mude o `command.ts` junto.
- **Open runbook builder** (`kli.runbook.builder`, Kli 0.26.0) abre a página do runbookbuilder num painel (seção 8,
  "No VS Code"): o botão no título de um runbook, o menu do Explorer sobre um runbook (`resourceExtname == .runbook
  || resourceLangId == runbook`) e a paleta.
- **O `.rb` no VS Code** (Kli 1.3.0): o manifesto toma só o `**/runbooks/*.rb` (`filenamePatterns`); o resto dos `.rb`
  é do Ruby, e a extensão faz runbook, ao abrir, o que tiver `looksLikeRunbook` (importado do `parser.ts`: a regra é do
  núcleo). A troca de linguagem fecha e abre o documento no mesmo turno: um `.rb` que fecha como runbook e abre como
  outra coisa foi devolvido pela pessoa, e fica (`givenBack`).
- **A extensão acorda com o VS Code** (`onStartupFinished`, Kli 0.28.0), porque a ligação com o `kli` do terminal
  precisa da trava antes de um runbook aberto; o `kli lsp` só sobe no primeiro runbook aberto (`startLanguage`), e
  quem não abre runbook não paga um servidor de linguagem. O teste confere o manifesto; o resto, só o VS Code de verdade.
- **A extensão é fina** e não tem regra de linguagem. Dependências só dela, aprovadas em 29/11: `vscode-languageclient`
  (empacotado no `.vsix`, com as dele: MIT, ISC, BlueOak) e `@types/vscode`. Mudar isso é decisão do Alexandre (skill
  `kli-stack`). A versão é a do Kli, e o `scripts/vsix.ts` recusa se não for.
- **O `.vsix` é montado à mão** (`scripts/vsix.ts`: `Bun.build` em CommonJS com `vscode` de fora, os dois manifestos e
  o `zip`), sem ferramenta de empacotamento; o `bun run release` o põe no `SHA256SUMS`.
- **Conferir de verdade** (mudou o motor, o servidor ou a extensão):
  - `bun install --cwd editors/vscode` e `bun run vsix`; `code --extensions-dir <rascunho> --user-data-dir <rascunho>
    --install-extension dist/release/kli-runbook-<v>.vsix` mostra se o VS Code aceita o pacote;
  - o teste dentro do VS Code: o executável direto (`/Applications/Visual Studio
    Code.app/Contents/MacOS/Code`), porque o `code` desta sessão não sobe o aplicativo, com `--extensionDevelopmentPath`
    (o `.vsix` aberto), `--extensionTestsPath` (um script que chama `vscode.executeHoverProvider`,
    `executeCompletionItemProvider`, `executeDefinitionProvider`, `executeCodeLensProvider`,
    `provideDocumentSemanticTokens` e lê `languages.getDiagnostics`) e `kli.path` apontando para um binário da branch
    compilado no rascunho. A pasta de `--user-data-dir` precisa de um caminho curto: com mais de 103 caracteres no
    socket, o VS Code não abre (30/11/2026);
  - a gramática no motor do VS Code: `vscode-textmate` e `vscode-oniguruma` instalados no rascunho (não no repositório),
    tokenizando os `examples/*.runbook`.

## 8. O runbookbuilder (Kli 0.10.0, kli#11)

- **O arquivo é a verdade.** A página só lê e grava `.runbook` e `.rb` da pasta do `kli` (fora `node_modules`, `.git`,
  `dist`), de `~/.kli/runbooks` e o arquivo aberto (`fileOf`, `allowed`); na lista, um `.rb` fora de `runbooks/` só
  entra com `looksLikeRunbook` (`runbookHere`), para um projeto Ruby não virar uma lista de runbooks; gravar deixa o anterior em `.bak`, cria a
  pasta que faltar (`runbooks/` de um novo) e recusa com 409 se o arquivo mudou por fora desde que a página o leu
  (o `mtime`). A página nunca grava por cima sem a pessoa escolher.
- **O motor é o mesmo do `kli lsp`** (`analyze`, `complete`, `hover`, `definition`, `lastRun`, `highlights`), com o
  `langContext` da pasta de cada arquivo. Regra da linguagem não se escreve na página.
- **O voto na página:** o sinal `?[a, b]` é um `QuestionSign` só na gramática Lezer; o fluxo diz `bool · a vote of a,
  b` e "Ask" experimenta nos modelos do voto (`pointModels`, o `models` do ponto).
- **A gramática Lezer** (`page/runbook.grammar`) é frouxa de propósito: cores, dobrar, casar parênteses enquanto se
  digita; quem confere é o servidor. Os textos ficam num `@skip {}` (os espaços de dentro são do texto). Mudou a
  gramática, `bun run grammar`: o `runbook-parser.ts` gerado vai no repositório, e o teste confere que ele é o que a
  gramática gera. O texto sozinho que vira pergunta ou tarefa só o servidor sabe: vai como marca (`cm-question`,
  `cm-task`) pela análise.
- **Uma análise por mudança** (250 ms depois da última tecla): os problemas (`setDiagnostics`), as marcas, as lentes,
  os pontos, o fluxo e os argumentos do `main` vêm juntos de `/api/analyze`.
- **O fluxo** (`flow.ts`) é uma vista, puro e testado fora do React: colunas e linhas, os ramos lado a lado, as voltas
  tracejadas, o caminho que pula um ramo ou sai de um laço contornando pela coluna ao lado (`pass`, um ponto no alto e
  outro embaixo), o código sem modelo num nó só por trecho. A página abre pelo começo, legível (zoom de 0,75 a 1).
- **Experimentar uma pergunta** (`/api/try`) monta o `AskRequest` do marcador com os valores da página (os blocos
  `<var>`, os `ex(…)`, as skills `for decisions`, o `think`) e chama o `decide` do `kli run`: nada de pedido próprio
  da página. Até 6 modelos em paralelo; uma stack se experimenta no stackbuilder. Os valores da última chamada real
  vêm do rastro (`lastAsked`, os `<var>` do `content` do `decide`). O "→ ex()" só com um valor citado (o `check`
  cobra), e um texto sozinho vira o marcador para receber o exemplo.
- **Rodar** (`/api/run`) é o `RunbookRunner` com o texto do editor, o `Workspace` da pasta e o modo da página; sem
  ninguém para perguntar (`alone`), como o `kli run`. Vai em NDJSON, com `tick` a cada 5 s; parar é abortar o fetch.
  O rastro é `surface: builder`, um por página.
- **O adeus** (Kli 1.8.1): o mesmo do stackbuilder (skill `kli-stacks`, seção 3b): salvo, a página se fecha com o Kli; com
  mudanças, fica e oferece copiar o texto. Dentro de um quadro (`embedded`) ela não escuta: a extensão fecha o painel.
- **No VS Code** (Kli 0.26.0): a mesma página num painel, uma interface só em dois lugares. Regras:
  - **`kli runbookbuilder --json`** é o modo de quem abre por programa: o endereço numa linha de JSON (`{"url",
    "root"}`), sem navegador, e o servidor para quando a entrada fecha (e com SIGINT/SIGTERM), como o `kli lsp`. A
    extensão o roda na pasta do workspace com a entrada em pipe e nunca a fecha: um VS Code que cai não deixa
    servidor. O teste do binário compilado confere as duas coisas.
  - **Um painel e um servidor por pasta** (`builders` no `extension.ts`); outro runbook da pasta vai pela mensagem
    `kli-open`, que a página trata como o clique na lista (`choose`, que pergunta se há mudanças não salvas). Fechar o
    painel mata o servidor; o servidor que cai fecha o painel com a mensagem. `retainContextWhenHidden`, para a aba
    escondida não perder o que não foi salvo.
  - **O painel volta com o VS Code:** `registerWebviewPanelSerializer(PANEL, …)` e, no manifesto, `activationEvents:
    ["onWebviewPanel:kli.runbookBuilder"]` (sem ele, a extensão não acorda para restaurar o painel). O estado é
    `{folder, file}` (`BuilderState`): o script do painel o grava com `setState`, e a página diz o runbook que abriu
    pela mensagem `kli-file` (no `open`), que o script só aceita do próprio quadro. O `restoreBuilder` sobe um servidor
    novo; uma pasta que sumiu, ou que já tem painel, fecha o painel restaurado, e um runbook que sumiu fica de fora. O
    que não foi salvo na página não volta: ela não guarda rascunho.
  - **A webview só tem o `iframe`** (`builderPage` no `editors/vscode/src/builder.ts`, puro e testado no
    `test/vscode.test.ts`): a política deixa entrar o quadro daquela origem e o script do painel (por `nonce`), e o
    script só repassa à página, e só à origem dela, o que a extensão diz. A origem vem do `env.asExternalUri` sobre
    `http://127.0.0.1:<porta>/` (o encaminhamento de uma pasta remota é um `localhost`, e a conferência do `Host`
    continua); o caminho e a busca se montam à mão (`frameAddress`), porque o `Uri` do VS Code codifica de novo a
    busca.
  - **O tema:** `theme=dark|light` no endereço e a mensagem `kli-theme` quando o VS Code troca (`themeOf` do
    `ColorThemeKind`). A página não repete as cores escuras: `applyTheme` troca o `media` das regras
    `@media (prefers-color-scheme: dark)` que já existem (`all`, `not all` ou de volta ao do sistema). Só vale com a
    página dentro de um quadro (`embedded`), e o tema pedido segue no endereço (`askedTheme`). Uma cor escura nova vai
    nesse `@media`, e não noutro seletor.
  - **As teclas:** o Chromium dá a tecla à página primeiro; o que o CodeMirror usa (Cmd/Ctrl+S, Z, A) fica nela, e o
    resto vai aos atalhos do menu do VS Code. Copiar, recortar e colar funcionam no macOS porque o menu Editar do VS
    Code usa os papéis nativos `copy`, `cut` e `paste`, que agem no quadro com o foco (conferido no código do VS Code
    1.148). Não troque o `iframe` por outra montagem sem conferir isso de novo.
  - **A largura de um painel:** abaixo de 1100 px a lista e o painel da direita estreitam, e abaixo de 900 px o painel
    da direita desce para baixo do editor (`style.css`); vale também no navegador.
  - **Conferir de verdade:** o VS Code pelo executável (seção 7), com `--remote-debugging-port`, o `.vsix` aberto em
    `--extensionDevelopmentPath`, um `--extensionTestsPath` que abre o runbook, chama `kli.runbook.builder` e obedece
    a comandos num arquivo (trocar o tema, abrir outro runbook), e o protocolo de depuração: o alvo `iframe` da página
    (`http://127.0.0.1:…`) para ler a tela e digitar, e o alvo `page` do workbench para a foto. Os comandos de edição
    (`Input.dispatchKeyEvent` com `commands: ["copy"]`) fazem o que os papéis do menu fazem, mas mexem na área de
    transferência de quem desenvolve. Para a volta do painel: `workbench.action.reloadWindow`, e fechar e abrir o VS
    Code com o mesmo `--user-data-dir`; confira que o servidor antigo saiu (`pgrep -f "runbookbuilder --json"`). Para
    o Replay, a caixa de entrada é do workbench: digite pelo alvo `page` dele. O Remote - SSH não foi conferido
    (0.26.0).
- **Conferir de verdade** (skill `kli-entrega`): o binário compilado, `kli runbookbuilder` numa cópia de uma pasta
  com `KLI_CONFIG` de rascunho e um `open` falso no PATH, e o Chrome sem janela pelo protocolo de depuração (abrir,
  esperar `.cm-editor`, clicar num nó do fluxo, "Values of the last run", "Ask", criar e rodar um runbook, fotografar
  no claro e no escuro). O `--user-data-dir` do Chrome também precisa de caminho curto.

## 9. O depurador (Kli 0.27.0)

- **O núcleo não sabe de protocolo:** o `Debugger` (`debug.ts`) fala em threads (o `scope` do item: `""` é a rodada,
  `@t:4:5:1:2` um item), frames, paradas e alvos; o `dap.ts` converte (as linhas e colunas pela base do `initialize`,
  os ids das threads e dos frames, as referências das variáveis). O runner só chama ganchos, e só com `o.debug`: sem
  depurador, nada muda (o `once` devolve como antes, e o `exec` só embrulha).
- **Onde ele para:** o `exec` chama `debug.statement` antes de cada instrução que não é bloco, e o `statementLines` dá
  as mesmas linhas aos breakpoints: mudou onde o `exec` para, mude o `statementLines` junto. Um breakpoint numa linha
  sem instrução vai para a próxima que tem. O passo vai pela profundidade (`in`, `next`, `out`), e uma pergunta conta
  um a mais que a instrução dela: o F10 no pedido vai à resposta, e o F10 numa instrução passa por cima das perguntas.
- **Uma parada segura todas as threads:** as outras esperam no `gate`, e a conferência e a parada vêm sem `await` no
  meio (`while (this.held || this.aborted) await this.gate()`). Com o `await this.gate()` sozinho, dois itens que
  chegavam juntos paravam um por cima do outro, e a rodada travava (o teste do `parallel foreach` pegou).
- **A resposta do protocolo sai antes do que ela causa** (o `after` do `DapServer`): `continue`, `next`, `stepIn` e
  `stepOut` soltam a rodada depois da resposta; o `initialized` vem depois do `initialize`, a rodada depois do
  `configurationDone`, a volta no tempo depois do `stepBack`, e a saída depois do `disconnect`, quando a saída padrão
  esvaziou (um pipe escreve depois).
- **A pergunta:** duas paradas (`marker`, com `ask` e `answered`) e o `DebugMarker` com as mensagens exatas
  (`askMessages`, ou o `stackPrompt` numa stack). **Os `logprobs` vão com o depurador** (`spreads` é `checked.spreads
  || !!o.debug`), mesmo sem `p()` no runbook: o P é o que se quer ver ali. No Ctrl+F5 (`noDebug`) não há depurador e
  não vão.
- **Forçar:** o `force` confere com o `readAnswer` do token e guarda; o `forced()` do runner monta a `Decision`
  (`forced: "instead"` quando nenhum modelo foi perguntado, `"over"` por cima da resposta, com os custos dela) e acaba
  um replay que estiver seguindo. Fica fora das medidas da linha; os totais contam o que foi pedido de fato. A linha
  da tela, o `kli sessions` e a contagem da árvore distinguem os dois, e o replay devolve o `forced`. **Só a resposta
  se troca** (07/12/2026): as outras variáveis são o que o runbook fez das respostas, e o `setVariable` as recusa.
- **Voltar no tempo:** o `back()` acha o alvo, `{thread, n}`, onde `n` é o número da instrução na história da thread.
  O `dap.ts` acaba a rodada (`superseded`), lê o rastro da mesma sessão (`readTape` com o id do `Trace`) e roda de
  novo com `replay` e `target`. Até o alvo ele não para nem mostra nada (`travelling`; só os eventos `replay`), e o
  `real()` para antes de um passo que não veio do rastro: uma pergunta, uma tarefa, `write`/`append`/`bash()`/
  `check()` (pelo `effect`), um pulso e o solver. Um passo novo que rode de verdade (um efeito) precisa do `real()`
  antes. Os arquivos não voltam. Sem o conteúdo no rastro (`"content": false`), é recusado.
- **Os caminhos:** o `program` e o `cwd` ficam como o editor os deu, porque o rastro guarda o arquivo relativo ao
  `Workspace`, e o editor abre o caminho do frame. O `fileKey` (o `realpath`) serve só para casar os breakpoints: no
  macOS, `/tmp` e `/private/tmp` são o mesmo arquivo.
- **Sem a reserva:** o `kli dap` para no erro (`exception`, uma vez: o `failed` guarda num `WeakSet`, e o `same` marca
  o mesmo erro reescrito ao subir de um runbook incluído), e quem depura o vê.
- **O console e o hover leem nomes, não expressões** (`PATH` no `dap.ts`: `x`, `x.campo`, `x[0]`, `env.model`):
  nada roda fora do lugar.
- **A extensão:** a configuração vazia do F5 (sem `launch.json`) vira o runbook aberto no `resolveDebugConfiguration`,
  com os argumentos perguntados como no Run (`argsOf` do `command.ts`: as aspas guardam os espaços); o
  `resolveDebugConfigurationWithSubstitutedVariables` salva o arquivo e põe o `cwd` e o `permissionMode`; o
  `DebugAdapterExecutable` é o `kli dap` no `cwd`. No manifesto: `breakpoints`, `debuggers` (o tipo `kli`) e os
  `activationEvents` `onDebugResolve:kli` e `onDebugDynamicConfigurations:kli`; sem `keybindings`. O teste confere que
  as propriedades do `launch` no manifesto são as do `Launch` do `dap.ts`.
- **Conferir de verdade:** como na seção 8 (o executável, `--extensionTestsPath`), com um `DebugAdapterTracker` no
  script que grava as mensagens e os comandos `workbench.action.debug.*` (`start`, `run`, `stepInto`, `stepBack`…).
  A caixa dos argumentos não recebe o comando `type` do VS Code: escreva pelo `Input.insertText` no alvo `page` e
  confirme com um `keydown` de Enter (o `char` do Enter cai no editor e acrescenta uma linha). O breakpoint vai pelo
  `vscode.debug.addBreakpoints`, e forçar é o duplo clique no valor (`.debug-variables`). O `read error` do `onError`
  no fim é o aviso do VS Code quando a saída do adaptador fecha, e vem com todo adaptador. Outros editores não foram
  conferidos (0.27.0).
