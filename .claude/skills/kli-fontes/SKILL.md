---
name: kli-fontes
description: As regras das fontes de inferência do Kli, em três níveis (local, provedor, modelo), mais configuração, descoberta, SSH e túneis, chaves, reserva e protocolos (openai, vertex, anthropic, harness). Use antes de mexer em config.ts, locations.ts, discover.ts, tunnels.ts, secrets.ts, router.ts, nos provedores ou no /model, e ao incluir um tipo de local ou um protocolo novo.
---

# Kli · Fontes: locais, provedores e modelos

## 1. Três níveis, um nome

- **O nome do modelo:** os três níveis separados por barra, `local/provedor/modelo`. Exemplos: `mac/ollama/lfm3`,
  `gpubox/claude/haiku`, `vertex/deepseek-ai/deepseek-v4.1-flash-maas`.
- **Numa API:** o provedor é quem fez o modelo e faz parte do id (`anthropic/claude-sonnet-5-5`).
- **Nome incompleto:** o que fica de fora vem do padrão; `mac/agy`, por exemplo, é o Antigravity no modelo dele.
- **Onde o nome vale:** em `/model <nome>`, em `kli -m <nome>`, no `model` e no `fallback` da configuração.
- **Escolher no `/model`** torna o modelo o padrão: ele vai para o `model` da configuração, e o arquivo anterior fica
  em `.bak`. Para usar outro modelo uma vez só: `kli -m`.
- **Gravar a configuração é sempre pelo `Core.change`** (`src/core/index.ts`, Kli 1.4.1), com uma função que recebe a
  configuração e devolve a cópia mudada (`putProvider`, `setModel`…). Ele lê o arquivo de novo antes de aplicar, porque
  outro `kli` pode ter gravado depois que este abriu; nunca grave uma cópia montada antes de uma espera ou de um
  formulário. A função pode rodar duas vezes: só copia. O modelo que responde na sessão não muda pelo `/model` de outro
  `kli`. Um arquivo que não carrega recusa a mudança. Uma tela que edita o que está na configuração chama o
  `Core.refresh` ao abrir. O `saveConfig` direto é só do `kli init`.
- **Configuração antiga** (perfis, `providers`, `destinations`) é recusada com uma mensagem. Os perfis saíram em
  30/10/2026 e não voltam.

## 2. Tipos de local

| Tipo | Campos | Provedores |
|---|---|---|
| `machine` | sem `host`/`ssh` é esta máquina; `ssh` ou `host`, `jump` (`ssh -J`), `sshOptions` | `server` {`port`, `tunnel?`, `model?`, `extra?`, `slots?`} ou `cli` {`command`, `args?`, `agentArgs?`, `model?`} |
| `google` | `project`, `region?` (`global` por padrão), `apiKeyEnv?` (sem chave, vale o login do `gcloud`) | quem fez o modelo (`google`, `deepseek-ai`...) |
| `anthropic` | `apiKeyEnv?` | `anthropic` |
| `api` | `url`, `apiKeyEnv?` (qualquer serviço compatível com OpenAI) | quem fez o modelo |

Por baixo, há quatro protocolos:
- **`openai`:** os servidores locais e as APIs compatíveis.
- **`vertex`:** Gemini nativo (`streamGenerateContent`) para `google/*`, e o endpoint compatível com OpenAI para os
  outros.
- **`anthropic`:** a Messages API.
- **`harness`:** os CLIs (skill `kli-ferramentas`).

## 3. Descoberta (o **f** e o incluir máquina)

- **O que procura:** as portas 11434 (Ollama), 8080 (llama.cpp), 1234 (LM Studio) e 8000 (vLLM), e os CLIs de
  `CLI_PRESETS`.
- **Numa máquina remota:** uma conexão SSH só, com `bash -lc`. O script termina com `true`, para que uma porta
  fechada no fim não pareça falha do ssh.
