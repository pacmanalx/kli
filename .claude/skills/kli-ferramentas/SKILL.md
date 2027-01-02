---
name: kli-ferramentas
description: As regras das ferramentas do Kli (Read, Glob, Grep, Write, Edit, Bash, BashOutput, KillBash, Diagnostics), dos servidores MCP, da permissão, dos comandos, do !comando, das instruções AGENTS.md/CLAUDE.md, dos CLIs como agentes e do editor ligado (/ide, KLI_IDE) e da menção com @. Use antes de mexer em tools.ts, shell.ts, jobs.ts, instructions.ts, shell-mode.ts, permission.ts, editor.ts, src/core/mcp/, elicit-view.ts, mcp-view.ts, mcp-command.ts, mentions.ts, mention-menu.ts ou nos presets e leitores dos CLIs, e sempre que for liberar, afrouxar ou endurecer uma permissão.
---

# Kli · Ferramentas e permissão

A régua é o Claude Code (skill `kli-produto`). As regras de permissão abaixo só se afrouxam com o Alexandre.

## 1. Quem faz o quê

O modelo só pede; quem executa é o Kli, nesta máquina, na pasta onde o `kli` roda (o `Workspace`). Vale mesmo quando o
modelo está em outra máquina. O laço vai até o modelo responder só com texto, **sem teto de passos nem de tempo**
(decisão do Alexandre, 03/11/2026: "todo modelo deve rodar sem tempos limites, até que termine ou o usuário
interrompa com ESC"). Só o Esc para: os pedidos sem resposta ganham "Not run", e a pergunta sai da conversa. Não
ponha de volta um teto, um aviso de "faltam N" nem um relógio no laço. Cada ferramenta
aparece na tela (`● Write(soma.py)` e `⎿ Wrote 16 lines to soma.py`, com a diferença) e vai para o rastro (`tool`).

## 2. As ferramentas

O nome, os parâmetros e o resumo seguem o Claude Code:

| Ferramenta | Regra |
|---|---|
| **Read** | linhas numeradas (`cat -n`), `offset`/`limit`, 2000 linhas por vez; diz quanto falta |
| **Glob** | arquivos e pastas (pastas com `/` no fim), sem `node_modules` nem `.git`; resumo `Found 2 files and 1 folder`. Anda pelas pastas com o `walkGlob` (`src/core/glob.ts`), nunca com o `scan` do `Bun.Glob`, que acaba com erro e sem nada na primeira pasta sem permissão de leitura: essa é pulada e dita ao modelo (`skipped`). O `test/tools.test.ts` compara as regras com as do Bun |
| **Grep** | usa o `rg`. O código 2 dele não é sempre falha: se os únicos erros são de permissão (`os error 13` ou `1`), o que ele achou vale, e o que ficou de fora é dito como no Glob |
| **Write** | um arquivo que já existe só é gravado depois de lido na sessão |
| **Edit** | o `old_string` aparece uma vez só, ou é preciso `replace_all`; também exige leitura antes. Nunca aplica um trecho aproximado: se só os espaços diferem e há um lugar só assim, o erro traz as linhas exatas (`sameButSpaces`) |
| **Bash** | `bash -c` na pasta; limite de 120 s, até 600 s se o modelo pedir; saída ao vivo |
| **BashOutput** e **KillBash** | o que é novo de um comando em segundo plano (`b1`), e parar esse comando |
| **Diagnostics** | os problemas que o editor ligado mostra (erros e avisos dos servidores de linguagem dele), de um arquivo ou da pasta; só é oferecida com um editor ligado (seção 8), também no plan; um arquivo fora da pasta pede, como o Read |

O prompt de sistema diz para usar ferramentas só quando o pedido é sobre os arquivos da pasta ou precisa de um
comando, e para escrever textos direto na resposta. Sem isso, o `qwen2.5-7b` mandou um texto por `echo` 9 vezes
(31/10/2026). Mudou essa frase? Meça de novo com modelos pequenos.

Ferramenta nova entra em `TOOL_SPECS` e no `run`, com resumo, teste em `test/tools.test.ts` e uma linha no
`docs/kli.md`.

## 3. Permissão

- **Livre:** ler, procurar e listar dentro da pasta. Também é livre o comando que só lê (`readsOnly` em `shell.ts`),
  desde que todo caminho (`~`, `/`, `..`) fique dentro da pasta, nada seja gravado com `>`, nada entre com `<` de
  fora e nenhuma palavra seja `$variável`. O que se confere são as palavras **como o bash as abre** (chaves, `~`,
  curingas: `src/core/expand.ts`), em cada pasta em que a parte pode rodar (`foldersAfter`, por causa do `cd`). Nunca
  confira o texto de uma palavra: use o `patterns` da `CommandPart`, que guarda o que estava entre aspas atrás de uma
  `\`. Na dúvida entre versões do bash, o `expand` dá as palavras de todas: uma a mais só pergunta à toa, uma a menos
  deixa passar. Mudou o `parseCommand` ou o `expand`? Sorteie palavras e linhas e compare com o bash do Mac (3.2) e o do
  Linux (5), e confira que o sorteio acha o furo no código de antes (16/12/2026).
- **Pergunta antes:** Write, Edit e Bash, mostrando a diferença ou o comando. As respostas são três:
  - **Yes**;
  - **Yes, allow all edits** (num comando, **don't ask again … for**);
  - **No, and tell Kli what to do differently** (Esc), que para o turno.
- **Uma pergunta de cada vez** (`Workspace.allowed`, Kli 0.25.0): as que chegam juntas (as tarefas dos itens de um
  `parallel foreach` de um runbook) esperam na ordem em que vieram, e cada uma confere de novo, depois da espera, se
  um "always" de antes já a cobre. A fila é do `Workspace`, não da tela: vale para qualquer tela que ponha o `ask`.
- **"Não perguntar de novo" num comando:** a regra é o comando com até duas palavras simples (`npm run build`). Ela
  cobre o que começa igual, nunca outro subcomando. Cada parte da linha (`&&`, `||`, `;`, `|`, `&`) precisa estar
  coberta.
- **Liberado só exatamente como pedido:** comando de uma palavra, os do conjunto `EXACT` (`rm`, `mv`, `cp`, `dd`,
  `chmod`, `sudo`, `kill`, `ssh`, `bash`, `xargs`, `env`, `find`...) e os que começam com `NOME=valor`. Palavra
  com `$` não vira regra.
- **Pergunta sempre e diz por quê** (escopo `once`): o que pode esconder outro comando (`$(…)`, crases, `<(…)`,
  subshell, here-document, `if`/`for`/`while`/`{…}`, aspas abertas) e o que grava fora da pasta com `>`.
- **Fora da pasta:** pergunta sempre, inclusive no accept edits. O que se confere é o lugar em que a ferramenta vai
  olhar, não só o `path`: o padrão do `Glob` também sai da pasta (`../*`, `/etc/*`, `*/../../x`; até a 1.6.3 saía sem
  perguntar). Por isso o `..` dele é resolvido antes, pelo nome (`posix.normalize`), e o `globPlace` diz onde a busca
  começa: o que se pergunta e o que se percorre são o mesmo. Um parâmetro novo que leve a outro lugar passa pelo
  `where` e pelo `looks`.
- **Link que leva para fora** (Kli 1.6.5, decisão do Alexandre em 16/12/2026: "o kli deve perguntar a primeira vez, se
  escolhermos pra sessão ele guarda a autorização para a sessão"): escopo `links`, com os `links` do pedido (o link,
  aonde leva, se é para gravar). `src/core/links.ts` segue o caminho como o sistema segue, um nome de cada vez.
  - A autorização (`Workspace.passes`) é do **lugar** aonde o link leva, nunca do nome dele: um link trocado pergunta de
    novo. Ler não libera gravar. Ela vale também nos runbooks e, só para ler, nos nós das stacks, que não perguntam.
  - Ferramenta nova que abre um caminho passa pelo `looks` (ler) ou pelo `writes` (gravar); comando novo entre os que só
    leem, pelo `FOLLOWS` se tiver uma opção que segue links. Quem anda pelas pastas (`walkGlob`, `rg`) não segue link
    que não foi pedido pelo nome.
  - Um comando que segue links sem receber um caminho percorre a pasta inteira. Uma palavra só conta como caminho quando é
    certo que é um (`linksFollowed`): a primeira do `rg` e do `grep` é o texto, e a que vem depois de uma opção fora do
    `NO_VALUE` pode ser o valor dela. Até 16/12/2026 o `rg -L src` lia pelos links sem perguntar, porque havia uma pasta
    `src`. Opção nova no `NO_VALUE`: só se ela nunca recebe valor, no Mac e no Linux.
- **O `/new` troca a sessão** (decisão do Alexandre, 16/12/2026: "sim pois troca a sessão"): o `Workspace.forget` esquece
  o que foi liberado (edições, comandos, links, MCP) e os arquivos lidos. O modo do Shift+Tab fica. Autorização nova que
  valha "para a sessão" entra no `forget` e no teste dele; a lista dos links é esvaziada, nunca trocada, porque as stacks
  e os runbooks usam a mesma.
- **O `/folder` troca a sessão e a pasta** (Kli 1.13.0, 01/01/2027): a tela termina por inteiro e devolve um `Moved`, e o
  `sessions` do `main.ts` faz o `chdir` e começa outra, com `Core` e `Workspace` novos. Nunca mude o `root` de um
  `Workspace` vivo: as permissões, as instruções, o MCP e as cercas são da pasta em que ele nasceu. O que a `tui.ts` ou o
  `Core` ligar ao processo (um ouvinte, um relógio) precisa sair no fim da sessão, porque o processo agora continua. Só a
  pessoa troca de pasta; o modelo não tem como pedir. O `/timemachine` (Kli 1.15.0) usa a mesma troca: a conversa volta,
  as permissões nunca.
- **Com um editor ligado** (seção 8), a pergunta de um Write ou de um Edit também abre a diferença no editor, e vale
  a primeira resposta, a do terminal ou a do editor (`Workspace.answer`): a outra se fecha. O editor só pergunta quando
  a tela perguntaria; ele nunca afrouxa nada: não tem o "allow all edits", não vê os comandos e, fechada a aba sem
  escolher, a pergunta continua no terminal.
- **Modos (Shift+Tab):** default → **acceptEdits** (grava sem perguntar; comandos continuam perguntando) →
  **plan** (só as ferramentas de leitura e o Bash que só lê; o resto é recusado também na execução).
- **`kli -p`:** não tem a quem perguntar, então o que precisa de permissão é recusado.
  `--permission-mode acceptEdits` libera as edições.
- **Nó que grava numa stack:** os comandos que só leem e os do projeto (`core/project.ts`). Do `package.json`, o
  script e o comando que ele roda, se for simples (`"test": "bun test"` libera `npm test` e `bun test`); nunca um
  corpo com `&&`, `$`, aspas ou redirecionamento, um do `EXACT`, um `NOME=valor` nem um runtime sozinho (`node`,
  `bun`, `npx`). A recusa e a nota do nó dizem o que roda e com que comando os testes rodam.
- **Para pôr um comando na lista dos que só leem:** ele precisa de fato só ler. As opções que gravam ou rodam código
  vão em `UNSAFE` (`find -exec`, `sort -o`, `rg --pre`...), com as outras formas de escrever cada uma: junto de outras
  letras (`-no`) e com o nome longo cortado (`--outp=`). A que lê os arquivos que outro arquivo cita (`file -f`,
  `shasum -c`, `--files0-from`) também vai lá. Rode a opção de verdade, no Mac e no Linux, antes de pôr ou
  de deixar de fora (`git log --outp=` não grava, por exemplo). O teste entra nos dois sentidos em
  `test/shell.test.ts`.

## 4. Comandos

- **Processo:** cada comando roda num grupo de processos próprio. Parar (Esc, tempo esgotado, KillBash, saída do Kli)
  manda TERM ao grupo e KILL em 2 s.
- **A parada** (o `signal` do `Workspace.run`, Kli 1.6.2): um `AbortSignal` já dado não avisa quem passa a escutar
  depois, então `addEventListener("abort")` sozinho deixa rodar até o fim o que começa com a parada já pedida.
  - Confira `signal?.aborted` depois do último `await` e antes de começar (o `spawn`, a gravação). Quem pergunta passa
    o `signal` ao `allowed`, que tira a pergunta da tela e responde `STOPPED`, mesmo com um Yes.
  - O que pode não responder (a leitura de uma pasta num disco de rede que caiu, no `Glob`) vai pelo `unlessStopped`: a
    chamada volta, e o trabalho acaba sozinho. Só serve para o que não muda nada.
  - Ferramenta ou função nova que espera, pergunta ou roda algo recebe o `signal` e entra no `STOPPABLE` do
    `test/tools.test.ts`.
- **Saída:**
  - stdout e stderr chegam juntos e em ordem;
  - sem cores, e a barra de progresso fica no último estado (`plainText`);
  - o Kli guarda até 2 MB, e o modelo recebe começo e fim (até 30 mil caracteres);
  - a tela mostra as últimas 5 linhas.
- **Segundo plano:**
  - `run_in_background` devolve um id (`b1`), e Ctrl+B manda para lá o comando que está rodando; com um CLI como
    modelo, o Ctrl+B manda o CLI inteiro (seção 6); sem nada para mandar, ele diz isso, nunca fica calado;
  - `/jobs` lista e `/jobs stop` para;
  - **`/jobs b1` acompanha um job ao vivo** (Kli 1.1.0, `src/cli/job-view.ts`): um overlay no lugar do prompt, com a
    saída inteira, que rola e segue o fim; `k` para, Esc (ou Enter, `q`, Ctrl+B) volta e o job segue. Vale para `b1`,
    `a1` (o que o CLI disse depois) e `r1` (a árvore; o fim do runbook fecha a vista). Ele não volta ao primeiro plano:
    a ferramenta já devolveu o id ao modelo. A vista não muda o que o modelo ouve: o fim de um job com ela aberta
    acorda o modelo quando ela fecha. A saída do `Job` limpa (`output()`) fica guardada até chegar mais: a vista a pede
    a cada quadro;
  - **a janela Jobs do `/tracker`** (Kli 1.12.0) lista, acompanha e para os mesmos jobs pela mesma `JobsList`
    (`src/cli/jobs-list.ts`), também durante uma resposta. O servidor olha a lista a cada 300 ms com uma página aberta
    (`JOBS_MS`), porque um job que imprime não redesenha o terminal; a saída só vai quando o job está aberto, pelo fim
    (`PAGE_OUTPUT`) e só se mudou (`version`). O Ctrl+B dos dois lados é o `toBackground`, e o `sendable` diz o que
    iria. Os runbooks que terminaram ficam na lista (`BackgroundRunbook.result`), como os comandos;
  - **um CLI no `/jobs` (`a1`) diz o que se pediu e mostra o markdown** (Kli 1.2.0, 12/12/2026: três CLIs iguais,
    `mac/claude (CLI agent)`, numa tarefa de verdade): o pedido do turno (`asked`, que a tela põe no `adoptLater`, numa
    linha) vem depois de um `›`, e o fim do que ele disse passa pelo `markdown.ts` (`agentListed` em `job-view.ts`, com
    o `markdownLines`: as três últimas linhas do texto, cada uma com até três linhas na tela). A vista desenha o texto
    inteiro na largura dela (`Followed.markdown`). A saída de um comando (`b1`) não é markdown: fica como veio;
  - quando um termina, o modelo fica sabendo por `<note from="kli">`, com o que o comando imprimiu;
  - **na tela cheia, o fim acorda o modelo** (como no Claude Code, 28/11/2026): sem resposta, `!comando` nem seletor
    na tela, o Kli manda uma mensagem só com o aviso (`Session.send("")`) e o modelo diz o que deu; havendo uma
    resposta, o aviso espera ela acabar (`maybeWake` no fim de cada turno). Nunca prenda o prompt esperando: "avise
    daqui a 30 minutos" é `sleep 1800 && …` em segundo plano, e a descrição do Bash ensina isso ao modelo;
  - o `BashOutput` sem nada novo, com o comando rodando, diz que não é preciso esperar ali: os modelos locais liam
    de novo e de novo até o fim (devstral 16 vezes; com a frase, 1). Mudou essa frase ou a do Bash? Meça de novo com
    um modelo local na tela cheia;
  - tudo para no `/exit`, no fim do `kli -p` e na saída do processo.
- **Sem terminal:** o Bash do modelo não recebe teclas. Senha, `sudo` e login só funcionam pelo **`!comando`**: a
  pessoa roda o comando ela mesma, com o terminal entregue a ele, e o `script` grava a tela para a próxima mensagem.
  No macOS é `script -q arquivo bash -c`; no Linux, `script -q -e -c`.

## 5. Instruções do projeto

- **Arquivos lidos:** `AGENTS.md` e `CLAUDE.md`, os dois, primeiro em `~/.kli`, depois em cada pasta de `/` até a
  pasta do `kli`. O mais perto vem por último.
- **Repetições:** um arquivo só entra uma vez, pelo caminho real ou pelo conteúdo igual. Um `CLAUDE.md` que só tem
  `@AGENTS.md` não acrescenta nada.
- **Imports:** `@caminho` importa outro arquivo, até 5 níveis, fora de bloco de código e só se o arquivo existe.
  Cada arquivo vai até 40 mil caracteres.
- **Subpastas:** o arquivo de uma subpasta entra na primeira vez que o modelo lê algo dela.
- **Onde vai:** tudo vai no prompt de sistema, e o `/status` mostra o que entrou.

## 6. CLIs como agentes

| CLI | Modo normal e accept edits | Modo plan |
|---|---|---|
| Claude Code | `--dangerously-skip-permissions`, sem `CronCreate` | `--permission-mode plan`, sem `CronCreate` |
| Antigravity | `--dangerously-skip-permissions` | `--mode plan`, com `deny` de comando, MCP e URL |
| OpenCode | `--auto` | `--agent plan` |
| Kimi Code | `-p` já age sozinho (recusa `--auto` e `--yolo` com `-p`) | não há plan com `-p`: roda isolado |

- **Modo isolado:** sem pasta (o `kli check`) ou noutra máquina, o CLI roda isolado em `~/.kli/harness`. O Claude
  Code roda sem ferramentas, sem MCP, sem hooks e sem `CLAUDE.md` (`--safe-mode`: em `~/.kli/harness` ele achava o
  `~/.claude/CLAUDE.md` da pessoa subindo as pastas); o Antigravity, em `--mode plan --sandbox`, sem comandos, MCP nem
  URL.
- **Isolado, o Claude Code não abre o `@caminho` do pedido** (15/12/2026, `CLAUDE_OPENS_NOTHING` em `presets.ts`). Ele
  o abria sozinho, de qualquer lugar do disco e até com `--tools ""`: um texto de fora escolhia o arquivo. Vai por
  `--settings`, e não pelo ambiente, que não atravessa o `ssh`. Não leve a opção ao agente nem ao plan: as skills, as
  ferramentas adiadas (MCP) e o aviso do modo plan também são anexos, e somem junto. Nesses dois a falha continua. CLI
  novo: confira, com um `@/caminho` de fora da pasta dentro do conteúdo, que ele não abre o arquivo.
- **Prompt de sistema** (29/11/2026): isolado, o Claude Code recebe o sistema do Kli em `--system-prompt` (`{system}`
  no preset; vazio se não houver), no lugar do prompt de agente dele. Com o prompt dele, o Haiku acertou 79 de 88
  decisões curtas; com o do Kli, 84, com 1/6 da entrada. Como agente e no plan, o prompt dele fica (ensina as
  ferramentas) e o do Kli vai em `<instructions>`. Acima de `SYSTEM_ARGUMENT_MAX` o sistema também vai na mensagem
  (limite de um argumento no Linux). CLI novo que aceite prompt de sistema: `{system}` no modo isolado.
- **Antigravity e a recusa** (12/11/2026, decisão do Alexandre): com `-p`, o `agy` recusa o que as regras dele não
  liberam e **encerra a execução**, como sucesso, só com o "Vou ler…". No plan e no isolado, o Kli passa
  `--settings` com `deny` para `command(*)`, `mcp(*)`, `read_url(*)` e `execute_url(*)` (os tipos de regra que
  perguntam; o MCP entrou depois que uma busca no `qdrant-rag` parou a stack): a recusa explícita volta ao modelo,
  que segue lendo. Ela vence as liberações da pessoa no `agy` (até o `ls`), e é de propósito: o plan não roda
  comando nem ferramenta de fora. Um tipo novo de pergunta do `agy` cai no `denied_actions` e aparece como falha:
  acrescente-o à lista. O leitor marca o
  passo como `refused` e transforma `denied_actions` em erro do nó. Liberar algum comando no plan (os `git` que só
  leem, por exemplo) é afrouxar: só com o Alexandre, e a regra do `agy` é por prefixo (`git log --output=` grava).
- **`PWD`:** o CLI recebe o `PWD` da pasta em que roda, porque o OpenCode segue o `PWD` e não a pasta do processo.
  Sem isso, ele trabalhava onde o terminal estava (31/10/2026).
- **CLI que fica depois da resposta** (28/11/2026): o Claude Code espera o comando que deixou em segundo plano e
  responde de novo no mesmo processo; o Kimi espera o próprio `CronCreate`. Esperar o processo prendia o prompt (41
  min com o Kimi em 23/11). O leitor marca o fim da resposta (`end`: o `result` do Claude Code e do Antigravity, a
  mensagem sem ferramentas do Kimi) e a saída (`exiting`: o `session.resume_hint` do Kimi). Com `onLater` (só a tela
  cheia), se o CLI não sai em `LATER.afterMs` (3 s), a resposta volta e o processo vira um `CliJob` (`a1`) no `/jobs`;
  cada resposta dele depois aparece quando a tela está livre, vai ao rastro (`later`) e ao modelo como nota. Sem
  `onLater` (`kli -p`, nó de stack), espera-se o CLI sair, como antes. O OpenCode não marca o fim: sempre espera.
- **Ctrl+B num CLI que trabalha** (08/12/2026): o CLI roda os próprios comandos, e o Kli não alcança um deles; a
  tecla manda o CLI inteiro. Com `onLater` e um leitor, o harness oferece pelo `onForeground` a função que o entrega
  agora (`hand`, a mesma da espera de 3 s) e a retira quando a resposta volta. O que ele disse é a resposta, o resto
  do turno vai ao `CliJob`, que herda os passos começados (`Turn.carry`: o fim de um passo chega só com o id). Na
  tela, os passos que rodavam ficam `moved to the background with a1`, e o aviso do turno de depois começa um bloco
  próprio (`apart`), sem grudar no que o Kli disse antes.
- **Claude Code sem `CronCreate`:** com `-p` ele sai logo depois da resposta quando só sobrou um agendamento, que se
  perde. Como agente e no plan, vai com `--disallowedTools CronCreate,CronDelete,CronList`, e então usa um comando em
  segundo plano, que ele espera (medido em 28/11/2026).
- **Grupo de processos próprio** (`detached`, como os comandos do Bash): no Esc, o Kli para o grupo todo (TERM, e
  KILL depois de 2 s). Parando só o CLI, um comando que ele iniciou segurava a saída aberta, e a resposta esperava
  esse comando acabar (02/11/2026: o CLI parou aos 4 s e o nó só terminou aos 30 s).
- **Sem tempo-limite** (03/11/2026): um CLI roda até terminar ou até o Esc. Os presets não têm `timeoutMs`, e um
  `timeoutMs` que tenha ficado na configuração é ignorado.
- **Args próprios:** um CLI com `args` na configuração roda como eles dizem, sem modos.
- **Argumentos só do agente** (`agentArgs`, 06/12/2026, decisão do Alexandre): num CLI que o Kli conhece, a lista entra
  no fim do modo agente (`locations.ts`), nunca no plan nem no isolado. Serve ao que o CLI só liga por flag no `-p`:
  o Claude in Chrome do Claude Code (`--chrome`; sem ele, nenhuma ferramenta `mcp__claude-in-chrome__*`). A
  validação recusa o campo com `args` próprios, num CLI fora de `CLI_PRESETS` e num CLI de outra máquina (`host` ou
  `ssh`, que roda isolado). Não use o campo para afrouxar o plan nem o isolado.
- **CLI que falha** (`cliWhy`, 30/11/2026): o motivo vem do stderr, mas não da última linha cega. As linhas de uma
  caixa (rich, boxen) viram uma, com o título; vale a última linha que diz o que deu errado (fora de caminho de
  arquivo e de linha de pilha), ou a última. O Kimi 1.49 mostrava só `╰───╯`, e o 2.8.1, `See log: …`. O Kimi
  Code precisa ser o 2 ou mais novo (no 1.x o `-p` não roda sem tela).
- **Passos na tela:** cada passo de um CLI vira um passo do Kli na tela e no rastro (`agent: true`). O nome vem do
  Claude Code (`TOOL_NAMES`: `run_command` vira Bash, `view_file` vira Read...). Os caminhos aparecem relativos à
  pasta.
- **Um passo que falhou diz o porquê** (`stepWhy`, Kli 1.8.2): a linha que diz o que deu errado, entre as 10 últimas da
  saída, ou a única linha dela. Sem nenhuma, nada: a última linha não serve de reserva (um `grep` sem resultado depois
  de um `cat` mostraria o arquivo como erro). O `Exit code N` do Claude Code sai do texto e vira o `exit N`.
- **CLI novo:**
  - confira as flags de verdade com `--help` antes de usar, porque o Kimi, por exemplo, recusa `--auto` com `-p`;
  - o preset leva `{prompt}`, `{model}` e `{mode}`;
  - o leitor do formato emite `ToolStep`;
  - entra um caso no `fake-harness.ts` e um teste em `test/harness.test.ts`.

## 7. Tela

- **O prompt edita como o do Claude Code** (`src/cli/input.ts`, Kli 0.29.0, pedido do Alexandre em 09/12/2026):
  - o `TextInput` guarda grafemas e o cursor, as palavras (letras e dígitos; `_`, `.` e `/` separam), a lista do que
    se apagou (uma só para o Kli inteiro, como a do readline) e o desfazer; o `PromptInput` acrescenta as linhas, a
    quebra na largura, a vista de até 8 linhas (`INPUT_ROWS` na `tui.ts`, decisão dele: "8 linhas, é o suficiente"),
    ↑/↓ pelas linhas e pelo histórico;
  - o `editKey` traduz as teclas, e os campos de texto dos formulários usam o mesmo, numa linha. Enter, Esc, Ctrl+C,
    Ctrl+D e ↑/↓ ficam com a tela;
  - as teclas são as da página "Interactive mode" do Claude Code. O Ctrl+U apaga até o começo da linha, como lá, e
    não mais o prompt inteiro: apagar tudo é o Ctrl+C, e o Ctrl+_ traz de volta;
  - cada terminal manda bytes diferentes (o Option+← é `ESC b`, `ESC [1;3D` ou `ESC ESC [D`). Tecla nova entra no
    `editKey` com os bytes conferidos de verdade (`cat -v` em cada terminal) e um teste em `test/input.test.ts`;
  - o `keys()` lê o `ESC` seguido de Delete, Enter ou de uma sequência como uma tecla só. Lido sozinho, ele é o Esc,
    que para a resposta: até a 0.28.0, o Option+Delete e o Option+Enter paravam a resposta com o Option como Meta;
  - o Shift+Enter vale só onde o terminal o manda diferente do Enter. O Kli não grava atalho na configuração do
    terminal de ninguém (o Claude Code faz isso com o `/terminal-setup`).
- **Tabulação:** ela é expandida antes de desenhar; sem isso, ficam restos da linha anterior.
- **Mensagens longas:** quebram em linhas (`wrap`, em `output.ts`), sem cortar na borda.
- **Relógio:** o "running" não corre enquanto a permissão espera a resposta.
- **Onde cada coisa começa e acaba** (08/12/2026, pedido do Alexandre: "não existe uma marcação onde começa e termina
  a resposta"): a resposta começa num `●` (o primeiro texto dela; as linhas em branco do começo não aparecem) e acaba
  na linha das medidas, alinhada sob o texto; cada entrada começa depois de uma linha em branco, menos o que o Kli diz
  (`info`, `error`) e as medidas (`meta`), que se penduram na de antes. O `/comando` digitado fica na conversa (a
  entrada `command`, `› /status`), e o que ele responde vem sob ele com `⎿`, o segundo aviso seguido no mesmo bloco.
- **O que o Kli diz vem na cor normal do terminal,** não em `dim`: em cinza, um `/status` e um `/help` viravam uma
  massa apagada, difícil de ler (Alexandre, 08/12/2026). O `dim` fica para as marcas (`⎿`, as medidas, as dicas, a
  saída de um comando sob o `│`). Não volte o texto para `dim`. Na vista do `/jobs b1` a saída vem na cor normal (só o
  `│` em `dim`): ali ela é o que se lê.
- **Nome e texto vão em duas colunas** (08/12/2026, pedido do Alexandre: o texto do help "corre e mistura com o comando
  debaixo"): uma saída que é uma lista de um nome e o que ele é (o `/help`, o `/status`, o `/entropy`, o `/jobs`, o
  `/runbook`) é um `info` com `blocks` (`Block`, com título, `pairs` e `lines`; `pairRows` e `blockRows` em
  `output.ts`), nunca linhas de texto com o nome preenchido por espaços, que quebram voltando à margem. O que só sabe
  as próprias linhas na largura do texto (o markdown de um CLI no `/jobs`) vai no terceiro elemento do `Pair`, uma
  função da largura, embaixo do texto. O `/jobs` só põe o retrato ao lado com 60 colunas para a lista (`JOBS_BESIDE`). Os blocos de
  nomes de tamanho parecido (até `ALIGN_SLACK`) começam os textos na mesma coluna. Um texto de várias linhas (o
  endereço e a saúde, a tarefa e a saída dela) fica todo na coluna do texto. Uma linha do que um comando imprimiu
  começa com o `GUTTER` (`│ `) e quebra embaixo dele, com o `│` (em `dim`) em cada linha: sem isso, o resto de uma
  linha longa da lista do `/jobs` parecia uma linha a mais da saída (12/12/2026). Testes em `test/tui.test.ts`.
- **Uma tabela de várias colunas quebra embaixo da própria coluna** (`hang` em `output.ts`, que leva as cores pela
  quebra): o `--dry` e as medidas por linha recebem a largura (`width`, infinita num pipe: o `widthOf` do `main.ts`), e
  na tela cheia vão como `info` com `draw`, desenhado na largura da tela (`drawnOnce`). Sem espaço para a tabela, o
  `--dry` põe cada ponto em duas linhas. O `kli --help` são blocos (`HELP` e `helpText` em `args.ts`).
- **A conversa vai para o histórico do terminal:**
  - cada entrada que não muda mais (`settled`) é impressa uma vez;
  - de uma resposta ainda chegando vão as linhas que já não mudam (`stable`). Isso só funciona porque a quebra de linha
    gulosa não mexe nas linhas anteriores;
  - a parte viva tem no máximo a altura da tela menos uma linha, com o topo cortado. Mais alta que isso, o terminal
    rolaria e o redesenho subiria menos do que precisa;
  - inserir uma entrada antes de `committed` quebraria a ordem.
- **Conferir no terminal:** toda mudança de tela é conferida num terminal de verdade (skill `kli-entrega`). O
  `scratchpad/e2e/drive2.py` usa o `pyte.HistoryScreen`, que guarda o histórico de rolagem.

- **O `@` da mensagem** (Kli 1.5.0, `src/core/mentions.ts`, `src/cli/mention-menu.ts` e `mention-text.ts`; o que faz está no
  `docs/kli.md`, "Como se usa"):
  - **lê com as ferramentas do Kli** (Read, Glob `*`, `ReadMcpResourceTool`) pelo `Workspace.run`, e a permissão é a
    delas: livre na pasta, pergunta fora dela e para um recurso, recurso recusado no plan. Ler sem perguntar porque a
    pessoa digitou o `@` é afrouxar: só com o Alexandre;
  - **só o que a pessoa digitou.** Nunca o pipe, o texto de um prompt MCP, a resposta de um modelo, o `!comando` nem
    uma tarefa de runbook: um `@` que veio de fora leria um arquivo sem ninguém ter pedido. Um caminho novo que mande
    texto ao modelo não chama o `readMentions` sem pensar nisso;
  - **uma recusa, ou um recurso que não veio, para a mensagem** (`problem`): o texto volta ao prompt, e no `kli -p` é
    erro de uso, antes de gastar modelo;
  - **o conteúdo vai numa `<note from="kli">` antes do texto, e o `@` do que foi lido sai do texto** (`withoutAt`): o
    Claude Code abre sozinho todo `@` do pedido, e o arquivo ia duas vezes, a cada turno (medido em 15/12/2026). O
    rastro e a tela guardam o que a pessoa digitou;
  - **o menu** (`menuKey` na `tui.ts`) só abre ao digitar ou apagar, nunca por uma colagem ou pelo ↑ do histórico. A
    busca é por pedaço do caminho ou começo de palavras, não por letras soltas: com letras soltas, um `@joao` achava um
    arquivo, e o Enter o trocava. Mudou a busca? O teste dos nomes de gente em `test/mentions.test.ts` fica. Um projeto
    com 50 mil caminhos responde em até ~60 ms por tecla;
  - **a página do `/tracker` tem o mesmo menu** (Kli 1.19.0), no campo dela. A busca é a do terminal (`suggested` na
    `tui.ts`, pela rota `/api/mentions`), e as teclas são o `menuDoes` do `mention-text.ts`: mudou o que uma tecla faz,
    mude ali, nunca num lado só. A página espera a resposta do texto atual antes de um Enter ou de um Tab, e o que ela
    escreve vai pelo `execCommand("insertText")`, para o desfazer do navegador valer.

## 8. O editor ligado (Kli 0.28.0)

O `kli` aberto no terminal do VS Code conversa com a janela, como o Claude Code. A extensão é quem serve; o Kli liga.

- **O protocolo** (`src/core/editor.ts` e `editors/vscode/src/link.ts`, os dois sem dependência, só o `node:net`): um
  socket local por janela e um arquivo de trava em `~/.kli/ide/<pid>.json` (`KLI_IDE_DIR` nos testes), com o socket,
  um token, o editor, a versão, as pastas da janela e o número do protocolo (`EDITOR_PROTOCOL`), em 0600, numa pasta
  0700. As mensagens são JSON-RPC 2.0 com `Content-Length`, como o `kli lsp`. Mudou uma mensagem? Suba o número nos
  dois lados: o teste confere que são iguais, e um lado recusa o outro com "speaks another version of the link".
- **Quem liga:** o VS Code põe `KLI_IDE=<trava>` nos terminais dele (`environmentVariableCollection`), e o Kli liga
  sozinho ao abrir. De outro terminal, `/ide` acha as janelas cujas pastas contêm a do `kli` (a mais perto primeiro) e
  pergunta qual quando há mais de uma; `/ide off` desliga. O token vai no `initialize`, e a janela recusa o que chega
  sem ele. O `kli.ide` falso na configuração do VS Code desliga tudo; no Windows não há ligação.
- **As mensagens:** do Kli, `initialize`, `openDiff` (o arquivo, o antes e o depois; volta `yes`, `no` ou `closed`),
  `closeDiff` e `diagnostics`; da janela, `selection` (o arquivo da frente e o que está selecionado).
- **A diferença no editor** é só leitura (as duas pontas num esquema próprio, `kli-diff:`), com ✓ e ✗ no título e o
  foco no terminal (`preserveFocus`). Aceitar no editor grava pelo Kli, como o Yes do terminal. Editar a proposta
  antes de aceitar, como o Claude Code deixa, não existe ainda.
- **O arquivo da frente e a seleção vão com a mensagem** (`editorContext`, numa `<note from="kli">`), só quando mudaram
  desde a última (`Session.editorSaid`) e só de um arquivo dentro da pasta: fora dela não vai nada, nem o nome, e o
  rodapé diz isso. A seleção vai até `SELECTION_MAX` (20 mil caracteres), cortada no meio. O rastro guarda, no
  `prompt`, `editor: { file, lines }`. Uma stack não recebe: ela não é a conversa da tela.
- **A Diagnostics** pede à janela os problemas; a extensão espera eles assentarem (500 ms sem mudança, até 3 s) e abre
  o arquivo que não está aberto, para os servidores de linguagem o conferirem. Até 50 arquivos e 100 problemas por
  arquivo.
- **Conferir de verdade** (mudou o protocolo, a extensão ou a pergunta): o `test/editor.test.ts` liga as duas pontas
  em memória; a tela, num pty com uma janela falsa; e o VS Code de verdade (skill `kli-runbooks`, seção 7), com o
  binário da branch no `kli.path`, um Edit aceito pelo ✓ e recusado pelo ✗, o Enter do terminal fechando a aba e o
  `kli.ide` desligando a trava.

## 9. MCP (Kli 1.0.0, 1.4.0 a 1.6.0)

O que o MCP faz e por quê está no `docs/kli.md` ("MCP: as ferramentas, os recursos e os prompts de outros
servidores"). As decisões são do Alexandre (10/12/2026): servidores da configuração (`mcpServers`) e do `.mcp.json` da
pasta, com aprovação; um `allow` por servidor; stdio, HTTP e OAuth na 1.0. Em 14/12/2026 (Kli 1.4.0): os recursos
(ler pergunta), os prompts como comandos e o nome curto; o *sampling* fica de fora. A menção `@` entrou na 1.5.0,
junto com a de arquivos (seção 7), e a *elicitation*, na 1.6.0. O OAuth do Google foi conferido no Gmail de verdade no mesmo dia: o cliente precisa da
opção de agente de IA, e o projeto, do serviço MCP do produto; sem um deles, o Google recusa todo token com um
`invalid_token` genérico. Um token recusado mesmo depois de renovado deixa o servidor `failed`, com o porquê (no
Google, as duas causas), e não pede outro login: ele seria recusado igual.

- **Onde mora:** `src/core/mcp/` — `transport.ts` (stdio e Streamable HTTP, o leitor de SSE), `client.ts` (o
  JSON-RPC: `initialize`, as listas de ferramentas, recursos, modelos de endereço e prompts, com páginas e de novo no
  `list_changed`, `tools/call` com progresso e cancelamento, `resources/read`, `prompts/get`, `ping` e `roots/list`
  respondidos), `oauth.ts` (descoberta, DCR, PKCE, a volta em 127.0.0.1, a renovação), `store.ts` (as aprovações e os
  tokens em `mcp-state.json`, ao lado do `.env`, modo 0600) e `hub.ts` (`McpHub`: os servidores de uma sessão, os
  estados, os nomes `mcp__<servidor>__<ferramenta>`, o resultado em texto). Na tela, `src/cli/mcp-view.ts` (o `/mcp`
  e a aprovação) e `src/cli/mcp-command.ts` (`kli mcp`). Os testes: `test/mcp.test.ts` (servidores falsos em
  `test/fixtures/fake-mcp.ts` e `fake-mcp-http.ts`, com o OAuth inteiro; o `FAKE_MCP_RICH` dá recursos e prompts ao
  falso, e o `FAKE_MCP_TOOLS`, ferramentas com nomes escolhidos) e `test/mcp-cli.test.ts`.
- **Permissão:** toda ferramenta MCP pergunta (escopo `mcp`, com os argumentos em JSON; o "always" vale para aquela
  ferramenta na sessão). O `allow` do servidor libera sem perguntar, também no `kli -p`; sem ele, o `-p` recusa com a
  dica (`hint`). No plan, as ferramentas MCP não são oferecidas e são recusadas na execução: não há como saber se uma
  só lê. Liberar MCP no plan, ou sem pergunta por padrão, é afrouxar: só com o Alexandre.
- **Um servidor do `.mcp.json` só começa com um sim,** guardado por pasta e pela definição do servidor
  (`serverHash`): o arquivo mudou o servidor, pergunta de novo. Nunca suba um servidor de projeto sem aprovação, nem
  no `kli -p` (lá ele só é listado no stderr).
- **Onde valem:** a conversa (tela cheia e `kli -p`) e as tarefas `!("…")` do runbook. Não em nó de stack nem em
  cópia do `superpose`: o servidor age fora da cerca. Um CLI como agente usa o MCP dele.
- **Tempo:** a partida tem 30 s (`KLI_MCP_TIMEOUT` ou `MCP_TIMEOUT`, em ms); a chamada não tem tempo-limite, só o Esc
  (que manda `notifications/cancelled`); por HTTP, o `NO_LIMIT` desliga o limite do `fetch` do Bun. Um servidor
  stdio para com o Kli (fim da entrada, TERM e KILL no grupo, e o gancho de `exit` para o que sobrar).
- **A nota do sistema** (`mcpNote`, `session.ts`) existe porque o sistema manda usar ferramentas só para a pasta ou um
  comando. Medida em 10/12/2026 com quatro modelos locais (`docs/kli.md`, "MCP"): 109 de 120 com e sem ela; o lfm3
  ganhou 2, o gpt-oss perdeu 1 chamando o nome curto que as instruções de um servidor citam. Mudou a nota, a descrição
  de uma ferramenta MCP (`hub.specs`) ou a frase do sistema? Meça de novo com modelos pequenos.
- **Os recursos** (Kli 1.4.0): com algum servidor conectado que os oferece (a capacidade `resources`), o modelo ganha
  o `ListMcpResourcesTool` e o `ReadMcpResourceTool` (os nomes do Claude Code, em `hub.ts`: `LIST_RESOURCES`,
  `READ_RESOURCE`, `resourceSpecs`), depois das ferramentas do Kli e antes das dos servidores. Listar é livre e pede a
  lista de novo ao servidor; **ler pergunta** (escopo `mcp` com `tool: READ_RESOURCE`, o "always" vale para os
  recursos daquele servidor), e o `allow` do servidor libera com `"ReadMcpResourceTool"` ou `"*"`, sem liberar as
  ferramentas. Fora do plan, como as ferramentas MCP. Um servidor que não existe ou faltando `server`/`uri`: o erro
  vem sem pergunta. Ler sem perguntar seria afrouxar: só com o Alexandre. Medida em 14/12/2026 com quatro modelos
  locais (`docs/kli.md`, "Os recursos"):
  - quem lista acerta a leitura (21 de 21);
  - os qwen vão à busca do servidor e tiram o esquema do endereço (`kli/runbooks`);
  - não ajudaram, e ficaram de fora: uma linha no fim da lista dizendo como ler, e o endereço inteiro na resposta da
    leitura que falhou.

  Mudou a descrição das duas, a lista ou o erro? Meça de novo com modelos pequenos.
- **Os prompts** (Kli 1.4.0): `/mcp__<servidor>__<prompt>` ou `/<servidor>:<prompt>` na tela cheia e no `kli -p`
  (`findPrompt`, `promptArguments`, `getPrompt`); o nome passa pelo `safe` (o que não é letra, número, `_` ou `-` vira
  `_`). As mensagens viram uma mensagem da pessoa (`promptText`); a tela mostra o comando (`send(text, shown)`). O
  prompt não pergunta: quem o digitou foi a pessoa. O `/help` lista os prompts no bloco `MCP prompts`.
- **O nome curto** (Kli 1.4.0): `hub.lookup` aceita o nome da ferramenta no servidor quando só um servidor a tem;
  com mais de um, `sameShort` dá os nomes inteiros para a resposta. O `Workspace.own` garante que uma ferramenta do
  Kli (Read, Bash, Diagnostics, as dos recursos) nunca é tomada por uma de servidor com o mesmo nome.
- **A recusa sem terminal** só sugere o `--permission-mode acceptEdits` quando é uma edição (escopo `edits`): para um
  comando ou uma ferramenta MCP ele não serve, e um modelo repetia a dica errada.
- **A lista de recursos vai ao modelo sem os ícones** (`forModel` em `hub.ts`, Kli 1.6.0): o servidor de referência
  manda cada um em base64, e a lista dele caiu de 17.022 para 3.390 caracteres sem eles.
- **A *elicitation*** (Kli 1.6.0, `src/core/mcp/elicit.ts`, o `elicit` do `client.ts`, o `put` e o `visit` do `hub.ts`
  e `src/cli/elicit-view.ts`; o que faz está no `docs/kli.md`, "O servidor pergunta à pessoa"). O que não se afrouxa
  sem o Alexandre:
  - **a página só abre com um sim,** depois do endereço inteiro à vista, e só `http` e `https`. O Kli nunca busca o
    endereço, nem para ver o título;
  - **uma pergunta só vale durante uma chamada, uma leitura ou um prompt** (`WORK` e `working`); fora disso, erro;
  - **a resposta nunca vai ao rastro** nem, pelo Kli, ao modelo: o evento `elicit` leva a pergunta, os campos ou o
    site, e a ação;
  - **todo texto do servidor passa pelo `said`** antes da tela (cores, cursor, letras invisíveis);
  - **quem põe a pergunta na tela é o `hub.elicitor`,** que a `tui.ts` liga, pela fila do `Workspace.inTurn` (a das
    permissões) e com o `arriving` (os primeiros 300 ms e o Ctrl+C). Sem `elicitor`, a resposta é `decline`. Uma tela
    nova liga o seu; não responda `accept` em lugar nenhum sem uma pessoa;
  - **`timeout: false` nos pedidos HTTP** (`NO_LIMIT`): sem ele, o Bun derruba a chamada que espera a pessoa por 5 min.

  Testes em `test/elicit.test.ts`, com o `FAKE_MCP_ASK` do `fake-mcp.ts`. Para conferir de verdade, o
  `@modelcontextprotocol/server-everything` tem o formulário com todos os campos e as páginas; ponha um `open` falso no
  `PATH`, senão o navegador de quem desenvolve abre.
- **Muitas ferramentas pesam:** um servidor de planilha com 62 ferramentas soma ~13 mil tokens por pedido, mais que a
  janela de 4 mil de um modelo do Ollama, que corta o começo sem dizer. Uma lista de ferramentas por servidor e a busca
  de ferramentas do Claude Code são propostas, não decisões.
