---
name: kli-runbooks
description: As regras dos runbooks do Kli, programas com a estrutura de C em que um modelo só responde os marcadores ?{ } (o token decisório). Use antes de mexer em src/core/runbook/ (parser, check, ask, run), no kli run, no --dry, nos eventos runbook e decide, no pedido ou no leitor de um marcador, e ao começar uma fatia nova do runbook.
---

# Kli · Runbooks

O que o runbook faz e por quê está no `docs/kli.md` ("Runbooks"). O desenho inteiro, com as sete fatias, as medidas
e as decisões em aberto, é do Alexandre e fica fora deste repositório; aqui ficam as regras que o código já segue.

## 1. Onde mora

| O quê | Onde |
|---|---|
| Ler o texto e montar a árvore | `src/core/runbook/parser.ts` (léxico e parser por descida recursiva, à mão) |
| Conferir nomes, chamadas e modelos; dar a cada marcador o seu token; os pontos do `--dry` | `src/core/runbook/check.ts` |
| O pedido de um marcador, o leitor da resposta, a nova tentativa | `src/core/runbook/ask.ts` |
| Executar: escopos, laços, `env`, as funções do Kli, o rastro | `src/core/runbook/run.ts` |
| O que um programa lê e grava, com a permissão das ferramentas | `Workspace.readText`, `writeText`, `files`, `search`, `command` (`src/core/tools.ts`) |
| `kli run` e `--dry` | `src/cli/args.ts`, `src/cli/main.ts` e a tela em `src/cli/runbook-view.ts` |
| Testes | `test/runbook-parser.test.ts`, `runbook-check.test.ts`, `runbook-run.test.ts` (roteador falso), `runbook-view.test.ts`; o `examples/*.runbook` passa no `test/examples.test.ts` |

Sem dependência nova: o parser é escrito à mão (skill `kli-stack`). O núcleo não importa nada de `src/cli`.

## 2. A linguagem

- **C:** `;` obrigatório; `int` corta o que vem depois do ponto ao ser guardado; `switch` sem `break` segue para o
  próximo `case`; o que é zero, texto vazio ou lista vazia é falso. Escopos de bloco, como no C.
- **`and`, `or`, `not`:** o `!` é das tarefas (`!{ }`); `&&`, `||` e `!` dão erro dizendo o que escrever.
- **`x = valor` declara** `x` no escopo em que está, se ainda não existir.
- **Textos:** `$nome`, `$nome.campo` e `${expressão}`, que pode ter textos dentro (`"${join(l, "+")}"`). `\$` é um `$`.
- **Durações:** `300ms`, `10s`, `5min`, `2h` viram milissegundos.
- **Um campo depois do ponto** pode ser palavra da linguagem (`env.model`).
- **O texto volta igual:** o léxico guarda espaços e comentários como tokens, e o teste confere que juntá-los dá o
  arquivo. Não quebre isso: o editor e a página das próximas fatias dependem dele.
- **O que vem depois** (`#include`, `!{ }`, `struct`, `from`, `superpose`, `thread`) é recusado **pelo nome**, com
  a fatia em que entra (`LATER` no `parser.ts`), e não como erro de sintaxe.

## 3. O marcador `?{ }`

- **O tipo do token vem do lugar** (`check.ts`, `Want`): `if`, `while`, `do`, `for` e os lados de `and`, `or` e
  `not` pedem sim ou não; um `switch`, um dos `case` (palavras ou textos, nunca números); uma variável `int` ou `num`,
  um número, com a faixa; ao lado de um número numa comparação, um número; o resto, texto. Uma lista de um marcador
  é da fatia 2 (JSON).
- **Quem responde:** sim ou não, opção e número → `env.decide` (padrão: o modelo da triagem, senão o `env.model`);
  texto → `env.model` (padrão: o `-m`, senão o modelo da configuração); `?nome{ }` → a variável `model nome`.
- **O pedido foi medido** (29/11/2026, 50 modelos): a linha de sistema em inglês (`SYSTEM`), os valores em `<var>`, a
  pergunta como foi escrita (com `$nome`), o formato v2 (`formatOf`). **Mudou o texto do pedido, do formato ou da nova
  tentativa? Meça de novo** antes, com modelos pequenos e grandes: tudo em português derrubou o de 1,7B de 59 para 46
  em 88, e um sistema que explicava as marcas fez um modelo responder `<var>no</var>` em 41 de 88.