- **Servidor visto só no localhost de lá:** entra com `tunnel: true`.
- **As vagas** (`slots`, Kli 0.25.0, decisão do Alexandre em 06/12/2026): quantos pedidos um servidor responde ao
  mesmo tempo, o `--parallel` do llama.cpp, que um `parallel foreach` respeita (skill `kli-runbooks`). A descoberta
  lê o `total_slots` do `/props` (`serverSlots`, 1,5 s; numa máquina remota, um `curl` no mesmo ssh, no
  `discoveryScript`) e grava o campo; o `kli check` avisa quando o servidor diz outro número (`Core.slotsOff`). Sem o
  campo, 1; um CLI, 1; uma API, 4 (`API_SLOTS`, `src/core/slots.ts`). O Ollama não tem `/props`: o campo se escreve à
  mão, igual ao `OLLAMA_NUM_PARALLEL` do serviço (o Kli não muda o servidor).
- **O que o `OpenAIProvider` conserta de um servidor local** (`providers/openai.ts`, 23/11/2026):
  - **chamada escrita como texto** (`callsInText`): a resposta inteira `{"name", "arguments"}`, cada chamada entre
    `<tool_call>`, ou cada uma num bloco ``` quando todo bloco da resposta é chamada, com o nome de uma ferramenta
    oferecida, vira chamada; qualquer outro texto é resposta;
  - **a janela cheia** (`fullNotice`): uma resposta de 2048 tokens ou mais num servidor sem chave pergunta uma vez ao
    `/api/ps` do Ollama a janela carregada, e avisa uma vez quando a conversa chegou a ela (o Ollama corta o começo
    sem dizer). O Kli não muda a janela: o `/v1` do Ollama ignora `num_ctx`, e o servidor é da pessoa.

## 4. SSH e túneis

- **O comando** (`sshCommand`): `BatchMode=yes` (só chave, nunca senha nem pergunta), `ConnectTimeout=10`, `-J`
  quando há `jump`, e por último as `sshOptions`.
- **Máquina nova:** como o ssh do Kli nunca pergunta, a primeira conexão é feita à mão, uma vez, para conferir e
  aceitar a chave da máquina (`!ssh -J gpubox usuário@host true`). O `sshWhy` transforma "Host key verification failed"
  nessa instrução. Quando a chave mudou, ele sugere o `ssh-keygen -R` e avisa do risco.
- **O código do Kli nunca escreve em `~/.ssh`.**
- **Túnel:** `ssh -N -L 127.0.0.1:<livre>:127.0.0.1:<porta>` com `ExitOnForwardFailure` e
  `ServerAliveInterval=15`/`ServerAliveCountMax=3`. Há um túnel por máquina e porta, aberto quando é preciso e
  fechado na saída do Kli. Uma falha é tentada de novo na próxima vez.
- **Túnel que caiu:** quando o `ssh` de um túnel termina (o Mac dormiu, a rede caiu), ele sai da lista e o próximo uso
  abre outro, numa porta nova. Por isso o `Router.connect` monta a conexão a cada uso e refaz o provedor quando a URL
  mudou: guardar o provedor com a porta velha fazia o Kli bater numa porta morta ("cannot connect to
  http://127.0.0.1:…") até ser reaberto (01/11/2026).
- **CLI remoto:** roda por `ssh … bash -lc` em `~/.kli/harness`, isolado. A pasta da pessoa não existe lá.

## 5. Chaves

- **Onde ficam:** em `~/.kli/.env` (ou `$KLI_ENV`), com permissão só do dono. A configuração guarda só o nome da
  variável (`apiKeyEnv`).
- **Precedência:** uma variável de ambiente já definida vale mais que o arquivo.
- **Fora do `process.env`:** as chaves do arquivo nunca entram nele, então não chegam aos CLIs que o Kli roda (o
  Claude Code trocaria o login da pessoa pela API paga).
- **Na tela** a chave aparece como `••••1234`. Nunca aparece no rastro, numa mensagem de erro ou num teste.
- **Google:** também aceita o login do `gcloud`, sem chave.

## 6. Reserva (fallback)

- **A decisão** (05/12/2026, as palavras do Alexandre: "se qualquer coisa falhar seja num modelo, numa stack ou num
  runbook, quem responde é o modelo de fallback"; "se fallback_effort for true ele tenta cobrir a rotina que falhou, se
  for false ele simplesmente tenta explicar o erro que ocorreu e diz onde deu problema").
- **A forma:** `"fallback": { "models": [...], "effort": true }`. A lista antiga é lida como `{ models }`, e sem
  `effort` vale `true` (`validateConfig` normaliza; lista vazia tira a reserva). Muda pelo `/fallback` (`setFallback`
  em `config.ts`, `Core.setFallback`), gravada como o `/model`. O `kli init` não grava reserva (decisão dele).
- **Onde mora:** `src/core/fallback.ts` (`fallbackOf`, `cascade`, `Failure`, os pedidos de quem explica e de quem
  termina um runbook, `rescuers`, `rescueTrace`, `explainFailure`). O `Router.order` usa `cascade(config)`: os modelos
  da reserva só quando ela cobre.
- **`effort` ligado, a reserva cobre:**
  - **o modelo:** a lista é tentada em ordem quando ele falha **antes** de entregar texto; depois que o texto começou,
    a falha é do turno;
  - **a stack:** só quando nenhuma saída respondeu, a reserva responde sozinha (`Core.coverSession`); num nó, nunca
    (skill `kli-stacks`);
  - **o runbook:** quando ele para num erro, `RunbookRunner.rescue` (skill `kli-runbooks`).
- **`effort` desligado, a reserva explica:** nada cai para ela (a cascata fica vazia); o que falhou falha, e ela
  recebe o `Failure` (o que, onde, os erros, o pedido, o contexto, cortados no meio a 30 mil caracteres) e explica sem
  ferramentas, pelo `EXPLAIN_SYSTEM`. **A língua foi medida** (05/12/2026): com "in the language of the person's
  request", o qwen2.5:7b explicou em inglês um pedido em português; com "the same language as the text in the
  <request> block… a request in Portuguese gets an explanation in Portuguese", explicou em português nas seis rodadas.
  O relatório de quem termina um runbook segue a mesma regra. Mudou um desses textos? Confira com um modelo pequeno.
- **Nunca o modelo que acabou de falhar** explica ou cobre (`rescuers`): ele falharia de novo.
- **Onde aparece:** cada falha vai para o rodapé e para o rastro (`failure` e `fallback`), com o motivo real, não um
  "erro" genérico. A reserva que entra depois grava `rescue` (`of`, `mode`, `to`, `where`, `reason`) e marca os
  eventos dela com `rescue`: as estatísticas os contam no modelo, mas não como prompt (`stats.ts`), e cada `rescue`
  soma em `fallbacks`. A tela diz quem entrou com a linha `↷ the fallback …` (`rescueLine`).
- **Não entram:** a triagem (`fallback: []`), os nós de uma stack, as perguntas lado a lado do runbookbuilder e os
  testes das páginas, que mostram a falha como ela é.

## 7. Fontes de entropia (`"entropy"`)

- **Não são fontes de inferência:** servem ao `pulse("nome")` dos runbooks (skill `kli-runbooks`), uma semente física
  de um rfentropy (`rfent serve`). A configuração guarda o nome e o endereço da API (`{ "lab": { "url":
  "http://gpubox:8787" } }`); o Kli só aponta para ela, nunca a instala nem a mexe (decisão do Alexandre, 05/12/2026).
- **Validação** (`entropyProblems`, `config.ts`): o nome segue o `NAME` dos locais; `nist` (o farol) e `system` (o
  gerador desta máquina) são embutidos e recusados; o `url` começa com `http://` ou `https://`.
