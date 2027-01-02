# Kli (כלי)

[![Release](https://img.shields.io/github/v/release/pacmanalx/kli)](https://github.com/pacmanalx/kli/releases/latest)
[![Test](https://github.com/pacmanalx/kli/actions/workflows/test.yml/badge.svg)](https://github.com/pacmanalx/kli/actions/workflows/test.yml)
![macOS e Linux](https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey)
[![Licença: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE.md)

**Um terminal para todas as suas fontes de inferência** (servidores locais, outras máquinas por SSH, APIs e CLIs de
programação como o Claude Code), **model stacks**: grafos de modelos que respondem como um só, **e runbooks**:
programas com a estrutura de C em que o Kli roda os laços e as contas, e um modelo só decide onde é preciso julgamento.

[English](README.md) · [O que faz](#o-que-faz) · [Instalar](#instalar) · [Começo rápido](#começo-rápido) ·
[Stacks](#stacks) · [Runbooks](#runbooks) · [Comandos](#comandos) · [Medido, não adivinhado](#medido-não-adivinhado)

![O stackbuilder: dois modelos respondem, o Gemini junta, um verificador julga o resultado](landing/assets/stackbuilder.jpg)

*Kli* quer dizer "instrumento", "ferramenta", "vaso" em hebraico. Na Cabala, os *kelim* são os vasos que recebem e
conduzem a luz. O mascote é um golem de barro, feito do mesmo barro do vaso.

## O que faz

- **Todas as fontes num lugar só.** Claude Code, Antigravity, OpenCode e Kimi Code como agentes; Ollama, llama.cpp,
  LM Studio e vLLM nesta máquina ou em outra, por SSH (o Kli abre os túneis); Anthropic, Vertex AI e qualquer API
  compatível com a OpenAI (OpenAI, OpenRouter, Gemini, Groq, DeepSeek…). Um modelo se chama `local/provedor/modelo`:
  `local/ollama/qwen3:4b`, `gpubox/llama.cpp/qwen2.5-7b`, `local/claude/sonnet`, `anthropic/claude-sonnet-5-5`.
- **Um harness que funciona como o Claude Code.** Read, Glob, Grep, Write, Edit e Bash com pedido de permissão,
  Shift+Tab para aceitar edições e para o plan mode, `!comando`, Ctrl+B para mandar um comando para o segundo plano (o
  modelo é acordado quando ele termina, e o prompt fica livre enquanto isso), `AGENTS.md`, `CLAUDE.md` e
  `CLAUDE.local.md`. O prompt edita como o do Claude Code: quebra e cresce até 8 linhas, Option+←/→ anda por palavra,
  Ctrl+K/U/Y cortam e colam de volta, Ctrl+_ desfaz. `@src/a.ts` põe um arquivo na mensagem (`@src/`, o que a pasta
  tem), e um menu completa enquanto você digita, no terminal e na página do `/tracker`. No terminal do VS Code, ele se liga ao editor, como o Claude Code: as
  edições abrem lá como diferenças para aceitar ou rejeitar, o arquivo e as linhas selecionadas vão com a mensagem, e
  os problemas do editor viram uma ferramenta.
- **Servidores MCP.** O `mcpServers` da configuração e o `.mcp.json` da pasta, como no Claude Code: servidores que o
  Kli roda (stdio) e servidores na rede (HTTP), com o login OAuth no navegador (os servidores do Workspace do Google
  pedem um cliente OAuth feito por você, marcado para agente de IA). Cada ferramenta pergunta antes de rodar, a não
  ser que o `allow` do servidor a libere. Os recursos de um servidor são lidos com o `ListMcpResourcesTool` e o
  `ReadMcpResourceTool` (ler também pergunta), e os prompts dele viram comandos: `/mcp__docs__review a.ts`.
  `@docs:docs://kli/install` põe um recurso na mensagem. Quando um servidor precisa de algo seu no meio de uma chamada,
  ele pergunta, por um formulário ou por uma página a abrir (*elicitation*). `kli mcp` cadastra, lista e entra; `/mcp`
  mostra os servidores numa sessão.
- **Reserva, rastro e estatísticas.** Quando algo falha (um modelo, uma stack ou um runbook), a reserva (`fallback`)
  assume: com o `effort` ligado, ela faz o trabalho (responde no lugar do modelo, responde sozinha o prompt da stack,
  termina o runbook de onde ele parou); desligado, explica o que falhou e onde. O `/fallback` escolhe a reserva. Cada
  passo vai para um rastro em JSONL, e o `kli stats` desenha desfechos, latência e tokens por modelo.
- **Model stacks.** O mesmo pedido a dois ou mais modelos lado a lado, um agregador que junta as respostas, um
  verificador que julga cada uma contra o pedido, uma escolha feita por você ou por um modelo, uma revisão por dois
  modelos com um veredito, e agentes que mudam o
  código cada um numa cópia da pasta enquanto você aplica a que escolher. Cada etapa é medida.
- **Runbooks.** Um programa num arquivo `.runbook` (ou `.rb`): o Kli roda as variáveis, os laços, o `switch` e as somas,
  e um modelo só responde cada marcador: um modelo local pequeno pode ficar com as perguntas de sim ou não e um mais
  forte com a escrita. O `kli run` roda, o `--dry` mostra onde ele perguntaria a um modelo sem perguntar, e você escreve
  no navegador (`kli runbookbuilder`) ou no VS Code, onde o F5 o depura.
- **A sessão também no navegador.** O `/tracker` abre uma página ao lado do terminal: o turno enquanto acontece, e
  cada um dos anteriores passo a passo, com o que entrou e o que saiu de cada ferramenta, e uma busca em tudo isso.
  Use o terminal, a página ou os dois ao mesmo tempo: a sessão é uma só, e um prompt, um comando `/` ou `!`, uma
  parada ou a resposta a uma permissão dada num lado aparece no outro. A página vive enquanto o terminal estiver
  aberto, só em `127.0.0.1`. Quem tiver o endereço pode rodar comandos: não o passe adiante.

## Instalar

Um binário só, para macOS e Linux (arm64 e x64), sem runtime para instalar:

```sh
mkdir -p ~/.local/bin
curl -fL "https://github.com/pacmanalx/kli/releases/latest/download/kli-$(uname -s | tr '[:upper:]' '[:lower:]')-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')" -o ~/.local/bin/kli
chmod +x ~/.local/bin/kli
```

O `~/.local/bin` precisa estar no `PATH`. Ou compile do código com o [Bun](https://bun.sh) 1.4.4 ou mais novo:

```sh
git clone https://github.com/pacmanalx/kli.git && cd kli
bun install && bun test && bun run build      # dist/kli
```

Prefere que a sua IA faça? Diga ao Claude Code ou ao Antigravity: *"Leia o docs/instalacao.md de
https://github.com/pacmanalx/kli e instale o Kli para mim."*

A extensão do VS Code também vem em cada release: `code --install-extension kli-runbook-<versão>.vsix`. Ela liga o
VS Code a um `kli` no terminal dele e traz a linguagem e o depurador dos runbooks.

## Começo rápido

É preciso pelo menos uma fonte: um CLI de programação logado (`claude`, `agy`, `opencode`, `kimi`), um servidor local
com um modelo (`ollama pull qwen3:4b`) ou uma chave de API em `~/.kli/.env`. Para as stacks, dois modelos.

```sh
kli init                                    # acha o que esta máquina tem e grava ~/.kli/config.json
kli check                                   # manda "ok" a cada modelo e mede
kli --stack compare "o que é um golem?"     # dois modelos, lado a lado
kli                                         # uma sessão nesta pasta: /model, /stack, /runbook, /help
kli stackbuilder                            # desenhe, teste e salve stacks no navegador
kli runbookbuilder                          # escreva, experimente e rode runbooks no navegador
```

O `kli init` procura os CLIs no `PATH`, os servidores nas portas de sempre (com os modelos deles) e as chaves de API
que você já definiu. Com isso, grava uma configuração com o modelo mais forte como padrão e as stacks abaixo, ligadas
ao que achou:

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

| Stack | O que faz |
|---|---|
| `compare` | o mesmo pedido a dois modelos, as respostas lado a lado |
| `review` | dois modelos revisam a mesma coisa, cada um sozinho e sem mudar nada; um terceiro (ou o mais forte dos dois, quando não há um terceiro à altura) confere os achados e dá o veredito, com um plano quando há o que corrigir |
| `choose` | dois modelos respondem; você escolhe uma na tela cheia, ou um modelo (um terceiro, quando há um à altura) escolhe quando não há a quem perguntar (`kli -p`) |
| `agents` | com dois CLIs: cada um muda o código numa cópia da pasta; um juiz (um terceiro modelo, quando há um à altura) compara e você aplica a que escolher |

## Stacks

Uma stack é um grafo na configuração. Cada nó tem um modelo e um papel; `from` diz de quem ele recebe as respostas.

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

| Papel | O que o nó faz |
|---|---|
| `answer` (padrão) | responde ao pedido, ou às respostas que recebe |
| `aggregate` | junta as respostas que recebe numa só, e diz quanto veio de cada uma |
| `verify` | só julga: lista os requisitos do pedido e marca cada resposta (✓ ~ ✕), com a aderência |
| `choose` | escolhe uma resposta, por um `model`, pela `person` na tela cheia, ou pelos dois em ordem (`by`) |
| `verdict` | fecha uma revisão: espera os nós que revisam, confere os achados nos arquivos e diz aprovado, com ressalvas ou reprovado |
| `ground` | sem modelo: traz contexto de fontes de dados (arquivos) para a etapa seguinte, para enriquecer ou para limitar |

Os nós sem entrada começam juntos, e cada nó começa assim que as suas entradas terminam. Os modelos veem as respostas
por letra, nunca pelo nome. Uma revisão lê uma cópia da pasta, feita quando começa e apagada quando termina, para todos
os modelos verem a mesma versão mesmo que você siga trabalhando: `kli --stack review "revise @src/a.ts"`. Um texto
longo que vem na própria mensagem, colado ou pela entrada (um diff), é revisado sem cópia; e, quando a pasta não pode
ser copiada, a revisão lê a própria pasta e avisa.

Uma rodada com dois modelos locais no Ollama, um que junta as respostas (`aggregate`) e um que as julga (`verify`), com
`kli -p`:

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

Mais:

- **Nós que gravam** (`"tools": "write"`): um nó só edita a sua pasta; dois ou mais ganham cada um uma cópia dela (um
  clone do APFS no macOS, um reflink onde o Linux tiver), rodam ali a checagem do projeto, e você aplica as mudanças
  que escolher. Os comandos deles rodam numa cerca (`sandbox-exec` no macOS, `bwrap` no Linux): gravam só na cópia e
  não alcançam rede nenhuma além da desta máquina.
- **Triagem:** com qualquer stack ligada, um modelo lê cada mensagem antes e manda o que não é o trabalho dela
  ("obrigado", "ok para push") para o modelo sozinho, e a stack pode ficar ligada. O trabalho vem do que os nós fazem
  (mudar arquivos, revisar, responder), ou você o escreve em `purpose`. Quem lê é o seu `model`, a menos que `"triage": { "model": … }`
  diga outro (um pequeno é mais rápido); `"triage": false` desliga.
- **`/stackbuilder`:** uma página servida pelo Kli em `127.0.0.1` (React Flow) para desenhar o grafo, testar com um
  pedido e salvar na configuração. A configuração continua sendo a verdade.
- **Sem relógio:** nenhum nó tem limite de tempo ou de passos. O Esc para todos.

## Runbooks

Um runbook é um programa com a estrutura de C e linguagem natural dentro dos marcadores. O Kli roda as variáveis, os
laços e as contas; um modelo só responde cada `?("…")`, e o lugar do marcador diz o que ele responde: sim ou não num
`if`, um dos casos num `switch`, um número num `int`, um texto no resto. Cada decisão vai para o rastro, com a
mensagem exata que o modelo recebeu.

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
kli run --dry hello.runbook                                   # onde pergunta a um modelo, a qual, quantas vezes
kli run hello.runbook quem=Ana --permission-mode acceptEdits  # o andamento no stderr, o return no stdout
```

Uma rodada de verdade, com um modelo local pequeno decidindo (`env.decide`) e um modelo de API escrevendo
(`env.model`):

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

**Os marcadores.** O lugar de um marcador diz o que volta e quem responde:

| O marcador | O que o modelo devolve | Quem responde |
|---|---|---|
| `?("…")` num `if`, num `while`, junto de `and`, `or`, `not` | sim ou não | `env.decide` |
| `?("…")` como `switch` | um dos rótulos dos `case` | `env.decide` |
| `?("…")` num `int` ou num `num` | um número | `env.decide` |
| `?("…")` numa `list<T>` ou num `struct` | JSON dessa forma | `env.model` |
| `?("…")` em qualquer outro lugar | um texto | `env.model` |
| `!("…")` | uma tarefa: o modelo trabalha na pasta com as ferramentas (o laço do Kli, ou um CLI como agente), e a última mensagem dele é o valor | `env.model` |

O `env.decide` é o modelo que você escolheu para a triagem, se escolheu (um pequeno, que responde com uma palavra),
e o `env.model` quando não há; um runbook pode definir os dois (`env.decide = "local/ollama/qwen3:14b";`). Um texto
sozinho numa condição é uma pergunta, e sozinho numa linha uma tarefa: `if ("$doc tem algum link quebrado?")`,
`"corrija os links quebrados de $doc";`. Uma pergunta pode levar exemplos (`ex("ECONNRESET ao baixar o bun",
"instavel")`), pedir algumas linhas de raciocínio antes (`?("…") think`), ir a um modelo só dela (`model forte =
"…";` e depois `?forte("…")`) ou escolher um item de uma lista que só se conhece ao rodar (`?("…") from lista`).

**Composição.** O `#include <skill>` põe uma skill à força nas tarefas e no que o modelo escreve; o `#include
"achar-codigo.runbook"` traz outro runbook como função; o `run(?("…") from runbooks("ops/*.runbook"))` roda um
escolhido na hora; e uma stack pode responder um marcador (`model banca = stack("revisao");`).

**A checagem do projeto.** O `check()` roda a checagem do próprio projeto (os testes que o Kli acha no
`package.json`, no `go.mod` e nos outros), sem pedir e na mesma cerca do nó de uma stack que grava: um runbook chama
um modelo forte só quando os testes falham, sem modelo nenhum no meio dessa decisão.

**Sorte que se repete.** O `random()`, o `pick(lista)`, o `shuffle(lista)` e a ordem das opções de um `from` vêm de
uma semente mestra por rodada, e cada sorteio deriva dela por HMAC-SHA-256. Com o `env.temperature` acima de 0, cada
pedido a um modelo leva uma semente derivada do mesmo jeito, e um servidor local (llama.cpp, vLLM, Ollama) dá a mesma
resposta de novo. A semente vai para o rastro e para o fim do `kli run`; o `kli run x.runbook --seed <hex>` repete os
sorteios, e as respostas onde o servidor respeita a semente; o `env.seed = "…";` a fixa no texto. Um modelo que
responde diferente num lugar não mexe nos sorteios dos outros.

**O quão certa foi uma decisão.** O `p(x)` de um sim ou não (ou de uma opção de um `from`) é a probabilidade da
resposta, lida dos `logprobs` da primeira palavra, onde o servidor os dá (llama.cpp, vLLM, Ollama); o `if` continua
decidindo pela resposta, e um `if (p(x) < 0.8)` pode perguntar a um modelo maior. O `sample(?("…"), n)` faz a mesma
pergunta n vezes, cada uma com a sua semente, e o `p`, a `entropy` e a `minentropy` (em bits) medem como as respostas
se espalham.

**Uma semente que ninguém escolheu.** O `env.seed = pulse("nist");` tira a semente do farol de aleatoriedade do NIST,
um pulso público e assinado por minuto; o Kli confere o certificado, a assinatura e a saída, e o rastro o guarda
inteiro para quem quiser conferir. O `kli prereg x.runbook --pulse 14:00` grava, antes de o pulso existir, o que a
rodada vai ser: os arquivos pelo SHA-256, os argumentos, os modelos e a hora do pulso. Com o commit e o push antes da
hora, o `kli run x.runbook --prereg x.prereg.json` espera o pulso, recusa a rodada que difere e roda com a semente
dele: um experimento que qualquer pessoa refaz, com uma semente que ninguém pôde escolher.

**Uma fonte física.** Para um sorteio que é só seu, o `env.seed = pulse("lab");` tira 32 bytes de um rfentropy seu
(nesta máquina ou numa que ela alcança), declarado no `"entropy"` da configuração com o endereço da API: o `/entropy
http://gpubox:8787` o aponta, e o `kli init` acha um nesta máquina. O Kli pergunta a saúde antes e não tira semente de
uma fonte que falhou num dos próprios testes; o rastro guarda essas verificações e os testes da fonte. Uma fonte que
não dá semente para o runbook, a não ser que um `??` diga o que toma o lugar dela: `pulse("lab") ?? pulse("nist") ??
pulse("system")`, o último o gerador desta máquina, que está sempre ali. A tela e o rastro dizem quando isso aconteceu.

**Ordens, medição conjunta e mundos.** O `?("…") from lista orders 4` pergunta em quatro ordens das opções, cada uma
uma vez em cada lugar, e fica com a resposta que mais ordens deram; o `p()` é essa parcela, e o rastro diz quando o
lugar decidiu. O `(tipo, urgente) = ?("…");` dá o valor de duas variáveis com uma resposta. O `superpose (pergunta) {
case "a": … case "b": … } collapse ?("…");` roda cada caso como um mundo, das mesmas variáveis, numa cópia da pasta
quando ele muda arquivos, e um modelo escolhe o que fica: só os arquivos dele chegam à pasta, pedidos como uma edição.
O `chi2(respostas, categorias)` é o p-valor do χ² de Pearson contra parcelas iguais; o `examples/dado.runbook` separa
o dado do Kli do de um modelo.

**Desenhos de experimento.** O `factor tom = ["seco", "educado", "irritado"];` declara um fator, e o `design d =
pairwise(intencao, tom, tamanho) exclude (…) repeat 5;` gera os casos: todas as combinações (`product`), cada par de
níveis em algum caso (`pairwise`, ou `cover(t, …)` para cada combinação de `t` fatores), as ordens de um quadrado
latino (`latin`) ou `n` casos parelhos (`stratified`). O `exclude` tira em código as combinações que não fazem
sentido, e o gerador cobre o resto. As rodadas vão numa ordem sorteada, e os empates do gerador também vêm da semente:
ninguém escolhe os casos à mão, e a mesma semente os refaz. O `foreach (caso in d)` percorre os casos (`caso.tom`,
`caso.case`, `caso.repeat`), e o `--dry` conta os casos, as rodadas e as inferências antes de gastar. O `analyze(d,
certos)` lê o resultado de cada rodada (sim ou não, ou um número): o acerto ou a média de cada nível com o intervalo
de 95%, um teste por fator que diz se o nível pesa e os pares de níveis que se afastam do todo, em markdown onde vai um
texto, ou em números para o runbook decidir com eles. O `solve("horario", problema)` passa um problema a um solver
seu, que a configuração nomeia com o comando em `"solvers"`: o modelo transforma o pedido em texto em restrições, o
solver (o CP-SAT, por exemplo) acha o plano, e o modelo o explica. Vai e volta JSON, com uma semente tirada da rodada
para os empates, e o solver roda sem pedir, numa cerca (grava só nas pastas temporárias, sem rede e sem as chaves).
O `examples/solvers/mochila.ts`, uma mochila em TypeScript rodada pelo Bun, mostra o contrato rodando, e o
`examples/o-que-cabe.runbook` o usa para escolher o que cabe numa semana.

**Conversas.** Cada pergunta é independente, e o que passa de uma para a outra está nas variáveis. Para um modelo
reescrever o próprio texto, o `thread t;` abre uma conversa e o `?("encurte") in t` pergunta nela, com os turnos de
antes. Ela só aceita perguntas que dão texto e acaba no fim do bloco. O `--dry` as marca, porque a entrada cresce a cada
turno.

**Voto.** O `?[a, b, c]("…")` faz a mesma pergunta a vários modelos, um depois do outro, e fica com a resposta que mais
da metade deles deu: num sim ou não, num `case`, num número ou num item de uma lista. Sem maioria, decide o `??`: o
`?? ?forte("…")` pergunta a um modelo mais forte só quando os outros discordam. O voto ajuda entre modelos de acerto
parecido; votar de novo no mesmo modelo quase só repete os erros dele.

**Ao mesmo tempo.** O `parallel foreach (f in arquivos) { … }` roda os itens de uma lista ao mesmo tempo, cada um
esperando uma vaga no servidor a que pergunta: `"slots": 4` num servidor da configuração (o `--parallel` do
llama.cpp, que o `kli init` e o `kli check` leem do `/props`), 1 sem o campo, 1 num CLI e 4 numa API. Uma variável de
fora só recebe o que soma a ela (`n++`, `achados += [f]`), aplicado na ordem da lista quando o último item acaba, como
um `foreach` deixaria; as tarefas também rodam nos itens, e o replay segue os passos de cada item.

**Replay.** O `kli run x.runbook --replay` segue o rastro da última rodada dele (ou o de uma sessão: `--replay
20261206-1828`) e devolve o que aquela rodada recebeu, sem perguntar a um modelo de novo, até o primeiro passo que
difere: uma pergunta com outro valor, outro modelo, um arquivo lido que mudou. Dali em diante roda de verdade, e a tela
marca a linha. No trecho devolvido, o que muda a pasta (gravações, comandos, `check()`, solvers, tarefas) não roda de
novo; só as leituras rodam. Uma rodada que parou no Esc ou num erro continua de onde parou, sem pagar de novo pelo que
ficou feito. No VS Code, é o botão Replay da extensão.

**Antes de gastar.** O `kli run --dry` lê o runbook e lista onde ele pergunta a um modelo, a qual e quantas vezes,
sem perguntar a nenhum. Um erro de digitação de um caractere no código nunca cria nem apaga uma pergunta: o Kli
experimentou cada um deles nos runbooks que existem, e o parser e o `check` recusam os que faziam isso.

**Onde escrever.** O `kli runbookbuilder` (ou o `/runbookbuilder`) abre uma página em `127.0.0.1`: o editor, o fluxo
tirado do programa e cada pergunta experimentada sozinha em modelos lado a lado, com o pedido que o `kli run` manda.

![O runbookbuilder: o hello.runbook no editor, com as medidas da última rodada acima de cada marcador, e o fluxo dele com o modelo de cada pergunta](landing/assets/runbookbuilder.jpg)

No VS Code, a extensão (`kli-runbook-<versão>.vsix`, no release) pinta o texto e, pelo `kli lsp`, mostra os
problemas enquanto se escreve, quem responde cada marcador, o completar e as medidas da última rodada acima de cada
linha; o Run, o Dry e o Replay rodam o `kli run` como uma tarefa do VS Code, e o Open runbook builder mostra a mesma
página num painel, no tema do VS Code, que volta quando o VS Code abre de novo.

**Depurar.** No VS Code, o F5 depura o runbook aberto com o `kli dap`: breakpoints, as variáveis e a pilha, o pedido
de cada pergunta antes de ir ao modelo e a resposta com o P, uma resposta forçada no lugar ("e se aqui desse no?") e
o Step Back, que roda a rodada de novo pelo próprio rastro, sem perguntar a um modelo, até a instrução de antes.
Qualquer editor que fale os protocolos de linguagem e de depuração pode usar o `kli lsp` e o `kli dap`. Na sessão, o
`/runbook` lista os runbooks de `runbooks/` daqui e de `~/.kli/runbooks/` e roda um, com a árvore na tela (o Esc
para, o Ctrl+B manda para o segundo plano). O `examples/docs-em-dia.runbook` confere se as docs ainda dizem o que o
código faz e corrige os detalhes. O resto vem fatia a fatia.

## Comandos

| Comando | O que faz |
|---|---|
| `kli` | uma sessão nesta pasta |
| `kli "pedido"` · `cat x \| kli "pedido"` | responde e sai; o que vem pelo pipe vira contexto |
| `kli init` | acha os CLIs, os servidores locais e as chaves de API desta máquina e grava uma configuração com stacks de exemplo |
| `kli locations` | onde a inferência roda: os locais, os provedores deles, as credenciais |
| `kli models [onde]` | os modelos que um local ou um provedor oferece |
| `kli check [onde]` | um pedido de uma palavra ao modelo de cada provedor (ou de um), medido |
| `kli run <arquivo> [a=b…]` | roda um runbook; com `--dry`, lista onde ele pergunta a um modelo, sem perguntar; com `--seed <hex>`, sorteia como uma rodada anterior; com `--prereg <arquivo>`, roda como foi pré-registrado; com `--replay [sessão]`, segue o rastro de uma rodada anterior até o primeiro passo que difere |
| `kli prereg <arquivo> [a=b…] --pulse <hora>` | pré-registra uma rodada: os arquivos, os argumentos, os modelos e o pulso do NIST de onde vem a semente |
| `kli stackbuilder` · `kli runbookbuilder [arquivo]` | as duas páginas no navegador |
| `kli lsp` | o servidor de linguagem dos runbooks, para um editor (a extensão do VS Code o inicia) |
| `kli dap` | o depurador dos runbooks, para um editor (o F5 da extensão do VS Code o inicia) |
| `kli sessions [id]` | as sessões recentes, ou o rastro de uma |
| `kli stats [--days N]` | desfechos, latência e tokens por modelo, respostas por dia |
| `kli mcp [list\|get\|add\|remove\|login\|logout\|approve]` | os servidores MCP: como cada um está e as ferramentas dele; cadastra um (`kli mcp add rag -- uvx rag-mcp`, `kli mcp add --transport http web https://example.com/mcp`), entra num que pede OAuth, aprova um do `.mcp.json` da pasta |
| `kli golem` | o mascote e as poses dele |

Opções: `-m, --model <local/provedor/modelo>` (só desta vez), `--stack <nome>`, `-p, --print` (nunca uma sessão),
`--permission-mode default|acceptEdits|plan` e `--json` (a saída para programas). Códigos de saída: 0 ok, 1 o
provedor falhou, 2 uso ou configuração, 130 interrompido.

## Configuração

`$KLI_CONFIG`, `./kli.json` ou `~/.kli/config.json`. As chaves de API ficam em `~/.kli/.env` (modo 600), e a
configuração só diz o nome da variável (`apiKeyEnv`). Configurações prontas:

| Arquivo | Fontes |
|---|---|
| [`examples/ollama.json`](examples/ollama.json) | só Ollama: dois modelos locais pequenos (`ollama pull qwen3:4b`, `ollama pull gemma3:4b`) |
| [`examples/clis.json`](examples/clis.json) | Claude Code, Antigravity e OpenCode, com uma stack de planejamento e outra de dois agentes gravando |
| [`examples/apis.json`](examples/apis.json) | Anthropic, Gemini (chave do AI Studio, pelo endpoint compatível com a OpenAI) e OpenRouter |
| [`kli.example.json`](kli.example.json) | um local de cada tipo: esta máquina, máquinas por SSH com túnel e com salto, Vertex AI, Anthropic, uma API compatível com a OpenAI |

Os servidores MCP ficam em `"mcpServers"`, no formato do `.mcp.json` do Claude Code (`command`, `args`, `env`; ou
`"type": "http"`, `url`, `headers`), com o `allow` (as ferramentas que rodam sem perguntar; o `ReadMcpResourceTool` lê
os recursos dele sem perguntar) e o `oauth` (`clientId`,
`clientSecretEnv`) para um servidor que pede login e não registra clientes. `${VAR}` lê o `~/.kli/.env`.

Numa sessão, `/model` e depois **a** cadastram uma fonte sem editar o arquivo; ao incluir uma máquina, o Kli acha
sozinho os CLIs e os servidores dela, aqui ou por SSH.

## Numa sessão

| Tecla ou comando | O que faz |
|---|---|
| `/model [nome]` | escolhe o modelo, ou inclui, edita e exclui fontes |
| `/stack [nome]` | uma stack responde no lugar do modelo (`/stack off`) |
| `/stack again` | a última mensagem que a triagem deu só ao modelo roda na stack inteira |
| `/triage [nome]` | o modelo que lê cada mensagem antes de uma stack: o seu, a menos que você escolha outro (`/triage default` volta a ele, `/triage off` desliga) |
| `/fallback [nome]` | o que responde quando o modelo, uma stack ou um runbook falha (`/fallback effort on` faz o trabalho, `off` explica; `/fallback off`) |
| `/entropy [url]` | de onde o `pulse()` de um runbook tira a semente: o farol do NIST, o gerador desta máquina e as APIs de rfentropy que você aponta, com a saúde de cada uma (`/entropy lab http://gpubox:8787`; `/entropy lab off`) |
| `/runbook [nome]` | os runbooks de `runbooks/` e de `~/.kli/runbooks/`; com um nome (e `nome=valor…`), roda um; o `--dry` lista onde ele pergunta a um modelo |
| `/stackbuilder` · `/runbookbuilder` | as duas páginas no navegador |
| `/tracker [id]` | esta sessão numa página ao lado do terminal: ao vivo, cada turno passo a passo, as perguntas e tarefas de um runbook linha por linha, uma busca na sessão inteira (⌘K ou Ctrl+K), a janela **Jobs** para acompanhar e parar o que roda em segundo plano, e o que se digita no terminal vale lá também: prompts, comandos `/` e `!`, menus, permissões; com um id, abre uma sessão antiga, só para ler |
| `/trackmode [on\|off]` | `on`: a página do `/tracker` abre sozinha em cada sessão, daí em diante; `off`: só quando você pede |
| `/jobs [id]` | os comandos, os CLIs e os runbooks em segundo plano; `/jobs b1` acompanha um ao vivo, com a saída inteira (`/jobs stop b1`, `/jobs stop all`) |
| `/folder [caminho]` | vai para outra pasta: uma lista para percorrer (→ olha dentro, ← sobe, Enter escolhe), e o Kli recomeça ali com uma sessão nova, como se você o tivesse rodado naquela pasta; `/folder ~/dev/site` vai direto |
| `/timemachine [id]` | as sessões de todas as pastas, a última usada primeiro: digite para achar uma por qualquer coisa que você escreveu nela, e o Enter a continua de onde parou, na pasta dela, com a conversa (`m` a junta à sessão da tela; → abre no navegador, para ler); com um id, vai direto |
| `/mcp` | os servidores MCP: como cada um está; o Enter entra, aprova ou conecta de novo |
| `/mcp__<servidor>__<prompt> [args]` | um prompt de um servidor MCP vai ao modelo, com os argumentos (o `/help` lista os prompts) |
| `/ide [off]` | liga ao VS Code (com a extensão do Kli): as edições abrem lá como diferenças para aceitar ou rejeitar, o arquivo e as linhas selecionadas vão com a mensagem, os problemas dele viram a ferramenta Diagnostics; no terminal dele, o Kli se liga sozinho |
| `/stats`, `/status`, `/new`, `/help`, `/exit` | o esperado |
| Shift+Tab | padrão → aceitar edições → plan mode |
| `@caminho` · `@servidor:endereço` | põe na mensagem um arquivo (`@src/a.ts`, `@src/a.ts#L10-20`, `@"minhas notas.md"`), a lista de uma pasta (`@src/`) ou um recurso de um servidor MCP; um menu completa (↑/↓, Enter ou Tab). Fora da pasta, e para um recurso, pergunta antes |
| `!comando` | você roda um comando, com o terminal (senha e login funcionam); o modelo recebe o que apareceu |
| Esc | para a resposta (todos os nós de uma stack) |
| Ctrl+B | manda para o segundo plano um comando, um runbook ou um CLI que está trabalhando |
| `\` + Enter, Ctrl+J, Option+Enter | uma linha nova no prompt, que quebra e cresce até 8 linhas |
| Option+←/→ · Ctrl+A, Ctrl+E · ↑/↓ | uma palavra para trás ou para a frente · o começo e o fim da linha · as linhas do prompt, depois os prompts enviados |
| Ctrl+W, Option+Delete, Alt+D · Ctrl+U, Ctrl+K · Ctrl+Y, Alt+Y · Ctrl+_ | apagam até o espaço, a palavra, a palavra da frente · até o começo, até o fim da linha · colam de volta · desfazem (as teclas do Claude Code) |

Os CLIs de programação trabalham como agentes na pasta onde o `kli` roda, com as próprias ferramentas, permissões e
logins (o Claude Code e o Antigravity com `--dangerously-skip-permissions`; no plan mode, só leem). Os modelos locais
e as APIs usam as ferramentas do próprio Kli, que perguntam antes de gravar ou de rodar qualquer coisa.

## Medido, não adivinhado

O Kli também é um laboratório: um comportamento que depende de um modelo é medido antes de sair, e os números ficam
em [`docs/kli.md`](docs/kli.md), junto da decisão que tomaram.

| A pergunta | O que se mediu | O que o Kli faz |
|---|---|---|
| Quem roda um runbook, o Kli ou o modelo? (03/12/2026) | O mesmo runbook de triagem sobre 30 logs de CI com gabarito, três rodadas cada. Pelo Kli, um modelo barato acertou 28 ou 29 causas e as 30 contagens, e os totais bateram com as linhas todas as vezes. Com o runbook inteiro na mão, o mesmo modelo acertou de 13 a 15 causas e de 5 a 11 contagens, e as próprias somas saíram erradas. Um modelo de fronteira acertou tudo, por 8 vezes o custo e sem rastro de cada decisão. | O Kli roda a estrutura; um modelo só responde os marcadores. |
| Como um marcador pergunta? (29/11/2026, 50 modelos) | Uma linha de sistema em inglês, os valores em blocos `<var>`, a pergunta como foi escrita e o formato. O mesmo pedido todo em português derrubou um modelo de 1,7B de 59 para 46 de 88. | Todo marcador manda esse pedido. |
| O valor no lugar do `$nome`, ou num bloco? (03/12/2026, 5 modelos, 855 decisões) | 725 acertos com o bloco, 680 com o valor solto na pergunta, 696 com ele entre aspas; os modelos pequenos foram os que mais perderam. | O valor fica no bloco, e um nome que também é palavra vai entre aspas (`"$idioma"`). |
| Um erro de digitação pode virar uma inferência? (30/11/2026, cerca de 121 mil erros de um caractere) | Sem as guardas, 14 erros criavam uma tarefa nova (um `=` digitado como `;`) e 12 apagavam uma pergunta. | Quatro regras no parser e no `check` levaram os dois a zero. |
| Uma skill inteira num sim ou não? (29/11/2026) | A skill inteira derrubou o qwen2.5-7b de 61 para 53 de 70; a seção certa foi tão bem quanto a skill inteira, com um quinto dos tokens. | As skills vão nas tarefas e no que o modelo escreve; nas decisões, só uma seção nomeada, quando pedida. |
| Que modelo lê cada mensagem para uma stack? (03/11/2026, 78 mensagens) | O qwen2.5-7b num `llama-server`: 74 acertos em 0,3 s; o Gemini 3.5 Flash Lite: 75 em 1 s. | Um modelo local pequeno faz a triagem, com uma resposta de uma palavra cortada em 32 tokens. |

## Estado

macOS e Linux; Windows só pelo WSL, sem teste. Por enquanto, só texto: uma imagem ou um áudio de uma
ferramenta MCP são descritos ao modelo, não mandados. Do MCP: as ferramentas, os recursos (também com
`@servidor:recurso`), os prompts e a *elicitation* (o servidor pergunta a você); o *sampling* fica de fora, como no
Claude Code.

O comportamento inteiro, com o porquê de cada decisão, está em [`docs/kli.md`](docs/kli.md). O guia de instalação
para a sua IA seguir está em [`docs/instalacao.md`](docs/instalacao.md). O programa em si, as mensagens e o código
são em inglês.

## Desenvolvimento

TypeScript no Bun, sem dependências de execução além das que servem às páginas, empacotadas no binário: o React, o
React Flow do stackbuilder e o CodeMirror e o Lezer do editor do runbookbuilder. Os provedores são chamados por
HTTP direto (sem SDK); o laço do agente e a tela são do próprio Kli.

```sh
bun test               # sem rede, sem os CLIs de verdade; a sua configuração, as chaves e as sessões ficam intactas
bun run typecheck
bun run build          # dist/kli
bun run dev "pedido"   # direto do código
bun run release        # dist/release: os quatro binários, a extensão do VS Code e o SHA256SUMS
```

Uma tag `v<versão>` compila os binários e publica o release no GitHub.

### Onde o Kli é desenvolvido

O Kli é escrito num repositório privado, o `pacmanalx/kli-lab`: o código, os testes, as docs, as issues de
desenvolvimento e os experimentos que medem cada comportamento antes de ele sair. O que é aprovado lá chega a este
repositório, uma entrega por vez, com os mesmos arquivos, e daqui saem as tags e os releases. Os dois têm o mesmo Kli;
só o lab guarda os experimentos, os aprendizados e as notas de desenho que ainda estão sendo medidas.

## Licença

[MIT](LICENSE.md) © 2026 Alexandre Pereira

O retrato que o `/jobs` mostra (`src/cli/portrait.ts`) é desenhado em texto a partir da foto
[Steve Jobs Headshot 2010](https://commons.wikimedia.org/wiki/File:Steve_Jobs_Headshot_2010-CROP_(cropped_2).jpg), de
Matt Yohe, com a licença [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Esse desenho é distribuído
sob a mesma licença, CC BY-SA 3.0, e não sob a MIT.