- **Cortes:** sim ou não, opção e número em 32 tokens, temperatura 0 (ou `env.temperature`); o texto sem corte. Um
  valor acima de 30 mil caracteres vai cortado no meio, e o corte é dito.
- **`ex:`** vira um par de turnos antes da pergunta, com o valor do exemplo **entre aspas no lugar do `$nome`** (como
  o lab mediu). Só com um valor citado; a resposta do exemplo precisa caber no token (um dos `case`, um número na
  faixa), e o `check` confere.
- **O leitor** (`readAnswer`) tira tags, crases, negrito, aspas e o formato repetido na frente; o sim ou não vale pela
  primeira palavra (ou pela última linha, se for só a palavra), como a triagem; o número, pela última linha quando há
  vários; a opção, pela primeira palavra que for um `case`. Um texto só perde as aspas em volta: o markdown fica.
- **Nova tentativa:** uma, com a frase medida ("That is not in the format asked (…)"). Na segunda falha, ou quando o
  modelo não responde, vale o `??`; sem ele, o runbook para na linha com o modelo e a resposta crua.
- **Folga para pensar** (`THINKING_ROOM`, 30/11/2026): uma resposta vazia que gastou o corte inteiro (ou com
  `thinkingTokens`) é de um modelo que pensa antes de responder (o `gpt-oss-20b` num `llama-server` respondeu vazio
  duas vezes). Ela é pedida de novo, igual, com 32 + 4.096 tokens, antes da nova tentativa de formato, e o
  `decide` ganha `thought`. Não tire o corte de 32: sem ele, um modelo pequeno fala por 2 mil tokens (o lfm3 na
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
- **O Esc também para um laço que nunca pergunta a um modelo:** o `tick()` cede a vez a cada 256 passos.
- **`kli run` não tem a quem perguntar**, como o `kli -p`: o que pede permissão é recusado, com a linha e o motivo.

## 5. Rastro

- **`runbook`** no começo (nome, arquivo, argumentos e a semente mestra, 64 hex, **desde a primeira fatia**, para o
  replay valer sempre) e no fim (ok, interrompido ou o erro com a linha; o `return` no `content`).
- **`decide`** por marcador: a linha (marca `line`), o tipo, quem respondeu, o tempo, o valor (um texto não: vai o
  tamanho, e o texto está no `response`), `retried`, `default` (o `??`), o motivo, e no `content` a **mensagem exata**
  que o modelo recebeu, com os valores. Sem ela, não se audita nem se repete uma decisão.
- **`print`**, e os `request`, `response` e `tool` com as marcas `runbook` e `line`.
- **Evento novo** entra no `TraceEvent` e no `describeEvent` do `kli sessions` (o typecheck cobra).

## 6. Fatias

A primeira (núcleo, `kli run`, `--dry`) está feita. As próximas, cada uma com o seu issue no `pacmanalx/kli`
(acompanhamento no #15): tarefas `!{ }`, skills, JSON e raciocínio por passo (#4); `#include` de runbooks, `/runbook`
na tela e medidas por linha (#5); linha livre (#6); incerteza e sementes (#7); motor combinatório (#8); replay,
`parallel foreach` e voto (#9). A interface vem atrás de cada uma (#10 a #14).

Decisões do desenho que já valem para as próximas (medidas no lab):

- **Skill nas decisões:** nas tarefas e no que o `env.model` escreve; nas decisões do `env.decide`, só quando pedida e
  só a seção que interessa. Modelo de 2B ou menos, nenhuma.
- **`env.decide` de 7B para cima**, e nunca um CLI (2 a 6 s e 3 a 15 mil tokens por decisão).
- **Opções de `from lista` embaralhadas pela semente;** numa escolha sem resposta certa, várias ordens.
- **O replay lê o rastro,** não pergunta de novo: nem a mesma semente refaz todas as respostas.
- **Sem saída imposta pelo servidor** (JSON schema): neutra no acerto e nem todo servidor aceita.