- **Sem túnel nem SSH:** a API é alcançada como está (esta máquina, a rede local, uma VPN). Cada pedido tem 30 s,
  porque não é a resposta de um modelo.
- **No `kli init`:** `http://127.0.0.1:8787/api/health` por 1,5 s (`ENTROPY_URL`); achando, entra como `local`.
- **`/entropy`** (tela cheia, `entropyCommand` no `tui.ts`) grava pelo `Core.setEntropy` (`setEntropy` no `config.ts`),
  como o `/fallback`. O endereço digitado passa pelo `entropyUrl` (o `http://` na frente; um host sem porta ganha a
  8787) e o nome sai do host (`entropyName`: `local` para esta máquina, a primeira palavra do host, o IP com `-`).
  Grava mesmo sem resposta e mostra a saúde pelo `physicalHealth` (3 s, `ENTROPY_LOOK_MS`).

## 8. Solvers (`"solvers"`)

- **Não são fontes de inferência:** servem ao `solve("nome", problema)` dos runbooks (skill `kli-runbooks`). A
  configuração guarda o nome e a linha de comando (`{ "horario": { "command": "python3 ~/solvers/horario.py" } }`);
  o runbook só usa o nome. Decisão do Alexandre (06/12/2026): declarado aqui, o solver roda sem pedir, numa cerca.
- **Validação** (`solverProblems`, `config.ts`): o nome segue o `NAME` dos locais; o `command` é um texto não vazio.
- **Nesta máquina:** o comando roda pelo `bash -c`, sem SSH nem túnel, e a cerca tira a rede. Não há `/solver` nem
  descoberta no `kli init`: a pessoa escreve o solver e o declara à mão.

## 9. Protocolo novo ou mudança num provedor

- **Sem SDK:** HTTP direto, com `fetch`; o streaming passa pelo `providers/sse.ts`.
- **Ferramentas:** são traduzidas no núcleo:
  - `tool_calls` (os pedaços são juntados por `index`);
  - `tool_use`/`tool_result` agrupados;
  - `functionCall`, que devolve a `thoughtSignature` pela `Message.raw`.

  Um servidor que recusa ferramentas (400 com tool ou jinja) recebe o pedido de novo sem elas, e o Kli avisa.
- **`instructions` de um servidor:** vai no fim da mensagem de sistema (ou vira uma) só para os modelos daquele
  servidor (`openaiMessages`). Use quando o modelo só aceita algo ali. Exemplo: o Nemotron no exo só desliga o
  raciocínio com `/no_think`, e o exo ignora `chat_template_kwargs.enable_thinking` e `reasoning_effort`.
- **Cluster exo:** o `/v1/models` dele traz o catálogo inteiro (uns 120 modelos), sem dizer o que está carregado.
  Quando os itens vêm com `owned_by: "exo"`, o Kli lê o `/state` e lista só os carregados, uma linha por modelo, com
  as máquinas (`exoLoaded`). Sem o `/state`, mostra o catálogo como veio.
- **Sem tempo-limite na resposta** (03/11/2026, decisão do Alexandre): nenhum pedido de chat tem `AbortSignal.timeout`
  nem `timeoutMs`, num servidor, numa API ou num CLI. Só o `signal` do Esc para. Tempo-limite só no que não é a
  resposta de um modelo: descoberta (`discover.ts`), listas de modelos (`getJson`, `models.ts`) e o `kli check`.
  O campo `timeoutMs` saiu dos tipos; numa configuração antiga ele fica e é ignorado.
  - **O `fetch` do Bun tem o limite dele** (5 minutos sem receber um byte; caiu aos 360 s, Bun 1.4.4), e só o
    `timeout: false` o desliga. Todo `fetch` que espera a resposta de um modelo ou de uma chamada MCP leva o
    `NO_LIMIT` (`providers/http.ts`, Kli 1.6.1). O `test/quiet.test.ts` confere os três protocolos e o MCP em 10 s,
    com o limite encurtado pelo `BUN_CONFIG_HTTP_IDLE_TIMEOUT`: um protocolo novo entra nele.
  - **Uma máquina que some** é percebida pelo keepalive do TCP, que o Bun liga sozinho (72 s, medido no Linux).
- **Uma chamada só pode cortar a resposta** (`ChatRequest.maxTokens`, 03/11/2026): `max_tokens` no OpenAI e na
  Anthropic, `maxOutputTokens` no Gemini, acima do `maxTokens` do local. Serve à triagem, que lê uma palavra. Um CLI
  não tem esse corte.
- **Uma chamada pode levar uma semente** (`ChatRequest.seed`, 05/12/2026, Kli 0.14.0): `seed` no OpenAI e
  `generationConfig.seed` no Gemini; a Anthropic e os CLIs não têm, e respondem sem ela. Quem mandou a semente diz na
  resposta (`ChatResponse.seed`), e o roteador a põe no evento `response`. Uma API compatível que recusa o campo (400
  ou 422 que fala em `seed`) recebe o pedido de novo sem ele, com um aviso uma vez, e dali em diante não recebe semente
  (`noSeed`, como o `noTools`). Hoje só um runbook a manda, numa pergunta com temperatura acima de 0 (skill
  `kli-runbooks`).
- **Uma chamada pode pedir os `logprobs`** (`ChatRequest.logprobs`, quantas alternativas por token; 05/12/2026, Kli
  0.15.0): `logprobs: true` e `top_logprobs` no OpenAI, lidos de cada pedaço do streaming
  (`choices[0].logprobs.content`) para o `ChatResponse.logprobs` (`TokenChoice`: o token, o logprob e as
  alternativas). O Ollama 0.40 os dá no `/v1` com streaming, até 20. O Gemini, a Anthropic e os CLIs ficam sem. Uma API
  que recusa (400 ou 422 que fala em `logprob`, como um modelo de raciocínio da OpenAI) recebe o pedido de novo sem
  eles, com um aviso uma vez (`noLogprobs`). Hoje só um runbook os pede, quando lê o `p()` de uma resposta.
- **A mensagem final de um CLI (`ChatResponse.final`, 06/11/2026):** o `HarnessProvider` guarda onde o texto estava a
  cada ferramenta do CLI (`cuts`) e o `lastMessage` devolve o que veio depois da última (ou o trecho de antes, se ele
  terminou numa ferramenta); sem ferramenta, ou quando isso é o texto todo, fica `undefined`. Não use o campo final
  de cada CLI: o `result` do Claude Code é a última mensagem, mas o `response` do Antigravity é o texto inteiro, e o
  Kimi e o OpenCode não têm nenhum (medido nos quatro, com um pedido que obriga a narrar, usar ferramenta e
  responder). O `text` continua sendo tudo, para a tela. Quem usa o `final` é a stack (skill `kli-stacks`).
- **Lista de modelos:** vem do próprio provedor (`/v1/models`; `agy models`; `opencode models`; os apelidos do
  Claude Code).
- **llama.cpp com um modelo só** (`owned_by: "llamacpp"`, um item): o id é o caminho do arquivo quando o
  `llama-server` sobe sem `--alias`. O Kli lista o nome do arquivo (`fileModelName`: sem pasta, sem `.gguf`, sem
  `-00001-of-00003`), porque com um modelo só o servidor responde a qualquer nome (conferido em 30/11/2026 com
  `qualquer-coisa`). Com vários (o modo roteador), o nome escolhe o modelo: não mexa. Nunca encurte o id do vLLM,
  que confere o nome. Por responder a qualquer nome, um servidor que trocou de modelo segue atendendo pelo nome
  antigo da configuração, e a tela e o rastro mostram esse nome: o `kli check` lista o servidor e avisa quando o
  modelo que ele serve não é o do nome (`ModelInfo.anyName`, `Core.servesOther`; 03/12/2026, Kli 0.11.1).
- **Teste com servidor falso** (`Bun.serve`) em `test/<nome>.test.ts`. Depois, teste com o provedor real por uma
  cópia da configuração (skill `kli-entrega`).
- **Coisas já descobertas:**
  - no Vertex, os modelos de parceiros só aparecem no host regional (`us-central1`), e só os `-maas` respondem;
  - o `opencode models` às vezes volta vazio quando roda em paralelo: tente uma vez de novo;
  - o Kimi com `-p` não aceita `--plan`, `--auto` nem `--yolo`.
