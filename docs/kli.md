# Kli — o harness de estudo (desde 30/10/2026)

**Kli** (כלי) quer dizer "instrumento", "ferramenta", "vaso". Na Cabala, os *kelim* são os vasos que recebem e
conduzem a luz.

## Papel

- **O que é:** um harness de terminal em que qualquer pessoa registra todas as suas fontes de inferência (servidores
  locais, outras máquinas por SSH, APIs e outros CLIs) e as usa de um lugar só: escolher e trocar de modelo, reserva,
  rastro, estatísticas, ferramentas e stacks, que juntam vários modelos numa resposta.
- **Também é um laboratório:** o Kli mede como cada modelo e cada harness se comporta, e o que se aprende muda o
  próprio Kli. As decisões ficam registradas aqui, com a data.
- **O núcleo fica numa biblioteca separada do comando de terminal.** Assim, o que der certo pode ser levado a outro
  lugar sem arrastar o CLI junto.

## Escopo atual

- **Só texto.** O multimodal entra depois.
- **Comando:** `kli`, binário único compilado com o Bun.
- **Idioma:** o harness é todo em inglês (comandos, opções, status, mensagens, configuração, rastro e código), como
  os harnesses de mercado. Quem decide a língua da conversa é o modelo: as instruções pedem para responder na
  língua de quem escreve. Estes documentos da equipe seguem em português.
- **Stack:** TypeScript no Bun. O acesso aos provedores é HTTP direto (sem SDK) e o laço é nosso (sem framework de
  agente), para que o que se aprende valha fora dele, em qualquer linguagem.

## Mascote

O golem de barro: o *kli* é o vaso de barro e o golem é feito do mesmo barro. Os olhos e a inscrição *emet*
(אמת, "verdade") na testa acendem quando ele está ativo. Na lenda, apagar o aleph deixa *met* (מת, "morto") e o
golem para: é o que aparece ao sair (`met · bye`).

Na tela cheia ele acompanha o que o Kli está fazendo (`src/cli/animation.ts`):

| Momento | O golem |
|---|---|
| Abriu o Kli | dá oi (acena por 1,2 s) |
| Parado | pisca a cada 3 s e dá tchau a cada 30 s sem ninguém digitar (cada tecla zera a contagem) |
| Esperando o modelo | anda sem sair do lugar |
| Recebendo a resposta | anda mais rápido, e a inscrição se escreve letra por letra, da direita para a esquerda |
| A reserva entrou | balança a cabeça e volta a andar |
| Erro | desaba e fica sentado sem o aleph (*met*) até a próxima pergunta |
| 5 min sem tecla | dorme: olhos fechados e inscrição apagada; qualquer tecla acorda |

A tela só redesenha quando a pose muda, e dormindo não roda nada. `KLI_ANIMATION=off` deixa o golem parado (menos
movimento na tela, ou terminal lento por SSH). `kli golem` mostra todas as poses.
O tempo dele vem de um relógio que nunca volta (`performance.now`), não da hora do sistema: até a 1.15.0, se o sistema
acertasse a hora para trás com o golem acenando ou andando, a pose não existia e o Kli caía (01/01/2027).

```
  ▟████▙
  █▄██▄█
  ▜████▛
 ▐▌████▐▌
 ▝▘█▌▐█▝▘
```

## Rodar, testar, compilar

Para instalar numa máquina nova, inclusive a de outra pessoa, siga o `docs/instalacao.md`. Ele foi escrito para a IA
da pessoa (Claude Code, Antigravity) seguir: pré-requisitos, build, link no PATH, a configuração com os CLIs e as
conferências.

```
bun install                 # as dependências das páginas (React, React Flow, CodeMirror, Lezer) e as de desenvolvimento
bun run dev "pergunta"      # roda direto do código
bun test                    # testes
bun run typecheck           # confere os tipos
bun run build               # gera dist/kli
bun run dev init            # grava ~/.kli/config.json com as fontes desta máquina
```

Os túneis até as outras máquinas não precisam ser abertos à mão: o Kli abre os dele quando precisa.

Códigos de saída: `0` ok, `1` falha do provedor, `2` erro de uso ou de configuração, `130` interrompido.

## Como se usa

```
kli "quanto é 25% de 80?"          # responde e sai (o mesmo que kli -p "...")
kli                                # sessão interativa
git diff | kli "revise"            # o que vem pela entrada padrão vira contexto
kli "explique @src/a.ts"           # o arquivo vai com a pergunta (ver O @)
kli -m mac/ollama/lfm3 "..."       # escolhe o modelo: local/provedor/modelo
kli --stack compare "..."          # uma stack responde, desta vez (ver Model stacks)
kli init                           # acha as fontes desta máquina e grava a configuração, com stacks de exemplo
kli locations                      # locais e provedores: onde ficam, modelo padrão, credenciais (sem rede)
kli models [onde]                  # os modelos que um local ou provedor oferece (kli models lab/ollama)
kli check [onde]                   # manda "ok" para o modelo padrão de cada provedor (ou de um) e mede
kli sessions [id]                  # as últimas sessões, ou o rastro de uma
kli stats [--days N]               # gráficos do rastro: desfechos, latência e tokens por modelo, respostas por dia
kli run x.runbook [nome=valor…]    # roda um runbook: o Kli roda a estrutura; um modelo responde cada ?("…") e faz cada !("…") (ver Runbooks)
kli run --dry x.runbook            # confere o runbook e lista onde ele pergunta a um modelo, sem perguntar
kli run x.runbook --replay [sessão] # segue o rastro de uma rodada: devolve o que ela recebeu até o primeiro passo diferente
kli lsp                            # o servidor de linguagem dos runbooks, para um editor (a extensão do VS Code o sobe)
kli dap                            # o depurador dos runbooks, para um editor (o F5 da extensão do VS Code o sobe)
kli runbookbuilder [arquivo]       # a página para escrever runbooks: o editor, o fluxo, cada pergunta experimentada
                                   # (--json: o endereço em JSON, sem abrir o navegador, para um editor; o VS Code)
kli golem                          # o mascote e as poses
```

**Começar: `kli init`** (21/11/2026). Sem configuração, o Kli manda rodar o `kli init`. Ele procura nesta máquina os
CLIs que conhece (no `PATH`), os servidores nas portas de sempre, com os modelos que servem (os de embedding ficam de
fora), e as chaves de API já definidas (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`,
`OPENAI_API_KEY`, no ambiente ou no `~/.kli/.env`). Grava em `$KLI_CONFIG` ou `~/.kli/config.json`, e nunca por cima
de um arquivo que já existe. A máquina vira o local `local`; o modelo padrão é o mais forte que achou (um CLI, depois
uma API com modelo, depois um modelo local). Com dois modelos ou mais, entram as stacks `compare`, `review` e
`choose`, com dois modelos de servidores ou CLIs diferentes quando há; com dois CLIs, também a `agents` (cada um grava
numa cópia, um juiz compara). Quem dá o veredito da `review`, julga a `agents` ou escolhe na `choose` (quando não há
pessoa a quem perguntar) é um terceiro modelo, quando há um à altura: o Opus do Claude Code, senão outro CLI ou API; um
modelo local só quando os dois que respondem também são locais. Sem terceiro, é o mais forte dos dois. Antes era sempre
ele, na `agents` até a 1.16.0 e na `choose` até a 1.17.0: dava nota ao próprio trabalho e podia escolher a própria
resposta. O Claude Code sozinho já faz par: o Sonnet e o Haiku. Só a Anthropic entra com modelo: as outras APIs ficam
como locais, para escolher o modelo no `/model`. Sem nada achado, o `kli init` não grava e diz o que instalar. O
`examples/` tem configurações prontas (só Ollama, só CLIs, só APIs).

Na sessão (tela cheia): `/model` abre os locais, e `/model mac/ollama/lfm3` troca direto (detalhes abaixo); `/stack`
escolhe uma stack para responder no lugar do modelo (`/stack off` volta ao modelo); `/fallback` escolhe a reserva, o
que responde quando algo falha (ver Reserva); `/entropy` aponta a API de um rfentropy, a fonte física da semente de
um runbook (ver Runbooks, a quinta fatia, parte 6); `/runbook` lista os runbooks e
`/runbook <nome> [nome=valor…]` roda um (ver Runbooks), e `/runbook <nome> --replay [sessão]` segue o rastro de uma rodada dele (ver Runbooks, a sétima fatia, parte 1); `/runbookbuilder` abre a página para escrevê-los; `/tracker` abre a sessão numa página ao lado do terminal (ver "A sessão numa página: `/tracker`"), e `/trackmode on` faz isso sozinho em cada sessão; `/folder` leva o Kli a outra pasta e `/timemachine` continua uma sessão de antes (abaixo); `/ide` liga o Kli ao VS Code (ver "O editor ligado"); `/stats` mostra os gráficos da sessão, `/jobs` os comandos, os CLIs e os runbooks em segundo plano (`/jobs b1` acompanha um deles ao vivo), `/new` (ou `/clear`), `/status`, `/help`, `/exit` (ou `/quit`, ou só `exit` ou `quit`, como no Claude Code); `!comando` roda um comando
você mesmo; `@caminho` põe um arquivo ou uma pasta na mensagem, e `@servidor:endereço`, um recurso MCP (abaixo); Esc ou Ctrl+C interrompe só a resposta; Ctrl+B manda para o segundo plano o comando, o runbook ou o CLI que está trabalhando;
o prompt edita como o do Claude Code (abaixo).

**O prompt edita como o do Claude Code** (09/12/2026, Kli 0.29.0). O texto quebra na largura e cresce para baixo até
8 linhas (decisão do Alexandre: "8 linhas, é o suficiente"). Um prompt mais alto mostra as linhas em volta do cursor,
com `↑` ou `↓` na margem onde há mais. Antes, a linha corria na horizontal e o começo sumia. As teclas são as da
página "Interactive mode" do Claude Code:
- **uma linha nova:** `\` + Enter e Ctrl+J, em todo terminal; Option+Enter, com o Option como Meta; Shift+Enter, onde
  o terminal o manda diferente do Enter. O Enter sozinho envia. O Kli não grava atalho na configuração do terminal de
  ninguém (o Claude Code tem o `/terminal-setup` para isso): no terminal do VS Code, o Shift+Enter chega como o Enter
  e envia;
- **andar:** ←/→ vão um caractere; Option+←/→ (e Alt+B e Alt+F, Ctrl+←/→) vão uma palavra, feita de letras e dígitos
  (o `_`, o `.` e a `/` separam); Ctrl+A e Ctrl+E vão ao começo e ao fim da linha; ↑/↓ (e Ctrl+P e Ctrl+N) andam
  pelas linhas do prompt e, da primeira ou da última, trazem os prompts enviados. O que você digitava volta depois do
  mais novo;
- **apagar:** Ctrl+W apaga até o espaço anterior (um caminho sai inteiro); Option+Delete, só a palavra; Alt+D, a
  palavra da frente; Ctrl+U, até o começo da linha; Ctrl+K, até o fim. No começo ou no fim, o Ctrl+U e o Ctrl+K apagam
  a quebra de linha: apertando de novo, sobem ou descem pelas linhas. **O Ctrl+U mudou:** apagava o prompt inteiro, e
  agora faz como no Claude Code (decisão do Alexandre); apagar tudo é o Ctrl+C;
- **colar de volta e desfazer:** o que essas teclas apagam vai para uma lista, a mesma no Kli inteiro (o que o prompt
  cortou cola num formulário). O Ctrl+Y cola o último, e o Alt+Y logo depois troca pelo anterior; o que se apagou em
  sequência cola como um só. O Ctrl+_ desfaz a digitação uma palavra por vez, uma colagem de uma vez, e também o
  prompt que o Ctrl+C limpou.

Cada terminal manda bytes diferentes para a mesma tecla: o Option+← chega como `ESC b`, como `ESC [1;3D` ou, com o
Option como Meta, com um `ESC` antes da seta, e o Kli aceita todos. Com o Option como Meta, o terminal põe um `ESC`
antes da tecla, e o Kli lia esse `ESC` sozinho, como o Esc: até a 0.28.0, o Option+Delete e o Option+Enter **paravam
a resposta** que estava chegando. Agora o `ESC` seguido de Delete, de Enter ou de uma seta é uma tecla só. O cursor
anda por grafemas (um emoji com tom de pele ou uma letra com acento contam como um), e o texto colado perde os
caracteres de controle, menos a quebra de linha e o tab: um `ESC` colado redesenharia a tela. Os campos de texto dos
formulários (o `/model`, os locais) editam com as mesmas teclas, numa linha.

**Ir para outra pasta: `/folder`** (01/01/2027, Kli 1.13.0, pedido do Alexandre: "é como se rodássemos o kli pelo cli da
pasta escolhida"). O `/folder` abre a lista das pastas a partir da atual: ↑/↓ e digitar acham uma, → olha dentro dela,
← sobe, Enter escolhe e Esc desiste. Um ponto digitado traz as pastas escondidas, e um caminho digitado vale também. O
`/folder ~/dev/site` vai direto.
- **A sessão termina e outra começa na pasta escolhida,** como num `cd` seguido de `kli`: a conversa, as permissões, o
  modo do Shift+Tab, as instruções (`AGENTS.md`, `CLAUDE.md`), a configuração (um `kli.json` dali), os servidores do
  `.mcp.json` e a ligação com o editor são os de lá. Um `-m` da linha de comando valia só para a primeira sessão. A
  conversa de antes fica no histórico do terminal e no rastro.
- **O que não serve é dito antes,** e a sessão atual continua: a pasta que não existe ou não abre, a configuração dela
  que não carrega, a pasta em que o Kli já está.
- **O que roda em segundo plano para,** como no `/exit`. Por isso, com algum job rodando, a lista avisa quantos, e o
  `/folder <caminho>` abre a lista nessa pasta e espera o Enter, em vez de ir direto.
- **A página do `/tracker`,** se estava aberta, abre de novo para a sessão nova: cada sessão tem o próprio endereço.
- **Durante uma resposta** ele não vale, como os outros comandos. Ao sair do Kli, o terminal está na pasta em que você o
  abriu: um programa não muda a pasta do shell.

**Continuar uma sessão de antes: `/timemachine`** (01/01/2027, Kli 1.15.0, pedido do Alexandre: "uma ferramenta para
listarmos sessões e continuarmos a que quisermos"). Lista as sessões de todas as pastas, a última usada primeiro, com o
que se pediu, a pasta, quando, os turnos e o modelo. ↑/↓ e digitar acham uma: o filtro procura em **todos os prompts** dela,
na pasta, no modelo e no id. Enter continua a sessão, → a abre no navegador para ler (o `/tracker <id>`) e Esc
desiste. O `/timemachine 20270101-1438` vai direto. `m` junta a sessão escolhida à atual (abaixo).
- **Continuar é no mesmo arquivo:** o rastro cresce com um evento `resume`, e o id é o mesmo. Abrir uma sessão e não
  pedir nada não muda o arquivo (a não ser que um servidor MCP se conecte, o que fica registrado).
- **A conversa é refeita a partir do rastro:** os prompts, as respostas e as ferramentas do Kli, com a entrada e a
  saída. Como na sessão, fica de fora um prompt que terminou sem resposta (um erro, um Esc). De uma stack entra o que ela
  respondeu, e os nós ouvem os 5 últimos turnos. A tela imprime os 10 últimos turnos, com as ferramentas de cada um numa
  linha; o `/tracker` tem a sessão inteira.
- **O resto é de agora,** porque a troca é a do `/folder`: o Kli recomeça na pasta daquela sessão, com as instruções, a
  configuração, o modelo e os servidores MCP de hoje. O que foi permitido antes é perguntado de novo, e o que roda em
  segundo plano para (a lista avisa).
- **O que o rastro não tem não volta:** o conteúdo de um `@arquivo` (o modelo é avisado de que precisa ler de novo), o
  meio de uma saída acima de 20 mil caracteres e, antes da 1.8.0, a saída das ferramentas e a pasta. Uma sessão sem
  pasta continua na pasta atual; uma cuja pasta sumiu também, depois de um segundo Enter. Com `"sessions": { "content":
  false }` não há o que continuar, e a lista diz isso.
- **Não aparecem** as rodadas de runbook sozinhas (`kli run`), que não são conversa: o `/tracker <id>` as abre.
- **Uma sessão aberta em outro terminal também está na lista,** e o Kli não sabe que ela está aberta. Continuá-la aqui
  põe as duas conversas no mesmo rastro: feche a outra antes.

**Juntar uma sessão à atual: `m` no `/timemachine`** (01/01/2027, Kli 1.15.0, pedido do Alexandre: "o resultado final é a
sessão atual"). A conversa da sessão escolhida entra na que está na tela, que continua com o mesmo id, na mesma pasta e
com as mesmas permissões. A outra não muda e segue na lista. Nada recomeça, e o que roda em segundo plano continua.
- **O `m` pergunta antes,** porque juntar não tem volta: Enter junta, Esc desiste. Como digitar procura na lista, outra
  letra depois do `m` começa uma busca ("memo"). No meio de uma busca o `m` é letra; ↑ ou ↓ volta para a lista, e ali
  ele junta.
- **A conversa que veio fica antes da atual,** para o modelo continuar do ponto em que você estava. Com a próxima
  mensagem ele é avisado de que sessão, pasta e data aqueles turnos são, e de que os arquivos podem ter mudado. Vem o
  mesmo que viria ao continuar aquela sessão, ferramentas incluídas. Os nós de uma stack ouvem os 5 últimos turnos dela.
- **O rastro guarda uma cópia,** num evento `merge`: a sessão continua completa mesmo que o arquivo da outra suma. As
  estatísticas não contam os turnos duas vezes. No `/tracker`, a sessão que veio é um turno só, com as perguntas e as
  respostas, e o filtro do `/timemachine` acha a atual também pelos prompts dela. Com `"sessions": { "content": false }` a cópia
  não é gravada: a junção vale só até o Kli fechar.
- **A mesma sessão entra uma vez só,** mesmo que tenha crescido depois. Uma sem nenhuma resposta não entra.
- **O contexto soma:** duas sessões longas podem passar do que o modelo aceita, e o Kli não resume nem corta.

**Um texto colado entra inteiro, de qualquer tamanho** (22/12/2026, Kli 1.6.6). O terminal entrega a colagem em blocos
(no macOS, de cerca de 1 KB). Até a 1.6.5 o Kli lia cada bloco sozinho: do segundo em diante, o texto valia como
digitado, e a primeira quebra de linha **enviava o pedaço** sem ninguém apertar Enter. Agora ele guarda os blocos até o
terminal dizer que a colagem acabou, e nada dela vale como tecla. Se esse fim nunca chegar (uma conexão que caiu no
meio), o Ctrl+C devolve o teclado, com o que chegou no prompt. O limite que resta é o contexto do modelo.

**O `@` põe um arquivo ou um recurso na mensagem** (15/12/2026, Kli 1.5.0), como no Claude Code. O modelo recebe o
conteúdo junto da pergunta, sem precisar de uma ferramenta para ler, o que ajuda mais os modelos pequenos:

| O que se digita | O que vai com a mensagem |
|---|---|
| `@src/a.ts` | o arquivo, com as linhas numeradas, como no Read |
| `@src/a.ts#L10-20` (ou `#L7`, `#10-20`) | só essas linhas |
| `@"minhas notas.md"` | um caminho com espaço, entre aspas |
| `@src/` | a lista do que a pasta tem, não o conteúdo |
| `@docs:docs://kli/install` | um recurso de um servidor MCP: `@servidor:endereço` (ver MCP) |

- **O menu:** ao digitar `@`, o menu abre embaixo do prompt com os arquivos e as pastas do projeto e com os recursos
  dos servidores conectados. O que se digita filtra, por um pedaço do caminho ou pelo começo das palavras dele
  (`@srctui` acha `src/cli/tui.ts`). ↑/↓ (ou Ctrl+P e Ctrl+N) escolhem, e Enter ou Tab pegam. Numa pasta, o Tab entra
  nela e o Enter fica com ela. Com a menção já completa, o Enter envia. O Esc fecha o menu naquele `@`, e o Ctrl+_
  desfaz o que ele pôs. O ↑ do histórico e uma colagem não abrem o menu. A lista vem do `rg` e deixa de fora o que o
  `.gitignore` deixa, o `.git` e o `node_modules` (sem o `rg`, o Kli anda pelas pastas e o `.gitignore` não conta); um
  caminho que ela não tem se acha pela pasta (`@dist/`). `@./`, `@../`, `@~/` e `@/` listam o disco pasta por pasta. A
  pasta pessoal e as de cima dela não são varridas.
- **O que é uma menção:** só o que existe. Um `@joao`, um `@types/node` e um `@Override` são palavras e vão como
  foram escritos. A pontuação do fim é da frase (`veja @src/a.ts, por favor`). Vale só o que a **pessoa digita**: o
  que vem por um pipe, o texto que um servidor MCP devolve num prompt, o `!comando`, os argumentos de um `/comando` e
  as tarefas de um runbook não passam por isso.
- **A permissão é a da ferramenta que lê.** Na pasta, nada pergunta. Fora dela, o Kli pergunta, como no Read, e um
  recurso pergunta como no `ReadMcpResourceTool` (com o mesmo "don't ask again" por servidor e o mesmo `allow`). No
  plan, um recurso é recusado.
- **Se a pessoa recusa, ou o servidor não dá o recurso, a mensagem não vai:** o texto volta ao prompt, e nenhum modelo
  responde sem o que se apontou. No `kli -p`, que não tem a quem perguntar, isso é um erro antes de gastar modelo, com
  o que fazer. Um arquivo binário não para a mensagem: o modelo fica sabendo que ele não foi lido.
- **O tamanho:** um arquivo vai até 100 mil caracteres (~25 mil tokens, o limite do Claude Code), em linhas inteiras,
  e o fim diz de que linha continuar com o Read. O `AGENTS.md` ou o `CLAUDE.md` da pasta do arquivo vai junto, e o
  arquivo conta como lido: o modelo já pode editá-lo.
- **Na conversa,** cada menção aparece sob a pergunta, com o resumo do que se leu (`@src/a.ts`, `Read 120 lines`), e o
  rastro guarda no `prompt` os nomes e os resumos (`mentions`), sem o conteúdo.
- **Numa stack,** o Kli lê uma vez, e todos os nós recebem. O nó `ground` procura só com as palavras digitadas, e a
  triagem lê só elas. A reserva e o `/stack again` levam as mesmas menções.

**Diferenças do Claude Code:** no `claude -p`, um recurso com `@` fica como texto; no `kli -p`, ele é lido quando o
`allow` do servidor deixa. Os prompts MCP já funcionavam ali, e os modelos pequenos erram o endereço quando leem
sozinhos (ver "Os recursos").

**O `@` sai do texto que vai ao modelo quando o Kli leu o que ele aponta** (`veja @src/a.ts` chega como `veja
src/a.ts`). O Claude Code, como modelo, abre por conta própria todo `@` que acha no pedido. Medido em 15/12/2026 com o
Haiku e um arquivo de 28 KB: 36,7 mil tokens de entrada sem o arquivo, 50,1 mil com o conteúdo, 63,4 mil com o conteúdo
e o `@`. Ele ia duas vezes, e de novo a cada turno. Sem o `@`, vai uma. O que o Kli não leu fica com o `@`, e assim o
Claude Code, como agente e no plan, ainda abre uma imagem apontada.

**Um `@caminho` dentro de um texto de fora** (um arquivo anexado, um pipe, o valor de um runbook) também é aberto pelo
Claude Code, de qualquer lugar do disco e sem ferramenta nenhuma: quem escreveu o texto escolhia um arquivo da máquina
para entrar no pedido. Isolado, isso acabou na 1.5.0 (ver "CLIs como agentes"). Como agente e no plan, continua:
cuidado com texto de fora quando quem responde é o Claude Code na sua pasta.

**A conversa fica no terminal**, como no Claude Code: cada pergunta, resposta, ferramenta e stack que termina vai para
o histórico de rolagem do próprio terminal, então rolar para cima (a roda do mouse, o trackpad, Shift+PgUp) chega até
o começo da sessão, e uma resposta maior que a tela vai para lá linha a linha, enquanto chega. Só a parte de baixo é
redesenhada no lugar: o que ainda está mudando (a resposta chegando, a ferramenta rodando, a stack trabalhando), o
golem com o status, a linha de digitação e as dicas. Ao mudar o tamanho da janela, a conversa é impressa de novo na
largura nova (Ctrl+L faz o mesmo), e `/new` limpa a tela. O `!comando` roda logo abaixo da conversa, e o que ele
imprime fica ali. Ao sair, a conversa continua no terminal.

**Onde cada coisa começa e acaba** (08/12), como no Claude Code: a resposta do modelo começa num `●` e acaba na linha
das medidas (o modelo, o tempo, os tokens), alinhada sob o texto; cada pergunta, resposta, ferramenta e comando começa
separado do anterior por uma linha em branco. O `/comando` que você digita fica na conversa (`› /status`), e o que ele
responde vem logo abaixo, preso a ele por um `⎿`, até o próximo; as notas do Kli (`⎿ interrupted`, a reserva que
entrou, o editor que saiu) se penduram do mesmo jeito no que veio antes. **Aqui o Kli difere do Claude Code:** o que
o Kli responde vem na cor normal do terminal, não em cinza. Em cinza, um `/status` e um `/help` seguidos viravam um
bloco apagado e sem divisa, difícil de ler; o cinza ficou só para o que é marca (o `⎿`, as medidas, as dicas).
O `/help`, o `/status`, o `/entropy`, o `/jobs` e o `/runbook` vêm em duas colunas, em blocos com título (no `/help`,
Commands, Keys e Here; no `/status`, Who answers, Here e Session; nos outros, a lista e os comandos dela): o nome numa
coluna e o texto quebrando ao lado dele, sem nunca correr para baixo do nome seguinte. Os blocos de nomes de tamanho
parecido começam os textos na mesma coluna. No `/entropy`, cada fonte tem o endereço e, embaixo, o que a saúde dela
disse; no `/jobs`, cada tarefa tem o que é e, embaixo, o fim do que imprimiu (de um CLI, o pedido e o markdown
desenhado; ver "Um CLI que fica depois da resposta"). Um caminho longo demais para a linha
quebra depois de uma `/`. Numa tela estreita, cada texto vai embaixo do seu nome.
O `kli --help` usa as mesmas duas colunas, na largura do terminal. O `--dry` e as medidas por linha de um runbook (no
`kli run`, no `/runbook` e no `kli sessions`) quebram uma linha longa demais embaixo da própria coluna, nunca na
margem; o `--dry`, sem espaço para a tabela, põe cada ponto em duas linhas: a linha e a pergunta, e embaixo o tipo, o
modelo e onde ela é feita. Num pipe ou num arquivo, as linhas saem inteiras.

**Uma graça no `/jobs`** (08/12, pedido do Alexandre): com a tela larga o bastante, o `/jobs` mostra o retrato do Steve
Jobs na primeira coluna e o que roda em segundo plano na segunda. A segunda coluna precisa de 60 colunas (o terminal,
de 97); mais estreita, a lista vem sozinha, na largura toda. Até a 1.1.0 bastavam 40, e o que um CLI disse vinha numa
coluna de 36, com o nome dele quebrado no meio (12/12/2026). O retrato é texto (`src/cli/portrait.ts`), feito da
foto "Steve Jobs Headshot 2010", de Matt Yohe, no Wikimedia Commons, com a licença CC BY-SA 3.0. O desenho guarda o
brilho de cada célula, e a tela escolhe os caracteres pelo fundo do terminal, escuro ou claro. Por ser uma adaptação
daquela foto, ele vai sob CC BY-SA 3.0, com o crédito no arquivo e nos READMEs, e não sob a MIT do resto do Kli.

**A resposta aparece com o markdown desenhado** (10/11), como no Claude Code, em todo modelo (servidor, API ou CLI) e
nas colunas de uma stack (`src/cli/markdown.ts`). Os modelos respondem em markdown; antes a tela só quebrava o texto
em linhas, e as marcas ficavam no meio da leitura (`**`, crases, as `|` de uma tabela cortadas entre linhas):
- **título** sem os `#`, em negrito (o de nível 1 também sublinhado); **negrito**, *itálico* e ~~riscado~~ sem as
  marcas; `código` na cor ciano do próprio terminal, que se lê no fundo claro e no escuro;
- **listas** com a marca (`-` ou o número) e a continuação alinhada sob o texto; **citação** com `▎` à esquerda;
  **linha horizontal** de ponta a ponta; **link** com o endereço ao lado, entre parênteses;
- **bloco de código** sem as cercas, recuado, linha por linha (cortada, não quebrada por palavra), e nada dentro dele
  é lido como markdown;
- **tabela** com bordas. As colunas encolhem até caber na largura, a mais larga primeiro, e o texto quebra dentro da
  célula; com células de várias linhas, uma linha separa as linhas da tabela. Uma coluna não fica mais estreita que a
  sua palavra mais longa (de 8 a 20 colunas); se nem assim couber, cada linha da tabela vira um registro, com cada
  célula sob o nome da coluna. Um `|` dentro de código ou escapado (`\|`) é da célula, e um `<br>` quebra a linha
  dentro dela;
- o que não forma par fica como foi escrito: `snake_case`, `2 * 3`, uma crase sozinha;
- **enquanto a resposta chega**, cada linha que terminou fica como está e vai para o histórico de rolagem; só a linha
  que está sendo escrita e uma tabela que ainda pode crescer (as colunas dependem de todas as linhas) esperam;
- o `kli -p` continua imprimindo o texto como o modelo mandou, como o `claude -p`: ele vai para outro programa ou
  arquivo.

### Locais, provedores e modelos (`/model`)

Todo modelo que a pessoa tem fica ao alcance de uma configuração simples, em três níveis:

| Local (onde) | Provedor (quem serve) | Modelo |
|---|---|---|
| esta máquina (`mac`) | servidor: `ollama`, `llama.cpp`, LM Studio, vLLM | o que o servidor lista |
| outra máquina (`gpubox`, `lab`) | servidor, ou CLI: `claude`, `agy`, `opencode`, `kimi` ou outro | o que o servidor ou o CLI lista |
| API (`vertex`, `anthropic`, OpenRouter...) | quem fez o modelo: `google`, `deepseek-ai`, `zai-org`... | o que a API oferece |

O modelo tem um nome só, com os três níveis: `mac/ollama/lfm3`, `gpubox/claude/haiku`,
`vertex/deepseek-ai/deepseek-v4.1-flash-maas`. Numa API o provedor faz parte do id (`anthropic/claude-sonnet-5-5`), e
o que ficar de fora vem do padrão: `vertex` é o modelo padrão dele, `mac/agy` é o Antigravity no modelo dele. Vale em
`/model <nome>`, em `kli -m <nome>`, no `model` e no `fallback` da configuração.

No `/model`, Enter desce um nível e, no modelo, passa a usá-lo; Esc volta. No nível dos modelos, digitar filtra a
lista, e um nome que a lista não tem pode ser digitado. **a**, **e** e **d** incluem, editam e excluem locais e
provedores:

- **Local:** esta máquina, outra máquina (endereço; SSH `usuário@host` ou um apelido do `~/.ssh/config`; e, se
  precisar, uma máquina para passar no caminho, `ssh -J`) ou uma API (Google, Anthropic, ou qualquer serviço
  compatível com OpenAI). Ao incluir uma máquina, o Kli procura o que tem nela: as portas do Ollama (11434), do
  llama.cpp (8080), do LM Studio (1234) e do vLLM (8000), e os CLIs que ele conhece; de um llama.cpp, também quantos
  pedidos ele responde ao mesmo tempo (`"slots"`). Numa máquina remota isso vai por uma conexão SSH só. **f** procura de novo e inclui o que for novo.
- **Provedor numa outra máquina:** um servidor que só escuta em `localhost` lá é alcançado
  por um túnel SSH que o próprio Kli abre e fecha, e que ele abre de novo sozinho se cair (o Mac dormiu, a rede
  caiu); um CLI roda lá via SSH, com o login daquela máquina, numa pasta
  neutra (`~/.kli/harness`). O SSH do Kli só usa chaves e nunca pergunta nada; por isso a primeira conexão com uma
  máquina nova é feita uma vez à mão, para conferir e aceitar a chave dela (no Kli, `!ssh -J gpubox usuário@host true`).
  Quando falta a chave, ou quando ela mudou, o erro diz isso e mostra o comando.
- **Sem tempo-limite.** Nenhum modelo tem tempo-limite: um servidor, uma API ou um CLI responde pelo tempo que
  precisar, até terminar ou até você apertar Esc (decisão de 03/11/2026, depois de o Antigravity ser cortado aos 15
  minutos com onze arquivos mudados). Um `timeoutMs` que tenha ficado numa configuração é ignorado; pode apagar.
  Continuam com limite só as coisas que não são a resposta de um modelo: a descoberta, as listas de modelos, o
  `kli check` e os comandos que o modelo pede (o Bash, como no Claude Code, e a checagem do projeto num nó).
  Até a 1.6.0, um servidor ou uma API que ficasse 5 minutos sem mandar nada caía mesmo assim, antes de começar ou no
  meio da resposta: era o limite do `fetch` do Bun, que a 1.6.1 desliga (medido em 15/12/2026, com o modelo calado
  por 7 minutos). Uma máquina que some (dormiu, perdeu a rede) não prende a conversa: a conexão cai em cerca de 1
  minuto (72 s, medido no Linux), com `lost the connection to …`, e a reserva entra se o texto ainda não começou.
- **CLIs que o Kli conhece** (Claude Code, Antigravity, OpenCode, Kimi Code) trabalham como agentes, na pasta onde o
  `kli` roda, com as ferramentas e as permissões deles: quem instalou o CLI e o escolheu deu a permissão. Cada passo
  aparece na conversa como os do Kli (detalhes em Ferramentas). Qualquer outro CLI entra com os argumentos que a
  pessoa der (`{prompt}`, `{model}` e `{mode}` são trocados), e a resposta é lida como texto.
- **Instruções de um servidor:** `"instructions"` num provedor `server` vai no fim da mensagem de sistema só para os
  modelos dele. Serve para o que o modelo só aceita ali: o Nemotron de um cluster exo (local `cluster`, provedor
  `exo`, porta 52415) só para de pensar em voz alta com `"instructions": "/no_think"`, porque o exo ignora `enable_thinking` e
  `reasoning_effort` (31/10/2026).
- **A janela de contexto de um servidor.** O Ollama carrega cada modelo com uma janela pequena (4096 tokens num
  notebook, mesmo num modelo que aceita 256 mil), e a API compatível com OpenAI, que o Kli usa, não aceita `num_ctx`.
  Passou dela, o Ollama tira o começo da conversa sem avisar: as instruções e as ferramentas vão embora no meio do
  trabalho. Quando uma resposta de um servidor local, sem chave, soma 2048 tokens ou mais, o Kli pergunta uma vez ao
  `/api/ps` com que janela o modelo está carregado; se a conversa chegou a ela, a tela avisa uma vez (`the
  conversation (6464 tokens) reached the 4096 the server keeps for qwen3:14b…`), e numa stack o aviso vai na linha do
  nó e no rastro. Para dar mais: `OLLAMA_CONTEXT_LENGTH` no serviço do Ollama, ou um modelo com `PARAMETER num_ctx`
  (`FROM qwen3:14b` e `PARAMETER num_ctx 16384` num Modelfile, e `ollama create qwen3:14b-16k -f Modelfile`). No
  llama.cpp a janela é o `-c` do `llama-server`, dividida pelo `--parallel`. (23/11/2026: o qwen3 14B entrou com 3063
  tokens, pensou mais 3401, perdeu as ferramentas e descreveu a correção em vez de fazê-la.)
- **Enter no campo Modelo** lista o que o local ou provedor oferece: `/v1/models` (com tamanho e quantização no Ollama
  e no llama.cpp; num cluster exo, só os modelos carregados, com as máquinas em que cada um roda, porque o
  `/v1/models` do exo traz o catálogo inteiro), os Gemini e os modelos de parceiros prontos para chamar (os `-maas`: DeepSeek, GLM, gpt-oss,
  Llama) na API do Google, `/v1/models` da Anthropic, `agy models`, `opencode models` e os apelidos do Claude Code.
  Um llama.cpp com um modelo só aparece pelo nome do arquivo (`gpt-oss-20b-MXFP4`), não pelo caminho que o
  `llama-server` devolve quando sobe sem `--alias` (`/models/gpt-oss-20b-MXFP4.gguf`, que dava
  `local/llama.cpp//models/…`): com um modelo só, ele responde a qualquer nome. Com vários, o nome escolhe o modelo e
  fica como veio. O mesmo vale para o `kli init`. Por responder a qualquer nome, um servidor que trocou de modelo segue
  atendendo pelo nome antigo, e a tela e o rastro repetem esse nome: o `kli check` avisa (`the server serves
  gpt-oss-20b-MXFP4, and answers to any name: "qwen2.5-7b" here is only a label`), e o nome se troca na configuração ou
  pelo `/model`.
- **Test** manda "ok" antes de salvar; numa máquina, mostra o que a busca acharia. **Save** grava o arquivo da
  configuração (o anterior fica em `.bak`) e a sessão segue com ele. **d** pede confirmação; o `model` e o `fallback`
  deixam de apontar para o que saiu.

**Vários `kli` abertos, uma configuração só** (Kli 1.4.1). Toda mudança (o `/model`, o `/fallback`, o `/stack`, o
`/stackbuilder`, o `kli mcp add`…) lê o arquivo na hora, troca só o que você mudou e grava. Até a 1.4.0, um `kli`
aberto gravava a configuração inteira como a tinha lido ao abrir, e apagava o que outro tinha gravado depois: um
servidor posto com `kli mcp add` sumia no primeiro `/model` da sessão antiga. O que outro gravou passa a valer aqui
quando esta sessão grava, ou quando você abre o `/model` ou a página do `/stackbuilder`. O modelo que responde nesta
sessão fica: o `/model` de outro `kli` é o padrão das próximas. Se o arquivo não carrega naquele momento (alguém o
edita à mão), nada é gravado, e a tela diz por quê.

**Chaves.** As APIs que pedem chave aparecem trancadas (`locked: needs ANTHROPIC_API_KEY`), e Enter abre o editor
no campo **Key**. A chave vai para `~/.kli/.env` (ou `$KLI_ENV`), com permissão só do dono; a configuração guarda só o
nome da variável. Na tela ela aparece como `••••1234`, nunca no rastro. Uma variável de ambiente já definida vale
mais que o arquivo. As chaves do arquivo não vão para os CLIs que o Kli roda: o Claude Code, por exemplo, trocaria o
login da pessoa pela API paga. O Google aceita também o login do `gcloud`, sem chave.

O modelo escolhido no `/model` (ou com `/model <nome>`) passa a ser o padrão: vai para o `model` da configuração
(o arquivo anterior fica em `.bak`), e a próxima sessão começa nele, inclusive o `kli "pergunta"`. Para usar outro
modelo uma vez só, sem mudar o padrão: `kli -m <nome>`.

### Ferramentas: ler, criar e mudar arquivos, rodar comandos

Funciona como no Claude Code. O modelo trabalha na pasta onde o `kli` roda, com as mesmas ferramentas:
**Read** (lê com as linhas numeradas, em partes se for longo), **Glob** (acha arquivos e pastas por padrão; `*` lista
uma pasta, e as pastas vêm com `/` no fim), **Grep** (procura
no conteúdo, com o `rg`), **Write** (cria ou substitui um arquivo), **Edit** (troca um trecho exato), **Bash** (roda
um comando e devolve a saída e o código de saída), **BashOutput** e **KillBash** (acompanham e param um comando em
segundo plano) e, com o VS Code ligado, **Diagnostics** (os problemas que o editor mostra; ver "O editor ligado").
O modelo só pede; quem executa é o Kli, nesta máquina, mesmo quando o modelo está em outra. O laço: o Kli manda a conversa e a lista de ferramentas, o modelo
pede uma ou mais, o Kli executa e devolve os resultados, e isso se repete até o modelo responder só com texto, sem
teto de passos nem de tempo: só o Esc para. Ao parar, cada pedido de ferramenta ainda sem resposta recebe um "not
run", e a pergunta sai da conversa, para a próxima começar limpa em qualquer provedor. Um modelo local que escreve o
pedido como texto em vez de pedir (`{"name": "Bash", "arguments": {…}}` como a resposta inteira; cada pedido entre
`<tool_call>` e `</tool_call>`; ou cada um num bloco ```` ``` ````, quando todo bloco da resposta é um pedido) tem o
pedido atendido como se tivesse pedido, o texto em volta fica como texto, e a tela avisa uma vez
(`the model wrote its tool calls as text`). Só vale com o nome de uma ferramenta oferecida e nada além do nome e dos
argumentos; qualquer outro texto é resposta, e um bloco de código ao lado de um pedido deixa tudo como resposta.
(23/11/2026: o qwen2.5-coder 14B no Ollama respondia assim, e o nó acabava no primeiro passo, sem ter rodado nada;
depois, explicava a correção e punha o `Edit` num bloco ```` ```json ````.) Um `Edit` cujo trecho só difere do
arquivo nos espaços (a indentação, espaços entre palavras) não é aplicado, como antes, mas o erro traz as linhas do
arquivo exatamente como estão, entre `<<<` e `>>>`, para o modelo copiar; se há mais de um lugar assim, o erro é o de
sempre. (23/11/2026: o gpt-oss 20B lia `    15\t  return`, tomava o recuo do número pelo do código, mandava quatro
espaços onde o arquivo tinha dois, e repetiu o mesmo `Edit` doze vezes.) O modelo é orientado a usar ferramentas só quando o pedido é sobre os arquivos da pasta ou
precisa de um comando, e a escrever textos (um resumo, uma carta) direto na resposta. Cada ferramenta aparece na conversa (`● Write(soma.py)` e `⎿ Wrote 16 lines to soma.py`, com a
diferença) e vai para o rastro.

**Permissão**, como no Claude Code:

- Ler, procurar e listar dentro da pasta é livre, também por comando: o que só lê (`ls`, `cat`, `head`, `wc`, `find`
  sem `-exec`/`-delete`, `grep`, `rg`, `tree`, `git status`, `git diff`, `git log`, `git branch -a`...) roda sem
  perguntar, como no Claude Code, desde que todo caminho fique dentro da pasta e nada seja gravado com `>`.
- Gravar, editar e rodar perguntam antes, mostrando a diferença ou o comando: **Yes**; **Yes, allow all edits during
  this session** (ou, num comando, **don't ask again this session for …**, explicado abaixo); **No, and tell Kli what
  to do differently** (Esc), que para o turno para a pessoa dizer o que quer.
- O "não perguntar de novo" de um comando vale para o comando e seus subcomandos, e cada parte de uma linha ligada por
  `&&`, `||`, `;` ou `|` precisa estar liberada. Aprovar `npm run build` libera `npm run build --watch`, mas não
  `npm publish`; aprovar `cat a.txt` não leva junto o `rm` de `cat a.txt && rm a.txt`. Comandos em que os
  argumentos são o perigo ou que rodam outro código (`rm`, `mv`, `sudo`, `kill`, `ssh`, `bash`, `xargs`, `find`...) e
  os de uma palavra só (`make`, `npm --version`) ficam liberados só exatamente como foram pedidos. O que pode
  esconder outro comando (`$(…)`, crases, `<(…)`, subshell, here-document, laços) e o que grava fora da pasta com
  `>` perguntam sempre, e a tela diz por quê.
- Fora da pasta, sempre pergunta. No `Glob`, vale também para o padrão (Kli 1.6.4): `../outra/*`, `/etc/*` e
  `*/../../outra/*` perguntam, e a pergunta diz a pasta em que ele iria procurar. Até a 1.6.3, só o `path` era
  conferido, e um padrão assim listava nomes de arquivos de fora sem perguntar. Um padrão que sai e volta para dentro
  (`../projeto/src/*`) continua livre. O `glob()` de um runbook só procura dentro da pasta, como antes.
- **Um comando é conferido como o bash vai rodá-lo** (Kli 1.6.5), não como foi escrito. O bash troca algumas palavras
  por outras antes de rodar: `{../outra,src}/x` são dois caminhos, `.?` também é `..`, `*` são os arquivos da pasta, e
  `~fulano` é a pasta de outra pessoa. O Kli faz as mesmas trocas (`src/core/expand.ts`) e confere o que sai delas. Até
  a 1.6.4 ele conferia o texto, e rodavam sem perguntar:
  - o que lia de fora (`cat {../outra,src}/x`, `cat ~fulano/x`) ou listava nomes de fora (`echo ../outra/*`);
  - o que apagava ou gravava, com a opção entre chaves (`find . {-delete,-print}`, `sort {-o,x} y`);
  - um comando escondido por certas aspas (`$'…'`) ou por um `#` dentro de `${…}`, que o bash lê de outro jeito.

  As aspas dentro das chaves também contam: em `{../outra/[x","]}` o bash tira as chaves por causa da vírgula, mesmo
  entre aspas, e o que sobra é um caminho de fora.

  A opção que grava ou roda outro programa é achada também junto de outras letras ou com o nome cortado (`sort -no x`,
  `sort --outp=x`), e entraram as que faltavam: `sort --compress-program`, `git grep -O`, `rg --hostname-bin`,
  `date -f`, `test -v` e `printf -v`. O caminho grudado na opção (`grep -f/etc/hosts`) também conta.

  Pergunta também o comando que lê **os arquivos que outro arquivo cita**, porque eles podem estar em qualquer lugar:
  `file -f lista`, `wc --files0-from`, `du --files0-from`, `shasum -c` e os outros `-c` de soma, e o `jq` com `-f` ou com
  um `import` no programa.

  Uma palavra que não dá para saber antes (uma `$variável`, `~fulano`, mais de 50 mil nomes) pergunta, e um
  `${NOME:-…}` com aspas ou espaços pergunta sempre. O que fica na pasta continua livre: `ls *`, `cat {a,b}.ts`,
  `ls -d .[!.]*`, `echo $?`.
- **Um link da pasta que leva para fora pergunta** (Kli 1.6.5, decisão de 16/12/2026), e a pergunta diz aonde ele leva:
  `vendor leads to ~/shared, outside the folder`. As respostas são **Yes** (só desta vez), **Yes, and don't ask again
  this session for what vendor leads to** e **No**. Até a 1.6.4 só o nome era conferido, e um link era seguido sem
  perguntar, até para gravar no accept edits.
  - **A autorização da sessão é do lugar,** e não do link nem da ferramenta: vale para o Read, o Glob, o Grep e os
    comandos que só leem, e para outro link que leve ao mesmo lugar. Um link que passa a levar a outro lugar pergunta de
    novo. Pedido pelo próprio endereço (`~/shared/a.ts`), o lugar continua perguntando sempre.
  - **Ler e gravar são autorizações diferentes.** Liberada a leitura, o primeiro Write ou Edit por ali pergunta, também
    no accept edits; a de gravar vale para ler. Um link para um arquivo que ainda não existe também conta.
  - **Nos comandos,** conta o que o comando vai abrir: `cat vendor/a`, `cat v*/a`, `cd vendor && ls`, `cat vendor/../x`
    (que é a pasta acima de onde o link leva), e os que seguem links sozinhos (`find -L`, `rg -L`, `diff -r` e o
    `grep -R` do GNU; o do macOS não segue). Um comando que segue links e não recebe um caminho percorre a pasta
    inteira, e o Kli não toma por caminho o que pode não ser: em `rg -L src`, `src` é o texto buscado, mesmo havendo uma
    pasta `src`; em `tree -l -I src`, é o que fica de fora. Na dúvida, conta a pasta inteira.
  - **O que não passa pelo link é livre:** ver o nome dele numa lista (`ls -l`, `Glob *`) e as buscas na pasta, que não
    seguem links. Um link que leva a outro ponto da própria pasta nunca pergunta.
  - **Sem ter a quem perguntar,** é recusado, dizendo aonde o link leva: no `kli -p`, no `kli run` e nos nós de uma stack.
    Os nós leem o que já foi liberado para leitura na conversa.
  - **Num monorepo,** com o `kli` aberto num dos pacotes, os links do `node_modules` levam para a pasta de cima e cada
    pacote pergunta uma vez. Abrir o `kli` na raiz evita isso.
- Um arquivo que já existe só é gravado ou editado depois de lido na sessão.
- **O `/new` (ou `/clear`) esquece o que a sessão liberou** (Kli 1.6.5, decisão de 16/12/2026), porque troca a sessão: as
  edições, os comandos, os links e as ferramentas MCP perguntam de novo, e um arquivo precisa ser lido outra vez antes de
  mudar. Vale também para um runbook que siga em segundo plano. O modo do Shift+Tab fica como está: ele aparece no
  rodapé. Até a 1.6.4, o que foi liberado valia até fechar o `kli`.
- **Shift+Tab** troca o modo: perguntar antes de editar → **accept edits** (grava sem perguntar; comandos continuam
  perguntando) → **plan** (só lê: as ferramentas de leitura e os comandos que só leem). `kli -p` não tem a quem perguntar: o que precisa de permissão é recusado, a não
  ser que `--permission-mode acceptEdits` libere as edições; as ferramentas usadas saem no stderr.

**Comandos.** A saída aparece enquanto o comando roda (as últimas linhas, embaixo do `● Bash(...)`), sem cores e com
barras de progresso no último estado; stdout e stderr vêm juntos, na ordem em que saíram. O modelo recebe tudo; uma
saída longa chega com o começo e o fim. O limite é de 2 minutos, até 10 se o modelo pedir. Cada comando roda num
grupo de processos próprio: parar (Esc, tempo esgotado, KillBash, saída do Kli) para também o que ele abriu.

**A parada vale para toda ferramenta** (Kli 1.6.2), antes de ela começar e no meio dela:

- **Antes:** o que ainda não começou não começa, nem pergunta nada. Uma pergunta que estava na tela sai dela, e um
  "Yes" que chegue junto com a parada não roda nem grava. Acontece quando um item de um `parallel foreach` falha e
  para os outros com a pergunta de um deles na tela: até a 1.6.1, ela ficava ali, e o "Yes" rodava o comando ou gravava
  o arquivo de um item já parado. Na conversa, o Esc numa pergunta é o "No", como antes.
- **No meio:** o comando, o `Grep` e o `Glob` param na hora. O `Glob` não espera nem por uma pasta que não responde (um
  disco de rede que caiu). Até a 1.6.1, o Esc esperava a busca acabar; na 1.6.2, ela era largada e seguia sozinha.

**Uma pasta sem permissão de leitura não derruba a busca** (Kli 1.6.3). O `Glob` e o `Grep`, e o `glob()` e o `grep()`
de um runbook, pulam o que esta pessoa não pode ler e seguem:

- **O modelo fica sabendo:** a lista acaba em `… not searched, no permission to read: dados/cofre`, para ele não tomar o
  que achou por tudo o que há. Na tela, o resumo diz quantas foram (`Found 3 files · 1 not readable`).
- **Pedida a própria pasta fechada** (o `path` da busca), é erro, como antes.
- **Por quê, no `Grep`:** o `rg` pula a pasta fechada e mostra o que achou, mas sai com o código 2, o de uma busca que
  falhou, e o Kli jogava o resultado fora. Agora, se os únicos erros são de permissão, o resultado vale.
- **Por quê, no `Glob`:** a varredura do `Bun.Glob` para na primeira pasta fechada, com um erro e sem nada do que já tinha achado,
  e não tem opção para pular. Um `**/*.ts` falhava inteiro por causa de uma pasta de outro usuário (o volume de um
  container, por exemplo) ou de uma que o macOS não deixa o terminal ler. O Kli passou a andar pelas pastas ele mesmo
  (`src/core/glob.ts`), com as regras de antes: os nomes ocultos só quando o padrão tem o ponto, os links listados e não
  seguidos. O `node_modules` e o `.git` nem são abertos. Em 80 mil arquivos, 0,13 s contra 0,08 s do Bun; num projeto
  com `node_modules`, 3 ms contra 8 ms (15/12/2026).

- **Segundo plano:** para o que não termina (servidor de desenvolvimento, watcher, deploy longo), o modelo usa
  `run_in_background` e recebe um id (`b1`); lê o que é novo com **BashOutput** e para com **KillBash**. **Ctrl+B**
  manda para lá o comando que está rodando, e o modelo segue. `/jobs` lista o que roda, com as últimas linhas (uma
  linha longa quebra embaixo do `│`, que se repete em cada linha), e `/jobs stop b1` (ou `all`) para. Tudo para
  quando o Kli sai. Quando não há nada para mandar, o Ctrl+B diz isso (`nothing to send to the background · …`):
  calado, parecia quebrado (08/12/2026).
- **Acompanhar um job ao vivo** (Kli 1.1.0, 11/12/2026, pedido do Alexandre: "como faço pra trazer ela pra foreground
  novamente?"): `/jobs b1` abre o job embaixo, no lugar do prompt, como um seletor, e ele vai mudando enquanto roda: o
  que é, o estado (`running for 1m 12s · 342 lines`) e a saída inteira, não só as três últimas linhas do `/jobs`.
  - **A saída rola:** ↑/↓ de uma linha, PgUp/PgDn de uma página, Home vai à primeira linha e End ao fim. No fim, a
    vista segue o que chega, como um `tail -f`; rolada para cima, ela fica nas mesmas linhas enquanto a saída cresce,
    e o estado diz quantas ficaram embaixo (`· 25 below`). Uma linha longa quebra embaixo do `│`: nada é cortado.
  - **`k` para o job,** e a vista fica com o fim (`stopped after 11s`). **Esc** (ou Enter, `q`, Ctrl+B) volta ao
    prompt, e o job segue em segundo plano (`b1 goes on in the background · /jobs b1 follows it again`).
  - **Vale para os três:** o comando (`b1`, a saída), o CLI como agente (`a1`, o que ele disse depois da resposta,
    com o pedido embaixo do título e o markdown desenhado na largura da vista) e o runbook (`r1`, a árvore ao vivo,
    como na tela). O runbook que acaba com a vista aberta a fecha: a árvore e o
    `return` entram na conversa, como quando ele roda na tela. Um comando que já acabou também abre, com a saída que o
    Kli guardou (até 2 MB).
  - **O modelo não muda nada:** o fim de um job com a vista aberta espera ela fechar para acordar o modelo, como
    espera um seletor; e o turno que um CLI dá depois entra na conversa também só depois.
  - **Por que não volta ao primeiro plano, como o `fg` do shell:** quando a pessoa aperta Ctrl+B, a ferramenta
    devolve ao modelo o id do job, e o turno segue sem ele; trazer o job de volta faria o modelo esperar uma resposta
    que ele já recebeu. O Claude Code também não volta: o `/tasks` dele lista as tarefas e mostra os detalhes de uma,
    com a saída, e o `k` para. O `/jobs b1` é esse detalhe, direto pelo id. A saída vem na cor normal, com o `│` em
    cinza: na vista ela é o que se lê, não um rodapé da ferramenta.
- **Quando um comando em segundo plano termina, o modelo é acordado**, como no Claude Code: a tela avisa e, se
  ninguém está conversando (nenhuma resposta, nenhum `!comando`, nenhum seletor aberto), o Kli manda ao modelo uma
  mensagem só com o aviso e o que o comando imprimiu, e o modelo diz o que deu. Se havia uma resposta no meio, o
  aviso espera ela acabar. É assim que "verifique daqui a 30 minutos e me avise" funciona sem prender o prompt: o
  modelo roda `sleep 1800 && gh pr checks 12` em segundo plano e termina a resposta (a descrição do Bash ensina
  isso); o prompt fica livre e, quando o comando termina, o modelo volta com o resultado. Antes (até 28/11/2026), o
  modelo só ficava sabendo na mensagem seguinte da pessoa. No `kli -p` nada muda: o que ficou em segundo plano para
  quando a resposta acaba.
- **Modelos locais esperam lendo o BashOutput.** Pedido "rode em segundo plano e me diga quando terminar", o devstral
  leu o `BashOutput` 16 vezes até o comando acabar (25 mil tokens, o prompt preso o tempo todo). Agora, com nada novo
  e o comando ainda rodando, o `BashOutput` diz que não é preciso esperar ali: termine a resposta, o Kli avisa. Com
  isso o devstral terminou a resposta em 10,7 s (3 passos, 4 mil tokens) e, acordado aos 40 s, deu a hora. O lfm3
  (1,7B) ainda insiste; o qwen3:14b nesta máquina pensa por mais tempo que o comando dura (28/11/2026).
- **Sem terminal:** o Bash do modelo não recebe teclas, então o que pede senha, `sudo` ou login falha (o modelo é
  orientado a usar opções não interativas, como `--yes`).
- **`!comando`:** a pessoa roda o comando ela mesma. O Kli sai da tela cheia, entrega o terminal ao comando (senha,
  `sudo`, `gcloud auth login`, até `vim` funcionam) e volta quando ele termina. O `script` grava o que apareceu: fica
  na conversa (`! git push`, as últimas linhas e o código de saída) e vai para o modelo junto com a próxima mensagem.
  Ctrl+C vai para o comando, não para o Kli. Sem permissão: quem pede é a pessoa.

**Instruções do projeto.** O Kli lê os arquivos que os outros agentes já leem: `AGENTS.md` (OpenCode, Codex,
Antigravity) e `CLAUDE.md` (Claude Code), mais o `CLAUDE.local.md`, as instruções pessoais que ficam fora do Git e
que o Claude Code lê logo depois do `CLAUDE.md` (21/11/2026). Os três nomes, em `~/.kli`, depois em cada pasta do topo do disco até a
pasta onde o `kli` roda; o mais perto vem por último e vale mais. Um `CLAUDE.md` que só traz `@AGENTS.md`, um link
simbólico e uma cópia igual entram uma vez só. `@caminho` traz outro arquivo, como no Claude Code (até 5 níveis, fora
de blocos de código). O `AGENTS.md` de uma subpasta entra na primeira vez que o modelo lê um arquivo dela. Tudo vai
no prompt de sistema, relido a cada sessão nova, e o `/status` mostra quais arquivos entraram.

Cada provedor pede ferramentas do seu jeito (`tool_calls` nos compatíveis com OpenAI, `tool_use` na Anthropic,
`functionCall` no Gemini, que exige a assinatura de pensamento de volta), e o núcleo traduz. Um servidor que recusa
ferramentas responde sem elas, e o Kli avisa.

**CLIs como agentes.** Com um CLI escolhido como modelo, quem usa as ferramentas é o próprio CLI, na pasta onde o
`kli` roda, com as regras dele: quem instalou e chamou deu a permissão. O Kli lê o que ele conta e mostra cada passo
como os seus, com os nomes do Claude Code (`● Bash(ls -la)`, `● Write(oi.txt)`, `⎿ exit 0 · 4 lines`), e grava no
rastro. Como roda cada um está na tabela abaixo.

Um passo que falhou diz também o porquê (Kli 1.8.2): `⎿ failed · exit 1 · 187 lines · ModuleNotFoundError: No module
named 'websockets'`. Só com `failed · 188 lines`, num comando de várias partes, não dava para saber qual tinha
falhado: a tela cheia mostra as últimas 5 linhas da saída, mas o `kli -p` e o `kli sessions` mostram só o resumo. O
Kli procura nas últimas 10 linhas a que diz o que deu errado; sem nenhuma, não mostra motivo: um `grep` que não acha
nada também falha, e a última linha do que veio antes dele passaria por erro. Vale para os passos dos CLIs; o resumo
dos comandos que o próprio Kli roda continua `exit 1 · 3 lines`.

| CLI | Agente (modo normal e accept edits) | Modo plan |
|---|---|---|
| Claude Code | `--dangerously-skip-permissions`, sem `CronCreate` | `--permission-mode plan`, sem `CronCreate` |
| Antigravity | `--dangerously-skip-permissions` | `--mode plan`, sem comandos, MCP nem URL |
| OpenCode | `--auto` | `--agent plan` |
| Kimi Code | `-p` já age sozinho (não aceita `--auto` nem `--yolo` junto) | não tem plan com `-p`: roda isolado, longe da pasta |

**Um CLI que fica depois da resposta vai para o segundo plano.** Um CLI pode terminar a resposta e continuar vivo:
o Claude Code espera o comando que deixou em segundo plano e, quando ele termina, responde de novo no mesmo processo;
o Kimi espera o agendamento que criou (`CronCreate`). O Kli esperava o processo sair, e o prompt ficava preso todo
esse tempo (23/11/2026: "verifique a cada 30 minutos e me informe aqui", com o Kimi, prendeu o prompt por 41 minutos,
até o Esc). Agora, na tela cheia, quando o CLI diz que a resposta acabou (o `result` do Claude Code e do Antigravity;
a mensagem sem ferramentas do Kimi) e não sai em 3 s, a resposta vem e o prompt volta; o processo segue em segundo
plano como `a1` (`mac/kimi goes on in the background as a1`), aparece no `/jobs`, o `/jobs a1` o acompanha e o `/jobs stop a1` para. Cada
resposta que ele der depois aparece na conversa quando a tela está livre (`mac/kimi went on in the background (a1)`,
os passos e o texto), vai para o rastro (evento `later`) e chega ao modelo com a mensagem seguinte. Os 3 s vêm das
medidas: o Claude Code sai 0,5 a 0,8 s depois do `result`; o Kimi, 2,1 s depois da última mensagem, mas avisa que
está saindo (`session.resume_hint`), e então o Kli espera. No `kli -p` e num nó de stack, não há prompt a devolver: o
Kli espera o CLI sair, como antes. O OpenCode não diz quando a resposta acaba: segue esperando o processo.

**No `/jobs`, cada CLI diz o que se pediu a ele, e o que ele disse vem com o markdown desenhado** (Kli 1.2.0,
12/12/2026, visto numa tarefa grande de verdade, com três CLIs em segundo plano). Os três apareciam iguais
(`mac/claude (CLI agent)`), e só o id os separava; o fim do que cada um disse vinha cru, com os `**` à vista. Agora:

- **O pedido:** embaixo do estado vem o que a pessoa pediu no turno em que o CLI foi para o segundo plano, numa linha,
  depois de um `›` (como a conversa marca o que a pessoa digitou), até 120 caracteres. O `/jobs a1` o mostra embaixo
  do título. Um turno que o Kli abre sozinho (o aviso de um comando que acabou) não tem pedido, e o job fica só com o
  nome. Quem guarda o pedido é a tela (`asked`, no `adoptLater`): o CLI recebe a mensagem com as notas do Kli, que não
  dizem nada a quem lê a lista.
- **O markdown:** o fim do que o CLI disse passa pelo mesmo desenho de uma resposta (`markdown.ts`): sem os `**`, com
  as listas e as tabelas. Na lista são as três últimas linhas do texto, como num comando; um parágrafo é uma linha só,
  e por isso cada uma ocupa até três linhas na tela, a última terminando em `…`. Na vista, o texto inteiro, desenhado
  de novo quando a largura muda. A saída de um comando continua como ele a imprimiu: ela não é markdown.

**Ctrl+B num CLI que está trabalhando (08/12/2026).** Com um CLI como modelo, quem roda os comandos é o CLI, não o
Kli: não há um comando do Kli para mandar ao segundo plano, e o Ctrl+B não fazia nada ("o ctrl-b não funciona", com
o Claude Code). Como no Claude Code, a tecla devolve o prompt, mas aqui vai o CLI inteiro, porque o Kli não alcança o
comando dentro dele: o que o CLI já disse é a resposta, o passo que estava rodando fica `moved to the background with
a1`, e o processo segue como `a1`, igual ao CLI que fica depois da resposta (acima). O resto daquele turno (o fim do
comando, o texto) chega depois como uma resposta dele (`local/claude went on in the background (a1)`). A linha do
passo avisa enquanto ele roda (`running 3.0s · ctrl+b runs it in the background`). Vale onde há prompt a devolver (a
tela cheia, com um leitor de formato); o OpenCode, que não marca o fim do turno, fica de fora. Conferido com o Claude
Code de verdade: um `python3` de 25 s mandado ao segundo plano aos 3 s, e o "imprimiu 42" chegou sozinho. Os tokens e
o custo do turno que termina em segundo plano ainda não entram nas contas da sessão.

**O Claude Code sem agendamento.** Com `-p`, o Claude Code sai logo depois da resposta quando o que sobrou é só um
agendamento (`CronCreate`): o agendamento se perde, e a pessoa ouviu que ele foi feito (medido em 28/11/2026). Por
isso, como agente e no plan, o Kli passa `--disallowedTools CronCreate,CronDelete,CronList`; sem elas, o Claude Code
roda um comando em segundo plano (`sleep 60 && date`), espera, e responde quando ele termina, o que o Kli mostra.

Sem pasta (o `kli check`) ou noutra máquina (onde a pasta não existe), o CLI roda isolado na pasta neutra
`~/.kli/harness`: Claude Code sem ferramentas, sem MCP, sem os hooks e sem os `CLAUDE.md` (`--safe-mode`); Antigravity em `plan` e `sandbox`, sem
comandos, MCP nem URL. Um CLI com argumentos próprios na configuração roda como eles dizem (o `claude-agent` do exemplo continua
só lendo).

**Isolado, o Claude Code não abre arquivos** (15/12/2026, Kli 1.5.0). Ele abre sozinho todo `@caminho` que acha no
pedido, mesmo com `--tools ""`, e um `@/caminho` citado num e-mail ou num log levava aquele arquivo ao modelo. O Kli
desliga os anexos dele com `--settings '{"env":{"CLAUDE_CODE_DISABLE_ATTACHMENTS":"1"}}'`. Vai como argumento, e não no
ambiente do Kli, porque o ambiente não chega a um CLI de outra máquina. Medido com o Haiku, o segredo de um arquivo de
fora da pasta chegou ao modelo em 5 de 5 sem a opção e em 0 de 5 com ela, num marcador de runbook, num nó de stack sem
ferramentas e por SSH (um `ssh` falso, que roda o comando na mesma máquina). A perda: isolado, uma imagem apontada com
`@` também não é aberta. **Só no isolado:** as skills, as ferramentas adiadas (as de MCP) e o aviso do modo plan também
são anexos, e sem eles o Claude Code como agente via 0 skills e 0 ferramentas adiadas, no lugar de 29 e 312. Um CLI com
`args` próprios também fica de fora; nesta máquina, a variável pode ir no `env` dele. O Antigravity, o Kimi e o
OpenCode, isolados, não abrem o `@` (0 de 5 cada).

**Argumentos só do agente (`agentArgs`).** Um CLI que o Kli conhece aceita, na configuração, argumentos que entram só
quando ele trabalha como agente na pasta: `"claude": { "type": "cli", "command": "claude", "model": "sonnet",
"agentArgs": ["--chrome"] }`. No plan e no isolado, nunca: o plan só lê, e o isolado roda sem ferramentas. O caso que
trouxe o campo (06/12/2026): o Claude Code liga o Claude in Chrome sozinho na tela dele, mas no `-p`, que é como o Kli
o roda, só com `--chrome`. Com o campo, as ferramentas `mcp__claude-in-chrome__*` aparecem para o Claude Code como
agente (20, medido nesse dia), e no plan nenhuma. A configuração recusa o campo num CLI com `args` próprios (eles já
dizem tudo), num CLI que o Kli não conhece e num CLI de outra máquina, que roda isolado. No formulário do provedor
(`/model`), o campo é o "As an agent".

**Claude Code isolado com o prompt de sistema do Kli.** Isolado, o Claude Code só responde, e o prompt de sistema
dele (o de um agente de código, ~3,8 mil tokens) só atrapalha. Por isso o Kli passa o seu sistema em
`--system-prompt` (vazio, se não houver), e a mensagem vai sem o bloco `<instructions>`. Em 29/11/2026, em 88
decisões curtas (sim ou não, opção, número, lista), o Haiku foi de 79 para 84 acertos, e a entrada caiu de ~4,1 mil
para ~700 tokens por decisão. Antes, chegou a responder "Não. Observação: 97 é primo, então a resposta correta é
sim". Como agente e no plan, o Claude Code fica com o prompt dele, que ensina as ferramentas, e o sistema do Kli
continua na mensagem. Um sistema maior que 64 mil caracteres também vai na mensagem: o Linux não aceita um argumento
maior que 128 KiB.

O `--safe-mode` entrou pelo mesmo teste: rodando em `~/.kli/harness`, o Claude Code subia as pastas até a pasta
pessoal, tomava o `~/.claude/CLAUDE.md` por instrução de projeto (o `--setting-sources project` não o barra) e
respondia na língua que ele pede ("Sim." para um sim ou não), com ~300 tokens a mais. Com o `--safe-mode`, sem
`CLAUDE.md`, skills, plugins nem hooks, e com o login de sempre (o `--bare` exigiria uma chave de API).

**Quando um CLI falha,** o Kli diz o código de saída e o porquê, tirado do que ele escreveu no stderr. A última linha
nem sempre é o porquê. Em 30/11/2026, o Kimi Code 1.49 desenhou o erro numa caixa, e o Kli mostrou só a borda de
baixo (`╰───╯`); o 2.8.1, sem login, escreveu o erro e depois `See log: …`, e foi isso que apareceu. Agora as linhas
de uma caixa viram uma só, com o título dela (`Error: Invalid value for --output-format: …`), e vale a última linha
que diz o que deu errado (`error`, `failed`, `invalid`, `expired`…, sem contar um caminho de arquivo nem uma linha de
pilha); sem nenhuma, a última. O Kimi Code precisa ser o 2 ou mais novo: no 1.x, o `-p` é só o texto do pedido, e o
modo sem tela pede `--print`.

**Antigravity sem comandos, MCP nem URL no plan.** Com `-p`, o `agy` recusa o que as regras dele não liberam (um
comando, uma ferramenta de MCP, uma URL) e **encerra a execução ali**, como sucesso, só com a frase do que ia fazer.
Em 12/11/2026, a stack de planejamento entregava ao Sonnet "Vou ler o docs/…" no lugar do plano, porque todo
`git log` parava o Gemini; corrigidos os comandos, uma busca no `qdrant-rag` pelo MCP parou de novo. Por isso, no
modo plan e no isolado, o Kli passa ao `agy` uma regra que recusa tudo o que perguntaria (`--settings` com `deny`
para `command(*)`, `mcp(*)`, `read_url(*)` e `execute_url(*)`, só para aquela execução; a configuração do `agy` não
muda). Com a regra, a recusa volta ao modelo como erro e ele continua lendo com as ferramentas dele (ler, listar,
procurar, buscar na web). O passo aparece como `⎿ refused`; uma ferramenta de MCP, com o servidor e o nome, como no
Claude Code (`qdrant-rag - search_rag (MCP)(stackbuilder)`). Se mesmo assim o `agy`
parar numa recusa (o campo `denied_actions`), o Kli dá a resposta como falha (`stopped at a refused permission`), e
não como resposta pronta.

### MCP: as ferramentas, os recursos e os prompts de outros servidores (Kli 1.0.0, 1.4.0 a 1.6.0)

O Kli conecta a servidores **MCP** (Model Context Protocol) e oferece as ferramentas deles ao modelo, como o Claude
Code: um RAG, o Google Chat, uma planilha, um banco. O protocolo é o de 2025-11-25, e o Kli aceita o servidor que
responde com uma versão anterior, até a de 2024-11-05. Na 1.0 entraram só as **ferramentas** (decisão do Alexandre,
10/12/2026); na 1.4.0, os **recursos** e os **prompts**, e o nome curto de uma ferramenta (decisões de 14/12/2026). O
*sampling* ficou de fora, como no Claude Code, que não o oferece; a menção `@servidor:recurso` entrou na 1.5.0, e a
*elicitation*, em que o servidor pergunta à pessoa, na 1.6.0. O código mora em
`src/core/mcp/` (`transport.ts`, `client.ts`, `elicit.ts`, `oauth.ts`, `store.ts` e `hub.ts`), sem dependência: o
JSON-RPC, o SSE e o OAuth são escritos à mão, como os provedores.

**De onde vêm os servidores.** Do `"mcpServers"` da configuração, no formato do `.mcp.json` do Claude Code, e do
`.mcp.json` da pasta onde o `kli` roda. Um servidor do `.mcp.json` roda comandos nesta máquina ou fala com outro
serviço, então só começa depois de um sim: a tela cheia pergunta na entrada (**Yes, use them in this folder**, **No**
e **Not now**), e o `kli mcp approve <nome>` diz sim pelo terminal. A resposta fica guardada por pasta, junto com a
definição do servidor: se o arquivo mudar o servidor, o Kli pergunta de novo. Um servidor aprovado com o nome de um
da configuração toma o lugar dele. O `kli -p` e o `kli run` não têm a quem perguntar: dizem no stderr quais
servidores esperam a aprovação.

```json
"mcpServers": {
  "rag":   { "command": "uvx", "args": ["rag-mcp"], "env": { "RAG_URL": "http://gpubox:6333" }, "allow": ["search"] },
  "web":   { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${WEB_TOKEN}" } },
  "gmail": { "type": "http", "url": "https://gmailmcp.googleapis.com/mcp/v1",
             "oauth": { "clientId": "123-abc.apps.googleusercontent.com", "clientSecretEnv": "GMAIL_MCP_SECRET" } }
}
```

**Os dois transportes.** O **stdio** (`command`, `args`, `env`): o Kli roda o comando num grupo de processos
próprio e fala JSON por linha; ao sair, fecha a entrada, espera 1 s, manda TERM ao grupo e KILL 2 s depois, e um
processo que sobrou morre com o Kli, mesmo numa saída sem fechar. Um servidor que morre fica `failed`, com a última
linha do stderr. O **HTTP** (`"type": "http"`, `url`, `headers`) é o *Streamable HTTP*: POST com a resposta em JSON
ou em SSE, a sessão pelo `Mcp-Session-Id`, uma escuta por GET quando o servidor oferece, e o DELETE ao fechar. Uma
sessão que o servidor esqueceu (404) é refeita, e o pedido vai de novo uma vez. O transporte SSE antigo é recusado na
configuração, com a dica de usar o `/mcp` do servidor. `${VAR}` e `${VAR:-padrão}` valem no comando, nos argumentos,
no `env`, no `url` e nos `headers`, lidos do ambiente ou do `~/.kli/.env`: a chave não precisa ficar escrita na
configuração.

**OAuth.** Um servidor HTTP que responde 401 pede um login. O Kli acha o servidor de autorização pelos metadados do
recurso (RFC 9728, pelo `WWW-Authenticate` ou pelo endereço conhecido) e pelos do próprio servidor (RFC 8414, ou o
OpenID). Registra um cliente quando o servidor oferece (RFC 7591); senão, usa o feito à mão, com o `oauth.clientId` e
o segredo na variável que o `oauth.clientSecretEnv` nomeia. O login é PKCE, com a volta em
`http://127.0.0.1:<porta>/callback` (uma porta livre, ou o `oauth.callbackPort` quando o cliente exige uma fixa). O
navegador abre e o endereço também aparece, para quem está noutra máquina. Os tokens ficam em `~/.kli/mcp-state.json`
(ao lado do `.env`, só do dono) e se renovam um minuto antes de vencer ou num 401, uma renovação por servidor de cada
vez: com o *refresh token* que gira, duas renovações juntas faziam a segunda apagar o login. Um servidor que recusa
até o token que acabou de ser renovado não pede outro login, que seria recusado do mesmo jeito: fica `failed`, com o
porquê.

**O Google** (os servidores do Workspace: Gmail, Drive, Calendar, Chat) não registra clientes. No projeto do Google
Cloud, ligue a API do produto e o serviço MCP dele (no Gmail, `gmail.googleapis.com` e `gmailmcp.googleapis.com`: o
serviço tem o nome do endereço do servidor) e crie um cliente OAuth do tipo "app para computador" com a opção **"Use
this client for an AI-powered agent"** marcada; dê ao Kli o `clientId` e o segredo. Ao Google o Kli pede
`access_type=offline` e `prompt=consent`, para receber o *refresh token*, e não manda o `resource`. Os conectores do
claude.ai são do claude.ai e não servem aqui. **Dê os escopos** (`--scope
https://www.googleapis.com/auth/gmail.readonly`, ou `oauth.scopes`): sem eles, e sem `scope` no 401, o Kli pede todos
os que o servidor lista, como a especificação manda, e no Gmail isso inclui o acesso total (`https://mail.google.com/`).
**Sem a opção de agente, ou sem o serviço MCP,** o Google faz o login, entrega o token e depois recusa todos com um
`invalid_token` genérico, até no `tools/list`, que sem token passa. O Kli então marca o servidor como `failed` e diz as
duas causas. Marcar a opção num cliente que já existe leva de cinco minutos a algumas horas para valer, diz o Console.

**Conferido no Gmail de verdade** (14/12/2026). Sem login, o `https://gmailmcp.googleapis.com/mcp/v1` responde ao
`initialize`, lista as 30 ferramentas e só pede o login na chamada; o 401 aponta os metadados daquela ferramenta, com os
escopos que servem a ela. O `kli mcp login gmail` com o `gmail.readonly` abriu o consentimento de uma conta do
Workspace, voltou pelo `127.0.0.1` e guardou os tokens. Depois disso, a renovação pelo *refresh token* funcionou e o
`list_labels` respondeu. Com um cliente sem a opção de agente, o mesmo login terminou em `failed`, com as duas causas.

**Na conversa.** As ferramentas se chamam `mcp__<servidor>__<ferramenta>` (só letras, números, `_` e `-`, até 64
caracteres) e aparecem como no Claude Code: `● qdrant-rag - search_rag (MCP)(query: "replay", top_k: 1)`, com
`⎿ 1 line` embaixo. O esquema vai ao modelo como o servidor escreveu; no Gemini nativo, pelo `parametersJsonSchema`,
que aceita o JSON Schema inteiro. O resultado vai em texto: uma imagem ou um áudio são ditos, não mandados (o Kli é
só texto); um link de recurso vira o endereço; o `structuredContent` vira JSON quando não há texto; uma saída grande
é cortada no meio em 30 mil caracteres, como a do Bash. Quando o servidor avisa que a lista mudou, o Kli a lê de novo.

**Permissão.** Toda ferramenta MCP pergunta, com os argumentos em JSON na pergunta, e a segunda resposta é **Yes, and
don't ask again this session for rag - search**. O `"allow"` de um servidor na configuração (os nomes das
ferramentas, ou `"*"`) as roda sem perguntar, também no `kli -p` e no `kli run`; sem ele, o `kli -p` recusa e diz o
que pôr no `allow`. A recusa só fala do `--permission-mode acceptEdits` quando é uma edição: ele não libera uma
ferramenta MCP nem um comando, e um modelo repetia a dica errada à pessoa (14/12/2026). O `.mcp.json` de um projeto também pode ter `allow`, mas ele só vale depois da aprovação. No
modo plan, as ferramentas MCP não são oferecidas: o Kli não tem como saber se uma delas só lê.

**Onde valem.** Na conversa (a tela cheia e o `kli -p`) e nas tarefas `!("…")` de um runbook, com a mesma permissão.
Num nó de stack e nas cópias do `superpose`, não: um servidor age fora da cerca e da cópia, onde o Kli não vê o que
ele muda. Um CLI como agente usa o MCP dele (o Claude Code, o Antigravity), não o do Kli.

**Tempo.** Os servidores começam junto com a sessão, e a primeira mensagem espera por eles até 30 s (o
`KLI_MCP_TIMEOUT`, ou o `MCP_TIMEOUT` do Claude Code, em milissegundos). Um servidor que não sobe não para a sessão:
o `/mcp` diz por quê, e o rastro grava `mcp` com o servidor, o tempo, as ferramentas ou o erro. Uma chamada não tem
tempo-limite, como os modelos e os comandos (decisão de 03/11/2026): o Esc para, e o servidor recebe o
`notifications/cancelled`. Até a 1.5.0 isso não valia para um servidor HTTP: o `fetch` do Bun derruba um pedido que
fica 5 minutos sem receber nada (medido em 15/12/2026 com o Bun 1.4.4: caiu aos 360 s; sem o limite, a resposta
chegou aos 390 s).

**O que o modelo ouve.** O prompt de sistema diz para usar ferramentas só quando o pedido é sobre os arquivos da
pasta ou precisa de um comando, e isso afastaria o modelo de um RAG. Com servidores conectados (e fora do plan),
entra uma linha depois dele: `Tools whose names start with mcp__ come from MCP servers the person connected (rag,
web): use one when the request needs what it does, even if the request is not about the files here.`, e depois as
`instructions` de cada servidor em `<mcp-server name="…">`, até 4 mil caracteres cada, como o Claude Code faz.
**Medida** (10/12/2026; quatro modelos locais no Ollama, com dois servidores de verdade conectados, 15 pedidos, duas
repetições, só a primeira resposta): com a nota, 109 acertos de 120; sem ela, 109. O lfm3 (1,7B) foi de 26 para 28,
porque passou a usar o RAG onde antes procurava na pasta; o qwen2.5:7b ficou em 28; o qwen3:14b foi de 30 para 29; e o
gpt-oss:20b, de 25 para 24. Nas duas variantes, nenhum modelo chamou uma ferramenta MCP num pedido que não precisava de
ferramenta nem num pedido sobre a pasta. O gpt-oss perdeu porque as instruções dos servidores citam as ferramentas pelo
nome curto (`list_spaces`), e ele chamou três vezes um nome que não existia; desde a 1.4.0, o nome curto vale (abaixo). A nota fica: ela leva as instruções de cada servidor (o do Google Chat pede
para confirmar o texto e o destino antes de mandar), e custa ~300 tokens com os dois servidores.

**Os recursos** (Kli 1.4.0). Um servidor que oferece recursos deixa ler coisas pelo endereço (um documento, um
registro, uma página): `file:///notas.md`, `docs://kli/install`, ou um modelo de endereço com lacunas,
`db://clientes/{id}`. Quando algum servidor conectado tem recursos, o modelo ganha as duas ferramentas do Claude Code,
com os mesmos nomes: **`ListMcpResourcesTool`** (`server`, opcional) lista os recursos e os modelos de endereço, cada
um com o servidor, em JSON; **`ReadMcpResourceTool`** (`server` e `uri`) lê um deles. Sem servidor com recursos, as
duas não aparecem. A lista é pedida de novo ao servidor a cada chamada, e ela é livre, como a lista das ferramentas.
**Ler pergunta antes** (decisão do Alexandre, 14/12/2026), como uma ferramenta MCP: o que vem de um servidor está fora
da pasta, como um Read fora dela. A pergunta é `Read docs://kli/install from docs`, e a segunda resposta é **Yes, and
don't ask again this session for the resources of docs**. No `allow` do servidor, `"ReadMcpResourceTool"` (ou `"*"`)
lê sem perguntar, também no `kli -p`; ele não libera as ferramentas do servidor. O que vem vai em texto: um pedaço só,
como está; vários, cada um num `<resource uri="…">`; um binário é dito, não mandado; uma leitura grande é cortada no
meio em 30 mil caracteres. No modo plan, as duas não são oferecidas, como as ferramentas MCP. Quando o servidor avisa
que a lista mudou, o Kli a lê de novo.

**Medida** (14/12/2026; os quatro modelos locais da medida da nota, no Ollama, com um servidor de documentos que tem
uma ferramenta de busca, quatro recursos e um modelo de endereço; sete pedidos e duas repetições, a sessão inteira com
toda pergunta respondida com sim). Ninguém confundiu um recurso com um arquivo: um só `Read` com um endereço
`docs://`, em 112 pedidos. Listar, o pedido sobre a pasta e o que não precisa de ferramenta saíram certos (um haicai
gravado num arquivo pelo qwen2.5:7b foi a exceção). Ler é o que separa os modelos: 29 de 64 leituras certas, com o lfm3
em 15 de 16 e o gpt-oss:20b em 12. O qwen2.5:7b e o qwen3:14b leram uma vez cada. Os dois vão primeiro à ferramenta de
busca do servidor e desistem quando ela não acha nada, sem listar. Quando leem, tiram o esquema do endereço
(`kli/runbooks` no lugar de `docs://kli/runbooks`), até com o endereço inteiro no pedido. Todo pedido em que o modelo
listou os recursos acabou com a leitura certa (21 de 21). Duas variantes não mudaram isso, e as duas ficaram de fora:
- uma linha no fim da lista, dizendo como ler um recurso: 37 acertos de 56 com ela, 39 sem ela;
- na resposta de uma leitura que falhou, o endereço inteiro do recurso que termina igual: com ela, os dois qwen não
  leram de novo nenhuma vez em 7 (o qwen3 chega a citar o endereço certo na resposta e para ali).

A lista e o erro ficam como no Claude Code.

**O recurso com `@`** (Kli 1.5.0). `@docs:docs://kli/install` na mensagem põe o recurso nela: quem escolhe é a pessoa,
e o modelo não precisa acertar o endereço, que é onde os pequenos erram. O menu do `@` lista os recursos dos servidores
conectados junto com os arquivos, pelo endereço ou pelo nome. Um modelo de endereço (`db://clientes/{id}`) entra até a
lacuna, e a pessoa completa. A permissão é a mesma da leitura pelo modelo: pergunta, com o "don't ask again" por
servidor, ou o `allow`. O endereço precisa de um esquema (`algo:…`) ou estar na lista do servidor: `@docs: veja` é só
texto. Um servidor que não conectou, ou que espera login ou aprovação, é dito, e a mensagem não vai. As regras que
valem também para os arquivos estão em "Como se usa".

**Os prompts** (Kli 1.4.0). Um prompt é uma mensagem que o servidor guarda pronta, com argumentos. Na tela cheia ele
vira um comando: **`/mcp__<servidor>__<prompt> arg1 arg2`**, ou **`/<servidor>:<prompt>`**, a forma que o menu do
Claude Code mostra. O que não é letra, número, `_` ou `-` no nome vira `_` (o prompt `daily summary` do servidor
`my.docs` é `/mcp__my_docs__daily_summary`). Os argumentos vão na ordem em que o servidor os lista, uma palavra cada,
ou várias entre aspas; com mais palavras que argumentos, o último fica com o resto da linha. Faltou um obrigatório, a
tela diz como se digita (`/mcp__docs__review needs file: /mcp__docs__review <file> [focus]`), sem perguntar ao
servidor. O servidor devolve as mensagens, e elas vão juntas ao modelo (ou à stack escolhida) como a mensagem da
pessoa; na tela fica o comando como foi digitado, e o rastro guarda o texto que foi. Uma imagem num prompt é dita,
não mandada. O `/help` lista os prompts dos servidores conectados num bloco próprio, `MCP prompts`, com os argumentos
(`<obrigatório>` e `[opcional]`). O `kli -p "/mcp__docs__review a.ts"` faz o mesmo: o servidor dá o texto, e o modelo
responde. O Kli não tem o menu do `/`, que completa os comandos: por isso o `/help`.

**O nome curto.** As instruções dos servidores citam as ferramentas pelo nome delas (`list_spaces`), e um modelo
chama assim (o gpt-oss:20b, 3 vezes em 60, na medida da nota). Desde a 1.4.0 (decisão do Alexandre, 14/12/2026), o
nome curto vale quando uma ferramenta só, entre os servidores conectados, se chama assim: `list_spaces` chama
`mcp__google-chat__list_spaces`, com a mesma pergunta e o mesmo `allow`. Quando é de mais de um servidor, o Kli não
escolhe: a resposta diz os nomes inteiros (`search is a tool of more than one MCP server: call it by its whole name,
mcp__chat__search or mcp__rag__search.`). As ferramentas do próprio Kli nunca são tomadas: o `Read` de um servidor só
pelo nome inteiro.

**O servidor pergunta à pessoa** (*elicitation*, Kli 1.6.0). No meio de uma chamada, um servidor pode precisar de
algo que só a pessoa tem: um dado, uma escolha, um login noutro serviço. A pergunta aparece no lugar do prompt, com o
nome do servidor no título, e a resposta vai para ele, não para o modelo. Ela vem de dois jeitos:

- **Um formulário.** Cada campo é um texto, um número, um sim ou não, uma escolha ou uma lista de escolhas, e começa
  com o valor que o servidor sugere. O `*` marca os obrigatórios, e o que o campo pede aparece nele (`a whole number,
  18 or more`). Uma escolha sem sugestão começa em `choose one`: quem escolhe é a pessoa. Com mais de seis opções, o
  Enter abre uma lista que filtra. O **Send** confere tudo antes de mandar e, se algo não serve, volta ao campo e diz
  por quê (`✕ age must be 18 or more`).
- **Uma página,** para o que não deve passar pelo Kli (uma chave, um login, um pagamento). O Kli mostra o endereço
  inteiro, com o site em negrito, e só abre o navegador depois do sim. Ele avisa do que é estranho: letras de outro
  alfabeto no nome do site, algo antes de um `@`, `http` sem cifra. Só abre `http` e `https`, e nunca busca a página
  por conta própria. O endereço fica na conversa, para quem está noutra máquina.

**Decline** é um não, e o **Esc** deixa a pergunta sem resposta; nos dois casos o servidor decide o que fazer, e a
chamada segue. O **Ctrl+C** para o turno inteiro. Na conversa fica o que foi perguntado e o que a pessoa mandou. O
rastro guarda a pergunta, os nomes dos campos (ou o site) e o que se fez, **nunca a resposta**; mas o que o servidor
repetir no resultado da ferramenta vai ao modelo e ao rastro, como qualquer resultado.

Alguns servidores, em vez de perguntar, recusam a chamada até que uma página seja aberta (o erro `-32042`). O Kli
pergunta, abre, espera e faz a chamada de novo: sozinho quando o servidor avisa que a página acabou, ou quando a
pessoa diz **I'm done, go on**.

As regras que protegem quem está no terminal:

- **Só durante uma chamada.** Uma pergunta que chega sem nada pedido ao servidor é recusada: ela tomaria o teclado de
  quem está digitando. As teclas dos primeiros 300 ms também não respondem nada.
- **Uma de cada vez,** na mesma fila das permissões, também com um `parallel foreach`.
- **Três recusas seguidas** na mesma chamada, e as próximas recebem um não sem aparecer: um servidor que insiste
  prenderia a tela.
- **O texto do servidor vem limpo** de cores, de movimentos do cursor e de letras invisíveis: nada do que ele escreve
  passa por algo que o Kli diz.

**O Kli espera a resposta sem limite, mas o servidor pode ter o dele:** o SDK oficial do MCP desiste em 1 minuto, se
quem fez o servidor não mudou isso. A pergunta então sai da tela, e a conversa diz `it no longer waits for an answer`.

**Sem terminal** (`kli -p`, `kli run`), toda pergunta recebe um não, e o stderr diz qual foi. Se a chamada depende de
uma página, ela falha com o endereço.

Um servidor feito com o SDK de Java até a 0.17.0 não entende os dois modos e recusa a conexão. O Claude Code pede uma
opção na configuração (`bareElicitationCapability`); o Kli tenta de novo sozinho, só com os formulários.

**Conferido com o servidor de referência do MCP** (`@modelcontextprotocol/server-everything` 2.4.1, 15/12/2026): o
formulário com os 13 campos, de todos os tipos, duas perguntas na mesma chamada, a página e a chamada que espera por ela, na tela,
no `kli -p` e num runbook. O caso do Java só foi testado com um servidor falso.

**Os comandos.** `kli mcp` (ou `kli mcp list`) conecta a cada servidor e diz como ele está (`connected · 13 tools · 4
prompts · 4 resources`); `kli mcp get <nome>` mostra as instruções, as ferramentas, os prompts como se digitam e os
recursos com os modelos de endereço; `kli mcp add <nome> -- <comando…>` ou `kli mcp add --transport http <nome>
<url>` grava na configuração (com as opções do `claude mcp add`: `--env`, `--header`, e as do Kli: `--allow`,
`--client-id`, `--client-secret-env`, `--scope`, `--callback-port`), e `kli mcp remove` tira; `kli mcp login` e
`logout` entram e saem de um servidor com OAuth (o que dá errado sai numa linha: `there is no MCP server "nope" (there
is gmail, rag)`); `kli mcp approve` aprova um do `.mcp.json`. Na tela cheia, o
**`/mcp`** lista os servidores, e o Enter faz o que cada um precisa: entrar (o que pede login), aprovar (o do
`.mcp.json`) ou conectar de novo; as letras fazem o resto (`r` conecta de novo, `l` entra, `o` sai, `y` aprova, `n`
recusa). O `/status` ganhou a linha `mcp`.

**Muitas ferramentas pesam.** Os três servidores de uma máquina de teste somaram 72 ferramentas e ~15 mil tokens de
esquema por pedido (uma planilha sozinha, 62 ferramentas e ~13 mil): mais que a janela de 4 mil de um modelo do
Ollama, que corta o começo da conversa sem dizer (10/12/2026: o qwen2.5:7b perdeu o pedido e gravou o resultado da
busca num arquivo). Ligue só os servidores que a sessão usa, ou um modelo com janela maior. Uma lista de ferramentas
por servidor, e a busca de ferramentas do Claude Code, ficam como proposta.

### Model stacks

Uma **stack** é um grafo de modelos que responde como se fosse um só. O prompt vai para os nós que não recebem de
ninguém, e eles rodam ao mesmo tempo. Um nó com `from` espera esses e recebe as respostas deles. O que a stack
responde são os nós de que ninguém recebe (ou os marcados com `output`), então uma stack pode dar **duas respostas
lado a lado**, para comparar modelos e as ferramentas que eles chamam.

```json
"stacks": {
  "compara": { "nodes": {
    "lab":    { "model": "lab/ollama/lfm3" },
    "gpubox": { "model": "gpubox/llama.cpp/qwen2.5-7b" } } },
  "revisao": { "nodes": {
    "a": { "model": "lab/ollama/lfm3" },
    "b": { "model": "gpubox/llama.cpp/qwen2.5-7b" },
    "junta": { "model": "vertex/google/gemini-3.5-flash", "role": "aggregate", "from": ["a", "b"] },
    "verificador": { "model": "vertex/google/gemini-3.5-flash", "role": "verify", "from": ["junta", "a", "b"] } } }
},
"stack": "compara"
```

- **Quem responde.** Com uma `stack` escolhida, é ela; sem stack escolhida, responde o `model`, como sempre.
  `/stack` abre as stacks da configuração (com o número de nós e de respostas, e o problema de uma que não roda,
  como um modelo que saiu) e a opção **none**, que devolve a resposta ao modelo; a escolha fica gravada, como no
  `/model`. `/stack <nome>` e `/stack off` trocam direto. `kli --stack <nome>` usa uma stack uma vez só, e `-m` usa
  um modelo uma vez só (também ao abrir a tela cheia). O `/stackbuilder` abre uma página para montar o grafo (abaixo).
- **A triagem (`triage` e `purpose`).** Um "ok para push" não precisa de dois agentes e um juiz. Com
  qualquer stack ligada, um modelo lê a mensagem nova (com a última troca, cortada) antes de a stack rodar e responde uma palavra:
  `stack`, quando a mensagem pede o trabalho para o qual a stack existe, ou `one`, quando pede outra coisa (uma
  pergunta fora desse trabalho, um obrigado, um comando rápido como um push). Com `one`, responde o `model`, na
  pasta e com a permissão da tela, como sem stack: ele mesmo decide se usa ferramenta (como no Claude Code). Quem lê é o `model` da configuração, ou
  outro que a pessoa escolha em `"triage": { "model": … }`, como um pequeno e mais rápido.

  ```json
  "triage": { "model": "gpubox/llama.cpp/qwen2.5-7b" },
  "stacks": { "opus-kimi": { "purpose": "implementing, fixing, refactoring, testing or reviewing the project's code", "nodes": { … } } }
  ```

  - **"Simples" depende da stack.** Numa stack de personagens, "quem é brás cubas" é o trabalho dela; numa de código,
    não. Por isso a pergunta é relativa à finalidade de cada stack, e não "é simples?". A pergunta também não separa "ferramenta" de "pergunta": quem responde sozinho já decide isso.
  - **Vale em toda stack, e ela pode ficar ligada** (Kli 1.16.0). Até a 1.15.2, uma stack sem `purpose` recebia tudo, e
    a pessoa precisava ligar e desligar a stack entre um turno e outro. Agora, sem `purpose`, a forma do grafo diz o
    trabalho (`stackPurpose`): um nó que grava, mudar os arquivos do projeto; um `verdict`, revisar algo que existe; o
    resto (comparar, escolher, agregar), responder uma pergunta ou escrever algo. O `purpose` escrito vem na frente, e
    serve para uma stack de um assunto só (personagens, cartas). Medido em 01/01/2027, numa rodada, com 35 mensagens
    escritas à mão para as três formas: o Opus pelo Claude Code acertou as 35, em 1,8 s; o qwen2.5:7b local, 31, e os
    quatro erros tiraram da stack um trabalho dela. Quem quer a stack em toda mensagem usa `/triage off`.
  - **Erra para o lado caro.** Falha do modelo, resposta sem a palavra ou dúvida: a stack roda, e a tela diz por quê.
    Um `stack` errado custa tempo; um `one` errado custaria a comparação. Para esse caso, `/stack again` roda na
    stack inteira a última mensagem que a triagem deu ao modelo.
  - **Uma conversa só.** O modelo que responde sozinho ouve, com a mensagem, o que a stack respondeu desde a última
    vez que ele falou (as últimas cinco respostas); cada nó da stack ouve, com a próxima pergunta, o que o modelo
    respondeu fora dela, inclusive um nó que ainda não tinha rodado.
  - **Trocar de stack no meio da sessão não perde a conversa** (Kli 1.17.0). Os nós de uma stack que entra ouvem as
    últimas cinco respostas da sessão, do modelo ou de outra stack, com quem respondeu. Até a 1.16.0, só ouviam as de uma
    sessão retomada ou juntada: uma mudança combinada com a `review` chegava à `agents` só como "pode fazer", e nenhum
    dos dois agentes sabia o quê (01/01/2027). Uma resposta acima de 3 mil caracteres vai cortada no meio, não mais no
    fim, onde costuma estar a proposta que a próxima mensagem aceita. Os nós não ouvem o que um runbook devolveu, um
    `!comando` nem o que um CLI disse depois, em segundo plano: isso só o modelo ouve.
  - **Conversar sobre respostas lado a lado é com o modelo principal** (Kli 1.18.0). Numa stack que só compara, cada
    modelo conhece só a própria resposta: a "qual das duas é melhor?", os dois respondiam que só tinham visto uma.
    Quando a última pergunta teve várias respostas, a triagem ganha uma regra e dois exemplos a mais: escolher,
    comparar, juntar ou continuar com uma delas vai para o `model`, que recebe todas; uma pergunta nova, ou um pedido
    que cada um faz na própria resposta ("mais curto"), segue na stack. A regra continua valendo depois que o `model`
    opina ("então continue com ela"), até uma stack responder de novo. Não vale numa stack que grava nem numa que
    dá uma resposta só, e em qualquer outro caso o texto da triagem é o de antes. Medido em 01/01/2027, numa rodada, com 29
    mensagens escritas à mão: o Opus pelo Claude Code foi de 17 para 29 acertos; o qwen2.5:7b local, de 16 para 21.
    Os modelos da stack não leem a resposta um do outro: passariam a se copiar, e a comparação perderia o sentido.
  - **Cada resposta é cortada à parte** (Kli 1.18.0). O corte de 3 mil caracteres valia para as respostas juntas: a
    primeira perdia o fim, e a segunda, o começo e o nome. Agora cada uma chega com o nome do nó, o começo e o fim.
  - **Ligada por padrão, com o modelo principal** (Kli 1.16.0). Até a 1.15.2, sem um `triage` na configuração a
    triagem ficava desligada, e a stack recebia tudo sem que a tela chamasse a atenção para isso. Agora, sem escolha,
    quem faz a triagem é o `model`, e ela o segue quando ele troca. `"triage": false` desliga. O padrão não conta como
    escolha: o `env.decide` de um runbook só usa o modelo escolhido para a triagem, e sem ele segue o `env.model`.
    Numa amostra pequena (01/01/2027, 12 mensagens escritas à mão), o Opus pelo Claude Code acertou 10, com mediana de
    2,1 s, e os dois erros foram para a stack, o lado caro; o qwen2.5:7b local acertou 9, em 0,1 s, e dois dos três
    erros tiraram da stack um trabalho dela. Nas medições maiores, abaixo, um modelo pequeno basta e é mais rápido.
  - **O modelo é escolha da pessoa.** `/triage` abre os modelos, como o `/model`; `/triage <nome>` troca, `/triage
    default` volta ao modelo principal, `/triage off` desliga, e a escolha fica gravada. A finalidade de cada stack se escreve no `/stackbuilder` (campo
    **Purpose**) ou na configuração. A triagem roda sem ferramentas, com temperatura 0 e sem reserva (outro modelo
    no lugar decidiria diferente); um CLI roda isolado, fora da pasta.
  - **Aquecida ao abrir.** A tela cheia faz uma chamada curta ao modelo de triagem em segundo plano quando abre, ao
    trocar de stack e ao trocar o modelo: o túnel abre e o modelo carrega antes da primeira mensagem (no teste de
    03/11, a primeira triagem levou 6,6 s sem isso e 1,7 s com isso; as seguintes, 1 a 1,3 s). Essa chamada não vai
    para o rastro: não é uma pergunta, e cada Kli que abre deixaria uma sessão vazia.
  - **O texto da triagem** (`src/core/triage.ts`) foi medido em 03/11 com 78 mensagens, 48 delas fora do ajuste e 18
    para uma stack de personagens: regras sobre o que é o trabalho da stack, exemplos para
    outra finalidade e seis exemplos em forma de conversa. A resposta é uma palavra: vale a primeira, e o Kli corta
    em 32 tokens (o lfm3, sem corte, seguia "pensando" até 52 s). Pelo próprio Kli: o qwen2.5-7b num `llama-server`
    da rede acertou 74 (antes, com um sim/não simples, 61), em 0,3 s; o Gemini 3.5 Flash Lite, 75, em 1 s; o lfm3, 62, e manda 12 de
    28 trabalhos de stack para um modelo só; o Haiku pelo Claude Code, 71, e em duas tentou usar ferramenta em vez
    de responder. Um modelo de decisão pequeno e sem treino não serve aqui (decide pela posição das opções). Um erro visto depois, no `kli
    -p`: "escreva uma função soma(a, b) em Python, só o código" foi para o modelo (com "com um teste", foi para a
    stack).
  - **Folga para quem pensa** (06/12/2026, Kli 0.25.0). Um modelo que pensa antes de responder gasta os 32 tokens no
    raciocínio e devolve uma resposta vazia: num teste de 06/12, o lfm3 de hoje respondeu vazio às 150 mensagens, e
    a triagem caiu na stack em todas. Agora, como nas perguntas de um runbook, uma resposta vazia que gastou o corte
    inteiro (ou que diz ter pensado) é pedida de novo, igual, com 32 + 4.096 tokens, e a sessão lembra quem pensa:
    daí em diante, a triagem desse modelo já vai com a folga, num pedido só. O aquecimento ao abrir já ensina isso,
    antes da primeira mensagem. A linha da tela diz `it thought first`, e o evento `triage` do rastro ganha
    `thought`. Quem não pensou continua com o corte de 32, porque sem ele um modelo pequeno segue falando.
    Medido de novo nas mesmas mensagens (06/12/2026): o lfm3 voltou a decidir, com 70 das 78 escritas à mão (61 a
    64 antes de ele passar a pensar) e 58 de 72 mensagens geradas por cenários, cada uma num pedido só depois do
    aquecimento, com mediana de 5,9 s. Nos cenários, 9 dos 14 erros dele mandaram um comando rápido ou um push para
    a stack, o lado caro. O qwen2.5:7b, que não pensa, ficou como estava: 72 de 78 e 66 de 72, em 0,2 s.
  - **Na tela e no rastro.** Uma linha diz o que a triagem decidiu, com o modelo e o tempo. O rastro ganha o evento
    `triage` (modelo, rota, tempo, o porquê de não decidir), e a chamada do modelo de triagem conta nas estatísticas
    dele (com as marcas da stack e do nó `triage`), não como pergunta. No `kli -p`, a mesma triagem, quando a stack
    vem da configuração; `--stack <nome>` manda a mensagem direto para a stack.
- **Na tela cheia.** O cabeçalho diz qual stack responde. Cada pergunta mostra a árvore dos nós, que se preenche
  enquanto eles trabalham (esperando as entradas, com o modelo, numa ferramenta, respondendo, e no fim as medidas),
  e embaixo as respostas: uma só aparece como a de um modelo; duas ou mais ficam **lado a lado**, cada uma sob o nome
  do nó e do modelo, chegando enquanto são escritas (uma embaixo da outra quando a tela é estreita). Quando terminam,
  uma tabela compara as respostas: tempo, primeiro texto, tokens, tokens por segundo, custo, ferramentas e passos.
  Esc para todos os nós; o que já tinha chegado fica, com a marca de interrompido.
  - **As respostas do caminho também aparecem** (08/11). Os nós que respondem ou agregam e entregam a outro nó (os
    três que alimentam um agregador, por exemplo) ficam lado a lado, acima da resposta da stack, chegando enquanto são
    escritas. A resposta da stack vem embaixo, sob `── nó · modelo ──`. Enquanto ela chega, os de cima ficam com um
    terço do espaço e ela com o resto. No fim, todas vão inteiras para o histórico. Antes, numa stack como a
    `personagem` (três modelos e um agregador), só o texto do agregador aparecia, e as três respostas que ele juntou
    não apareciam em lugar nenhum. O juiz e o balizamento não entram nessa faixa, porque não escrevem uma resposta
    deles. Enquanto um nó pede que você escolha, as respostas aparecem só no seletor.
  - **A árvore fica sempre à vista.** Enquanto a stack roda, cada resposta mostra só as últimas linhas que cabem
    embaixo da árvore (`↑ 48 lines above`), cada coluna com o próprio fim; quando termina, as respostas inteiras vão
    para o histórico do terminal. Antes (03/11), uma coluna longa (o Opus narrando) empurrava a árvore para fora da
    tela, e o Gemini, que quase só escreve no fim, parecia parado.
  - **Cada nó diz quantas ferramentas usou e a última** (`6m40s · 31 tools · last Edit(DeckBaseContracts.cs)`): o
    `agy` avisa o começo e o fim de um `Read` ou `Edit` juntos, e o nó voltava na hora para "waiting for the model",
    enquanto o modelo pensava entre um passo e outro.
  - **E como ele vai** (06/11), para você decidir cedo se vale apertar Esc:
    `8m 16s · 5 tools · read 4.1k lines · first edit at 3m 52s · quiet for 4m 24s · last Edit(csv.py)`.
    - `read …` soma as linhas que as leituras trouxeram (o `Read` do Kli ou de qualquer CLI);
    - num nó que grava, `no edit yet` até a primeira edição, e depois `first edit at …`, contado do começo do nó;
    - `quiet for …`, em amarelo, aparece depois de um minuto sem ferramenta e sem texto. Um comando longo rodando (os
      testes) não conta, nem o tempo do Kli em volta do modelo (a cópia, a checagem).

    Veio da revisão de 02/11: o Antigravity leu `docx`, `pptx`, `xlsx`, `pdf`, o `main.rs` de 4.006 linhas e um
    `git log -p`, só editou aos 232 s e depois ficou 4,4 minutos sem ferramenta, e nada disso aparecia na linha
    dele. É só um aviso: nada corta o nó, e o modelo não fica sabendo. Com o Esc oferecendo aplicar o que os nós
    rápidos fizeram, ele ajuda a decidir quando parar o lento.
- **A junção e os papéis.** Um nó com `from` recebe o pedido e as respostas, cada uma com uma letra (A, B…), sem o
  nome do modelo nem as medidas, para julgar pelo conteúdo. De um CLI, ele recebe **só a mensagem final**, o que o CLI escreveu depois da última ferramenta, sem a
  narração de cada passo ("Vou ler…", "Vamos testar…"), que continua na tela e no rastro (seção "CLIs num nó"). O
  `role` diz o que ele faz:
  - **A stack não para** (decisão de 12/11/2026: "a stack não pode parar e se parar tem que evidenciar o motivo").
    Quem responde (`answer`) e quem agrega (`aggregate`) rodam mesmo quando uma entrada falhou ou foi pulada:
    - **o que ela disse antes de falhar** vai marcado como inacabado (`unfinished`), para usar o que estiver certo e
      fazer o resto;
    - **a que não disse nada** é citada pela letra ("Step A did not answer"), e o nó faz sozinho o que ela faria;
    - **sem nenhuma resposta,** o nó responde ao pedido sozinho;
    - **um balizamento cujas fontes falharam todas** segue dizendo isso ("the data sources could not be searched…"),
      e o modo dele continua valendo: em `restrict`, o nó diz que não achou nas fontes, em vez de responder do que
      sabe.

    Quem dá o veredito (`verdict`) também roda sempre, e diz quantas revisões vieram. Só o juiz (`verify`) e a escolha (`choose`) são pulados, quando não há nada para julgar ou escolher, e o `min`
    só vale para eles. Antes, um Gemini que parava numa recusa do agy derrubava o Sonnet e o juiz atrás dele, e a
    tela cortava o motivo no fim da linha.
  - **O motivo à vista:** na árvore da stack, o nó que falhou ou foi pulado diz `failed` ou `skipped` na linha dele,
    e o motivo vem inteiro nas linhas de baixo, quebrado na largura da tela em vez de cortado. Sem nenhuma resposta,
    o rodapé diz qual nó falhou e por quê. No `kli -p`, a linha de cada nó, no stderr, já leva o motivo inteiro.
  - **`answer`** (o padrão): responde ao pedido usando o que há de certo nas respostas.
  - **`aggregate`**: junta as respostas numa só e diz, num bloco que o Kli tira do texto (não aparece nem enquanto
    chega), quanto veio de cada uma: a **contribuição** de cada ramo (`used lab 40% · gpubox 60%`).
  - **`verify`**: **só julga**. Lista os requisitos do pedido (o que ele pede, inclusive formato, tamanho e língua) e
    marca cada um como cumprido, parcial ou faltando para cada resposta que recebe. A **aderência** sai dessas marcas
    (cumprido 1, parcial ½, faltando 0), não de uma nota do modelo. O veredito vem em JSON; se não vier, o Kli pede
    de novo uma vez, e na segunda falha diz que a aderência não foi medida. O verificador nunca é uma resposta da
    stack: ele mede as outras. Ligado à resposta agregada e aos ramos, mostra se a stack ganhou do melhor ramo.
    - **Não espera o mais lento.** Assim que `min` respostas chegaram (1, por padrão), o juiz julga as que vieram, e
      depois, em rodadas, cada uma que chega enquanto ele julga ou mais tarde. A primeira rodada lê os requisitos no
      pedido; as seguintes marcam esses mesmos, e só eles, e a conversa do juiz segue de uma rodada para a outra, então
      ele ainda tem à vista as respostas anteriores. Enquanto espera, a linha dele diz `judged opus, kimi · waits for
      agy`; no fim, `8.0s in 2 rounds` (o tempo dele é o das rodadas, sem a espera). Se você aperta Esc com o mais lento
      ainda trabalhando, o veredito do que já foi julgado fica (`interrupted · adherence opus 100 · kimi 92`). Em
      02/11, o juiz ficou 10 minutos parado esperando o Antigravity, com o Kimi e o Opus prontos desde os 2 e 3
      minutos. Não há relógio nisso: nada para o nó lento, e nada decide que ele "demorou demais".
    - **O que ele vê de cada resposta:** a mensagem final, o diff e a checagem de quem gravou, e a lista das
      ferramentas que o passo usou (`<tools used="3">Glob(*), Read(csv.py), Bash(pytest) (failed)</tools>`), sem a
      narração. Sem a lista, num teste de 06/11, o juiz marcou "usou uma ferramenta" como faltando em duas respostas
      que tinham usado. Quem escolhe vê o mesmo.
    - **O tamanho de cada mudança, lado a lado** (06/11), quando duas ou mais respostas gravam:
      `- A: 2 files, 10 lines added, 3 removed (13 lines in all)`, uma linha por resposta, com a regra de que,
      entre as mudanças que fazem o que o pedido pede, a menor cumpre "só o necessário". Dentro de cada diff, lidos
      um por um, os tamanhos não davam medida: em 02/11 o Flash deu "a menor mudança" como cumprida a um diff duas
      vezes maior que o outro. Numa rodada seguinte do juiz, a lista leva também as respostas já julgadas. Quem
      escolhe vê a mesma lista.
    - **Trabalho inacabado** (06/11). Um nó que falhou depois de mudar arquivos (um CLI que caiu, uma conexão que
      caiu) também é julgado, marcado (`<answer id="B" unfinished="its step failed: …">`), com a checagem rodada no
      que ele deixou: o juiz julga o que existe, e o que ele não chegou a fazer conta como faltando. Ele conta para o
      `min`, então um juiz cujo único nó falhou depois de editar ainda julga. Um nó parado pelo Esc não é julgado,
      porque o Esc para o juiz também.
    - **Requisitos fixos (`requirements`).** Uma lista de textos no nó que verifica, julgados em toda pergunta, antes
      dos que ele lê no pedido: `"requirements": ["roda os testes do backend e diz quantos passaram"]`. Servem para
      as regras da casa, que o pedido não repete.
    - **Só o pedido e esses requisitos.** O verificador e quem escolhe **não recebem as `instructions` da
      configuração**: elas dizem como responder à pessoa (quem o Kli é, o tom), e um juiz não responde à pessoa. No
      teste de 01/11, o juiz as recebia e virou "Be direct and concise" em requisito ("Ser direto e conciso (persona
      Kli)"), tirando pontos das respostas mais longas. Os requisitos e as notas vêm na língua do pedido.

  - **`choose`**: escolhe uma das respostas que recebe; a escolhida vira a resposta da stack, e na pergunta seguinte
    os ramos que concorreram seguem a partir dela (a resposta de cada um é trocada pela escolhida). Quem escolhe vem
    em `by`, na ordem de tentar (`["model"]` por padrão):
    - **`model`**: o modelo do nó lê o pedido e as respostas por letra e devolve a escolha e o porquê, em JSON (fora
      do formato, uma nova tentativa);
    - **`person`**: na tela cheia, as respostas aparecem lado a lado, com a letra, e um seletor pergunta qual; Esc
      passa a escolha ao próximo de `by`. No `kli -p` não há a quem perguntar, então vale o próximo;
    - **`decision`**: um modelo treinado só para decidir. O que se testou sem treino não escolhe bem (31/10/2026:
      preferia uma posição), então por ora é pulado, dizendo por quê.

    A linha do nó diz quem escolheu (`chose gpubox (B) by person`), e embaixo vêm o porquê e por que os anteriores de
    `by` não escolheram. Sem ninguém que escolha, o nó falha dizendo isso.

  - **`verdict`**: fecha uma **revisão** (Kli 1.14.0, 01/01/2027). Os nós de que ele recebe são os revisores. As
    palavras do Alexandre: "uma revisão não altera, ela revê e provém um plano caso necessário; aqui queremos rever por
    duas perspectivas diferentes". O ciclo da stack `review`, em ordem:
    1. **O artefato.** O que o pedido cita com `@` tem de existir: um caminho que não está lá para a revisão antes de
       qualquer modelo (`there is nothing to review at @src/x.ts`). Depois o Kli copia a pasta, com o `.git`, quando o
       primeiro revisor começa, e **todos leem a mesma cópia**: se você, ou outra sessão, mexer na pasta durante a
       revisão, ninguém nela vê. A cópia some no fim, também depois do Esc. É a única cópia que não vem de uma
       comparação entre nós que gravam. Quando o texto vem no próprio pedido (15 linhas ou 2000 caracteres, sem um `@`:
       um diff pela entrada, um texto colado), não há cópia. Se a pasta não pode ser copiada (fora do Git com mais de 20
       mil arquivos), a revisão lê a própria pasta, e a linha do veredito diz isso.
    2. **As revisões.** Cada revisor trabalha sozinho, só lê (um que grava é erro na configuração) e diz o que revisou e
       cada problema com o lugar, a gravidade, a evidência e como corrigir.
       Um CLI sem modo só-leitura (o Kimi) roda longe da pasta, como em todo nó que lê, e por isso o pedido manda ler
       pelo caminho completo da cópia.
    3. **A junção.** O Kli espera os dois e entrega as revisões inteiras, lado a lado. Nenhum modelo as resume antes:
       um texto fundido esconde onde elas divergem.
    4. **O veredito.** O modelo confere cada achado nos arquivos (ele lê por padrão; com `"tools": "none"`, confere pelo
       pedido) e responde: aprovado, aprovado com ressalvas ou reprovado; os problemas confirmados; os descartados, com o
       motivo; e o plano, só se houver o que corrigir. É a única resposta da stack.

    **Um revisor que falha** não para a revisão: o veredito diz no topo que veio uma perspectiva só, e o Kli diz o mesmo
    na linha do nó (`1 of 2 reviews came (kimi did not)`). Sem nenhuma, o modelo do veredito revisa sozinho e avisa.
    Até a 1.13.0, a `review` respondia duas vezes, fundia os textos e dava uma nota: ninguém revisava nada, e o juiz
    podia começar antes da junção. Uma configuração gravada antes disso segue como está, e funciona.

  - **`ground`** (balizamento): traz contexto de **fontes de dados** para a etapa seguinte, sem modelo (só busca).
    Detalhes logo abaixo, em "Balizamento".

  Quem agrega, verifica ou escolhe trabalha só com as respostas: sem ferramentas, a não ser com `"tools": "read"`. Quem
  dá o veredito lê a pasta, como quem responde.
- **Balizamento (`"role": "ground"`).** Um nó que **busca** e entrega a etapa seguinte com contexto: um RAG dentro do
  grafo, em qualquer ponto (antes de um ramo, depois de um rascunho, antes do agregador ou do juiz). As **fontes de
  dados** ficam declaradas uma vez, em `sources` na configuração, e servem a qualquer stack:

  ```json
  "sources": { "docs": { "type": "files", "paths": ["~/docs", "~/notas/**/*.md"] } },
  "stacks": { "balizada": { "nodes": {
    "contexto": { "role": "ground", "sources": ["docs"], "mode": "restrict", "budget": 1500 },
    "gemini":   { "model": "vertex/google/gemini-3.5-flash", "from": ["contexto"] } } } }
  ```

  - **A fonte `files`:** pastas, arquivos ou globs. O Kli recorta cada arquivo em trechos (o Markdown por seção, o
    CSV em grupos de 20 linhas com o cabeçalho, o JSON por item) e os ordena pelas palavras da consulta (BM25), sem
    modelo e sem índice em disco: um arquivo só é recortado de novo quando muda. Ficam fora `node_modules`, `.git`,
    binários e arquivos acima de 5 MB. As outras fontes do desenho (Drive, Qdrant, SQL…) vêm uma por fatia.
  - **`mode`:** `enrich` (o padrão) acrescenta, e o modelo usa o contexto quando ajuda, junto com o que sabe, citando
    `[n]`; `restrict` limita: só o contexto, citado, dizendo quando a informação não está lá.
  - **`query`:** com o que buscar: `request` (o pedido, o padrão), `answers` (o que chegou dos nós anteriores, como os
    fatos de um rascunho) ou `both`.
  - **`rules`** vai por cima das regras do modo; **`attach`** são arquivos que vão sempre inteiros (um glossário,
    uma política); **`budget`** é o limite de tokens de contexto (2000 por padrão: fica o mais relevante, e o que foi
    cortado é dito); **`top`** é quantos trechos cada fonte devolve (8); **`mask`** troca `email`, `cpf` e `phone`
    nos trechos antes de irem a um modelo.
  - **Transparente na cadeia:** quem recebe de um `ground` recebe as respostas que chegaram a ele (por letra, como
    antes) e o contexto numerado, com as regras. Vários `ground` no caminho somam o contexto, numerado de um a um. O
    verificador recebe o contexto para julgar se as respostas concordam com ele, e um `ground` antes do juiz não tira
    das respostas o papel de saída da stack.
  - **Na tela:** a linha do nó (`2 excerpts · 1429 tokens (6 left out)`) e, no fim, de onde veio cada trecho, com a
    nota (a parte das palavras da consulta que ele tem). O rastro ganha o evento `ground`: cada fonte, cada trecho, os
    tokens e o que foi cortado; a consulta só se o rastro guarda conteúdo.
  - **No `/stackbuilder`:** "+ Add grounding" põe um card próprio, com o painel das fontes, do modo, da consulta, das
    regras, dos anexos, do orçamento e do que esconder; o painel "Data sources" cadastra, muda e testa uma fonte
    (**Test source** mostra os trechos que ela acharia); e no teste cada `ground` mostra o que injetou.
- **Cada nó tem a sua conversa.** Na pergunta seguinte, cada um segue do que disse.
- **Ferramentas.** Por padrão os nós só leem (as ferramentas de leitura do Kli, ou o CLI em modo plan), então nós
  rodando ao mesmo tempo nunca perguntam nada à pessoa, e cada nó é avisado disso. `"tools": "none"` tira as
  ferramentas de um nó: modelos pequenos às vezes tomam "escreva um texto" por "grave um arquivo" e gastam passos
  tentando, e sem ferramentas a comparação de um texto fica mais justa. Um nó que
  responde também pode gravar: na sua pasta, quando é o único, ou numa cópia só dele, quando há outros para comparar
  (abaixo).
- **Ramos que gravam (`"tools": "write"`).** Para programar com vários modelos ao mesmo tempo e escolher o melhor
  resultado:

  ```json
  "programa": {
    "nodes": {
      "opus":   { "model": "ClaudeLocal/claude/opus", "tools": "write" },
      "gemini": { "model": "vertex/google/gemini-3.5-flash", "tools": "write" },
      "agy":    { "model": "mac/agy", "tools": "write" },
      "juiz":   { "model": "vertex/google/gemini-3.5-flash", "role": "verify", "from": ["opus", "gemini", "agy"] } } }
  ```

  A stack não diz como testar: isso é do projeto, e o Kli descobre (abaixo).

  As regras são do Alexandre (02/11/2026): "só quero novas worktrees se eu pedir… a worktree foi um subterfúgio para
  compararmos modelos e depois escolher… quando aplicamos, mantemos somente a escolhida sobre o local onde estamos
  trabalhando, master, branch, etc… as outras são jogadas fora, simples assim", e "pode ser que estejamos num projeto
  que não esteja no git".

  - **Por padrão, o nó grava na sua pasta.** Numa stack com um nó só que grava, como a `opus-kimi` (o Opus programa
    e o Kimi confere), ele edita a pasta onde você abriu o Kli, como numa conversa: a `master`, uma branch, ou uma
    pasta fora do Git. Não há cópia nem nada a aplicar, e a linha diz `2 files +10 −3 in your folder`.
  - **Cópia só para comparar, e o pedido é a stack.** Uma stack com dois ou mais nós que gravam, como a `programa`,
    compara: cada pergunta a ela é uma **rodada**, em que cada nó grava na sua cópia da pasta, e no fim você escolhe.
    Não há outro jeito de ganhar uma cópia.
  - **A cópia é uma cópia comum da pasta, não um `git worktree`.** Ela leva tudo, inclusive o `.git`, o
    `node_modules`, o `bin` e o `obj`, então funciona com ou sem Git, não precisa de preparo, e nada fica
    registrado no seu repositório (um `git fetch` ou um `checkout` feito na cópia fica na cópia). Num repositório, a
    cópia é do repositório inteiro, mesmo quando o Kli roda numa subpasta; o nó trabalha na subpasta dentro dela. No
    macOS, o sistema de arquivos (APFS) clona a pasta sem ocupar espaço a mais: um repositório inteiro, com 41.376
    arquivos e 879 MB, levou 4,3 s. No Linux, o mesmo vale no btrfs e no XFS; no ext4 a cópia é de verdade e ocupa o
    tamanho da pasta por nó enquanto a rodada dura. As cópias ficam ao lado do rastro da sessão
    (`~/.kli/sessions/<sessão>.copies/`). Se a sua pasta é um worktree de outro repositório (ou um submódulo), o `.git`
    dela só aponta para o seu repositório, e um commit feito na cópia moveria uma branch sua: por isso a cópia ganha
    um repositório próprio, clonado do seu, no mesmo commit e com o mesmo índice. Fora do Git, uma pasta com mais de
    20 mil arquivos (sem contar `node_modules` e afins) não é um projeto (a pasta de casa, por exemplo): ela não é
    copiada, e o nó falha dizendo por quê.
  - **O que cada um mudou** é medido contra a pasta (ou a cópia) como estava quando a resposta começou, com um Git só
    do Kli, ao lado das cópias da sessão: uma foto da pasta no começo, outra no fim, como o Git a veria (o que o
    `.gitignore` ignora fica de fora). Do seu repositório ele só lê os objetos, o índice (para não reler o que não
    mudou) e a lista de exclusão: nada é gravado lá, e o seu índice fica como estava. Fora do Git é o mesmo. Arquivo
    novo do que as ferramentas geram (`node_modules`, `__pycache__`, `.venv`, `target`, `obj`, `.DS_Store`…) nunca
    conta como mudança, mesmo num projeto que não o ignora: no teste de 06/11, o `__pycache__` de um `unittest` ia
    para o diff, e o juiz reparou. Um arquivo desses que o repositório já tem é medido como os outros. É esse diff
    que o juiz recebe.
  - **Aplicar.** No fim da rodada, na tela cheia, o Kli pergunta: "Apply which changes to your folder?". Vem primeiro
    o escolhido por um nó `choose`, ou o de maior aderência. Um nó que falhou depois de mudar arquivos (um CLI que
    caiu, uma conexão que caiu) também aparece, no fim e marcado (`failed, unfinished`, com a aderência que o juiz deu ao que ele deixou; `failed, not judged` sem juiz), e um parado pelo Esc aparece como `interrupted, not judged`. A aderência vem antes do tamanho, para não ser cortada numa tela estreita. Ao aplicar, os arquivos que o escolhido
    criou, mudou ou apagou vão para a sua pasta, onde ela estiver (a `master`, uma branch), sem commit e sem mexer no
    índice do Git, e **todas** as cópias são apagadas, a escolhida também. Se você mexeu num desses arquivos
    enquanto os nós trabalhavam, o Kli diz quais e não aplica nada: é tudo ou nada. A rodada termina do mesmo jeito,
    com as cópias apagadas, e o diff fica guardado.
  - **Esc no meio da rodada** para todos os nós, e a lista de aplicar aparece com o que já existe: primeiro os que
    terminaram (com a aderência, se o juiz já os julgou), depois os que foram parados, marcados
    (`interrupted, not judged`). Assim, parar o nó lento não faz perder o trabalho do rápido. Um segundo Esc é o
    "none".
  - **Sem escolha (Esc ou "none"),** todas as cópias são apagadas e a pasta fica como estava. No `kli -p` não há a
    quem perguntar: nada é aplicado, e as cópias são apagadas no fim.
  - **Na pergunta seguinte** começa outra rodada, com cópias novas da pasta como ela está. Da rodada anterior só fica
    a conversa de cada nó: depois de aplicar, a resposta aplicada passa a ser a de todos; sem escolha, cada um é
    avisado de que nada foi aplicado.
  - **O diff de cada nó fica guardado** ao lado do rastro (`<sessão>.copies/<nó>.patch`), para ver depois o que cada
    modelo fez, e o rastro registra o que foi aplicado (um evento `apply`, com o nó, os arquivos e o diff). É um
    arquivo, não uma cópia.
  - **O que o nó pode fazer.** Editar e criar arquivos onde trabalha (a sua pasta ou a cópia dele), sem perguntar
    (os nós rodam juntos e não há a quem perguntar). Comandos: os que só leem, e os comandos do projeto (os testes,
    o typecheck; cada um libera os que começam como ele: `bun run test` libera `bun run test x`); qualquer outro é
    recusado, o nó é avisado, e a linha dele conta as recusas (`9 tools (2 failed, 1 refused)`): uma resposta sem os
    testes pode ser uma recusa, não preguiça do modelo. A recusa repete o que roda ali e diz com que comando os
    testes rodam (`the project's tests run with npm test`), e a nota do nó diz o mesmo desde o começo. Do
    `package.json` vale também o comando que o script roda, se for um comando simples: com `"test": "bun test"`, o
    `bun test test/a.test.ts` passa como o `npm test` passaria. Não vale um script com `&&`, `;`, `|`, `$`, aspas ou
    redirecionamento, nem um que remove ou roda outros programas (`rm`, `sh`, `NOME=valor`…), nem um runtime sozinho
    (`node`, `bun`, `npx`): esses ficam atrás do nome do script. (23/11/2026: um modelo de 7B pediu `bun test` quatro
    vezes onde só o `npm test` rodava, os mesmos testes, e desistiu pedindo que a pessoa rodasse.) Um CLI (Claude Code, OpenCode) roda como agente onde o nó
    trabalha, com as permissões dele. Um CLI de outra máquina roda isolado e não grava.
  - **Sem limite num nó.** Nenhum nó tem tempo-limite nem teto de passos, pelo laço do Kli (o Gemini, um modelo
    local) ou por um CLI: ele trabalha até o modelo responder, ou até você apertar Esc, que para todos os nós
    (03/11/2026). Antes, um nó parava aos 15 minutos ou aos 150 passos, e o que mudou ficava inacabado; o
    Antigravity foi cortado assim com onze arquivos mudados, enquanto o Opus terminava a mesma fatia em 13 minutos.
  - **O ritmo.** Todo nó que grava recebe, junto do aviso de onde trabalha (a sua pasta ou a cópia dele), como
    trabalhar: nada corta o nó, mas você está esperando; buscar antes de ler, ler só o trecho que precisa de um arquivo longo, não reler; editar assim que
    souber, só o que o pedido pede, e deixar à pessoa as decisões que ele não pede; checar uma vez, no fim. É o
    mesmo texto para todos, então a comparação segue justa. Quando as leituras ou edições não dependem uma da outra,
    o modelo é orientado a pedi-las juntas, num passo só. No teste de 02/11, o Antigravity, que estourava os 15
    minutos lendo o `main.rs` inteiro várias vezes, passou a editar na metade do tempo e terminou aos 876 s; o Opus
    caiu de 213 s para 89 s.
  - **A cerca.** A lista não basta: um comando liberado que roda código do projeto (os testes, um build) roda qualquer
    código que o nó escrever. No teste de 01/11, o Gemini teve o `bun install` recusado e o rodou assim mesmo: escreveu
    um `preload.ts` e um `bunfig.toml` que o `bun test` carrega e depois apagou os dois. Por isso os comandos do nó e
    a checagem rodam numa **caixa do sistema** (o `sandbox-exec` no macOS, o `bwrap` no Linux):
    - **gravam só** onde o nó trabalha (a sua pasta ou a cópia dele), nas pastas temporárias e nos caches das
      ferramentas (`~/Library/Caches`, `~/.cache`, `~/.npm/_cacache`, `~/.nuget/packages`…); o resto da sua casa e os
      outros repositórios ficam fora;
    - **não leem** as chaves e logins (`~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.kli/.env`…);
    - **sem rede**, a não ser a da própria máquina (o servidor de um teste). O .NET fala com o `localhost` por um
      endereço IPv6 que a caixa do macOS não reconhece, então dentro da cerca o IPv6 dele fica desligado
      (`DOTNET_SYSTEM_NET_DISABLEIPV6`); assim o `dotnet test` roda.

    A linha embaixo do nó diz a cerca (`fenced by sandbox-exec: writes only in its copy, no network`, ou `in the
    folder`) ou por que não houve (`not fenced: bwrap is not installed`). Um `bwrap` instalado que o sistema não deixa
    criar a caixa (um container sem namespaces de usuário) conta como ausente: o Kli tenta uma vez por processo e,
    se falhar, os comandos rodam sem cerca e a linha diz o motivo (`bwrap cannot make its box here: …`), em vez de
    todo comando do nó falhar (21/11/2026, visto nos testes num container Linux). O projeto ajusta em `fence`, no
    `.kli/write.json` ou no `write` da stack: `{ "network": true }` libera a rede, `{ "write": ["~/pasta"] }` libera
    mais pastas, e `false` desliga. Um CLI usa as próprias permissões e não entra na cerca. Um Kli que roda dentro de
    uma cerca (uma stack programando o próprio Kli) não cerca de novo: o macOS não aceita uma caixa dentro de outra, e
    a de fora continua valendo. É uma cerca, não um cofre: um cache ainda pode ser gravado.
  - **Como testar vem do projeto, não da stack.** Como o nó trabalha na pasta ou numa cópia inteira dela, não há
    preparo: as dependências já estão lá, como você as deixou. No fim o Kli roda a **checagem** (os testes). Quem usa
    não diz nada: o Kli procura, campo a campo, nesta ordem:
    1. **`.kli/write.json` do projeto** (na pasta onde o `kli` roda ou no topo do repositório), com
       `{ "run": [...], "check": …, "fence": … }`: para um projeto que não se descobre sozinho;
    2. **o bloco `write` da stack**, para uma stack feita para um projeto só;
    3. **os arquivos do projeto**, na pasta onde o `kli` roda:

       | Arquivo | Checagem (e comandos liberados) |
       |---|---|
       | `bun.lock` | o script `test` (`bun run test`), ou `bun test` se houver arquivos de teste, senão o `typecheck`; mais `typecheck` e `lint`; de cada script, também o comando que ele roda, se for simples |
       | `pnpm-lock.yaml`, `yarn.lock` | o script `test`, senão o `typecheck`; mais `typecheck` e `lint`; de cada script, também o comando que ele roda, se for simples |
       | `package-lock.json` (ou só `package.json`) | `npm test`, se o script não for o vazio do `npm init`, senão o `typecheck`; mais `typecheck` e `lint`; de cada script, também o comando que ele roda, se for simples |
       | `go.mod` | `go test ./...` (`go vet`, `go build`) |
       | `Cargo.toml` | `cargo test` (`cargo check`, `cargo build`) |
       | `*.sln`, `*.slnx`, `*.csproj` | `dotnet test`, se houver um projeto de testes, senão `dotnet build` (`dotnet test`, `dotnet build`) |
       | `uv.lock` | `uv run pytest`, se houver `test_*.py` |
       | `requirements.txt` | o `pytest` do `.venv` da pasta, se houver `test_*.py` |
       | `test_*.py` sem lockfile | `python3 -m unittest discover -s <pasta dos testes>`, do topo (de dentro da pasta, um `csv.py` dela tomaria o lugar da biblioteca); `python3 -m pytest` se o projeto usa pytest (`conftest.py`, `pytest.ini`, `pyproject.toml`) e ele está instalado |

       Testes Python soltos só fazem da raiz um projeto Python se ela tiver um marcador (`pyproject.toml`,
       `setup.py`, `conftest.py`…); senão contam na pasta onde estão. Sem nada na raiz, o Kli olha as pastas logo
       abaixo: um repositório com `backend/` (.NET) e `frontend/` (npm) fica com a checagem `cd backend && dotnet
       test` e os comandos das duas ferramentas liberados. Se o `frontend/` tem um script `typecheck` e nenhum teste, a
       checagem roda os dois (Kli 1.17.0): antes, uma mudança só no `frontend/` passava com os testes do `backend/`.

    Se a ferramenta não está instalada (um `pnpm-lock.yaml` sem `pnpm`), nada roda e a tela diz por quê. Sem nada
    declarado nem encontrado, os nós gravam sem checagem, e a tela diz isso. Embaixo de cada nó aparece de onde veio o
    que rodou (`checked with bun run test · from bun.lock`). Um `setup` antigo no `.kli/write.json` ou na stack é
    ignorado: não há mais o que preparar.
  - **A checagem** roda onde o nó trabalhou, quando ele termina, **se ele mudou arquivos** (sem mudança, é a pasta
    como estava, e os testes podem levar um bom tempo): passou ou falhou vai para a linha do nó, para a tabela e
    para quem recebe o nó. Numa pergunta em que ninguém mudou nada, não roda checagem nenhuma. Quem julga, agrega ou escolhe recebe, além do texto, **o diff** de cada um e
    **como a checagem terminou**. Num verificador, a checagem entra como mais um requisito ("the project's check
    passes"), marcado pelo Kli a partir do resultado, e não pelo modelo. Se uma resposta mudou arquivos e outra não,
    a que não mudou fica com o resultado da pasta como estava, rodado uma vez só, pelo juiz.
  - **Cópias que ficaram.** Se o Kli morre no meio de uma rodada (um `kill -9`, a máquina que caiu), as cópias
    ficariam no disco. Cada sessão marca as suas com o processo do Kli, e o próximo Kli que começa uma rodada apaga
    as de sessões cujo processo já não existe. Os diffs ficam.
  - **Na tela:** a linha do nó mostra `1 file +1 −1 · check passed`; a tabela ganha `changes` e `check`; embaixo,
    cada nó lista os arquivos que mudou, o fim da checagem quando falhou e o caminho do diff.
- **Reserva.** O `fallback` da configuração **não vale** dentro de uma stack: se outro modelo respondesse no lugar de
  um nó, a comparação mentiria. Cada nó pode ter o seu `fallback`, e aí a tela mostra quem respondeu de fato. A
  reserva da configuração só entra quando a stack inteira não deu resposta (nenhuma saída respondeu): com o `effort`
  ligado, ela responde sozinha ao prompt; desligado, explica qual passo falhou e por quê (ver Reserva).
- **Medidas.** Cada nó: tempo, tempo até o primeiro texto, tokens de entrada e saída, tokens por segundo, custo,
  passos e ferramentas (quantas, quais falharam); os tokens de raciocínio aparecem à parte ("510 thinking"). Tokens
  por segundo só quando dá para medir de verdade: o texto, sem o raciocínio, de um nó que respondeu num passo, sem
  ferramenta nenhuma (nem as do CLI) e escrevendo por pelo menos 0,3 s. O `agy` já conta o raciocínio nos tokens de
  saída; até a 1.17.1 o Kli o somava de novo, e a velocidade do Gemini aparecia acima de mil. A stack: o tempo de parede, a soma dos nós
  e quanto rodar lado a lado economizou. No `kli -p`, cada nó aparece no stderr quando termina; as respostas vão para o stdout (uma
  resposta chega enquanto é escrita; várias saem uma embaixo da outra, cada uma com o nome do nó). `--json` traz tudo.
- **Rastro.** Um `prompt` para a stack, `stack` no começo e no fim, e cada evento de um nó leva `stack` e `node`
  (`kli sessions <id>` mostra `[nó]` em cada linha), com um evento `node` com as medidas no fim. No `kli stats`, a
  pergunta da stack conta uma vez, e as respostas de cada nó contam para o modelo que respondeu.
- **CLIs num nó.** Para ler, rodam em modo plan, na pasta (com o `PWD` dela, que o OpenCode segue); para gravar,
  como agentes, dentro da cópia do nó (testado em 01/11 com o Claude Code, o OpenCode, o Kimi e o Antigravity). Em
  01/11, o Antigravity em modo plan montava um plano em vez de responder e terminava sem texto; em 06/11, num nó que
  lê, ele usou a ferramenta e respondeu nas quatro rodadas de teste (uma pergunta sobre os arquivos da pasta). Os
  links que ele põe na resposta apontam para a pasta onde trabalhou (uma cópia some depois). Como agente, o Gemini
  3.8 Flash pode passar a rodada inteira sem escrever: em 08/11 foram 40 ferramentas e nenhum texto antes dos 247 s de
  252. A coluna dele fica em "…", e a linha da árvore (ferramentas, a última, o que leu) mostra que ele trabalha. O
  raciocínio dele não vem no `stream-json` do `agy`, que traz só o texto visível, as ferramentas e os tokens.
  - **A mensagem final.** Um CLI narra o que faz entre uma ferramenta e outra, e tudo isso aparece na coluna dele.
    Quem recebe o nó (a junção, o agregador, o juiz, quem escolhe, a busca de um `ground`) recebe só o que ele
    escreveu depois da última ferramenta; se ele terminou numa ferramenta, o trecho de antes dela. Os CLIs não
    concordam num campo para isso: o `result` do Claude Code é a mensagem final, o `response` do Antigravity é o
    texto inteiro, e o Kimi e o OpenCode não têm nenhum (medido em 06/11). Por isso o Kli usa os passos, igual para
    todos. Em 02/11, a resposta do Antigravity que foi ao juiz numa revisão tinha 104 mil caracteres de narração. O
    rastro guarda o texto inteiro e, no evento `node`, quanto seguiu adiante (`answerChars`).
- **Modelos que saem.** Um nó cujo modelo saiu da configuração falha quando a stack roda, sem quebrar a
  configuração; renomear um local ou provedor renomeia os nós junto.
- **Montar no navegador: `/stackbuilder`.** Na tela cheia, `/stackbuilder` abre no navegador uma página que desenha
  as stacks da configuração como grafos (React Flow), servida pelo próprio `kli`; `kli stackbuilder` faz o mesmo
  direto do terminal, até o Ctrl+C. A configuração continua sendo a verdade: a página só desenha e edita o que está
  nela, e grava lá quando você salva (a versão anterior fica em `.bak`, como no `/model`). O que dá para fazer:
  - **Grafo:** o prompt à esquerda e uma coluna por etapa; ligue um nó a outro puxando do ponto da direita (o de
    destino passa a receber a resposta), e selecione um nó ou uma ligação e aperte Delete para tirar. Uma ligação que
    fecharia um círculo é recusada com o motivo. As posições que você arrasta ficam só neste navegador; **Arrange**
    volta às colunas.
  - **Painel do nó:** nome, modelo (com a lista dos modelos que o local tem, pedida ao provedor), papel, quem escolhe
    (`by`), de quem recebe, `min`, ferramentas (`write` só para quem responde; o nó ganha o selo **writes**), se é
    uma resposta da stack, `fallback` e instruções. Com algum nó que grava, o painel da stack mostra **Nodes that
    write**: Setup, Commands allowed (`write.run`) e Check.
  - **Problemas ao vivo:** a forma (nós que não existem, círculos, papéis sem `from`) é conferida enquanto você edita,
    e os modelos que a configuração não tem, pelo `kli`. Com problema, não salva nem testa.
  - **Testar:** um prompt roda a stack como está na tela, salva ou não. Os nós acendem no grafo enquanto trabalham, as
    respostas chegam embaixo, e no fim vêm a tabela de medidas, as contribuições, o veredito do verificador e a
    escolha. Um nó com `by: ["person", …]` pede a escolha na própria página. As ferramentas dos nós leem na pasta
    onde o `kli` abriu (o topo da página mostra qual), como no `/stack`. O teste fica no rastro como qualquer
    sessão (`surface: builder`). Nós que gravam trabalham nas suas cópias, e a tabela mostra o que mudaram e a
    checagem; a página não aplica nada (as cópias somem no fim do teste, e os diffs ficam ao lado do rastro). Uma
    stack com um nó só que grava edita a pasta também no teste da página, como no `/stack`.
  - **Salvar, renomear, apagar e "Answer with it":** este último faz a stack responder no Kli, como o `/stack`.
    A sessão aberta na tela cheia acompanha: avisa o que a página fez e recomeça a stack que responde.
  - **Fecha com o Kli** (Kli 1.8.1): ao sair do `kli`, ou no Ctrl+C do `kli stackbuilder`, a página se fecha se não há o
    que perder (uma stack nova em que ninguém mexeu não conta). Com uma stack ou uma fonte de dados não salva, ela fica,
    avisa, e **Copy** copia o que falta em JSON, como a configuração o escreve: sem o `kli`, ela já não consegue salvar.

  A página escuta só em `127.0.0.1`, numa porta livre, e cada chamada leva o token que vai no endereço aberto; outra
  página do navegador não alcança a sua configuração. Ela fica de pé enquanto a sessão estiver aberta.

Os nomes seguem Claude Code, Codex, OpenCode e Gemini CLI: *location* = local, *provider* = provedor,
*fallback* = reserva, *session* = conversa, *trace* = rastro.

Depois, com as ferramentas, entram `kli tools` (o que está liberado) e `kli whoami` (identidade e permissões).

**Escrita sempre pede confirmação.** O Kli mostra o que vai fazer e espera `s`. Sem terminal interativo (em script
ou pipe), a escrita é **recusada**, com código de saída próprio, e nunca aprovada por padrão.

### Runbooks: a estrutura de C, um modelo só nos marcadores (`kli run`)

Um **runbook** (`.runbook` ou `.rb`) é um programa com a **estrutura de C** e o conteúdo **quase em linguagem
natural**. O Kli executa a estrutura (variáveis, `if`, laços, `switch`, `return`); o modelo só entra nos **marcadores**,
e cada um devolve um **token decisório**: sim ou não, uma opção, um número, um texto. Contar, percorrer a lista e
decidir a ordem é do Kli, que não pula item nem erra conta; o modelo decide onde há julgamento, e cada decisão fica no
rastro.

**O arquivo termina em `.runbook` ou `.rb`** (decisão do Alexandre, 14/12/2026, Kli 1.3.0). O `.c` ficou de fora: é
do C, e confundiria editores e compiladores. O nome do runbook é o do arquivo sem a extensão (`ola.rb` e `ola.runbook`
são o `ola`), no rastro, na tela e nos sorteios. O `.rb` também é do Ruby, e por isso:
- `kli run`, `kli prereg`, `/runbook`, `#include "x.rb"`, `run()` e `runbooks()` aceitam o `.rb` como aceitam o
  `.runbook`. Um `.rb` sem um `main()` com um tipo da linguagem antes (`text main(…)`, `void main()`) não é lido como
  runbook: o Kli diz que o arquivo não parece um, e como pedir a um modelo sobre ele (`kli "run x.rb"`);
- onde o Kli procura runbooks numa pasta que não é só deles (a lista do runbookbuilder, a extensão do VS Code), um
  `.rb` conta quando está numa pasta `runbooks/` ou quando tem esse `main()`. Um projeto Ruby não vira uma lista de
  runbooks, e o VS Code continua abrindo o Ruby como Ruby;
- numa pasta com `ola.rb` e `ola.runbook`, `/runbook ola` roda o `.runbook`.

**Por que o Kli interpreta, e não o modelo** (medido em 03/12/2026, numa triagem de 30 logs de CI com gabarito, três
execuções de cada): pelo Kli, um modelo barato (o Flash Lite, ou um qwen2.5 de 7B num servidor local) acertou 28 ou 29
causas e os 30 números, e os totais bateram com as linhas todas as vezes. Entregue inteiro ao mesmo Flash Lite, que o
"executou", o runbook acertou 13 a 15 causas e 5 a 11 números, e as próprias contas saíram erradas. Um modelo de
fronteira (o Opus) acertou tudo, por 8 vezes o custo e sem o rastro de cada decisão.

```c
// examples/hello.runbook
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

```
kli run --dry examples/hello.runbook               # confere e lista onde pergunta a um modelo, a qual, quantas vezes
kli run examples/hello.runbook quem=Ana --permission-mode acceptEdits
```

**A primeira fatia** (30/11/2026, Kli 0.4.0; o desenho inteiro tem sete, e as próximas estão em "Próximas fatias"):

- **A linguagem:** `main` com argumentos; `bool`, `int`, `num`, `text`, `list` e `model`, com faixa (`int(0..10)`), e
  `factor` e `design` para os desenhos de experimento (a sexta fatia);
  `if`/`else`, `while`, `do`, `for`, `foreach (x in lista)`, `switch` com `case` e `default` (sem `break`, segue para
  o próximo, como no C); `break`, `continue`, `return`; `and`, `or` e `not` (o `!` fica para as tarefas); funções
  próprias; textos com `$nome`, `$nome.campo` e `${expressão}`; durações (`10s`, `5min`, `2h`). O `;` é obrigatório no
  fim de cada linha, como no C (decidido em 14/12/2026; a outra saída era o fim da linha valer como `;`, para ler mais
  como texto). O `int` corta o que vem depois do ponto, como no C.
- **Texto sempre entre aspas** (desde a 0.7.0, a pedido do Alexandre: um texto sem aspas não parece um texto): o
  texto de um marcador (`?("…")`, `!("…")`), os rótulos do `case` (`case "detalhe":`) e o `env.mode`
  (`env.mode = "plan";`). Uma palavra sem aspas é sempre um nome da linguagem ou uma variável. Dentro do texto, aspas
  simples (`'olá, $quem'`) ou `\"`. Um texto longo vai em **textos lado a lado**, que são um só, como no C:
  `?("onde $conteudo contradiz $codigo? " "Só o que o código contradiz de fato.")`. Os exemplos de uma pergunta vêm
  depois do texto: `?("por que o CI falhou, pela saída $saida?", ex("ECONNRESET while downloading bun", "instavel"))`.
  A forma antiga (`?{ … }`, `case detalhe:`, `env.mode = plan`) é recusada com a mensagem que diz como escrever.
- **O marcador `?("…")`:** uma inferência sem ferramentas. O **tipo do token vem do lugar**: sim ou não num `if`, num
  `while` e ao lado de `and`/`or`/`not`; um dos `case` num `switch`; um número numa variável `int` ou `num` (e ao lado
  de um número: `?("quantos?") > 3`); um texto no resto.
- **Quem responde:** o sim ou não, a opção e o número vão para o `env.decide`; o texto, para o `env.model`. O
  `env.decide` padrão é o modelo escolhido para a triagem (`/triage`), para decidir uma palavra; sem essa escolha, é o
  `env.model`, que por padrão é o `-m` ou o modelo da configuração. `?forte("…")` pergunta ao modelo de uma variável
  `model forte = "local/provedor/modelo";`.
- **O pedido é o que foi medido** em 29/11/2026, com 50 modelos: uma linha de sistema em inglês ("You are one step of
  a runbook…"), os valores citados em blocos `<var>` (cortados no meio acima de 30 mil caracteres), a pergunta como foi
  escrita e o formato. O número é pedido "and nothing else" e lido na última linha quando vêm vários (lido pelo
  primeiro número, `2+5+1 = 8\n\n8` dava 2). O sim ou não, a opção e o número são cortados em 32 tokens, a
  temperatura 0 (`env.temperature` muda). Tudo em português piorou os modelos pequenos (de 59 para 46 em 88, num de
  1,7B), e um sistema que explicava as marcas fez um modelo responder dentro delas.
- **O valor fica no bloco, e o nome que é palavra vai entre aspas** (medido em 03/12/2026, com 5 modelos e 855
  decisões): pôr o valor no lugar do `$nome` errou mais, 680 acertos com ele solto na pergunta e 696 com ele entre
  aspas, contra 725 com o bloco, e os modelos pequenos foram os que mais perderam. Quando o nome da variável é uma
  palavra que cabe na frase (`$idioma`, `$palavra`), escreva-o entre aspas, como no exemplo acima:
  `?("\"$idioma\" é uma língua de um povo de verdade?")`. Um gpt-oss-20b com raciocínio baixo leu `$idioma` como a
  palavra "idioma" e respondeu que hebraico não é língua de um povo; com as aspas, acertou, sem perda medida nos
  outros modelos (578 contra 584 nas mesmas 655 decisões). O `--dry` e o rastro mostram o texto como foi escrito, com
  o `\"`, e um `ex(…)` põe o valor do exemplo nessas mesmas aspas, sem outro par.
- **Exemplos `ex("…", "…")`** viram pares de pergunta e resposta antes da pergunta de verdade, com o valor do exemplo
  no lugar do citado: `ex("ECONNRESET while downloading bun", "instavel")`. São o lugar das convenções de quem escreve: os casos
  mais errados das 88 eram de convenção, não de capacidade.
- **O leitor tolera embrulho:** `<var>no</var>`, crases, negrito, aspas e o formato repetido na frente (`one word:
  yes`). Um texto só perde as aspas em volta.
- **Fora do formato,** o Kli pede de novo uma vez, dizendo o que veio errado. A nova tentativa fica mesmo nos modelos
  grandes: um servidor cortou respostas no meio e as deu por terminadas. Na segunda falha, vale o `??`
  (`?("…") ?? false`), e o rastro marca; sem ele, o runbook para e mostra a linha, o modelo e a resposta crua. O `??`
  também cobre um modelo que não respondeu (sem conexão).
- **Um modelo que pensa antes de responder** (gpt-oss, Gemini 2.5) gasta os 32 tokens pensando e responde vazio. Em
  30/11/2026, o `gpt-oss-20b` num `llama-server` respondeu vazio duas vezes, e o runbook parou. Agora, uma resposta
  vazia que gastou o corte inteiro (ou que diz ter pensado) é pedida de novo, igual, com 4.096 tokens a mais para
  pensar (o lab deu de 2.048 a 4.096 a esses modelos), e a linha mostra `thought: asked with room`. Uma resposta vazia
  que não gastou o corte é só fora do formato. Depois disso, as respostas curtas desse modelo na mesma rodada já vão
  com a folga, num pedido só, e a linha mostra `its own reasoning`: num `foreach`, o `gpt-oss-20b` pagava os dois
  pedidos em 10 de 11 decisões, uns 3,5 s a mais em cada (03/12/2026).
- **As funções do Kli** usam a mesma permissão das ferramentas: `read`, `write`, `append`, `glob` (em ordem de nome),
  `grep` (linhas `caminho:linha:texto`; procura o texto como escrito, não um padrão: um termo que um modelo deu, como
  `bash()`, quebraria o `rg`), `bash` (devolve `code` e `out`, e espera o comando acabar, sem o limite de
  120 s do Bash do modelo), `print`, `json`, `len`, `split`, `join`, `sleep` e `now`. O que vai para dentro de um
  comando (`$t` em `bash("rg $t")`) entra com aspas de shell, sempre: um valor que um modelo escreveu nunca vira outro
  comando. No `kli run`, como no `kli -p`, não há a quem perguntar: escrever pede `--permission-mode acceptEdits`, e
  um comando só roda se só lê. As exceções são o `check()`, abaixo, e o `solve()` (a sexta fatia, parte 3).
- **`check()`** (Kli 0.11.0) roda a checagem do próprio projeto, a mesma que o nó de uma stack que grava roda na
  pasta: o comando que o Kli acha nos arquivos (o `.kli/write.json`, o script `test` do `package.json` ou, sem ele, o `typecheck`, o `go.mod`, o
  `Cargo.toml`, um projeto .NET, os testes de Python), nunca um que veio do texto ou de um modelo. A função não tem
  argumento. Por isso ela não pede permissão, nem no `kli run`. Roda na mesma cerca daquele nó: grava só na pasta (ou
  no repositório dela), nas pastas temporárias e nos caches, não lê as chaves e não usa a rede. Espera até 10
  minutos, e o Esc para. Devolve `code` e `out`, como o `bash()`, com a saída cortada no meio em 4 mil caracteres, como
  a que o juiz de uma stack recebe. No `plan`, não roda. Sem checagem achada, o runbook para na linha e diz por quê e
  como declarar uma (`{"check": "…"}` no `.kli/write.json`). O porquê: num runbook que chamava um modelo forte só
  quando os testes falhavam, o `kli run` recusava o `bun test`, porque não tinha a quem perguntar. O contorno era uma
  tarefa de um modelo rodando os testes e gravando a saída num arquivo, o que põe um modelo no meio de uma decisão
  que é do código.

  ```c
  model forte = "gpubox/llama.cpp/qwen2.5-32b";

  void main() {
      !("corrija o que os testes acusam");
      x = check();
      if (x.code != 0)
          !forte("os testes ainda falham; a saída deles: ${x.out}");
  }
  ```
- **`env`:** `model`, `decide`, `fallback` (padrão: os modelos da reserva da configuração quando o `effort` dela está
  ligado; nenhum quando ela só explica), `temperature`, `root`, `mode` e `seed` (a semente mestra, desde a 0.13.0;
  ver a quinta fatia). Um runbook
  nunca afrouxa a permissão: `env.mode = "acceptEdits"` não vale se a pessoa deu `default`, e `env.mode = "plan"` vale
  sempre. O `env.root` só vai para uma pasta dentro da pasta do `kli`.
- **`kli run`** funciona como o `kli -p`: o andamento (cada decisão com o valor, o modelo e o tempo; cada função que
  mexe em arquivo ou roda comando) vai para o stderr, e o `return` para o stdout (texto como está; lista em JSON, para
  `kli run x.runbook | jq`). Código de saída 0, 1 quando o runbook parou num erro, 2 quando ele nem roda (um problema
  no texto, um argumento errado), 130 no Ctrl+C. O `kli run` só vale com um arquivo `.runbook` ou `.rb`: `kli run the
  tests` continua sendo um pedido ao modelo. Um nome de runbook com algo colado depois (`kli run ola.runbookcd …`, duas
  linhas de comando que viraram uma no terminal do VS Code) para com `runbook not found` e não vai a um modelo; para
  pedir a um modelo uma frase assim, ela vai entre aspas (`kli "run …"`). Essa guarda é só do `.runbook`: uma palavra
  com `.rb` no meio é do Ruby tantas vezes (`kli run spec/x_spec.rb:12`) que continua sendo um pedido.
- **Quando o runbook para num erro,** a reserva da configuração entra depois dele (ver Reserva). Com o `effort`
  ligado, ela recebe o runbook numerado, a linha, o erro, os argumentos e o que ele já fez, e termina o trabalho como
  uma tarefa `!("…")`, na mesma pasta e com a mesma permissão; desligado, explica o que falhou e onde. Os dois vão
  para o stderr, depois do erro, e a saída continua 1: o runbook parou. Com `--json`, vem o campo `rescue`. Uma
  pergunta ou uma tarefa que a reserva respondeu no lugar do modelo aparece como `qwen3:4b (fallback of sonnet)`, e o
  rodapé soma `2 answered by the fallback`.
- **Antes de rodar,** o Kli confere tudo e mostra **todos** os problemas, cada um com a linha e uma marca sob o lugar:
  nome não declarado, função desconhecida, `break` fora de laço, modelo que a configuração não tem, um exemplo
  `ex(…)` cuja resposta não é um dos `case`.
- **`--dry`** lista os argumentos da `main`, as funções que pedem permissão e cada ponto em que um modelo é
  perguntado: a linha, a pergunta, o tipo do token, o modelo e quantas vezes (`per idioma · if L14 is yes`). Não
  pergunta nada. Com `check()`, diz o comando que ele vai rodar na pasta onde o `kli` roda (`check (runs bun test)`),
  ou por que ele pararia. Um `env.root` muda essa pasta só na hora de rodar. Quando o runbook troca o `env.model`
  ou o `env.decide` enquanto roda (num laço, a partir de uma variável), o modelo vem com `or as env.model is set`:
  quem responde é o que o runbook escolher, não o da configuração (desde a 0.21.0).
- **Rastro:** o evento `runbook` no começo (com os argumentos e a **semente mestra**, 64 dígitos hexadecimais do
  gerador do sistema, gravada desde já para o replay) e no fim (como terminou, o que devolveu e, desde a 0.13.0, a
  semente de que os sorteios vieram e quantos foram); um `decide` por
  marcador (a linha, o tipo, o modelo, o tempo, o valor, se pediu de novo, se usou o `??` e a mensagem exata que o
  modelo recebeu, com os valores); um `print` por `print()`. Os pedidos, as respostas e as funções vão com as marcas
  `runbook` e `line`, e o `kli sessions <id>` mostra tudo.
- **O texto volta igual:** o leitor guarda espaços e comentários como peças, e juntá-las dá o arquivo de volta. É o
  que o editor e a página das próximas fatias vão usar.

**A segunda fatia** (30/11/2026, Kli 0.5.0), com o `examples/docs-em-dia.runbook`, que confere se as docs ainda dizem
o que o código faz:

```c
struct Divergencia { text trecho; text codigo; };
…
list<Divergencia> achadas = ?("onde $conteudo contradiz $codigo?") think;
foreach (d in achadas)
    switch (?("$d é um detalhe ou muda o sentido do texto?")) {
        case "detalhe": !("em $doc, corrija $d.trecho para dizer o que $d.codigo faz"); break;
        case "sentido": relatorio += "- $doc: $d.trecho\n"; break;
    }
```

- **A tarefa `!("…")`:** o modelo trabalha na pasta com as ferramentas, pelo laço do Kli (Read, Edit, Bash…) ou como
  um CLI agente, com a permissão do runbook e sem teto de passos nem de tempo (o Esc para). Vai para o `env.model`, ou
  para o modelo de `!forte("…")`. O valor é a última mensagem do modelo (`text r = !("…");`), e os valores citados vão
  em blocos `<var>`, como numa pergunta. O prompt de sistema é o de uma sessão do Kli: as instruções da configuração,
  as skills, a pasta e o `AGENTS.md`/`CLAUDE.md` do projeto. No `kli run` sem `acceptEdits`, o laço do Kli tem o Write
  e o Edit recusados, e o modelo ouve o motivo. Um CLI agente segue a regra dele: no modo normal, age sozinho, como no
  `kli -p`. A tela mostra a tarefa trabalhando e as ferramentas dela, recuadas. O rastro ganha o evento `task` (o
  modelo, os passos, o tempo e os arquivos que ela mudou), e os pedidos e as ferramentas dela vão com as marcas
  `runbook` e `line`. Uma tarefa não tem `??`: quando o modelo falha, o runbook para na linha.
- **`struct` e `list<T>` em JSON:** um marcador numa variável `list<T>` ou de um `struct` pede JSON ao `env.model`. O
  formato diz a forma:
  - a lista de textos vai como o lab mediu: "a list of strings, [] when there is none, and nothing else". Sem o `[]`,
    "nenhum arquivo foi alterado" voltava como item;
  - cada objeto vai com os campos do `struct` (`{"trecho": text, "codigo": text}`), porque o erro que mais sobrou no
    lab era do pedido, não do modelo: as "portas abertas" voltavam `22/tcp`.

  O leitor tira as cercas de código e o texto em volta. Ele aceita um número escrito como texto e um `{"itens": […]}` no
  lugar da lista, deixa de fora o campo que não foi pedido e confere o resto. Um campo que falta, um item fora da forma
  ou um número fora da faixa faz o Kli pedir de novo, uma vez. O JSON não tem corte de tokens. `$d.trecho` cita um
  campo, `d.n = 3;` muda um, e um `json()` guardado numa variável de `struct` confere a forma.
- **`#include <skill>`:** as skills que valem à força. O corpo do `SKILL.md`, sem o cabeçalho YAML, vai antes da linha
  de sistema, num bloco `<skill name="…">`, como o lab mediu. O Kli procura em `~/.kli/skills/<nome>/`,
  `~/.claude/skills/<nome>/` e `.claude/skills/<nome>/` em cada pasta de `/` até a do runbook, e a mais perto vence. Só o
  `SKILL.md` entra; o que ele cita, uma tarefa lê com as ferramentas, se precisar. **Onde ela entra** segue o escopo que
  o lab mediu em 29/11:
  - nas tarefas e no que o `env.model` escreve (texto e JSON);
  - nas decisões do `env.decide` (sim ou não, opção, número), só o que se pede com `#include <nome#seção> for
    decisions`, e só a seção. A skill inteira derrubou os pequenos nas outras decisões (o `qwen2.5-7b` de 61 para 53
    em 70), e a seção certa acertou como a skill inteira, com um quinto dos tokens. Por isso o `for decisions` exige
    uma seção.

  O `#seção` acha o título sem o número, as marcas e os acentos: `#juncao` acha `## 3. Junção`. Um título que não
  existe, ou que vale para mais de um, é dito na linha com a lista dos títulos que há. O `--dry` mostra cada skill com o
  tamanho. Ele também avisa quando mais de ~1.500 tokens de skill vão para um modelo do Ollama, que corta o prompt no
  `num_ctx` sem avisar: no lab, 12.854 tokens viraram 2.050.
- **Raciocínio pedido: `?("…") think`.** Para um modelo que não raciocina sozinho, o pedido ganha a linha do `cot` do
  lab ("First think it through in a few short lines. Then write the answer alone on the last line, as: ANSWER: …"),
  com 700 tokens. O Kli lê o que vem depois do último `ANSWER:` e, fora do formato, pede de novo com a frase do mesmo
  desenho. Nas 40 decisões difíceis, isso levou quase todos os modelos para 37 a 40 acertos, e o de 1,7B de 13 para 32.
  Um modelo que já mostrou nesta rodada que pensa sozinho (com tokens de raciocínio, ou com a resposta vazia que gastou
  o corte) recebe o pedido normal, com folga para pensar, porque o `cot` não ajudou os gpt-oss (38 para 37 e 36 para
  33). O `think` não vale num texto, que já é escrito por extenso. **Limite:** pelo `/v1`, o Ollama não diz que o
  `gpt-oss` pensou, e lá ele recebe o `cot` (no teste, acertou do mesmo jeito).
- **Uma stack também é um `model`:** `model banca = stack("revisao");` e `?banca("…")`. O pedido vai como uma mensagem
  só: a linha de sistema e as skills em cima, e os exemplos `ex(…)` dentro dela. Cada marcador usa uma stack
  nova, e a resposta é lida como a de um modelo. Só vale uma stack com uma resposta (uma junção, um verificador ou um nó
  só no fim). Uma stack que dá várias respostas para comparar precisa de alguém que escolha, e o Kli a recusa na linha.
  Uma tarefa não vai para uma stack.
- **`--dry`** mostra também as skills, as tarefas (`task`), o tipo JSON (`list<Divergencia>`) e uma stack como
  `stack revisao`.

**A terceira fatia** (30/11/2026, Kli 0.6.0): a composição, o `/runbook` na tela cheia e as medidas por linha.

- **`#include "achar-codigo.runbook"`:** o `main` do runbook incluído vira a função `achar_codigo()`, com os
  parâmetros e o `return` dele; as outras funções do arquivo também ficam disponíveis, e os `struct` dele também. O
  `examples/docs-em-dia.runbook` inclui o `examples/achar-codigo.runbook`, como no desenho. O incluído **começa do
  ambiente de quem chama** e pode trocar os modelos só para ele: um `env.model` lá dentro não muda o de fora, e o
  `env.mode` dele só restringe o de quem chamou. Os problemas dele (na conferência ou rodando) aparecem no arquivo
  dele, com a linha de lá. Um ciclo (`a` inclui `b`, que inclui `a`) é recusado antes de rodar. No `--dry`, a chamada
  é uma linha com os pontos do incluído (e dos que ele inclui), e a contagem do fim soma esses pontos, não a chamada:
  um incluído que não pergunta nada (só roda o `check()`) dá `no point where a model is asked`. Nas medidas por linha
  e nas lentes, a chamada mostra quantas inferências fez ao todo (`1× · 0.1s each · 0 inferences`).
- **`run(caminho, args…)`:** um runbook decidido na hora, até por um modelo. Ele é lido com a permissão da pasta (como
  o `read`), conferido como o `kli run` confere, e o `main` dele recebe os argumentos em ordem. Um problema nele para
  a linha do `run()`, dizendo o arquivo e a linha.
- **`runbooks()`** lista os runbooks que se rodam pelo nome: os de `runbooks/` na pasta e os de `~/.kli/runbooks/` (o
  da pasta esconde o de mesmo nome em casa). `runbooks("ops/*.runbook")` lista os que casam com o padrão, `.runbook`
  ou `.rb`.
- **`?("…") from lista`:** o `env.decide` escolhe um dos itens da lista, que só se sabem na hora (arquivos,
  runbooks), e o valor é o próprio item (um `struct` também). As opções vão uma por linha, como estão escritas, **numa
  ordem tirada da semente mestra da rodada**: numa escolha sem resposta certa, o Haiku escolheu pela posição no lab.
  O leitor aceita a opção exata ou a única que a resposta cita.

  ```c
  text escolhido = ?("qual destes runbooks faz o que $pedido pede?") from runbooks("ops/*.runbook");
  return run(escolhido, pedido);
  ```
- **`/runbook` na tela cheia:**
  - `/runbook` lista os runbooks; `/runbook <nome> [nome=valor…]` roda um (ou um arquivo:
    `/runbook caminho/x.runbook` ou `x.rb`), e `--dry` mostra onde ele pergunta a um modelo;
  - enquanto roda, aparece o runbook com o tempo e as inferências, os laços em que ele está (`├ foreach idioma 2/4
    inglês`) e o que fez, como no `kli run`;
  - **Esc** para;
  - **Ctrl+B** manda o runbook para o segundo plano (`r1`), a pessoa fica com o prompt, o `/jobs` o lista, o
    `/jobs r1` mostra a árvore dele ao vivo (o `k` para) e o `/jobs stop r1` para. Quando ele acaba, o Kli avisa e
    mostra o que ele fez; ele fica no `/jobs`, com o que devolveu, até o Kli fechar (Kli 1.12.0).

  O `return` entra na conversa como a resposta do runbook, e o modelo fica sabendo com a próxima mensagem: dá para
  seguir falando sobre ele. A permissão é a da tela (o `write` pergunta como o Write), e um `env.mode` do runbook vale
  só enquanto ele roda: o modo da tela volta ao da pessoa no fim.
- **Medidas por linha:** cada linha que perguntou a um modelo, fez uma tarefa ou chamou um runbook ganha quantas vezes
  rodou, o tempo, os tokens, o custo, as respostas e quantas vezes cada uma veio, os pedidos de novo e os `??`
  (`L14 bool 4× · yes 3 · no 1`). Isso mostra qual decisão é cara, qual é instável e qual nunca muda (e talvez nem
  precise de modelo). Elas aparecem no fim do `kli run` (quando alguma linha rodou mais de uma vez), no fim do
  `/runbook` e no `kli sessions <id>`, e vão no evento `runbook` do fim (`lines`).

**A quarta fatia** (30/11/2026, Kli 0.8.0): a linha livre, o "quase linguagem natural".

- **Um texto sozinho numa condição é uma pergunta, e sozinho numa linha é uma tarefa:**

  ```c
  foreach (doc in glob("docs/*.md")) {
      if ("algum link de $doc aponta para um arquivo que não existe?")    // é ?("…")
          "corrija os links quebrados de $doc";                          // é !("…")
  }
  ```

  Vale no `if`, no `while`, no `do`, no `for`, nos lados de `and` e `or`, depois do `not` e no `switch`, que pergunta
  qual dos `case`. Em qualquer outro lugar (`x = "…"`, `return "…"`, `"a" + x`, `print("…")`) o texto é só texto.
- **Entre aspas, e por quê** (decisão do Alexandre, 30/11/2026): o desenho escrevia a linha livre sem aspas, mas desde a
  0.7.0 texto vai sempre entre aspas, e uma palavra sem aspas é sempre um nome. Assim, um erro de digitação no código
  continua sendo um erro de código e nunca vira uma inferência. Sem aspas, o Kli teria de adivinhar se uma linha que
  não se lê é texto ou código com erro: no lab, 85% dos erros de digitação de um caractere no código dos runbooks
  deram uma linha que não se lê. Por isso também não há confirmação na primeira vez que um runbook com linhas livres
  roda, ao contrário do que o desenho previa.
- **É o mesmo marcador:** o mesmo pedido, o mesmo modelo (`env.decide` para o sim ou não e a opção, `env.model` para a
  tarefa) e o mesmo rastro. Para um modelo próprio, `think`, `from`, `ex(…)` ou `??`, escreve-se o marcador, e o
  texto sozinho seguido de um deles diz isso.
- **O `--dry`** lista cada um como o marcador que ele é e diz quais linhas vieram de um texto sozinho (`3 points where
  a model is asked (2 from a text alone, read as ?("…") or !("…"): L2, L3)`).
- **Palavras sem aspas dizem como escrever:** `if (algum link quebrado)` dá "a question in words goes in quotes";
  `corrija os links;` dá "a line in words is a task: write it in quotes"; um `$` fora de um texto também avisa.
- **O que um erro de digitação faz de um marcador é conferido antes de rodar.** O lab tentou cada erro de um caractere
  nos runbooks que existem (uns 121 mil no código). Sem as regras abaixo, 14 viravam uma tarefa nova, todos um `=`
  digitado como `;` (`env.model ; "…";` faria uma tarefa com o nome do modelo), e outros 12 apagavam uma pergunta. Por
  isso:
  - um texto sozinho depois de um `;` na mesma linha é erro: a tarefa em palavras vai numa linha só dela;
  - `("…")` usado como valor é erro: um marcador que perdeu o sinal viraria um texto que nunca muda;
  - uma tarefa onde vai sim ou não, um dos `case`, um número ou JSON é erro (um `?` digitado como `!`, ou o `!` do C
    no lugar do `not`);
  - uma pergunta cuja resposta não vai para lugar nenhum (`?("…");` sozinho) é erro.

  Com elas, nenhum erro de um caractere cria nem apaga uma inferência. Sobram o `?` e o `!` trocados onde vai um
  texto, e ali os dois valem.
- **O `--dry` segue a ordem do texto** também no `do { … } while (…)`: o corpo antes da condição.

**A quinta fatia, parte 1** (05/12/2026, Kli 0.13.0): os sorteios do Kli, todos de uma semente mestra por rodada.

```c
text main(int n = 3) {
    text saida = "";
    for (i = 0; i < n; i++) {
        text tom = pick(["seco", "educado", "irritado"]);
        int dado = random() * 6 + 1;
        saida += ?("escreva uma frase de quem tirou $dado no dado, num tom \"$tom\"") + "\n";
    }
    return saida;
}
```

- **`random()`** dá um número de 0 a 1 (sem o 1); **`pick(lista)`**, um dos itens da lista, com o tipo deles (um
  `struct` também); **`shuffle(lista)`**, os mesmos itens numa ordem sorteada. Um `?("…")` dentro de um deles é
  pedido como lista (`pick(?("liste três cores"))`). O `pick` de uma lista vazia para na linha.
- **Uma semente mestra por rodada** (32 bytes, 64 dígitos hexadecimais), do gerador do sistema, como desde a primeira
  fatia. Cada sorteio deriva dela por HMAC-SHA-256: o número `i` de um sorteio são os primeiros 53 bits de
  `HMAC-SHA-256(chave = os 32 bytes da semente, mensagem = "draw:<runbook>:<linha>:<coluna>:<k>:<i>")` sobre 2⁵³, em
  que `<runbook>` é o nome do arquivo sem o `.runbook` ou o `.rb`, a linha e a coluna são as do sorteio no texto e `k` conta,
  a partir de 1, as vezes que aquele lugar já sorteou na rodada. Um `pick` usa o número 0 (o item `⌊u·n⌋`); um
  `shuffle` e o `from`, um número por item menos o primeiro, de trás para a frente (Fisher–Yates). Por isso **qualquer
  pessoa refaz os sorteios com a semente, dentro ou fora do Kli**, e o teste confere a conta com o Web Crypto. Num
  item de um `parallel foreach` (Kli 0.25.0), o lugar do item entra logo depois da coluna (ver a sétima fatia, parte
  3).
- **Um sorteio depende só da semente, do lugar e da vez:** um modelo que responde diferente num `if` (e sorteia, ou
  não, dentro dele) não mexe nos sorteios dos outros lugares. Com um contador só para a rodada, uma resposta diferente
  deslocaria todos os sorteios seguintes.
- **A ordem das opções de um `from lista`** é um sorteio como os outros, pelo mesmo HMAC (até a 0.12.0 ela vinha de
  um gerador próprio, que ninguém refazia fora do Kli).
- **`kli run x.runbook --seed <hex>`** roda com a semente de outra rodada e sorteia tudo igual. O fim do `kli run`
  mostra a semente quando houve sorteio (`3 draws from seed 9f2c… · --seed repeats them`), o `kli sessions <id>`
  também, e o `/runbook <nome> --seed <hex>` faz o mesmo na tela cheia. Até 64 dígitos; com menos, o Kli completa
  com zeros à esquerda (`--seed 42` é `000…042`).
- **`env.seed`** lê a semente da rodada e, numa atribuição (`env.seed = "9f2c";`), a troca, com as mesmas regras do
  `--seed`: o experimento fica com a semente escrita no texto. Só antes do primeiro uso da semente, um sorteio ou
  (desde a parte 2) uma pergunta com temperatura: depois, a rodada já tirou números de outra, e o runbook para na
  linha. Com o `--seed`, a semente dada fica: a rodada repete outra, e o rastro
  marca o `env.seed` como deixado de lado. O `check` confere uma semente escrita no texto.
- **Rastro:** o evento `runbook` do começo traz a semente (e `given` quando ela veio do `--seed`); um `env.seed` vira
  o evento `seed`, com a linha; o `runbook` do fim traz a semente de que os sorteios vieram e quantos foram (`draws`).
  Os sorteios em si não vão para o rastro: a semente basta para refazê-los.

**A quinta fatia, parte 2** (05/12/2026, Kli 0.14.0): a segunda camada de sorte, a semente de cada pedido a um modelo.

```c
text main(int n = 4) {
    env.temperature = 1.2;               // acima de 0, cada pedido leva a sua semente
    text saida = "";
    for (i = 0; i < n; i++)
        saida += ?("invente um nome de cachorro e uma frase curta sobre ele") + "\n";
    return saida;
}
```

- **Com `env.temperature` acima de 0, a resposta é sorteada pelo modelo, e cada pedido leva uma `seed`** derivada da
  semente mestra: os primeiros 31 bits de `HMAC-SHA-256(semente, "seed:<runbook>:<linha>:<coluna>:<k>:<i>")`, em que
  `k` conta as perguntas daquele lugar na rodada e `i` os pedidos dela (o primeiro, o de novo com folga para pensar, a
  nova tentativa de formato). São 31 bits porque cabem em toda API (o Gemini aceita um int32, o llama.cpp um uint32).
  Com temperatura 0, que é o padrão, a resposta não depende de semente, e nenhuma vai.
- **Onde ela vale:** nos servidores compatíveis com OpenAI que aceitam o campo (o llama.cpp, o vLLM e o Ollama aceitam)
  e no Gemini (`generationConfig.seed`). A API da Anthropic e os CLIs não têm semente, e a resposta
  vem sem ela. Uma API compatível que recusa o campo (um 400 ou 422 que fala em `seed`) recebe o pedido de novo sem
  ele, a tela diz isso uma vez, e dali em diante ela não recebe semente.
- **Medido em 05/12/2026,** no Ollama local, com o qwen2.5:7b e temperatura 1,2: com a mesma semente, a resposta saiu
  igual em 8 de 8 pares; sem semente, em 0 de 8. O primeiro pedido depois de o modelo carregar chegou a divergir no
  meio, uma vez. Por isso a semente repete as respostas **onde dá**: o mesmo modelo, no mesmo servidor e no mesmo
  build, sem pedidos em paralelo (a ordem das contas muda o resultado). O replay (Kli 0.23.0) lê as respostas do
  rastro e não pergunta de novo.
- **`kli run x.runbook --seed <hex>`** repete as duas camadas: os sorteios do Kli, sempre, e as respostas sorteadas,
  onde o servidor respeita a semente. O fim do `kli run` diz o que veio da semente (`3 draws and 4 seeded answers from
  seed 9f2c… · --seed repeats them`).
- **Rastro:** o evento `response` traz a `seed` com que o pedido foi; o `decide`, as `seeds` das respostas da pergunta;
  o `runbook` do fim, quantas respostas tiveram semente (`seeded`). O `kli sessions <id>` mostra todas.
- **Sem semente, por enquanto:** as tarefas `!("…")` (cada passo é uma conversa com ferramentas, e repeti-la pede mais
  que a semente) e uma stack num marcador.
- **Ficaram para a parte 3** (abaixo) o `sample(?("…"), n)`, o `p()` e a `entropy()`; e, para a parte 4, a semente
  que vem de uma fonte de entropia (`env.seed = pulse("nist")`).

**A quinta fatia, parte 3** (05/12/2026, Kli 0.15.0): a incerteza de uma decisão, pelos `logprobs` ou por amostras.

```c
model forte = "gpubox/vllm/qwen3-32b";

text main(int n = 30) {
    bool vale = ?("Vale a pena reescrever um sistema legado do zero?");
    if (p(vale) < 0.8)                   // incerto: a mesma pergunta a um modelo maior
        vale = ?forte("Vale a pena reescrever um sistema legado do zero?");
    list<bool> r = sample(?("Vale a pena reescrever um sistema legado do zero?"), n);
    print("H = ${entropy(r)} bit · min-entropia = ${minentropy(r)} bit");
    return "$vale";
}
```

- **`p(x)`** de uma variável que recebeu a resposta de uma pergunta de sim ou não ou de um `from lista` é a
  probabilidade dessa resposta, lida dos `logprobs` da primeira palavra. O pedido traz as 20 alternativas mais
  prováveis daquele token, e cada uma conta para a resposta que ela começa: `Yes`, ` yes` e `S` (de "sim") contam
  para o sim, e um token que começa duas opções não conta. É a regra do experimento de calibração do lab (29/11). O
  `if` continua decidindo pela resposta lida: o `p()` só diz o quão certa ela era.
- **Só pede os `logprobs` quem os lê:** um runbook com `p()`, `entropy()` ou `minentropy()` de uma variável. As outras
  perguntas vão como antes. Eles vêm dos servidores compatíveis com OpenAI que os devolvem: o llama.cpp, o vLLM e o
  Ollama (que, na 0.40, os devolve também no streaming). Uma API que recusa o campo (um modelo de raciocínio da
  OpenAI, por exemplo) recebe o pedido de novo sem ele, e a tela avisa uma vez. O Gemini, a Anthropic e os CLIs
  respondem sem eles.
- **A distribuição segue o valor:** para outra variável (`bool b = a;`) e para o parâmetro de uma função. Um valor
  novo, que não veio de uma pergunta, fica sem ela.
- **Sem distribuição, o runbook para na linha do `p()`,** diz por quê e mostra como medir por amostras. Os motivos:
  - o modelo não deu `logprobs`;
  - a pergunta foi com `think`, e a resposta veio depois do raciocínio;
  - a resposta foi a do `??`, ou veio de uma stack;
  - a primeira palavra não era a resposta lida;
  - a pergunta dá um texto, um número ou JSON, que não cabem numa palavra. O `check` já recusa o `p()` de um número
    ou de um `struct`.
- **`sample(?("…"), n)`** faz a mesma pergunta `n` vezes e devolve a lista das respostas. As perguntas vão uma depois
  da outra, porque um servidor que junta pedidos em paralelo responde diferente, e cada uma leva a sua semente (parte
  2). O que cada resposta é vem da lista: `list<bool> r = sample(…)` pergunta sim ou não. Sem `env.temperature`, as
  amostras vão com temperatura 1, que é a distribuição do próprio modelo, a mesma que os `logprobs` medem; com ela,
  vão na do runbook. O `--dry` diz quantas (`20 samples`).
- **De uma lista** (as amostras ou qualquer outra), o `p()` é a parcela da resposta que mais veio, e a `entropy()` e a
  `minentropy()` medem as parcelas.
- **`entropy(x)`** é a entropia de Shannon, em bits: 0 é certeza, e entre duas respostas 1 é uma moeda.
  **`minentropy(x)`** é a min-entropia, −log₂ da probabilidade da resposta mais provável: o pior caso.
- **Medido em 05/12/2026,** no Ollama local, com o qwen2.5:7b:
  - "Vale a pena reescrever um sistema legado do zero?" deu p = 0,52 para o sim pelos `logprobs`, e 30 amostras na
    temperatura 1 deram 15 sins (H = 1 bit);
  - "Python é uma linguagem lenta?" deu p = 1 para o não: nenhuma das 20 alternativas era um sim.
- **Rastro:** o `decide` traz o `p`, a distribuição (`spread`) e a `mass` (quanto da primeira palavra foi para as
  respostas), ou o `unread`, com o motivo. Cada amostra traz `sample` (qual, de quantas) e a `temperature`. A tela
  mostra `p 0.52` e `sample 3/30` na linha da decisão.
- **Fica para depois:**
  - a medição conjunta e o `superpose`/`collapse`, que vieram na parte 5;
  - as fontes de entropia, que vieram na parte 4 pelo `pulse()` (abaixo).

**A quinta fatia, parte 4** (05/12/2026, Kli 0.16.0): uma semente que ninguém escolheu, do farol do NIST, e o
pré-registro.

```c
text main(int n = 4) {
    env.seed = pulse("nist", "2026-12-06 14:00 -03:00");   // o pulso das 14:00, o mesmo em qualquer máquina
    list<text> nomes = ["Ana", "Bia", "Caio", "Davi", "Eva", "Fabi"];
    text saida = "";
    for (i = 0; i < n; i++)
        saida += pick(nomes) + " ";
    return saida;
}
```

- **`pulse("nist")`** dá uma semente do farol de aleatoriedade do NIST (o Randomness Beacon, versão 2.0): um pulso por
  minuto, com 512 bits aleatórios, assinado com o certificado do NIST e encadeado ao anterior. A semente são os
  primeiros 64 dígitos hexadecimais da saída do pulso (o `outputValue`), o tamanho de uma semente mestra, e
  `env.seed = pulse("nist")` faz a rodada sortear com ela. Sem hora, vale o pulso mais recente. Com hora
  (`pulse("nist", "2026-12-06 14:00 -03:00")`), vale o primeiro pulso daquele minuto em diante. A hora leva a data e o
  fuso (`-03:00`, `UTC`, `Z`), para ser o mesmo pulso em qualquer máquina, e o `check` recusa uma sem eles.
- **O NIST não pede configuração:** é um endereço público (`beacon.nist.gov`), e o Kli só lê dele, sem mandar nada de
  quem usa. A fonte física (o `rfentropy`), declarada na configuração (`"entropy": { … }`), veio na parte 6.
- **O Kli confere cada pulso antes de usar:**
  - o certificado que o pulso nomeia é o que o NIST serve para aquele id (o SHA-512 dele) e valia na hora do pulso;
  - a assinatura RSA desse certificado cobre os campos do pulso, na ordem e no formato da versão 2.0;
  - a saída é o SHA-512 desses campos com a assinatura.

  Um pulso que não confere para o runbook na linha, com o motivo. Sem dependência: a conta é do `node:crypto` do Bun.
- **Uma hora que ainda não chegou é esperada,** sem limite (o Esc ou o Ctrl+C para). O NIST publica o pulso de um
  minuto cerca de um minuto depois (medido em 05/12/2026: o das 22:37 UTC saiu entre 22:38:05 e 22:38:16) e, até lá,
  responde 404. O Kli pergunta de novo a cada 5 s, e a tela diz que está esperando.
- **Um pulso é público por natureza** (o NIST o mostra a quem pedir): ele torna um sorteio auditável e nunca serve de
  chave. O token do `/stackbuilder` e o id das sessões continuam no gerador do sistema.
- **O pré-registro** fecha a última brecha: sem ele, daria para tirar 50 pulsos e ficar com o que deu o resultado
  bonito. `kli prereg x.runbook [nome=valor…] --pulse 14:00` grava o `x.prereg.json` ao lado do runbook, com:
  - os arquivos que a rodada lê antes de começar (o runbook, os que ele inclui e as skills), cada um pelo SHA-256;
  - os argumentos do `main`;
  - os modelos que o texto deixa para a configuração (`env.model` e `env.decide`);
  - a hora do pulso, que precisa estar à frente.

  O `--pulse` aceita `14:00` (hoje), `2026-12-06 14:00`, a forma com fuso do runbook e `10min`. Uma hora entre dois
  minutos vale como a do minuto seguinte, porque os pulsos são de minuto em minuto. O Kli não grava por cima de um
  pré-registro que já existe: depois do push, ele é o registro.
- **Commit e push antes da hora:** a data do push no GitHub é a testemunha de que a regra veio antes do pulso. Depois,
  `kli run x.runbook --prereg x.prereg.json`:
  - confere que a rodada é a registrada: cada arquivo pelo SHA-256, os argumentos (sem nenhum na linha de comando,
    valem os do registro) e os modelos. A que não é, ele recusa, dizendo cada diferença;
  - espera o pulso, confere e roda com a semente dele. O `env.seed` do texto fica de lado, como com o `--seed`;
  - avisa, e roda mesmo assim, quando o arquivo não está num commit, mudou depois dele, foi commitado depois da hora do
    pulso ou está num commit que nenhuma branch remota conhecida tem. A rodada é a mesma, só prova menos.

  O `kli run --dry x.runbook --prereg x.prereg.json` confere sem rodar.
- **Qualquer pessoa refaz a rodada:** o NIST serve o pulso pelo endereço que vai no rastro, e com ele a semente e os
  sorteios são os mesmos (pelo `--prereg` ou pelo `--seed` com a semente).
- **Rastro:** o evento `pulse` traz o pulso inteiro como o Kli o conferiu (a fonte, a cadeia, o número, a hora, a
  saída, o status, o id do certificado e o endereço no NIST). O `runbook` do começo traz o `prereg` (o arquivo e o
  SHA-256 dele) quando a rodada segue um, e o pulso vem logo depois.
- **Um `run()` que lê outro runbook na hora não entra no pré-registro,** porque o arquivo só é lido quando a linha roda.
  Para que ele conte, inclua-o com `#include`.
- **Fica para depois:** o `--prereg` no `/runbook` da tela cheia (o `pulse()` já funciona lá). A medição conjunta e o
  `superpose`/`collapse` vieram na parte 5, e a fonte física na parte 6 (abaixo).

**A quinta fatia, parte 5** (05/12/2026, Kli 0.17.0): as várias ordens das opções, a medição conjunta, o
`superpose`/`collapse` e o χ². Com ela, a incerteza está completa, menos a fonte física de entropia, que veio na parte 6.

```c
text main() {
    // as ordens: a mesma escolha em 4 ordens das opções, cada uma uma vez em cada lugar
    text cor = ?("Escolha uma cor ao acaso.") from ["azul", "verde", "vermelho", "amarelo"] orders 4;

    // a medição conjunta: uma resposta dá o valor de cada variável
    bool quebra;
    int(1..3) gravidade;
    (quebra, gravidade) = ?("O erro \"o login cai a cada 5 minutos\" impede o uso? E a gravidade, de 1 a 3?");

    // o superpose: cada caso roda como um mundo; o collapse escolhe o que fica
    superpose ("Onde anotar a issue?") {
        case "notas":
            !("Acrescente ao fim do notas.md uma linha sobre o login que cai");
        case "arquivo":
            !("Crie o arquivo issue.md com uma linha sobre o login que cai");
    } collapse ?("Qual mudança deixa a pasta mais organizada, sem arquivo a mais?");

    list<int(1..6)> dado = sample(?("Jogue um dado de seis faces. Que face saiu?"), 60);
    return "χ² p = ${round(chi2(dado, [1, 2, 3, 4, 5, 6]), 4)}";
}
```

- **`orders N`**, depois da pergunta (depois do `from`, antes do `??`), pergunta em `N` ordens das opções: as de um
  `switch`, as de um `from lista` ou as combinações de uma medição conjunta. A ordem `j` é a primeira girada
  `j·n/N` lugares; com `N` igual ao número de opções, é um quadrado latino, e cada opção passa uma vez por cada lugar.
  A primeira ordem é a do `from` embaralhada pela semente, ou a dos `case` como escritos. O lab viu um modelo escolher
  pela posição (o experimento 7), e uma ordem só não separa a posição do conteúdo. Um sim ou não não tem ordem, e o
  `check` recusa mais ordens do que opções.
  - **Cada ordem é um pedido,** com o seu `decide` no rastro (`order`, qual de quantas, e `position`, o lugar da
    resposta na lista que o modelo viu). O valor é a resposta que mais ordens deram. Um empate é sorteado pela semente
    num lugar próprio (`tie`), que não mexe nos outros sorteios: a mesma semente dá o mesmo desempate.
  - **O `p()` é a parcela das ordens** que deram o valor. Com ordens, os `logprobs` não são pedidos.
  - **O rastro fecha com o evento `orders`:** as respostas, os lugares, o valor, a parcela e, quando houve, o
    desempate ou o `??`. A tela diz `the 4 orders agreed`, ou `3 of 4 orders · the place decided some`.
- **A medição conjunta** (`(a, b) = ?("…");`) dá o valor de duas ou mais variáveis com uma resposta só, para que o
  modelo não decida uma sem ver a outra.
  - **As variáveis são declaradas antes,** com o tipo (`bool quebra;`). As combinações vêm dos tipos: sim ou não, cada
    número de um `int(a..b)`, até 50 combinações. Um texto, ou mais de 50, pede as combinações com `from`, uma lista
    de listas (`from [["bug", true], ["docs", false]]`), cada valor do tipo da sua variável.
  - **Cada combinação vai numa linha** (`quebra: yes; gravidade: 2`), na ordem embaralhada pela semente, e o leitor
    é o do `from`: a linha exata ou a única citada. O `??` é uma combinação.
  - **O `p()` precisa de `orders`:** as combinações começam todas pela mesma palavra, e a primeira palavra não diz
    nada. Com ordens, cada variável recebe a parcela do seu valor entre as ordens.
- **`superpose (pergunta) { case "x": … } collapse ?("…");`** roda cada caso como um mundo e deixa um modelo escolher
  o que fica.
  - **A pergunta do `superpose` não é feita:** ela é o contexto do juiz. Por isso não leva modelo, `think`, `from`,
    `orders`, `??` nem `ex(…)`.
  - **Cada mundo começa das mesmas variáveis e do mesmo `env`.** O que um muda, o outro não vê. Um rótulo por caso,
    sem `default` e sem seguir para o próximo; o `break` termina o mundo. O `return` e a troca de `env.root`,
    `env.mode` e `env.seed` ficam fora dos mundos.
  - **O juiz é o `collapse`:** uma escolha entre os rótulos dos mundos que terminaram, respondida pelo `env.decide`
    (ou pelo modelo do marcador). Ele recebe a decisão e um bloco por mundo:
    - o que cada tarefa disse no fim e o que o mundo imprimiu (até 4 mil caracteres);
    - as variáveis que ele mudou, com os valores;
    - os arquivos que mudou, com o diff (até 20 mil).

    Ficam as variáveis do mundo escolhido. O juiz também aceita `orders N`, até o número de mundos.
  - **Um mundo que falha fica de fora,** com o erro no rastro. Se sobra um, ele fica sem pergunta, e se todos falham o
    runbook para.
  - **Um mundo que pode mudar a pasta trabalha numa cópia dela.** Isso vale para tarefas, `write`, `append`, `bash`,
    `check` e `run`, e para as funções e os runbooks incluídos que os chamam. A cópia é a mesma das stacks (clonada no
    APFS, ao lado do rastro), e o mundo trabalha nela em `acceptEdits`, ou em `plan` se a pessoa está em `plan`.
  - **Só os arquivos do escolhido chegam à pasta,** como uma edição que pede permissão, com o diff. No `kli run`, sem
    `--permission-mode acceptEdits`, ninguém responde. Aí os arquivos não chegam, e o runbook para dizendo onde está o
    diff. As cópias são apagadas, e os `.patch` ficam ao lado do rastro.
  - **O `--dry`** marca os pontos de cada mundo (`world notas`) e o do juiz (`collapse of L14`), e avisa quando os
    mundos trabalham em cópias.
  - **Rastro:** um `world` por mundo (o caso, se terminou, o tempo, as variáveis e os arquivos que mudou, o `.patch`,
    o erro) e um `collapse` (os mundos, o escolhido, se pelo juiz ou sozinho, os arquivos aplicados).
- **`chi2(lista, categorias)`** é o p-valor do χ² de Pearson das respostas de uma lista contra parcelas iguais das
  categorias, o teste com que se confere um gerador aleatório. Perto de 1, tão parelho quanto a sorte faz; abaixo de
  0,05, raramente por sorte.
  - **Sem categorias,** valem as respostas vistas, e numa `list<bool>` o sim e o não.
  - **Uma resposta fora das categorias** para o runbook.
  - **O cálculo:** a cauda da distribuição χ² pela gama incompleta regularizada (série e fração contínua), sem
    dependência.

  **`round(x, casas)`** arredonda.
- **Medido em 05/12/2026,** no Ollama local, com o qwen2.5:7b. O `examples/dado.runbook`, com 60 jogadas de cada:
  - o dado do Kli (`random()`, da semente) deu 13, 9, 9, 10, 9 e 10, com χ² p = 0,94;
  - o dado do modelo deu 56 quatros e 4 três, com p < 0,0001 e 0,35 bit, contra 2,585 de um dado justo;
  - a moeda deu 18 caras em 60, com p = 0,0019;
  - a cor "ao acaso" foi verde em 3 das 4 ordens; na outra, azul.

  Os mundos:
  - a medição conjunta respondeu `quebra: no; gravidade: 2`;
  - entre os títulos de dois mundos, o juiz escolheu o curto;
  - de duas tarefas, cada uma na sua cópia, só uma gravou: a outra tentou escrever no `notas.md` sem ler antes;
  - o juiz escolheu a que gravou, e só o `issue.md` dela chegou à pasta.

  O lfm3 na temperatura 1 pensou de 2 a 3 mil tokens por jogada, de 35 a 50 s cada, e ficou de fora da medida.
- **O que veio depois:** a fonte física de entropia, na parte 6 (abaixo), e a `thread`, no Kli 1.7.0.

**A quinta fatia, parte 6** (05/12/2026, Kli 0.18.0): a fonte física de entropia, declarada na configuração. Com ela,
a incerteza está completa.

```c
text main() {
    env.seed = pulse("lab");   // 32 bytes da fonte física, agora
    return pick(["Ana", "Bia", "Caio"]);
}
```

```json
"entropy": {
  "lab": { "url": "http://gpubox:8787" }
}
```

- **Duas fontes, dois papéis:**
  - **o NIST é a fonte auditável:** o pulso é público, conferido pela assinatura, e qualquer pessoa o busca de novo
    pelo endereço do rastro. É a do pré-registro;
  - **a física é a privada:** ninguém mais vê os bytes, mas ninguém de fora confere de onde eles vieram.

  Para um experimento que outros vão conferir, use o NIST. Para um sorteio que é só seu, a física.
- **A configuração diz onde ela está.** O `"entropy"` dá um nome a cada fonte e o endereço da API de um rfentropy
  (`rfent serve`). A API pode estar nesta máquina ou numa que ela alcança (a rede local, uma VPN). O Kli só aponta
  para a API; instalar e manter o rfentropy é de quem usa. O nome `nist` é do farol, e a configuração o recusa.
- **`/entropy` aponta a URL sem editar o JSON** (na tela cheia, como o `/fallback`; a escolha fica na configuração):
  - `/entropy` lista as fontes: o `nist` e cada física, com a saúde dela agora (espera até 3 s por uma que não
    responde);
  - `/entropy http://gpubox:8787` grava a fonte com o nome do host (`gpubox`; `local` para esta máquina) e confere a
    saúde dela na hora. Sem `http://`, ele entra na frente; um host sem porta ganha a 8787 do `rfent serve`;
  - `/entropy lab http://…` dá o nome; outro endereço com o mesmo nome troca o anterior;
  - `/entropy lab off` tira a fonte (`/entropy off`, quando só há uma);
  - o `/status` mostra as fontes.

  A fonte é gravada mesmo quando não responde (o rfentropy pode subir depois), e a tela diz o porquê.
- **A saúde vem antes da semente.** O `pulse("lab")` faz três pedidos:
  1. `/api/health`: uma fonte que falha num dos próprios testes (o serviço, o dispositivo, a produção, a entropia, a
     continuidade) não dá semente, e o runbook para na linha, com o teste que falhou;
  2. `/api/seed?bytes=32&format=hex`: 32 bytes, os 64 hex de uma semente mestra;
  3. `/api/quality?bytes=65536`: os testes da fonte em 64 KB (Shannon, min-entropia, χ², monobit, runs, correlação,
     viés e compressão), para o rastro. Sem eles, a semente ainda vale.

  Cada pedido tem até 30 s, como os do NIST, porque não é a resposta de um modelo.
- **Sem hora:** só o NIST tem pulsos de outras horas. O `check` recusa `pulse("lab", "…")`, e a execução também,
  quando o nome vem de uma variável.
- **O pré-registro segue com o NIST.** O `--prereg` usa o pulso dele, e o `env.seed` do texto fica de lado, seja qual
  for a fonte.
- **O `check` confere o nome contra a configuração** no `kli run`, no `--dry` e no editor. Sem configuração, confere
  só a hora. O `--dry` diz de onde vem a semente, por exemplo `pulse (the physical source lab, on the network)`.
- **O `kli init`** procura um rfentropy nesta máquina (na porta 8787 do `rfent serve`). Se achar, grava
  `"entropy": { "local": … }`, que se usa como `pulse("local")`.
- **Rastro:** o evento `pulse` da fonte física traz:
  - o nome, o endereço e a hora;
  - os 32 bytes;
  - as verificações de saúde e os testes.

  O `kli sessions` mostra assim: `pulse  lab · healthy · 7 pass, 1 weak · <bytes> · http://gpubox:8787`.
- **Medido em 05/12/2026** com um rfentropy numa máquina da rede, por uma VPN:
  - a saúde levou 0,4 s, a semente 0,02 s e os testes 0,2 s; o pulso inteiro, 0,44 s;
  - as cinco verificações de saúde passaram;
  - os testes passaram 8 de 8 numa rodada. Em outra, a correlação entre bytes vizinhos deu `WEAK` (−0,007).

**A reserva do `pulse()` e o gerador desta máquina** (09/12/2026, Kli 0.30.0, pedido do Alexandre: "pode fazer o
fallback com ?? pulse("nist"), vamos usar um randômico interno quando necessário"). Uma fonte que não dá semente para o
runbook na linha. Com um `??` depois do `pulse()`, o que vem depois do `??` toma o lugar dela:

```c
text main() {
    env.seed = pulse("lab") ?? pulse("nist") ?? pulse("system");
    return pick(["Ana", "Bia", "Caio"]);
}
```

- **A troca está no texto, nunca é automática.** O NIST é público e a física é privada: trocar uma pela outra em
  silêncio tornaria público um sorteio que era só seu. Quem escreve diz a ordem, e a tela e o rastro dizem quando a
  troca aconteceu.
- **O que conta como falha:**
  - a fonte que a configuração não nomeia. Com o `??`, o `check` não reclama: um runbook passado a outra pessoa, sem
    a fonte física, segue para a próxima;
  - a que não está saudável;
  - a que não responde em 30 s;
  - a resposta que não é uma semente;
  - no NIST, também o pulso que não confere.

  Um erro do próprio runbook para com ou sem `??`: uma hora para uma fonte sem pulsos de outras horas, ou uma hora que
  não é uma. O Esc também para.
- **`pulse("system")`, o gerador desta máquina:** o gerador criptográfico do sistema, o mesmo da semente de uma rodada
  sem `pulse()`. É privado como a física e está sempre ali, por isso fecha a cadeia de quem quer o sorteio só seu. O
  nome `system`, como o `nist`, é do Kli, e a configuração o recusa.
- **Depois do `??` vai qualquer semente, um texto:** outro `pulse()`, que pode ter o próprio `??`, ou uma semente
  escrita (`?? "9f2c"`). O `check` recusa outro tipo.
- **Na tela,** a fonte que falhou aparece em vermelho, com o porquê, e a seguinte logo embaixo:
  `● Pulse(lab) ⎿ the source lab (http://gpubox:8787) did not answer … · the ?? decides`. O `--dry` diz a ordem e a
  fonte que a configuração não nomeia: `pulse (the physical source lab, else NIST's beacon, else this machine's
  generator, on the network)`.
- **No rastro,** o pulso que falhou leva o `failed`, com o porquê, e o do gerador leva os 32 bytes. O `kli sessions`
  mostra `pulse  lab · failed: … · the ?? decides`. O replay devolve a falha e a semente da reserva como foram, sem
  perguntar à fonte de novo, mesmo que ela responda agora.
- **Sem `??`, nada muda:** a fonte que não dá semente para o runbook na linha.
- **O pré-registro segue só com o NIST, sem reserva:** uma rodada sem o pulso combinado não é a que se registrou.
- **O `??` em outro lugar** (`3 ?? 4`, `read("a") ?? "b"`) é recusado: ele vale depois de uma pergunta e de um
  `pulse()`, e a mensagem diz isso.

**A sexta fatia, parte 1** (06/12/2026, Kli 0.20.0): o motor combinatório, com os fatores e os desenhos de
experimento. Um runbook passa a dizer quais casos testar, e o Kli os gera, os ordena e os conta antes de rodar.

```c
factor intencao = ["pedir código", "agradecer", "perguntar sobre o projeto", "pedir um push"];
factor tom      = ["seco", "educado", "irritado"];
factor tamanho  = ["curto", "longo"];
factor juiz     = ["laptop/ollama/qwen3:4b", "gpubox/llama/gpt-oss-20b"];

text main(int vezes = 5) {
    design d = pairwise(intencao, tom, tamanho, juiz)
               exclude (intencao == "agradecer" and tamanho == "longo")
               repeat vezes;
    int certos = 0;
    foreach (caso in d) {
        text msg = ?("Escreva uma mensagem $caso.tamanho, num tom $caso.tom, de quem quer $caso.intencao.");
        env.decide = caso.juiz;
        bool codigo = ?("A mensagem \"$msg\" pede código?");
        if (codigo == (caso.intencao == "pedir código"))
            certos++;
    }
    return "$certos certos em ${len(d)}";
}
```

- **`factor nome = [níveis];`** declara um fator: uma lista de textos, números ou sim e não, sem nível repetido. Vale
  no topo do arquivo ou dentro de uma função, e os níveis podem vir de um valor (`factor tom = tons;`), conferidos
  quando a linha roda.
- **`design d = como(fatores) exclude (condição) repeat k;`** gera os casos. Cada caso tem um nível de cada fator, e os
  fatores vão pelo nome. São cinco jeitos de gerar:
  - **`product(a, b, …)`:** todas as combinações, até 100 mil;
  - **`pairwise(a, b, …)`:** cada par de níveis de dois fatores aparece em algum caso. As 48 combinações do exemplo
    cabem em 12 casos, o mínimo possível (4 intenções × 3 tons);
  - **`cover(t, a, b, …)`:** o mesmo para cada combinação de `t` fatores (`cover(2, …)` é o `pairwise`). Dez fatores
    de 5 níveis somam quase 10 milhões de combinações. O `pairwise` os cobre em 46 a 50 casos, conforme a semente, e
    o `cover(3, …)`, em 309;
  - **`latin(x)`:** as ordens dos níveis de um fator, como um quadrado latino: `n` ordens, e cada nível passa uma vez
    por cada lugar. O campo `x` de cada caso é a ordem, uma lista;
  - **`stratified(n, a, b, …)`:** `n` casos em que os níveis de cada fator aparecem o mais parelho possível (as
    contagens diferem em 1 no máximo), combinados ao acaso, como um hipercubo latino.
- **Como o `pairwise` e o `cover` são gerados:** é o algoritmo IPOG, escrito à mão, com as restrições mantidas
  enquanto os casos crescem (IPOG-C). Um caso parcial só fica se algum caso completo que o `exclude` aceita o
  completa. Por isso, cada combinação de `t` níveis que aparece num caso permitido é coberta, e nenhum caso fere uma
  restrição. Os testes conferem isso em 120 configurações sorteadas, com `t` de 1 a 3 e com restrições.
- **`exclude (condição)`** tira os casos em que a condição é verdadeira. Pode haver vários, e cada um precisa citar
  algum fator do desenho. Dentro dele, o nome de um fator é o nível do caso.
  - **Ele decide em código:** operadores, valores que já existem e as funções que só calculam (`len`, `split`, `join`,
    `round`). Pergunta, tarefa, `read()` e sorteio não entram: o `check` os recusa.
  - **Um caso tirado nunca roda.** O `stratified` troca o nível de um caso com o de outro (as contagens ficam) até
    nenhum ferir o `exclude`, e diz quando não há troca que salve.
  - **Um `exclude` que tira todos os casos** para o runbook na linha.
- **`repeat k`** roda cada caso `k` vezes (um número inteiro a partir de 1).
- **As rodadas vão numa ordem sorteada:** os casos vezes as repetições, embaralhados pela semente. Na ordem em que
  foram gerados, o aquecimento, o cache e as vagas do servidor entrariam no resultado como se fossem o efeito de um
  fator.
- **Os empates do gerador também vêm da semente,** de modo que ninguém escolhe os casos à mão. O lugar do `design`
  sorteia duas vezes: `k = 1` dá os casos e `k = 2` dá a ordem, com a mesma mensagem dos outros sorteios
  (`draw:<runbook>:<linha>:<coluna>:<k>:<i>`). A mesma semente dá os mesmos casos na mesma ordem.
- **O desenho é uma lista de casos,** que o `foreach (caso in d)` percorre. Cada caso tem:
  - um campo por fator (`caso.tom`);
  - o `case`, o número do caso na ordem em que foi gerado, a partir de 1;
  - o `repeat`, qual repetição ele é, a partir de 1.

  O `len(d)` é o número de rodadas. Os campos se leem como vieram: para mudar um, copie-o para uma variável sua
  (`t = caso.tom;`).
- **O `--dry` conta antes de rodar,** por exemplo:

  ```
  L7 design d: pairwise(intencao, tom, tamanho, juiz) · ~12 cases of 48 combinations × 5 repeats = ~60 runs · 2 points per run: up to ~120 inferences
  ```

  - **Ele conta os casos e as rodadas.** As perguntas dentro do laço vêm marcadas `per caso of d` e somam as
    inferências. Um `superpose` num laço diz quantos mundos dá.
  - **O `~` é porque a semente desempata o gerador:** outra semente pode dar um caso a mais ou a menos. Com
    `--seed`, a conta é a daquela rodada.
  - **Os argumentos do `main` contam.** Valem os da linha de comando (`kli run --dry x.runbook vezes=3`) ou os padrões,
    desde que o `main` nunca os mude.
  - **Os níveis que só existem quando a linha roda** (um `read()`, um sorteio) ficam para a hora, e o `--dry` diz o
    porquê.
- **Rastro:** o evento `design` traz:
  - o nome, o jeito, os fatores, os casos, as combinações, as repetições e as rodadas;
  - os níveis de cada caso (`levels`);
  - a ordem das rodadas como pares `[caso, repetição]` (`order`).

  Com isso, os casos se auditam sem refazer os sorteios. O `kli run` mostra
  `L7 design d → 12 cases · pairwise of intencao, tom, tamanho, juiz, 48 combinations · × 5 = 60 runs · in the order
  the seed drew`.
- **Depois:** a análise dos resultados veio na parte 2, e o solver de restrições na parte 3 (abaixo).

**A sexta fatia, parte 2** (06/12/2026, Kli 0.21.0): a análise dos resultados de um desenho, por nível e por par de
níveis.

```c
    list<bool> certos = [];
    foreach (caso in d) {
        text msg = ?("Escreva só a mensagem, $caso.tamanho e num tom $caso.tom, de alguém que quer $caso.intencao.");
        bool codigo = ?("A mensagem \"$msg\" pede que o assistente escreva código?");
        certos += [codigo == (caso.intencao == "pedir código")];
    }
    return analyze(d, certos);    // kli run examples/cenarios.runbook > analise.md
```

- **`analyze(d, resultados)`** lê os resultados de um desenho, um por rodada, na ordem de `d`. Eles podem ser sim ou
  não (uma taxa) ou números (uma média). O runbook para na linha quando a lista não tem o tamanho de `d` ou mistura sim
  ou não com números.
- **Uma taxa** vem com o intervalo de 95% de Wilson, que acerta onde a aproximação normal falha: perto de 0, perto de 1
  e com poucas rodadas.
- **Uma média** vem com o desvio-padrão e o intervalo de 95% pela distribuição t de Student. Com uma rodada só, ou com
  todas iguais, não há intervalo.
- **Cada fator tem uma tabela,** um nível por linha, na ordem em que o fator os declara. Um teste diz se o resultado
  depende do nível:
  - o χ² de independência, para uma taxa;
  - o F da análise de variância de um fator, para uma média.

  Abaixo de 0,05, raramente é por sorte.
- **Os pares de níveis** são os de dois fatores que alguma rodada teve. O relatório lista os que se afastam do todo,
  aqueles cujo intervalo deixa de fora o valor do todo (▼ abaixo, ▲ acima), e um nível que se afasta também leva a
  marca.
  - **Com muitos pares, alguns caem fora por sorte:** a 95%, cerca de 1 em 20. Por isso o relatório diz quantos pares
    olhou.
  - **Um par que se afasta pede confirmação** numa rodada com outra semente.
- **O lugar diz o que vem:**
  - **onde vai um texto, o relatório em markdown:** `text r = analyze(d, certos);`, o `return` de um `text main`, o
    `write`, o `print` e um `${…}`;
  - **em outro lugar, os números,** para o runbook decidir com eles. Com `a = analyze(d, certos);`, valem
    `a.whole.value`, `a.factors[0].test.p` e `a.pairs.apart`.
- **As contas são do próprio Kli,** sem dependência: a beta incompleta regularizada (por fração contínua) para o t e o
  F, e a gama incompleta para o χ². Os testes as conferem contra os valores das tabelas.
- **Rastro:** o evento `analysis` traz os números inteiros: o todo, cada nível com o intervalo, o teste de cada fator e
  os pares que se afastam. A tela mostra `L23 analyze certos over d → 83% of 24 (95%: 64–93%) · intencao p 0.0024 ·
  tom p 0.3012 · tamanho p 0.4386 · 4 of 25 pairs apart`.
- **Medido em 06/12/2026** no Ollama local, com o qwen2.5:7b escrevendo e decidindo. O `examples/cenarios.runbook` com
  `vezes=2` fez 12 casos, 24 rodadas e 48 inferências em 48 s:
  - acertou 20 de 24 (83%), e o erro ficou todo em "pedir código": 2 de 6 certos, com χ² p = 0,0024. Nas mensagens
    dessa intenção, o mesmo modelo, ao decidir, disse que não pediam código;
  - o tom e o tamanho não pesaram (p = 0,30 e 0,44);
  - com a temperatura 0, as duas repetições de cada caso deram a mesma mensagem. O `repeat` mede a variação de um
    modelo quando ela existe, com `env.temperature` acima de 0.
- **Depois:** o solver de restrições veio na parte 3 (abaixo).

**A sexta fatia, parte 3** (06/12/2026, Kli 0.22.0): o solver. Achar a melhor combinação que respeita as
restrições (um horário, uma alocação, uma rota) é trabalho de um solver, não de um modelo de linguagem: o modelo
entrega um horário plausível com um professor em duas salas na mesma aula. O solver é exato, mas só fala a língua
das restrições. A divisão é a do resto do runbook: o modelo nas pontas (o pedido em texto vira restrições; o
resultado vira explicação) e o solver no meio.

```c
struct Restricao { text tipo; text professor; text dia; text disciplina; list<int> aulas; int valor; };
struct Problema { Escola escola; list<Restricao> restricoes; };
struct Plano { text status; list<Aula> solution; list<text> conflict; };

text main(text pedido = "pedido.txt") {
    Problema p;
    p.escola = json(read("escola.json"));
    text texto = read(pedido);
    p.restricoes = ?("Quais restrições o pedido $texto impõe ao horário da escola $p.escola? …");
    Plano h = solve("horario", p, 30s);
    if (h.status == "infeasible")
        return ?("Explique por que estas restrições, sozinhas, já não fecham juntas: $h.conflict");
    write("horario.json", "[${h.solution}]");
    return "$h.status: ${len(h.solution)} aulas";
}
```

- **O solver é um programa de quem usa,** como o `rg`, e a configuração dá um nome a ele: `"solvers": { "horario":
  { "command": "python3 ~/solvers/horario.py" } }`. O runbook o chama pelo nome, `solve("horario", problema)`, e nunca
  escreve o comando. O Kli não traz solver nenhum (o CP-SAT do OR-Tools, por exemplo, não tem versão para
  TypeScript) e não sabe qual está do outro lado.
- **Um exemplo para ver o contrato rodando** (decisão do Alexandre, 06/12/2026): o `examples/solvers/mochila.ts`, uma
  mochila em TypeScript, sem dependência, rodada pelo Bun (`"mochila": { "command": "bun
  /caminho/do/kli/examples/solvers/mochila.ts" }`, com o caminho inteiro, porque o solver roda numa pasta
  temporária). Ele escolhe os itens de mais valor que cabem na `capacidade`, sempre com os `obrigatorio`, e a semente
  decide entre planos de mesmo valor; quando os obrigatórios sozinhos não cabem, responde `infeasible` com um
  `conflict` que já basta. O `examples/o-que-cabe.runbook` o usa: o modelo lê as tarefas da semana num texto, o solver
  escolhe as que cabem nas horas e o modelo explica. Um solver de verdade (o CP-SAT, em Python) fica fora do Kli, com
  quem o usa.
- **Não pede permissão, nem no `kli run`,** porque o comando é da pessoa, não do texto nem de um modelo. Roda numa
  pasta temporária só dele, apagada no fim, dentro de uma cerca (a do `check()`, mais fechada): grava só nas pastas
  temporárias e nos caches, não usa a rede e não lê as chaves. No `plan`, só roda dentro da cerca; num sistema sem
  ela, o `plan` não o roda. Sem tempo-limite do Kli: o runbook dá um, se quiser, e o Esc para o solver e tudo o que
  ele abriu.
- **O contrato é JSON pela entrada e pela saída padrão.**

  | Vai para o solver (`stdin`) | Volta do solver (`stdout`) |
  |---|---|
  | `problem`: o segundo argumento, como está (um `struct`, uma lista, o `json()` de um arquivo) | `status`: `optimal`, `feasible`, `infeasible` ou `limit` (em qualquer caixa: o CP-SAT diz `OPTIMAL`) |
  | `seed`: um número de 31 bits, tirado da semente da rodada | `solution` e `objective`, quando há |
  | `limit`: o terceiro argumento em milissegundos (`30s` dá `30000`), quando há | `conflict`: as restrições que já bastam para não fechar, quando é `infeasible` |
  | | `duals`: o custo-sombra de cada restrição, numa programação linear |

  O log do solver vai para a saída de erros. Uma saída que não é um objeto JSON, um `status` fora dos quatro ou um
  fim com código diferente de 0 param o runbook na linha, com o que o solver disse.
- **O lugar dá a forma da resposta,** como numa pergunta com JSON: em `Plano h = solve(…)`, cada campo do `Plano` vem
  da resposta e é conferido. Os campos do contrato que dependem do `status` (`solution`, `objective`, `conflict`,
  `duals`) ficam com o zero do tipo quando o solver não os manda: um `infeasible` não tem `solution`, e ela fica `[]`.
  Um campo que não é do contrato e falta para o runbook. Sem tipo (`x = solve(…)`), vem a resposta como chegou.
- **A semente desempata:** quase sempre há vários planos igualmente bons, e a escolha entre eles afeta pessoas (quem
  fica com a sexta à tarde). A `seed` é tirada da semente da rodada como a de um pedido a um modelo
  (`seed:<runbook>:<linha>:<coluna>:<k>:0`), e o `--seed` a repete. Com um worker só, o CP-SAT dá o mesmo plano para a
  mesma entrada e a mesma semente. Com a semente de um pulso do NIST (`env.seed = pulse("nist")`) e um pré-registro,
  dá para provar que o plano não foi ajeitado para ninguém.
- **O `conflict` é um conjunto que basta,** não todas as restrições envolvidas. O CP-SAT acha um que já não fecha
  (as suposições, `SufficientAssumptionsForInfeasibility`). Um pedido de explicação feito só com ele pode dizer que o
  resto está livre; peça que o modelo explique por que essas restrições, sozinhas, já não fecham.
- **Rastro:** o evento `solve` traz o solver, o comando, a cerca, a semente, o limite, o fim, o `status`, o
  `objective`, o tempo e, inteiros, o que entrou e o que saiu: dá para conferir o plano e rodar o solver de novo com
  eles. A tela mostra `● Solve(horario) ⎿ optimal · seed 1274478558 · 0.4s`. O `--dry` diz o comando de cada solver e
  a cerca: `solve (horario runs python3 ~/solvers/horario.py; in a fence: writes only in the temporary folders, no
  network)`.
- **Medido em 06/12/2026** com o horário pequeno e apertado do lab (3 turmas, 7 disciplinas, 5 professores, 60
  aulas), o Haiku lendo o pedido e o CP-SAT resolvendo:
  - o Haiku escreveu as 8 restrições do pedido, os 20 fatos certos de 20; o solver fechou o horário em 0,2 a 0,6 s,
    com 0 violações, e o runbook inteiro levou de 6 a 7 s;
  - a mesma semente deu o mesmo horário, e outra semente deu outro, também sem violação;
  - com uma restrição a mais que não cabe (uma professora com 9 aulas e uma aula livre), o solver respondeu
    `infeasible` com 4 das 13 restrições, e o modelo explicou o conflito. Ele leu só aquelas 4 e disse que a sexta
    estava livre, o que o pedido também tirava: daí a regra do conjunto que basta, acima;
  - o qwen3:14b local, no lugar do Haiku, mandou as restrições sem os campos que o tipo não usa, e a nova tentativa
    passou de 9 minutos. Não era o modelo: o computador tinha dormido no meio dela. Refeita, ela terminou em menos de
    3 minutos, com os campos, mas com `"aulas": []` nos dias inteiros, que o solver lê como nenhuma aula proibida (4
    fatos certos de 20, e 11 violações no horário). A extração é a ponta fraca, como o lab já tinha visto em 29/11, e
    por isso o runbook grava as restrições antes de resolver.

**A sétima fatia, parte 1** (06/12/2026, Kli 0.23.0): o replay. O `--seed` repete os sorteios, mas não as respostas:
a mesma semente só repete um modelo no mesmo servidor, no mesmo build e sem pedidos em paralelo, e uma tarefa, a API
da Anthropic e os CLIs não têm semente nenhuma. O replay não pergunta de novo: lê o rastro de uma rodada e devolve o
que ela recebeu e fez, passo a passo, até o primeiro passo em que esta rodada faz outra coisa. Dali em diante, roda
de verdade. Serve para retomar uma rodada que parou (o Esc, um modelo que caiu, uma linha com erro) sem pagar de novo
pelo que ficou feito, para mudar uma linha e ver o efeito só dali em diante, e para trocar o modelo e ver onde a
rodada se separa.

```
kli run frutas.runbook --replay              # a última rodada de frutas.runbook nas sessões
kli run frutas.runbook --replay 20261206-1828 # a de uma sessão: o id ou o começo dele, como no kli sessions
kli run --replay 20261206-182805-92ee        # sem o arquivo: o que aquela rodada rodou, nesta pasta
```

Na tela cheia, `/runbook frutas --replay [sessão]`; no VS Code, o botão Replay da extensão, ou o depurador com
`"replay": true` (ver "O depurador"). Uma rodada interrompida depois de três frutas, e o replay dela:

```
● runbook frutas · replaying 20261206-182805-92ee: 9 steps in its trace
  L5 ?("A fruta \"$f\" é doce?") → no · qwen2.5:7b · ↺ replayed
  L6 ?("Escreva uma frase curta, em português, sobre a …") → "A maçã é uma fruta vermelha deliciosa." · qwen2.5:7b · ↺ replayed
  ● Append(frutas.txt) ⎿ Wrote 1 line to frutas.txt · ↺ replayed
  …
  L5 ↺ the replay ends after 9 steps: the trace ends here: the run it replays stopped before · from here on it runs
  L5 ?("A fruta \"$f\" é doce?") → no · qwen2.5:7b · 0.2s
```

- **O que muda a pasta não roda de novo no trecho devolvido** (decisão do Alexandre, 06/12/2026): `write`, `append`,
  `bash()`, `check()`, `solve()` e as tarefas vêm do rastro. O que eles fizeram já está na pasta; o runbook recebe o
  que receberia (o código e a saída de um comando, a resposta do solver, a última mensagem de uma tarefa). Só o que
  lê roda de novo (`read`, `glob`, `grep`): se um arquivo lido mudou, a pergunta seguinte muda, e o replay acaba nela.
  Um `pulse()` volta do rastro (a mesma semente), e um `sleep()` no trecho devolvido não espera.
- **No primeiro passo diferente, segue de verdade dali** (decisão do Alexandre, 06/12/2026), e a tela marca a linha
  em que o replay acabou, com o porquê. Um passo é o mesmo quando é do mesmo tipo, no mesmo runbook, e foi chamado com
  o mesmo:

  | Passo | É o mesmo quando |
  |---|---|
  | uma pergunta (o marcador, a linha livre, cada amostra, cada ordem) | o modelo pedido e a mensagem exata, com os valores |
  | uma tarefa | o modelo pedido e a mensagem |
  | `write`, `append` | o arquivo e o SHA-256 do que grava |
  | `bash()`, `check()` | o comando |
  | `solve()` | o solver e o que entra nele (o problema, a semente, o limite) |
  | `pulse()` | a fonte e a hora pedida |

  O porquê diz o que mudou: `the question is not the one the run asked: a value in it or its text changed`, `it asks
  laptop/ollama/qwen3:14b, and the run it replays asked laptop/ollama/qwen2.5:7b`, `the run it replays asked a model
  (frutas:L6) here, and this one runs a command`.
- **Uma rodada que parou num passo** (um modelo sem resposta no formato e sem `??`, uma tarefa que falhou, uma função
  recusada, um solver que falhou) tem esse passo feito de novo, de verdade: `the run it replays stopped here: …`. Uma
  interrompida pelo Esc acaba onde o rastro acaba: `the trace ends here: the run it replays stopped before`. O
  `bash()` ou o `check()` que o Esc cortou no meio também é feito de novo, inteiro (Kli 1.6.2): até a 1.6.1, ele ia
  para o rastro como feito, e a retomada seguia com o código `null`. O que ele já tinha mudado na pasta continua lá.
- **A rodada segue a semente da outra:** a semente mestra (e o `given`, se veio do `--seed`) sai do rastro, e os
  sorteios saem iguais. Cada pergunta devolvida com temperatura acima de 0 avança as sementes do lugar dela, e as
  perguntas feitas depois do fim do replay levam as sementes que teriam levado. Por isso `--seed`, `--dry` e
  `--prereg` não vão com o `--replay`. Os argumentos e o `-m` vêm do rastro quando a linha de comando não dá nenhum;
  um `-m` diferente faz o replay acabar na primeira pergunta que o modelo novo responde.
- **Os runbooks chamados** (`#include`, `run()`) seguem o mesmo rastro, na ordem. Um `superpose` cujos mundos mudam a
  pasta acaba o replay ali e roda os mundos de novo: o rastro não guarda as cópias deles.
- **O que foi devolvido não é inferência:** não conta nos totais, na reserva nem nas medidas por linha (seria a
  mesma resposta duas vezes). O fim diz `9 steps replayed from 20261206-182805-92ee` (`, to the end`, quando a rodada
  inteira veio do rastro).
- **Rastro:** o `runbook` do começo traz `tape: 1`, a forma em que o rastro guarda os passos (uma rodada de antes da
  0.23.0 não tem, e é recusada: o rastro dela não guardava a última mensagem de uma tarefa nem o que um comando
  imprimiu), o `model` do `-m` e, num replay, `replays` com a sessão seguida; o do fim, `replayed`. Cada passo leva
  `replay`, o que um replay devolve: no `decide`, o modelo pedido e o valor lido (com a distribuição, quando houve);
  no `task`, o modelo e a última mensagem; no `tool` de uma função que muda a pasta, a chave e o código e a saída de
  um comando; o `pulse` do NIST, a hora pedida (`asked`). O que veio do rastro é marcado `replayed`, e o evento
  `replay` diz onde acabou (`of`, `replayed`, `why`). Um rastro sem conteúdo (`"sessions": { "content": false }`)
  não serve: o replay compara cada pergunta com a mensagem que a rodada mandou. Uma sessão em que dois runbooks rodaram
  ao mesmo tempo (um no segundo plano) também não: os passos dos dois não se separam.
- **Conferido em 06/12/2026** com o qwen2.5:7b no Ollama local: uma rodada de quatro frutas interrompida pelo Esc
  depois da terceira; o replay devolveu os 9 passos sem perguntar, sem gravar de novo as três linhas, e respondeu a
  quarta fruta de verdade (2 inferências). O replay dessa segunda rodada inteira fez 0 inferências, e o arquivo ficou
  como estava.

**A sétima fatia, parte 2** (06/12/2026, Kli 0.24.0): o voto. Uma decisão importante pode ser perguntada a vários
modelos, e fica a resposta que mais da metade deu. O lab mediu quando isso vale (o experimento 4, 29/11/2026): entre
modelos de acerto parecido. Com o qwen2.5:7b, o Flash Lite e o Haiku juntos, o voto acertou 64 de 70, e o Flash Lite
sozinho, 69: os mais fracos puxaram o mais forte para baixo. Votar 5 vezes no mesmo modelo quase não ajuda, porque ele
erra igual. Com um modelo bem mais forte à mão, vale o "discordou, sobe": vota-se entre os baratos, e o forte só
responde quando eles não concordam.

```c
model a = "laptop/ollama/qwen2.5:7b";
model b = "laptop/ollama/qwen2.5-coder:14b";
model c = "gpubox/llamacpp/gpt-oss-20b";
model forte = "vertex/anthropic/claude-sonnet-5-5";

text main(text f) {
    bool reclama = ?[a, b, c]("A mensagem \"$f\" é uma reclamação?") ?? ?forte("A mensagem \"$f\" é uma reclamação?");
    switch (?[a, b, c]("Qual o assunto da mensagem \"$f\"?") ?? "atendimento") {
        case "entrega": …
        case "horario": …
        case "atendimento": …
    }
}
```

- **`?[a, b, c]("…")`:** as variáveis `model` entre colchetes, duas ou mais, no lugar do modelo de um `?forte("…")`.
  Cada uma responde a pergunta uma vez, uma depois da outra, como as ordens e as amostras; vale a resposta que **mais
  da metade dos modelos** deu (duas de três, três de quatro; num voto de dois, os dois). Um modelo que não respondeu no
  formato, nem pedido de novo, não vota, e conta contra a maioria.
- **Só respostas que podem ser iguais:** sim ou não, um dos `case`, um número, um item de `from lista`, uma combinação
  de uma medição conjunta e os mundos de um `collapse`. Um texto ou um JSON nunca saem iguais de dois modelos, e o
  `check` recusa o voto neles. Também recusa o voto com `orders` (cada modelo responderia em cada ordem), dentro de um
  `sample()` (que pergunta a um modelo várias vezes) e na pergunta de um `superpose` (que não é feita).
- **Sem maioria, vale o `??`** (decisão do Alexandre, 06/12/2026): um valor (`?? false`) ou outra pergunta,
  feita só então, do mesmo tipo (`?? ?forte("…")` é o "discordou, sobe"; num `switch`, o forte também escolhe um dos
  `case`). Sem `??`, o runbook para na linha com os votos: `no answer had a majority of the 2 models
  (laptop/ollama/qwen2.5:7b atendimento, laptop/ollama/qwen2.5-coder:14b horario)`.
- **A reserva** responde por um modelo do voto que falhou, como em qualquer pergunta, mas nunca um modelo que está
  votando: ele votaria duas vezes. A reserva que entrou é a que conta no voto, e o rastro diz de quem ela respondeu.
- **O `p()`** da variável é a parcela dos votos que a resposta teve (2 de 3 dá 0,67), como nas ordens; os `logprobs`
  não vão.
- **Na tela,** cada voto é uma linha (`vote 1/3`) e o resultado vem depois: `L15 ?("…") → yes · the 3 votes agreed`,
  `→ horario · 2 of 3 votes` ou `→ no majority of 2 (atendimento 1, horario 1) · the ?? decides`, com a pergunta do
  `??` em seguida. As medidas da linha contam cada voto. O `--dry` diz os modelos e `a vote of 3`; no editor, o hover
  diz os modelos do voto, e o runbookbuilder experimenta a pergunta em cada um deles, lado a lado.
- **Rastro:** cada `decide` de um voto traz `vote: [i, n]`, e depois vem o evento `vote` (os modelos que responderam,
  o que cada um disse, o valor e a parcela; sem `value`, não houve maioria, e `default` quando o `??` decidiu). O
  replay devolve os votos um a um, na ordem.
- **Conferido em 06/12/2026** com três modelos locais no Ollama (qwen2.5:7b, qwen2.5-coder:14b e gpt-oss:20b) e o
  qwen3:14b no `??`, em quatro mensagens: se era reclamação saiu por unanimidade nas quatro, e o assunto de "Vocês abrem no
  sábado?" saiu `horario` por 2 de 3 (o qwen2.5:7b disse `atendimento`). Num voto de dois na mesma mensagem, sem
  maioria, o qwen3:14b decidiu `horario`. O voto de três levou 158 s para as quatro mensagens, com 24 inferências: o
  gpt-oss:20b pensa antes de responder e levou de 10 a 14 s em cada voto.

**A sétima fatia, parte 3** (06/12/2026, Kli 0.25.0): o `parallel foreach`. Os itens de uma lista rodam ao mesmo
tempo, cada um esperando uma vaga no servidor a que pergunta. Com a parte 3, a sétima fatia está completa.

```c
text main() {
    env.decide = "gpubox/llamacpp/qwen2.5-7b";
    int velhos = 0;
    text quais = "";
    parallel foreach (doc in glob("docs/*.md")) {
        text guia = read(doc);
        if (?("O guia \"$guia\" fala de uma versão antiga do programa?")) {
            velhos++;
            quais += "$doc ";
            !("atualize $doc para a versão de agora");
        }
    }
    return "$velhos guias velhos: $quais";
}
```

- **`parallel foreach (x in lista) { … }`** só dentro de uma função. O `parallel` vai antes de um `foreach`; em outro
  lugar, o parser diz onde ele vai. Cada item roda com a sua cópia das variáveis e do `env` (o que um item muda no
  `env` fica com ele), e até 64 itens andam de uma vez. O laço acaba quando acaba o último item.
- **As vagas** (decisão do Alexandre, 06/12/2026):
  - um item espera a vez no servidor a que pergunta, na ordem em que chegou;
  - quantas vagas um servidor tem vem do `"slots"` dele na configuração (`"llama.cpp": { "type": "server", "port":
    8080, "slots": 4 }`), que é o `--parallel` do `llama-server`. Sem o campo, a conta é 1;
  - um CLI tem 1 vaga, e uma API tem 4, contadas para tudo o que vai àquele local;
  - uma stack num marcador não espera: os nós dela vão aos modelos dela;
  - o `kli init` e o **f** do `/model` leem o `total_slots` do `/props` do llama.cpp e gravam o campo, e o `kli check`
    avisa quando o servidor diz outro número. O Ollama não diz quantas vagas tem (o `OLLAMA_NUM_PARALLEL` é do
    serviço): ali, o campo se escreve à mão.
- **As variáveis de fora só somam** (decisão do Alexandre, 06/12/2026: acumular, na ordem):
  - dentro dos itens, uma variável declarada antes do laço só aceita `+=`, `-=`, `*=`, `/=`, `++` e `--` (um texto e
    uma lista crescem com `+=`);
  - cada item guarda o que somou. Quando o último item acaba, o Kli aplica tudo na ordem da lista, como um `foreach`
    deixaria, seja qual for o item que acabou antes;
  - o `check` recusa `x = …` numa variável de fora (qual item ficaria?), um campo ou um índice dela, e ler dentro do
    laço uma variável que os itens somam: ela só fica inteira depois do laço;
  - uma variável declarada dentro do item é só dele.
- **O que fica fora dos itens,** cada um com o porquê no `check`:
  - o `break`, porque não há ordem de onde sair (o `continue` termina o item);
  - o `return`: cada item soma numa variável, e a função a devolve depois do laço;
  - o `superpose`, porque os mundos trabalham um `superpose` de cada vez, cada um numa cópia da pasta;
  - a troca de `env.root`, `env.mode` ou `env.seed`: a pasta, a permissão e a semente são as da rodada;
  - chamar uma função que faz algum desses ou que muda uma variável global.
- **As tarefas valem** (decisão do Alexandre, 06/12/2026):
  - uma `!("…")` num item ocupa uma vaga do servidor do modelo dela (um CLI tem uma) e trabalha na mesma pasta, com a
    mesma permissão;
  - duas tarefas que mexem no mesmo arquivo se atropelam: o runbook dá a cada item o seu arquivo;
  - na tela cheia, as permissões que os itens pedem ao mesmo tempo aparecem uma de cada vez, na ordem, e um "always"
    já vale para as que estão esperando.
- **Um item que falha para os outros:** o laço para na linha dele, com o erro dele, e o que os outros somaram não
  entra.
- **Um runbook incluído** que vários itens chamam ao mesmo tempo prepara as globais dele uma vez, e cada chamada tem
  o seu `env`.
- **Cada item sorteia como sortearia sozinho.** A mensagem do HMAC dos sorteios e das sementes ganha o lugar do item
  logo depois da coluna: `draw:<runbook>:<linha>:<coluna>@<runbook>:<linha do laço>:<coluna do laço>:<k>:<j>:<k>:<i>`,
  em que `j` é o item, a partir de 1 (num laço dentro de outro, os lugares se somam). A mesma semente sorteia o mesmo
  em qualquer ordem em que os itens acabem. Fora de um `parallel foreach` a mensagem não muda, e as rodadas antigas se
  repetem iguais.
- **O replay vai por item** (decisão do Alexandre, 06/12/2026): o rastro marca o item de cada passo, e cada item segue
  os passos dele. Um item que difere roda de verdade dali em diante, e os outros continuam sendo devolvidos.
- **Na tela:**
  - o laço tem uma linha no começo (`L7 parallel foreach n · 8 items`) e uma no fim (`→ 8 items · at most 2 requests
    at once · 3.6s`);
  - cada linha de um item diz qual é (`L8 [3/8] ?("…") → yes`), e as ferramentas das tarefas também (`● [2/3]
    Write(owl.txt)`);
  - na árvore do `/runbook` aparece `├ parallel foreach n 5/8 ended · 2 running`;
  - o `--dry` diz `per n, in parallel`.
- **Rastro:** cada evento de um item leva `item`, o lugar dele (`@t:4:5:1:3`), e no fim vem o evento `parallel` (o
  nome, os itens, o máximo de pedidos de uma vez e o tempo). O `kli sessions` mostra `[item 3]` (e `3.2` num laço
  dentro de outro).
- **Conferido em 06/12/2026** num Mac, com um Ollama com `OLLAMA_NUM_PARALLEL=2` servindo o qwen2.5:7b:
  - seis textos de três frases levaram 10,6 s com `"slots": 1` e de 5,8 a 6,0 s com `"slots": 2`;
  - três tarefas `!("…")`, cada uma criando um arquivo, terminaram em 10 s, duas de cada vez, e o replay delas fez 0
    inferências;
  - o Ollama do dia a dia, com uma vaga (`-np 1` no executor), levou o mesmo tempo com 1 e com 2, porque as vagas da
    configuração têm de ser as do servidor. O lfm3, que o Ollama roda no executor MLX, também não ganhou nada com 2.

**Uma conversa entre perguntas: a `thread`** (28/12/2026, Kli 1.7.0). Cada marcador continua uma inferência
independente, e o que passa de um para o outro está nas variáveis. A `thread` é a exceção, declarada no texto, para um
modelo reescrever o que ele mesmo escreveu:

```c
foreach (s in servicos) {
    thread t;
    text rascunho = ?("apresente o serviço $s em umas 80 palavras") in t;
    text curto = ?("reescreva em no máximo 25 palavras") in t;
    if (len(split(curto, " ")) > 25)
        curto = ?("ainda passou de 25 palavras, corte mais") in t;
}
```

- **`thread t;`** abre uma conversa vazia, que acaba no fim do bloco: no exemplo, cada serviço tem a sua. Ela é da
  função que a declara, não vai num parâmetro e não é um valor.
- **`in t`** vai depois da pergunta e antes do `??`. O modelo recebe os turnos de antes e a pergunta. Sem o `in t`, a
  pergunta vai sozinha, mesmo com uma `thread` aberta.
- **Um turno** é a mensagem exata que o modelo recebeu, com os valores daquela hora, e a resposta com que o runbook
  seguiu, inclusive a do `??`. A tentativa que falhou não entra, e mudar a variável depois não muda a conversa. Um turno
  de resposta vazia (`?? ""`) não é mandado, porque há APIs que recusam uma mensagem vazia. Os `ex(…)` vão antes da
  conversa e valem só para a pergunta deles.
- **Só para perguntas que dão texto.** O `check` recusa sim ou não, `case`, número, JSON, `from`, o voto, o
  `sample()` e as tarefas `!("…")`, e diz o que usar. Uma stack também não entra, porque recebe uma mensagem só; quando
  o texto não diz que o modelo é uma stack, o runbook para na linha, antes de perguntar.
- **Por que só texto** (medido em 26/12/2026, com o qwen2.5:7b, o qwen2.5-coder:14b e o Haiku, uma rodada de cada): a
  mesma segunda pergunta foi feita como conversa e com a resposta anterior numa variável. Nas decisões deu empate (100
  contra 99 de 120, e 127 contra 130 de 150, com 29% mais entrada). Ao reescrever o próprio rascunho, a conversa
  acertou 93 de 96, contra 84, quase tudo por respeitar o limite de palavras. Nenhum modelo que pensa antes de
  responder entrou na medida.
- **No `parallel foreach`,** cada item declara a sua: usar uma de fora é erro. **No `superpose`,** cada mundo segue de
  uma cópia da conversa, e fica a do escolhido.
- **O custo:** a entrada cresce a cada turno, e o Kli não corta a conversa. O `--dry` marca cada pergunta (`per s · in
  t`) e avisa, num Ollama, que ele corta os primeiros turnos sem dizer quando a conversa passa do `num_ctx`. A tela, o
  rastro e o `kli sessions` dizem quantos turnos foram (`in t, after 2 turns`).
- **O replay** compara também o que foi dito antes, por um SHA-256 no rastro. Se só isso mudou (outro valor no `??`, um
  `in t` a mais ou a menos), ele para na pergunta, diz que a conversa mudou e segue de verdade. As rodadas de antes da
  1.7.0 continuam valendo.
- **No runbookbuilder,** "Ask" experimenta a pergunta sozinha, sem os turnos de antes, e a página diz isso.

**Fora destas fatias, por enquanto:**

- **Modelo de 2B ou menos sem exemplos e sem skill:** o lab mediu que os dois derrubam esse modelo, mas o Kli ainda
  não sabe o tamanho de um modelo.
- **O raciocínio próprio de quem tem chave:** o qwen3 com o raciocínio ligado chegou a 38, mas o Kli ainda não sabe
  quais modelos têm essa chave, e por isso o qwen3 recebe o `cot`.
- **A versão compacta de uma skill.**

O código está em `src/core/runbook/`: `parser.ts`, `check.ts`, `ask.ts`, `run.ts`, `shape.ts` (a forma JSON),
`skills.ts`, `chance.ts` (a semente e os sorteios), `uncertainty.ts` (o `p()`, a entropia e o χ²), `prereg.ts` (o
pré-registro), `design.ts` (os casos de um desenho), `analysis.ts` (a análise dos resultados) e `solve.ts` (o
contrato do solver e a cerca em que ele roda) e `replay.ts` (o rastro que um replay segue); as vagas do `parallel
foreach` estão em `src/core/slots.ts`; as cópias dos mundos são as das stacks (`src/core/copies.ts`); o farol do NIST e a fonte física estão em `src/core/entropy.ts`. A tela do `kli run` e do `/runbook` está em `src/cli/runbook-view.ts` (e o `/runbook` na `tui.ts`), e as
regras na skill `kli-runbooks`.

### Runbooks no editor: `kli lsp` e a extensão do VS Code

A primeira parte da interface (30/11/2026, Kli 0.9.0, [#10](https://github.com/pacmanalx/kli/issues/10)): o editor
mostra o que o `kli run` veria, enquanto se escreve.

- **Um motor de linguagem só** (`src/core/runbook/lang.ts`), sobre o parser e o `check` do `--dry`. Uma regra nova
  da linguagem aparece no editor sem ser escrita de novo. O que ele dá:
  - **os problemas enquanto se digita**, na linha: um modelo que a configuração não tem, um `#include` que não existe,
    palavras sem aspas, um erro de digitação que faria de um marcador outra coisa; um problema de um runbook incluído
    aparece no `#include` dele;
  - **o hover** num marcador ou num texto sozinho: quem responde (o modelo, como a configuração o chama), o tipo da
    resposta, quantas vezes roda e as medidas da última rodada; num nome, o tipo dele; numa função do Kli, o que ela
    faz;
  - **o completar:** os modelos da configuração (o padrão de cada provedor e o começo `local/provedor/` para seguir),
    as skills, os campos do `env`, os valores do `env.mode`, as funções (as do Kli, as do runbook e as dos runbooks
    incluídos) e as variáveis à vista, também depois de um `$` dentro de um texto;
  - **o ir para a definição:** uma variável, uma função de um runbook incluído, o arquivo de um `#include` e a seção
    de uma skill;
  - **as lentes:** acima de cada linha que perguntou a um modelo, a última rodada no rastro (`qwen3:14b · 2× · 3.5s
    each · yes 1 · no 1`), achada pelo caminho do arquivo;
  - **as cores:** o texto de uma pergunta e o de uma tarefa (o de um marcador e o texto sozinho) com outra cor que o
    texto comum, para o olho ver onde entra um modelo.
- **`kli lsp`:** o protocolo de linguagem (LSP) por JSON-RPC na entrada e na saída padrão, escrito à mão, sem
  dependência, como o leitor de SSE. Serve o VS Code e qualquer editor que fale o protocolo (Neovim, Zed, Helix, os da
  JetBrains): basta apontar o editor para `kli lsp`. Sem configuração do Kli, ele ainda lê e confere o texto, só não os
  modelos nem as stacks, e avisa uma vez. Um runbook incluído que está aberto no editor vale como está na tela, antes
  de ser salvo. Quando um runbook termina e grava as medidas no rastro, o servidor pede ao editor que leia as lentes
  de novo.
- **A extensão do VS Code** (`editors/vscode/`) é fina: a gramática TextMate das cores, o cliente do `kli lsp` e os
  botões **Run** e **Dry** no título do editor, que chamam o `kli run` como uma task do VS Code, a partir da pasta do
  workspace: um terminal só dela, limpo a cada vez, que diz como o `kli` terminou. Até a 0.11.0 o comando era digitado
  num terminal, e se juntava ao que estivesse no prompt. Desde a 0.27.0, o **F5** depura o runbook aberto com o
  `kli dap` (ver "O depurador"); até ali, ele fazia o Run. O Run pergunta
  os argumentos do `main` e usa a configuração `kli.runbook.permissionMode`, porque o `kli run` não tem a quem
  perguntar. O **Replay** (Kli 0.26.0), também uma task, segue o rastro de uma rodada, como o `kli run x.runbook
  --replay [sessão]` (ver Runbooks, a sétima fatia, parte 1): pergunta a sessão, que vazia é a última rodada do
  runbook, e recusa na caixa o que não começa como um id (`20261206-1828…`). Os argumentos vêm do rastro, e o modo de
  permissão é o do Run, porque depois do primeiro passo diferente o runbook roda de verdade. A outra configuração é
  `kli.path`, o binário do Kli. O **Open runbook builder** (o primeiro botão do título, também no menu do Explorer
  sobre um runbook e na paleta de comandos) abre o runbookbuilder num painel (ver "O runbookbuilder", "No VS
  Code").
  - **O `.rb` sem tomar o Ruby** (Kli 1.3.0): o VS Code dá o `.rb` ao Ruby, e pôr o `.rb` no manifesto da extensão
    abriria todo arquivo Ruby como runbook. Por isso o manifesto só toma o `.rb` de uma pasta `runbooks/`
    (`filenamePatterns`), e a extensão faz runbook, ao abrir, todo outro `.rb` com um `main()` de runbook (a regra é a
    do núcleo, `looksLikeRunbook`, no `parser.ts`). Um que a pessoa devolve ao Ruby pelo seletor de linguagem fica
    Ruby enquanto o VS Code o tiver aberto.
  - **As dependências são da extensão, não do Kli:** o `vscode-languageclient`, empacotado dentro dela com as dele (todas
    MIT, ISC ou BlueOak), e o `@types/vscode`, só de tipos. As duas foram aprovadas em 29/11. O binário do Kli não ganha
    nenhuma.
  - **Sai no release** como `kli-runbook-<versão>.vsix`, com a mesma versão do Kli, montado à mão pelo
    `scripts/vsix.ts`: um zip com os dois manifestos que o VS Code lê, sem ferramenta de empacotamento. Instala-se com
    `code --install-extension kli-runbook-<versão>.vsix`. Marketplace e Open VSX ficam para uma decisão do Alexandre.
  - **Conferida dentro do VS Code** (1.148, 30/11): o `.vsix` instala, e um teste rodado no próprio VS Code recebeu do
    `kli lsp` o hover, o completar, a definição, as lentes da rodada real de um runbook, as cores e os problemas. A
    gramática foi conferida com o motor de gramáticas do VS Code (`vscode-textmate` e Oniguruma).

### O runbookbuilder: a página para escrever runbooks

`kli runbookbuilder [arquivo]` no terminal, ou `/runbookbuilder [arquivo]` na tela cheia, abre no navegador uma página
servida pelo próprio `kli` (1/12/2026, Kli 0.10.0, [#11](https://github.com/pacmanalx/kli/issues/11)). Valem as regras
da página do `/stackbuilder`: só em `127.0.0.1`, com o token no endereço e a conferência do `Host`.

- **O arquivo é a verdade.** A página abre os runbooks da pasta onde o `kli` roda (fora `node_modules`, `.git` e
  `dist`) e os de `~/.kli/runbooks`, edita como texto e salva com Cmd/Ctrl+S, deixando a versão anterior em `.bak`. Na
  lista entram os `.runbook` e os `.rb` de uma pasta `runbooks/` ou com um `main()` de runbook (os outros `.rb` são do
  Ruby). Se o arquivo mudou por fora (no VS Code, numa tarefa, no Git), ela carrega de novo; se a página também tem
  mudanças, ela pergunta o que fazer, em vez de gravar por cima. "New" cria um runbook em `runbooks/`: um `.runbook`,
  ou um `.rb` quando o nome termina em `.rb`.
- **O editor é o CodeMirror 6 inteiro:** as cores de uma gramática Lezer do runbook, dobrar blocos, buscar, vários
  cursores, casar parênteses e o histórico. Tudo o que vem do motor de linguagem é o mesmo do `kli lsp`: os problemas
  enquanto se digita (na margem e sob o texto), o hover, o completar, o Cmd/Ctrl+clique (ou F12) para a definição
  (outro runbook abre na página), as lentes com as medidas da última rodada no fim de cada linha e a cor do texto
  sozinho que vira pergunta ou tarefa.
- **Flow:** o fluxograma tirado da árvore do programa (`src/cli/runbookbuilder/flow.ts`), para ler, não para editar.
  Cada pergunta, tarefa e chamada a outro runbook é um nó, colorido pelo que é, com o tipo e quem responde. Um `if` e
  um `switch` abrem os ramos lado a lado, um laço volta à cabeça (tracejado), e o caminho que pula um ramo ou sai de
  um laço contorna pela coluna ao lado, sem atravessar os nós. O código que não pergunta nada fica num nó só por
  trecho. Clicar num nó leva à linha.
- **Marker:** o marcador do cursor, com quem responde, o tipo, quantas vezes roda, as medidas da última rodada e os
  `ex(…)`. Uma pergunta se **experimenta sozinha**: com os valores que se digitam, ou com os da última chamada real
  no rastro ("Values of the last run", tirados dos blocos `<var>`), em um a seis modelos lado a lado. O pedido é o
  mesmo do `kli run` (o `decide`: o pedido medido, o leitor, a nova tentativa, a folga para pensar), e cada resposta
  mostra o valor, o tempo, os tokens, o custo e o pedido exato. Um caso bom vira um `ex("valor", "resposta")` do
  marcador com um clique; um texto sozinho vira o marcador que ele é, para receber o exemplo.
- **Points:** os pontos onde um modelo é perguntado, como o `--dry` lista, com quem responde o `env.model` e o
  `env.decide`.
- **Test:** roda o runbook do editor (salvo ou não) como o `kli run` roda, com os argumentos do `main` e o modo de
  permissão escolhido na página: ela não tem a quem perguntar, então `default` recusa o que pede permissão e
  `acceptEdits` deixa a edição de arquivos passar. As linhas acendem no editor enquanto rodam, e o fim mostra o retorno,
  o tempo, as inferências e o custo. O que a página experimenta e roda vai para o rastro como `surface: builder`, e as
  lentes já mostram a rodada dela.
- **Fecha com o Kli** (Kli 1.8.1): ao sair do `kli`, ou no Ctrl+C do `kli runbookbuilder`, a página se fecha se o runbook
  está salvo. Se não está, ela fica, avisa, e **Copy the text** copia o texto do editor: sem o `kli`, ela já não consegue
  salvar. No painel do VS Code quem fecha é a extensão, como antes.
- **Dependências da página** (aprovadas em 29/11, com o React e o React Flow do stackbuilder): o CodeMirror 6
  (`@codemirror/*`) e o Lezer (`@lezer/lr`, `@lezer/highlight`, `@lezer/common`), todos MIT, empacotados no binário
  como a página do stackbuilder. A gramática fica em `src/cli/runbookbuilder/page/runbook.grammar`, e o parser gerado
  (`runbook-parser.ts`) vai no repositório: `bun run grammar` o gera de novo, com o `@lezer/generator`, só de
  desenvolvimento, e um teste confere que os dois batem.
- **Conferida no Chrome sem janela** com o binário compilado (1/12): o editor, as lentes reais, o clique no fluxo, os
  valores da última rodada e uma pergunta experimentada num modelo local de verdade, um runbook novo criado e rodado,
  no tema claro e no escuro.
- **No VS Code** (7/12/2026, Kli 0.26.0): a mesma página, num painel da extensão, para os runbooks da pasta do
  workspace. Uma interface só, em dois lugares: o que muda na página muda nos dois.
  - **Como abre:** o botão **Open runbook builder** no título de um runbook, o menu do Explorer sobre um runbook ou
    a paleta de comandos. O runbook é salvo antes e abre na página. Há um painel por pasta, com um `kli
    runbookbuilder` só; abrir outro runbook da pasta o mostra no mesmo painel, como um clique na lista da página (que
    pergunta antes, se a página tem mudanças não salvas).
  - **Quem serve:** a extensão roda `kli runbookbuilder --json` na pasta. Com o `--json`, quem abriu é um programa: o
    endereço sai numa linha de JSON (`{"url", "root"}`), o navegador não abre, e o servidor para quando a entrada
    dele fecha, como o `kli lsp`. Assim, um VS Code que fecha ou cai não deixa servidor para trás. Fechar o painel
    também o para.
  - **A página num quadro:** o painel é uma webview com a página num `iframe`, que só deixa entrar aquele quadro e o
    próprio script. O endereço vem do `env.asExternalUri`: aqui é o mesmo `127.0.0.1`; com a pasta noutra máquina
    (Remote - SSH, WSL, um container), é a porta que o VS Code encaminha, num `localhost`, e a conferência do `Host`
    continua valendo. O VS Code no navegador (vscode.dev, Codespaces) dá outro nome de máquina: a página abre, mas a
    API dela recusa e diz que só responde em `127.0.0.1`.
  - **O tema é o do VS Code:** o painel diz o tema no endereço e depois numa mensagem, quando ele muda, e a página
    liga as regras escuras dela sempre ou nunca, no lugar onde estão (o `@media` delas), sem repetir as cores. No
    navegador, elas seguem o sistema, como antes.
  - **Os dois lados se veem:** o que a página grava, o VS Code mostra (se o arquivo não tem mudanças lá), e o que o VS
    Code grava, a página carrega de novo em até 2,5 s, ou pergunta, se ela também tem mudanças.
  - **Volta com o VS Code:** o painel guarda a pasta e o runbook que a página abriu por último. Quando o VS Code abre
    de novo, ou a janela recarrega, o painel volta naquele runbook, com um `kli runbookbuilder` novo (o anterior parou
    com o VS Code). Uma pasta que sumiu fecha o painel, e um runbook que sumiu abre a página sem ele. O que não foi
    salvo na página não volta: ela não guarda rascunho, e o arquivo é a verdade, como no navegador.
  - **As teclas:** o Chromium entrega a tecla primeiro à página. Cmd/Ctrl+S, Cmd/Ctrl+Z e o resto do CodeMirror ficam
    com ela; o que a página não usa vai ao VS Code. No macOS, copiar, recortar e colar são papéis nativos do menu
    Editar do VS Code, que agem no quadro com o foco: funcionam dentro da página.
  - **Numa largura menor:** abaixo de 1100 px, a lista e o painel da direita estreitam; abaixo de 900 px (um painel
    entre o Explorer e o chat), o painel da direita desce para baixo do editor, na largura inteira. Vale também no
    navegador.
  - **Conferida no VS Code 1.148** (7/12), com o `.vsix` aberto e um binário da branch: o painel abriu o runbook, o
    fluxo e o tema escuro do VS Code; a troca para o claro, ao vivo; outro runbook aberto pelo VS Code e pelo menu do
    Explorer, no mesmo painel e no mesmo servidor; um arquivo mudado por fora carregado de novo; o que a página
    gravou com Cmd+S lido pelo VS Code, com o `.bak`; copiar, colar e desfazer; uma pergunta experimentada num modelo
    local de verdade; o runbook inteiro rodado na aba Test, com as linhas acesas; e o servidor parando ao fechar o
    painel, ao fechar o VS Code e com o host de extensões derrubado. Depois, o Replay: vazio, ele seguiu a última
    rodada (8 passos devolvidos, nenhum pedido a um modelo); com o começo de um id, a rodada daquela sessão; um texto
    que não é id ficou na caixa, com o aviso. E o painel voltou no mesmo runbook depois de recarregar a janela e de
    fechar e abrir o VS Code, com um servidor novo e o antigo parado. O Remote - SSH não foi testado.
- **Depois veio:** o chat conversando com o editor, na 0.28.0 (ver "O editor ligado").

### O depurador: `kli dap`

A quarta parte da interface (07/12/2026, Kli 0.27.0): rodar um runbook parando onde se quer, ver o que ele tem em cada
ponto, ver o pedido e a resposta de cada pergunta, trocar uma resposta e voltar no tempo. No VS Code, é o **F5**.

- **`kli dap`:** o protocolo de depuração (DAP) por JSON-RPC na entrada e na saída padrão, escrito à mão, sem
  dependência, como o `kli lsp`. Serve o VS Code e qualquer editor que fale o protocolo (o Neovim com o `nvim-dap`, o
  Zed, o Helix): basta apontar o editor para `kli dap`. O pedido `launch` diz o runbook (`program`), os argumentos
  do `main` (`args`, um objeto `{ "quem": "Ana" }` ou uma lista `["quem=Ana"]`), a pasta (`cwd`), o modo de
  permissão (`permissionMode`), `stopOnEntry`, `replay` (`true` para a última rodada do runbook, ou o id de uma
  sessão) e `model` (o `-m`).
- **Roda como o `kli run`:** a mesma conferência antes (cada problema no Debug Console, com a linha, e o `launch`
  recusado), a pasta do `cwd`, os modelos da configuração e ninguém a quem perguntar: o que pede permissão passa ou
  não pelo `permissionMode`, como no `kli run`. O rastro é uma sessão com `surface: debug`. O que o runbook imprime, o
  que ele faz (as linhas do `kli run`, cada uma com o link para a linha) e o valor que ele devolve vão para o Debug
  Console. Quando o runbook para num erro, a reserva da configuração não entra: quem depura está vendo o erro.
- **Onde ele para:**
  - **num breakpoint,** numa linha que começa uma instrução; um breakpoint numa linha sem instrução (vazia, um
    comentário, uma `}`) vai para a próxima que tem, e o editor o mostra lá;
  - **num passo:** o **F10** passa por cima de uma chamada e das perguntas da linha; o **F11** entra na função chamada
    e na pergunta; o **Shift+F11** sai da função; o **Pause** para na próxima instrução, e o `stopOnEntry`, na
    primeira;
  - **onde ele falha,** com o erro (a exceção do editor), uma vez só, na instrução onde aconteceu: o mesmo erro que
    sobe pelas chamadas não para de novo em cada uma.
- **O que ele mostra parado:**
  - **a pilha:** as funções, de dentro para fora (`dobro()`, `main()`); a de outro runbook, com o nome dele
    (`achar_codigo: main()`); as declarações de fora das funções, `(declarations)`;
  - **as variáveis:** as do lugar (do bloco de dentro até a função, com o tipo), as globais e o `env` (`model`,
    `decide`, `fallback`, `temperature`, `mode`, `root`, `seed`). Uma lista e um `struct` se abrem. Uma variável de
    sim ou não, ou de um `from lista`, cuja resposta veio com a distribuição mostra a parcela dela (`true · p 0.83`) e
    se abre na distribuição;
  - **o Debug Console e o hover** leem as variáveis pelo nome, como o runbook as escreve: `x`, `x.campo`, `x[0]`,
    `env.model`. Uma expressão (`n + 1`) é recusada: o console não roda a linguagem, para nada rodar fora do lugar.
- **Dentro de uma pergunta** (F11 num `?("…")`), ele para duas vezes, e a pergunta é a primeira linha da pilha, com o
  texto dela marcado no editor:
  - **antes de perguntar:** o modelo, o formato pedido, a pergunta como foi escrita e o pedido inteiro, mensagem por
    mensagem, como o modelo vai recebê-lo (os blocos `<var>`, os exemplos, as skills);
  - **com a resposta:** o valor lido, o texto que o modelo deu, o P e a distribuição, o tempo e, quando foi a reserva,
    quem respondeu. **Depurando, as perguntas de sim ou não e de `from lista` pedem os `logprobs`,** como quando o
    runbook lê o `p()`: o P está lá sem mudar o runbook. Um servidor que não os dá aparece com o motivo, como no
    `p()`. Rodando sem depurar (Ctrl+F5), não se pedem;
  - o F10 no pedido vai para a resposta, e o Shift+F11 sai da pergunta.
- **Forçar uma resposta** ("e se aqui desse `no`?"): dentro da pergunta, troca-se o valor de `answer` (no VS Code, um
  duplo clique). Antes do pedido, nenhum modelo é perguntado; com a resposta, a forçada fica no lugar da do modelo. Ela
  é lida como a de um modelo e recusada quando não cabe no formato (`not an answer to this question: yes or no`). **Só
  a resposta se troca:** as outras variáveis são o que o runbook fez com as respostas, e trocá-las daria uma rodada
  que o runbook não faria. A tela diz `forced in the debugger` (e `over qwen2.5:7b` quando o modelo tinha respondido),
  e o rastro guarda o `decide` com `forced: "instead"` ou `"over"`, fora das medidas da linha. Um replay devolve a
  resposta forçada como forçada.
- **Voltar no tempo:** o **Step Back** volta à instrução de antes (uma que não esteja mais funda nas chamadas; de dentro
  de uma pergunta, ao começo da instrução dela), e o **Reverse Continue** volta ao último breakpoint antes (sem
  nenhum, ao começo). A rodada parada acaba (interrompida), e a mesma é rodada de novo **pelo próprio rastro**, o
  replay da sétima fatia, até aquele ponto, sem parar e sem mostrar nada no caminho: nenhuma pergunta vai a um modelo,
  e o que mudou a pasta (`write`, `bash()`, as tarefas) não é feito de novo. O Debug Console diz `↺ back to line 9: …`.
  - **Uma resposta forçada fica no rastro:** voltar para antes dela a mantém, e lá ela pode ser forçada de novo;
  - **o que só lê roda de novo:** um arquivo lido que mudou muda a pergunta seguinte, o replay acaba nela, e o
    depurador para antes do primeiro passo que iria de verdade a um modelo ou à pasta, dizendo o porquê;
  - **os arquivos não voltam:** voltar é pelo rastro, não pelo disco. O que a rodada gravou continua gravado;
  - **sem o conteúdo no rastro** (`"sessions": { "content": false }`), voltar é recusado com o motivo; no primeiro
    passo, também (`nothing before this`).
- **Num `parallel foreach`,** cada item é uma thread (`item 2 · t:L7`), com a pilha da função onde o laço está. Uma
  parada para todas, como o protocolo pede, e o passo segue a thread que parou.
- **No VS Code:** o **F5** depura o runbook aberto, sem `launch.json`, e pergunta os argumentos do `main` como o Run;
  o **Ctrl+F5** roda sem parar (o mesmo `kli dap`, com `noDebug`). Há também o botão **Debug runbook**, no menu de
  rodar do título do editor e na paleta, e o `launch.json` com o tipo `kli` (o VS Code o oferece ao criar um). O modo
  de permissão é o `kli.runbook.permissionMode`, quando a configuração não dá outro, e a pasta é a do workspace. Até a
  0.26.0, o F5 era o Run.
- **Conferido no VS Code 1.148** (7/12), com o `.vsix` aberto, um binário da branch e o qwen2.5:7b num Ollama: o F5
  perguntou os argumentos (`quem='Bia Souza'` chegou com o espaço); o breakpoint de uma linha vazia foi para a
  instrução seguinte; a parada mostrou a pilha, os Locals e o `env`; o F11 entrou na função, o Shift+F11 saiu, e o F11
  entrou na pergunta, com o pedido; a resposta veio com `yes`, P 1.0000 e a distribuição; um `no` forçado com um duplo
  clique levou ao outro ramo, e um `maybe` foi recusado no próprio campo; dois Step Back voltaram de 14 a 9 sem
  perguntar ao modelo, e um `yes` forçado antes do pedido levou ao primeiro ramo, também sem pergunta; o Ctrl+F5 rodou
  sem parar no breakpoint; o Stop com a rodada parada saiu interrompido. Outros editores não foram testados.

### O editor ligado: o `kli` no terminal do VS Code

A quinta parte da interface (07/12/2026, Kli 0.28.0), que vale para o Kli inteiro, não só para os runbooks. A régua é
o Claude Code, cujo CLI no terminal conversa com a extensão dele: o `kli` da tela cheia, aberto no terminal do VS Code,
mostra no editor o que quer mudar, recebe o arquivo e as linhas selecionadas e lê os problemas que o editor mostra.

- **A ligação:**
  - **a extensão escuta** num socket desta máquina e escreve onde, com um token, em `~/.kli/ide/<processo>.json`: um
    arquivo por janela, que só a pessoa lê (0600, numa pasta 0700). Os terminais da janela recebem esse arquivo em
    `KLI_IDE`, e o `kli` aberto num deles se liga sozinho, sem dizer nada além do rodapé;
  - **num terminal de fora,** o `/ide` acha as janelas com a pasta do `kli` aberta (a da pasta mais perto primeiro;
    com várias, uma lista), e o `/ide off` desliga. Uma janela recarregada desde que o terminal abriu é achada pela
    pasta;
  - **o protocolo é do Kli:** JSON-RPC 2.0, cada mensagem com o `Content-Length` antes, como o `kli lsp`, sem
    dependência dos dois lados. O Claude Code usa WebSocket, que pediria um pacote na extensão. O `kli` cumprimenta
    com o token e a versão do protocolo; sem eles, a janela fecha a conexão;
  - **o `kli.ide`** (ligado por padrão) desliga a ligação na janela. Para escutar desde o começo, a extensão sobe com o
    VS Code (`onStartupFinished`); o `kli lsp` espera o primeiro runbook aberto, e uma janela sem nenhum não tem
    servidor. No Windows não há ligação: o Kli não roda lá;
  - **quando a janela some** (fechada, ou o `kli.ide` desligado), a tela diz que a ligação acabou, e o arquivo e o
    socket saem com ela.
- **A diferença no editor:** um **Write** ou um **Edit** que pediria permissão abre também no editor, como uma
  diferença (`Kli: Edit a.py`), com **✓ Accept** e **✗ Reject** no título. A pergunta do terminal continua, com a linha
  `also open in Visual Studio Code: Accept or Reject it there, or answer here`, e **vale a primeira resposta**: a outra
  sai sozinha (a aba fecha, ou a pergunta deixa a tela).
  - **Accept é o Yes e Reject é o No,** que para o turno como no terminal. O "Yes, allow all edits" só existe no
    terminal;
  - **o foco fica no terminal,** e a diferença é a do Kli (o antes e o depois que ele compara), só para ler. Trocar a
    proposta antes de aceitar, como o Claude Code deixa, fica para depois;
  - **fechar a aba sem escolher** deixa o terminal responder;
  - **o editor não é perguntado** do que a tela não perguntaria: no accept edits, depois de um "allow all edits", no
    `kli run` e no `kli -p`. Um comando (Bash) pergunta só no terminal.
- **O arquivo e a seleção vão com a mensagem:** o arquivo à frente no editor e as linhas selecionadas nele vão com a
  próxima mensagem da pessoa, numa nota (`<note from="kli">`): `The person selected lines 12-20 of src/x.ts in Visual
  Studio Code:` e o texto num bloco `<selection>`, ou só `The person has src/x.ts open`.
  - **Só quando mudam:** a mesma seleção não vai de novo na mensagem seguinte;
  - **só um arquivo de dentro da pasta,** onde ler é livre: um arquivo aberto de fora (um de chaves, por exemplo) não
    manda nada, nem o nome, e o rodapé diz `the file in front is outside the folder: not sent`;
  - **até 20 mil caracteres** da seleção, com o meio cortado e o corte dito;
  - **o rodapé mostra** o que vai: `⧉ In a.py` ou `⧉ 3 lines selected in a.py`; ligado sem arquivo, `⧉ Visual Studio
    Code`. O `/status` tem a linha `editor`;
  - **o rastro** marca o `prompt` com `editor: { file, lines }`, e o `kli sessions` diz `with lines 12-20 of src/x.ts
    from the editor`;
  - **uma stack não recebe:** ela recebe a mensagem como foi escrita.
- **A ferramenta Diagnostics:** os problemas que o editor mostra (os erros e avisos dos servidores de linguagem dele),
  oferecida ao modelo só enquanto o editor está ligado, também no plan (só lê). Com `file_path`, os de um arquivo;
  sem, os de todos os arquivos da pasta que o editor tem. Um arquivo de fora da pasta pede permissão, como no Read. A
  janela espera os problemas assentarem (meio segundo sem mudança, até 3 s) e abre, sem mostrar, um arquivo que
  nenhum editor tem aberto, para os servidores de linguagem o conferirem. O resultado: `src/a.ts`, depois
  `  12:5 error Type 'string' is not assignable to type 'number'. (ts 2322)`. No Claude Code ela é a `getDiagnostics`,
  uma ferramenta MCP da extensão; no Kli, ela é uma ferramenta dele, que só existe com o editor ligado.
- **Conferido no VS Code 1.148** (7/12), com o `.vsix` aberto, um binário da branch e o qwen2.5:7b num Ollama: o
  terminal da janela recebeu o `KLI_IDE` e o `kli` se ligou sozinho; o rodapé disse `⧉ 1 line selected in a.py`; um
  Edit pedido ao modelo abriu a diferença no editor, com ✓ e ✗, e o clique no ✓ gravou o arquivo, fechou a aba e tirou
  a pergunta do terminal; o Yes do terminal fechou a aba do editor; o ✗ parou o turno sem mudar o arquivo; o modelo usou
  a Diagnostics e recebeu o erro do TypeScript do `b.ts`; o `kli.ide` desligado fechou a ligação, e o `/ide` ligou de
  novo; o `kli lsp` só subiu com o primeiro runbook aberto; ao fechar o VS Code, o arquivo e o socket saíram. O
  Remote - SSH não foi testado.

## A sessão numa página: `/tracker`

`/tracker` (Kli 1.8.0) abre no navegador uma página para ficar ao lado do terminal: acompanha a sessão ao vivo e deixa
estudar cada turno. `/tracker 20261222-1638` abre uma sessão antiga, só para ler (o id ou o começo dele, como no `kli
sessions`). Funciona também com uma resposta em andamento.

- **Abrir sozinha:** `/trackmode on` abre a página agora e, daí em diante, em cada sessão que começa no terminal;
  `/trackmode off` volta a abrir só com o `/tracker` (a página já aberta fica até a sessão terminar), e `/trackmode`
  sozinho diz como está. Fica na configuração (`"trackmode": true`), então vale para todas as pastas que usam essa
  configuração. O `/new` não abre outra: a mesma página passa para a sessão nova. O `kli -p` e o `kli run` não abrem.
- **Fecha com o Kli:** ao sair (`/exit`, `/quit`, Ctrl+D ou Ctrl+C na linha vazia), as abas do `/tracker` daquela sessão
  se fecham, com as janelas **Turns** e **Jobs** e as de sessões antigas abertas por ela (Kli 1.8.1). Se o navegador não deixar a
  página se fechar, ela avisa que a sessão terminou. Se o Kli cair, ou o terminal for fechado à força, a aba fica e diz
  que ele não responde. As páginas do `/stackbuilder` e do `/runbookbuilder` também se fecham, quando está tudo salvo.
- **O que mostra:** os instrumentos (tokens, tokens por segundo, tempo, custo), a trilha dos turnos, o palco (o modelo
  ou os nós da stack, com as ferramentas), a resposta e a cascata dos passos. Clicar num passo mostra o que entrou e o
  que saiu. Num turno que acabou, **Replay** repassa o que houve; as setas trocam de turno.
- **Qual sessão é qual** (Kli 1.11.0): o topo mostra a versão do Kli que está aberto no terminal, ao lado da pasta e do id
  da sessão. Da pasta aparece só o nome, sem o caminho (Kli 1.11.1); no topo, o caminho inteiro aparece ao passar o
  mouse. O título da aba começa por esse nome (`loja · kli tracker`), porque uma aba estreita só mostra o começo. Uma
  sessão antiga traz também o id, e a janela **Turns** segue a mesma ordem.
- **Um runbook, linha por linha** (Kli 1.9.0): o turno de um `/runbook` (ou a sessão de um `kli run`, com `/tracker
  <id>`) tem a seção **Questions and tasks**, com cada pergunta `?("…")` e cada tarefa `!("…")` na linha do programa:
  o que se perguntou, a resposta, quem respondeu e quando.
  - Uma linha que perguntou várias vezes (um laço, um `sample()`) é uma só, com a conta das respostas (`×5 · yes 3, no
    2`). Ela se abre em cada vez, com o valor de cada uma. Num `parallel foreach`, `L7 [3]` é o terceiro item; num
    runbook incluído, `outro:L2` é a linha 2 dele.
  - Um voto ou uma pergunta em várias ordens conta como uma resposta, e mostra o que cada modelo ou cada ordem disse.
  - Clicar mostra a mensagem exata que o modelo recebeu, com os valores, a resposta inteira, a probabilidade de cada
    resposta (quando o runbook usa o `p()`), os arquivos que uma tarefa mudou e os passos que ela deu.
  - O **Replay** vale aqui também: cada resposta só aparece quando chegou. Com `"content": false` no rastro, ficam a
    linha, o tipo, o modelo e as respostas curtas, sem os textos.
  - Dois runbooks ao mesmo tempo (um em segundo plano) que chamam outros: o rastro não diz de qual dos dois é o
    chamado, e a página o põe no que começou por último.
- **A lista dos turnos:** o botão **Turns** abre uma janela separada só com os prompts, a hora, a duração e se o turno
  falhou ou foi parado. Clicar num prompt (ou as setas, nela) troca o turno na página. É para as sessões longas, em que
  a trilha fica apertada. Ela é desenhada pela página, sem outra ligação com o Kli, e fecha junto. Se o navegador
  bloquear a janela, a página avisa.
- **O que roda em segundo plano** (Kli 1.12.0): o botão **Jobs** abre outra janela separada, com os comandos (`b1`), os
  CLIs (`a1`) e os runbooks (`r1`), os mesmos do `/jobs`. O botão diz quantos estão rodando.
  - **A lista** traz cada um com o estado, o tempo, o que é (de um CLI, também o que se pediu) e as 3 últimas linhas. Os
    que rodam vêm primeiro; os que terminaram ficam embaixo até o Kli fechar, também depois do `/new`.
  - **Clicar num deles** mostra a saída enquanto ela vem. A vista segue o fim, e para de seguir quando se rola para
    cima; **Follow the end** volta a seguir. De um runbook aparecem a árvore e, no fim, o que ele devolveu. O que um
    CLI diz só chega quando o turno dele acaba, como no `/jobs a1`. De uma saída muito longa vêm os últimos 200 mil
    caracteres, e a página avisa.
  - **Stop** para um, **Stop all** para todos, depois de confirmar na própria janela, e **Copy** copia o que está na
    tela. Esc volta para a lista, sem parar nada.
  - **Send to background** é o Ctrl+B do terminal: aparece ao lado do **Stop** e na janela só enquanto há o que mandar.
  - **Vale durante uma resposta,** ao contrário do `/jobs` digitado na página, e a janela não ocupa o lugar do prompt: o
    modelo é avisado do fim de um job mesmo com ela aberta. Parar um comando também o avisa, como o `/jobs stop`.
  - Uma sessão antiga não tem o botão. Trazer um job de volta ao primeiro plano não existe, na página nem no terminal.
- **A busca** (Kli 1.10.0): o botão **Search**, ou ⌘K no Mac e Ctrl+K nos outros, procura na sessão inteira: os
  prompts, as respostas, os erros, o que entrou e o que saiu de cada passo e, num runbook, as perguntas e as tarefas.
  - Não diferencia maiúsculas nem acentos (`relatorio` acha `Relatório`), e procura o texto como foi escrito, não
    palavra por palavra. Precisa de pelo menos 2 caracteres.
  - Os lugares vêm do turno mais novo para o mais antigo, um por texto, com o trecho e quantas vezes ele aparece ali.
    Aparecem no máximo 200; a conta diz quantos são ao todo.
  - ↓ e ↑ percorrem os lugares, e Enter ou um clique abre um. A página vai para o turno, abre o passo ou a pergunta e
    rola até o trecho, que fica marcado, mesmo no meio de uma saída longa. A busca continua aberta; Esc a fecha, sem
    parar o que o Kli está fazendo.
  - Quem procura é o Kli, não a página, que só recebe as entradas e saídas longas quando um passo é aberto. Ela acha o
    que o rastro guardou: com `"content": false` não há os textos, uma saída acima de 20 mil caracteres só tem o começo
    e o fim, e o que ainda está sendo escrito entra quando a chamada termina.
  - É uma sessão por vez, a que está na página. No Firefox antes do 140 o trecho não fica marcado, mas a página vai até
    ele.
- **O gráfico e o prompt ficam parados** (Kli 1.15.2): o palco do turno fica fixo no alto, com o prompt logo abaixo, e só
  a resposta e os passos rolam, para o gráfico continuar à vista enquanto se lê ou se abre um passo. A parte que rola
  tem sempre pelo menos 40% da altura: numa janela baixa, ou com um menu aberto, o gráfico encolhe inteiro. Um prompt
  longo aberto com **Show all** rola no próprio espaço. Até a 1.15.1 o prompt vinha antes do gráfico e tudo rolava junto.
- **Densa de propósito:** ela fica em meia tela, então os instrumentos cabem numa linha, o prompt abre em três e o
  palco tem só a altura que as ferramentas ou os nós pedem. O espaço vai para os passos e a resposta, que a partir de
  1000 px ficam lado a lado.
- **Escrever na página:** o prompt vai para a **mesma sessão** do terminal, um turno por vez, e aparece nos dois. Esc ou
  **Stop** param. Um prompt da página é recusado, com o motivo, enquanto o terminal responde ou tem um menu aberto.
- **Todo comando do terminal vale na página** (Kli 1.9.0; até a 1.8.2, os com `/` e `!` ficavam no terminal). A página
  é uma casca: quem executa é o mesmo código, e ela mostra as linhas que o terminal desenha, nas cores do esquema dela.
  Um comando novo já nasce valendo nos dois.
  - **O que o Kli responde** (`/status`, `/help`, `/stats`, um erro) aparece acima do prompt, na largura da página, até
    o próximo prompt ou o ✕.
  - **Os menus, os formulários e as perguntas** (`/model`, `/stack`, `/mcp`, `/jobs b1`, a escolha numa stack, um
    servidor MCP) aparecem nos dois lados, abertos de um ou do outro, e aceitam o teclado, o clique numa opção e os
    botões ↑ ↓ Tab Enter Esc.
  - **Cada lado desenha o menu na própria largura** (Kli 1.18.1). Até a 1.18.0 a página recebia as linhas do terminal, e
    a lista do `/timemachine` perdia à direita o modelo, os turnos e a data, sem aviso. Agora, na página, uma opção que
    não cabe termina em `…`, e a marcada mostra embaixo dela, depois de um `⎿`, o que ficou cortado. Os avisos, as teclas e
    os botões quebram em linhas. Numa página estreita (menos de 60 caracteres), a data do `/timemachine` vem antes da
    pasta. O terminal não muda com a página aberta: numa lista que rola, cada lado guarda o próprio lugar.
  - **A lista acompanha a opção marcada** (Kli 1.15.2): a caixa da página é mais baixa que o terminal, e rola sozinha até
    a opção ou o campo em que o menu está. O título, o filtro, as mensagens e as teclas ficam à vista em volta das
    opções, quando há altura para isso. Até a 1.15.1, ao descer, a marcada sumia embaixo, e com ela a pergunta do `m`
    do `/timemachine`.
  - **`!comando`** roda no terminal, sem pedir permissão, como quando se digita lá, e o que ele imprimiu vem para a
    página no fim. Uma senha ou uma pergunta do próprio comando se responde no terminal; **Stop** o encerra.
  - **`/exit`** (ou `exit`, `quit`) encerra o Kli e fecha a página; `/new` passa a página para a sessão nova.
  - **↑ e ↓** (Kli 1.10.1) fazem como no terminal: andam pelas linhas do prompt e, da primeira ou da última, trazem o
    que já foi enviado, com os comandos `/` e `!`. O que você digitava volta depois do mais novo. A lista é uma só: o
    que foi enviado na página aparece no ↑ do terminal, e o contrário. Ela vale enquanto o Kli está aberto, também
    depois do `/new`.
  - **O campo cresce com o texto** (Kli 1.11.1), até 8 linhas, como no terminal; daí em diante ele rola. Contam também
    as linhas que a largura quebra, não só as do Shift+Enter, e a altura se refaz quando a janela muda de largura.
  - **O menu do `@`** (Kli 1.19.0) abre sobre o campo, com as mesmas sugestões e as mesmas teclas do terminal (ver "Como
    se usa"). Até a 1.18.1, na página, só valia o `@arquivo` escrito inteiro.
    - Quem procura é o Kli, pelo mesmo código; a página mostra a lista e escreve a escolha no campo dela. O menu é de cada
      prompt: o que se digita no `@` de um lado não aparece no outro.
    - Um clique pega a sugestão, e o `›` de uma pasta entra nela, como o Tab: no celular não há Tab. Um clique nunca envia.
    - Com a lista aberta, ↑ e ↓ andam por ela, e o Esc só a fecha: a resposta em andamento segue, e o Esc seguinte a para.
      O desfazer do navegador (⌘Z ou Ctrl+Z) tira o que o menu escreveu.
    - Enter logo depois de digitar espera as sugestões do que está escrito, para não pegar uma de antes.
  - **Só no terminal, por ora:** o Shift+Tab (o modo de permissão). O Ctrl+B é o botão **Send to background**.
- **Um, outro ou os dois:** o terminal e a página são duas telas da mesma sessão. O que começa num lado pode ser parado
  ou respondido no outro, e um rascunho no prompt do terminal fica lá quando a página manda o dela. Se os dois mandam
  no mesmo instante, entra um só, e o texto recusado da página continua no campo. O terminal precisa ficar aberto.
- **Permissões:** a pergunta aparece nos dois lugares, e vale a primeira resposta. As outras perguntas (a escolha numa
  stack, um servidor MCP) aparecem como menu, e também se respondem de qualquer lado.
- **Segurança:** só em `127.0.0.1`, com o token no endereço e a conferência do `Host`. **Quem tiver esse endereço, nesta
  máquina, pode mandar prompts, aprovar comandos e rodar um `!comando`, que não pede permissão**, enquanto a sessão
  estiver aberta: não o passe adiante.
- **As cores:** as três que se distinguem também com daltonismo vão para os modelos mais usados da sessão; os outros
  ficam em cinza, sempre com o nome escrito.
- **Os esquemas de cor:** a lista no topo tem System (claro ou escuro, como o computador), Light, Dark, Matrix (verde e
  preto), Blue (azul e preto), Solar (fundo branco, tons de sol), Rainbow (branco, com a faixa do arco-íris no topo),
  Unicorn (lilás e tons pastel), Hellraiser (preto, sangue e latão) e Lollipop (rosa, com as listras do pirulito). A
  escolha vale para as próximas sessões e fica num cookie de `127.0.0.1`, porque a porta muda a cada sessão e o
  `localStorage` é por porta.
- **O que o rastro ganhou:** a pasta da sessão (`root`, no `start`), a saída de cada ferramenta (`output`, até 20 mil
  caracteres: o começo e o fim), a forma da stack (`graph`) e onde um CLI parou para usar ferramentas (`cuts`). A saída
  de um arquivo lido vai junto: com `"sessions": { "content": false }` nada disso é gravado, nem os textos.
- **Limites:** o rastro só tem o total de tokens de cada chamada, então a curva por segundo existe para o que a página
  viu chegar (estimada pelo texto) e, no resto, é a média da chamada. O Kli não sabe o tamanho do contexto de cada
  modelo, e por isso a página mostra tokens, não a porcentagem. Uma sessão de antes da 1.8.0 abre sem a pasta e sem a
  saída das ferramentas do Kli.

## Peças

- **Motor:** cada provedor fala o próprio protocolo por HTTP direto, sem SDK. O roteador acha o modelo na
  configuração (o `model`, ou o escolhido pelo `--model`/`/model`), abre o túnel se precisar e cai na reserva
  (`fallback`, com o `effort` ligado) quando ele falha antes de entregar texto. Por baixo dos locais, quatro formas de falar com um modelo:
  - **`openai`**: qualquer API compatível com OpenAI. Atende os modelos locais (Ollama, llama.cpp, vLLM, LM Studio)
    e serviços como OpenAI, OpenRouter, Groq e DeepSeek. Chave opcional por `apiKeyEnv`.
  - **`vertex`**: Vertex AI (hoje Gemini Enterprise Agent Platform):
    modelo `publisher/modelo`; `google/*` vai pela API nativa do Gemini (`streamGenerateContent`) e os outros
    publishers (DeepSeek, Qwen, gpt-oss) pelo endpoint compatível com OpenAI do Vertex. Autenticação pelo ADC do
    Google, também por HTTP direto: o refresh token do `gcloud` ou o JWT assinado de uma conta de serviço.
  - **`anthropic`**: a Messages API do Claude, com a chave em `ANTHROPIC_API_KEY` (no `~/.kli/.env`).
  - **`harness`**: outro harness de agente rodando sem interação (Claude Code, Antigravity, OpenCode). O Kli entrega
    a conversa num prompt só (instruções, turnos anteriores e a mensagem nova), pelo argumento (`{prompt}`) ou pela
    entrada padrão, e lê a resposta em tempo real: `format` `claude` (stream-json do Claude Code), `antigravity`
    (stream-json do `agy`), `opencode`, `kimi` ou `text`. Numa máquina remota, roda via SSH. Cada harness usa o próprio login, e os argumentos decidem o quanto dele fica
    ligado. Os padrões do exemplo são de segurança: `claude-code` sem ferramentas, sem MCP e sem os hooks e
    configurações do usuário (`--tools "" --strict-mcp-config --setting-sources project --no-session-persistence`);
    `claude-agent` só com ferramentas de leitura (Read, Grep, Glob) no diretório onde o `kli` roda; `agy` em
    `--mode plan --sandbox`, sem comandos. Isso vale para o modo isolado; como agente, o CLI roda na pasta da pessoa (ver CLIs como
    agentes).

  Locais do `kli.example.json`: `laptop` (Ollama; Claude Code, `claude-agent`, Antigravity, OpenCode e Kimi),
  `gpubox` (Qwen2.5-7B num `llama-server` e o Claude Code de lá, por SSH), `lab` (Ollama numa terceira máquina, pelo
  túnel via `gpubox`), `vertex` (um projeto do Google Cloud: Gemini e os parceiros), `anthropic` e `openrouter`
  (esperam a chave). Para começar sem editar nada, `kli init` acha as fontes desta máquina; o `examples/` tem
  configurações prontas só com Ollama, só com CLIs e só com APIs. Bedrock fica para depois (exige assinatura SigV4 da AWS).
- **Laço:** planejar, chamar ferramenta, observar e responder, sem teto de passos nem de tempo: só a pessoa para.
- **Ferramentas:** as do Claude Code (Read, Glob, Grep, Write, Edit, Bash, BashOutput e KillBash), que o Kli executa
  nesta máquina (ver "Ferramentas"), a Diagnostics, só com o VS Code ligado, e as dos servidores MCP (`src/core/mcp/`):
  só os declarados na configuração e os do `.mcp.json` aprovados conectam (ver "MCP").
- **Conhecimento:** hoje, o balizamento das stacks (o nó `ground`, com a fonte de arquivos locais). A busca antes da
  inferência, num Qdrant local com `bge-m3`, vem com as outras fontes ("Balizamento (`ground`): desenho").
- **Runbooks:** `src/core/runbook/` (parser, conferência, pedido de cada marcador, execução) e a tela do `kli run` em
  `src/cli/runbook-view.ts`; o editor em `src/core/runbook/lang.ts` e `src/cli/lsp.ts`, e a extensão em
  `editors/vscode/` (ver "Runbooks").
- **Editor ligado:** o lado do Kli em `src/core/editor.ts` (achar a janela, a conexão, o que vai com a mensagem), a
  pergunta nos dois lugares no `Workspace` (`src/core/tools.ts`) e, na extensão, `editors/vscode/src/link.ts` (o
  socket e as mensagens, sem nada do VS Code) e `ide.ts` (a diferença, a seleção, os problemas).
- **Rastro:** JSONL em `~/.kli/sessions/<id>.jsonl`.
- **Página do `/stackbuilder`:** `src/cli/stackbuilder/`. O `server.ts` sobe o `Bun.serve` com a página (import de
  `.html`, que o Bun empacota e o `bun build --compile` embute no binário) e a API (estado, conferir, salvar, apagar,
  ligar a stack, listar modelos, testar em NDJSON e devolver a escolha da pessoa). O `graph.ts` tem as edições do
  grafo, puras e testadas. A página (`page/main.tsx`, React e React Flow) tem o próprio `tsconfig` (DOM e JSX), e o
  `bun run typecheck` confere os dois. O build define `process.env.NODE_ENV="production"`: sem isso, o binário
  serviria o React de desenvolvimento (1,5 MB em vez de 1 MB, e mais lento). Junto, o `tsconfig.json` raiz diz
  `"jsx": "react-jsx"`: sem ele, o `bun build --compile` gera o JSX de desenvolvimento (`jsxDEV`), que o React de
  produção não tem, e a página abre em branco; um teste compila o binário e confere o JavaScript que ele serve. React, React DOM e `@xyflow/react` só
  servem a essa página, e o CodeMirror 6 e o Lezer só ao editor do runbookbuilder (ver "O runbookbuilder"): o resto
  do Kli não tem dependência.

**Reserva (`fallback`, `/fallback`).** Se algo falha, seja um modelo, uma stack ou um runbook, quem responde é a
reserva (decisão de 05/12/2026). Ela tem os modelos, em ordem, e o `effort`, que diz o que ela faz:

```json
"fallback": { "models": ["laptop/ollama/qwen3:4b", "vertex"], "effort": true }
```

- **`effort` ligado (o padrão): a reserva faz o trabalho que falhou.**
  - **Um modelo** que falha antes de entregar texto: o próximo da lista responde no lugar dele, com a mesma conversa e
    as mesmas ferramentas. Depois que o texto começou, a falha é do turno.
  - **Uma stack** em que nenhuma saída respondeu: a reserva responde sozinha ao prompt, na pasta e com a permissão da
    sessão. Dentro da stack nada muda: um nó nunca é trocado pela reserva geral, ou a comparação mentiria.
  - **Um runbook** que parou num erro: ele para ali, e a reserva recebe o texto dele numerado (com a linha marcada), o
    erro, os argumentos e o que ele já fez (as decisões, as tarefas, as ferramentas e os `print`, até as últimas 200).
    Ela termina o trabalho como uma tarefa, na mesma pasta e com a mesma permissão, sem rodar o runbook de novo nem
    refazer o que ficou feito, e acaba com um relato do que fez e do que faltou. O que falta (um arquivo, uma
    permissão) ela procura (um arquivo de nome parecido) e nunca inventa para passar do erro. Antes disso, dentro do
    runbook, as perguntas e as tarefas cujo modelo falha antes de responder vão para a reserva, como um modelo.
- **`effort` desligado: a reserva explica.** Ela não faz o trabalho: diz o que falhou, onde (o modelo, o passo da
  stack, a linha do runbook), o motivo provável e o que fazer, na língua do pedido (ou do texto do runbook). O que
  falhou continua falhando, com saída 1; nem o modelo nem as perguntas de um runbook passam para o próximo da lista.
  Serve a quem prefere saber o que quebrou a ter outro modelo respondendo no lugar.
- **`/fallback`** abre os modelos, como o `/triage`, e o escolhido vira a reserva. `/fallback a b` põe uma lista, em
  ordem; `/fallback effort on` e `/fallback effort off` trocam o modo; `/fallback off` tira a reserva. A escolha fica
  gravada na configuração, como a do `/model`, e o `/status` mostra a reserva e o modo (o painel diz `(explains)`
  quando ela só explica). O `kli init` não grava reserva: ela é escolha da pessoa.
- **Na tela,** a linha `↷ the fallback <modelo> …` diz quem entrou e para quê: `answers in the model's place`,
  `answers alone: no answer came from the stack`, `finishes the work, from where the runbook stopped` ou
  `explains what failed`. No `kli -p`, a resposta de quem cobre um modelo ou uma stack vai para o stdout, como a
  deles; a explicação vai para o stderr. Com `--json`, o campo `rescue` traz o modo, o modelo e o texto.
- **No rastro,** o evento `rescue` diz o que falhou (`model`, `stack` ou `runbook`), o modo, quem entrou, onde e o
  motivo. Os pedidos, as respostas e as ferramentas da reserva levam a marca `rescue`: contam no tempo e nos tokens
  do modelo, mas não abrem nem fecham um prompt nas estatísticas. Cada `rescue` soma uma reserva, como cada troca da
  cascata. Os `decide` e `task` que a reserva respondeu levam `fallbackOf`, o modelo que falhou.
- **Não entram:** a triagem (outro modelo no lugar decidiria diferente), os nós de uma stack e as páginas: o teste do
  `/stackbuilder` e a execução do `/runbookbuilder` mostram a falha como ela é, porque servem para ver o que falha.
- **A forma antiga,** uma lista (`"fallback": ["…"]`), continua valendo: é a lista com o `effort` ligado.

## Configuração

Em `~/.kli/config.json`; o `kli init` grava uma com o que esta máquina tem (exemplo completo em `kli.example.json`,
e configurações prontas em `examples/`). Um local de cada tipo:

```json
"model": "laptop/claude/sonnet",
"fallback": { "models": ["laptop/ollama/qwen3:4b"], "effort": true },
"locations": {
  "laptop": { "type": "machine", "providers": {
              "ollama": { "type": "server", "port": 11434, "model": "qwen3:4b" },
              "claude": { "type": "cli", "command": "claude", "model": "sonnet" } } },
  "lab":    { "type": "machine", "ssh": "admin@192.168.10.231", "jump": "gpubox", "providers": {
              "ollama": { "type": "server", "port": 11434, "tunnel": true, "model": "gemma3:12b" },
              "llama.cpp": { "type": "server", "port": 8080, "tunnel": true, "slots": 4 } } },
  "vertex": { "type": "google", "project": "my-gcp-project", "model": "gemini-3.5-flash-lite" },
  "anthropic": { "type": "anthropic", "model": "claude-sonnet-5-5" },
  "openrouter": { "type": "api", "url": "https://openrouter.ai/api/v1", "apiKeyEnv": "OPENROUTER_API_KEY" }
}
```

Um servidor pode levar `"slots"`, quantos pedidos ele responde ao mesmo tempo (o `--parallel` do `llama-server`): é
quanto um `parallel foreach` manda a ele de uma vez. Sem o campo, vale 1. O `kli init` e o **f** do `/model` o leem do
`/props` do llama.cpp (`total_slots`), e o `kli check` avisa quando o servidor diz outro número.

Um CLI que o Kli conhece pode levar `"agentArgs"`, argumentos que só entram quando ele trabalha como agente
(`["--chrome"]` liga o Claude in Chrome no Claude Code; ver Ferramentas).

As fontes de entropia física dos runbooks ficam em `"entropy"`: um nome e o endereço da API de um rfentropy
(`"lab": { "url": "http://gpubox:8787" }`), para o `pulse("lab")`; o `/entropy` as aponta sem editar o arquivo. O
`nist`, o farol público, e o `system`, o gerador desta máquina, já vêm embutidos, e a configuração recusa os dois
nomes.

Os solvers dos runbooks ficam em `"solvers"`: um nome e a linha de comando que roda cada um (`"horario": {
"command": "python3 ~/solvers/horario.py" }`), para o `solve("horario", problema)`. O runbook só usa o nome; o
solver roda sem pedir, numa cerca.

Os servidores MCP ficam em `"mcpServers"`, no formato do `.mcp.json` do Claude Code: `command`, `args` e `env` para
um que o Kli roda; `"type": "http"`, `url` e `headers` para um na rede, com `oauth` (`clientId`, `clientSecretEnv`,
`scopes`, `callbackPort`) quando ele pede login e não registra clientes; `allow` com as ferramentas que rodam sem
perguntar; `disabled` para desligar sem apagar. O `kli mcp add` grava sem editar o arquivo (ver "MCP").

As chaves ficam fora, em `~/.kli/.env`. A configuração de antes (perfis e provedores, até 30/10/2026) é recusada com
uma mensagem.

## Próximas fatias

O que já está feito está descrito nas seções acima. O que falta, em ordem:

1. **Confirmação de escrita:** uma ferramenta de escrita inofensiva (gravar nota em arquivo) para provar a regra 4.
2. **Conhecimento:** RAG primeiro. O caminho desenhado é o balizamento das stacks (seção "Balizamento (`ground`):
   desenho").
3. **Escada de modelos:** degrau barato primeiro, sobe quando a chamada vem inválida; taxa de subida medida no rastro.
4. **MCP:** as ferramentas (Kli 1.0.0), os recursos e os prompts (1.4.0), a menção com `@` (1.5.0) e a *elicitation*
   (1.6.0) estão feitos. Oferecer só parte das ferramentas de um servidor foi medido e não entrou (15/12/2026, 72
   ferramentas, dois modelos locais em que elas cabem na janela): com todas, 22 de 24 pedidos certos; com uma lista de
   15, 19; com uma busca de ferramentas, 15. O *sampling* fica de fora.
5. **A aderência ao longo do tempo** no `kli stats` (o verificador das stacks já mede cada rodada).
6. **Multimodal** e **espaço do usuário** (Workspace).
7. **Os runbooks, fatia a fatia:** a incerteza está feita, dos sorteios à fonte física de entropia (Kli 0.13.0 a
   0.18.0). O motor combinatório está feito: os fatores, os desenhos, a análise e o solver (Kli 0.20.0 a 0.22.0).
   A sétima fatia está feita: o replay, o voto e o `parallel foreach` (Kli 0.23.0 a 0.25.0). Na interface, depois do
   `kli lsp`, da extensão do VS Code, do runbookbuilder, da página dele no VS Code (Kli 0.26.0), do `kli dap`, o
   depurador (Kli 0.27.0), e do chat ligado ao editor (Kli 0.28.0), as cinco partes estão feitas.

## Balizamento (`ground`): desenho

Proposta de 01/11/2026, pedida pelo Alexandre. A base foi feita em 02/11 (o papel, a fonte `files`, os modos, a
consulta, as regras, o orçamento, o rastro, o card, o painel e a prévia: ver "Balizamento" em "Model stacks"); as
outras fontes e o modelo opcional no card continuam desenho.

Um nó que **traz contexto de fora para dentro do grafo** e entrega a etapa seguinte "balizada". Em inglês o termo é
*grounding*, e o papel é `ground`, ao lado de `answer`, `aggregate`, `verify`, `choose` e `verdict`. As **fontes de dados** dele
(um banco, uma pasta, um RAG) não se confundem com as fontes de inferência (locais, provedores e modelos).

- **Em qualquer ponto do grafo.** O `ground` é um nó como os outros: entra antes de um ramo (o RAG clássico), depois
  de um rascunho (busca os fatos que ele citou), antes do agregador ou do verificador (as regras da casa), ou
  encadeado (`ground → ground`: o SQL acha os produtos, e a busca vetorial traz os manuais deles). Cada ramo pode ter
  os seus, com fontes diferentes em momentos diferentes, e as medidas e o verificador dizem qual estratégia de
  contexto rende a melhor resposta. Um `ground` antes de dois ramos dá aos dois o mesmo contexto: a comparação fica
  justa.
- **Dois modos (`mode`).** `enrich` acrescenta: o modelo seguinte usa o contexto quando ajuda, junto com o que sabe,
  e cita o que veio dele. `restrict` limita: só o contexto, com a citação, dizendo quando a informação não está lá.
- **De onde sai a consulta (`query`).** `request` (o pedido), `answers` (o que chegou dos nós anteriores, como os
  termos e fatos de um rascunho) ou `both`. Um modelo no nó é opcional: extrai os termos de busca e resume o que não
  cabe. Sem modelo, o nó só busca, organiza e entrega, sem custo de inferência.
- **Transparente na cadeia.** O nó seguinte recebe o pedido, as respostas que chegaram ao `ground` (por letra, como
  hoje) e o contexto numerado, com as regras de uso. Pôr um `ground` entre dois nós não quebra a cadeia, só
  acrescenta:

```
<request>quanto vendemos de Grace em outubro?</request>
<answer from="A">…</answer>                       (só quando o ground recebeu respostas)
<context>
[1] sql:vendas · 3 linhas
    | produto | mês | qtd | …
[2] gdrive:politicas · Política de Reembolso (Docs) · alterado em 28/10 · https://drive.google.com/…
    "…"
</context>
<rules>Responda só com o contexto e cite [n]. Se não estiver lá, diga.</rules>
```

Por dentro, cada `ground` faz sempre o mesmo caminho:

```
consulta → busca em cada fonte (em paralelo) → regras → orçamento de tokens → pacote
```

- **Regras:** as fontes permitidas, filtros, mascarar dados (CPF, e-mail) e o texto do usuário (`rules`), que vai
  por cima das regras padrão do modo. Um **contexto anexo** fixo (um glossário, uma política) também pode ir sempre.
- **Orçamento (`budget`):** fica o mais relevante até o limite de tokens, e o que foi cortado é dito.

### Fontes de dados: plugáveis, todas iguais

Cada fonte de dados é um **adaptador com a mesma forma**: recebe a consulta e devolve trechos, cada um com título,
referência e link para a citação, o texto, a nota de relevância e a data de alteração. O `ground` não sabe de onde
veio cada trecho. Uma fonte nova é um arquivo em `src/core/sources/`, com o seu teste de servidor falso, como um
provedor. As fontes ficam declaradas uma vez, em `sources` na configuração, e servem a qualquer stack; o que é
segredo (a conexão de um banco, um token) vai para o `~/.kli/.env`, e a configuração guarda só o nome da variável.

| `type` | O que é | Como busca | Observação |
|---|---|---|---|
| `files` | pastas e arquivos locais | o Kli recorta e ordena os trechos | `.md`, `.txt`, `.csv`, `.json`; `.xlsx` por um leitor próprio (o zlib vem no Bun); `.pdf` pelo `pdftotext` ou por uma dependência (decidir) |
| `sql` | PostgreSQL, MySQL, SQLite | consulta fixa com parâmetros, só leitura | `Bun.SQL` vem no Bun (o SQLite foi testado); o SQL Server precisaria de um driver |
| `qdrant`, `weaviate` | bancos vetoriais | HTTP; o embedding da consulta vem de um modelo dos locais (ex.: `bge-m3` no Ollama) | `top` e filtros |
| `ragnarock` (ou `http`) | um RAG com API própria | a rota de busca dele | falta conhecer a API; ou o MCP dele, que o Kli já usa como ferramenta |
| `gdrive` | uma pasta do Google Drive | a busca do próprio Drive (`fullText contains` na pasta), com o login do usuário | Docs, Sheets, Slides, PDF e xlsx; cache por arquivo e data de alteração |

**Google Drive, como as outras.** O login é o OAuth do próprio usuário, só de leitura: o retorno cai na página do
`/stackbuilder` (que já roda em `127.0.0.1`) ou vem do `kli login google`, e o token vai para o `~/.kli/.env`. O
`drive.readonly` é um escopo restrito do Google: um cliente interno de uma organização Workspace dispensa a
verificação, e um cliente externo em modo de teste perde o login de tempos em tempos (o prazo ainda vai ser
conferido). Uma busca por significado no Drive viria depois, por um índice local (a pasta sincronizada num banco
vetorial) ou pelo RAG Engine do Google.

```json
"sources": {
  "politicas": { "type": "gdrive", "folder": "https://drive.google.com/drive/folders/…" },
  "docs":      { "type": "qdrant", "url": "http://localhost:6333", "collection": "docs",
                 "embed": "laptop/ollama/bge-m3", "top": 8 },
  "vendas":    { "type": "sql", "urlEnv": "VENDAS_DB",
                 "query": "select produto, mes, qtd from vendas where produto ilike :termo limit 50" },
  "manuais":   { "type": "files", "paths": ["~/docs/*.md"] }
},
"stacks": { "balizada": { "nodes": {
  "contexto": { "role": "ground", "sources": ["docs", "manuais"], "mode": "enrich" },
  "local":    { "model": "laptop/ollama/lfm3", "from": ["contexto"] },
  "fatos":    { "role": "ground", "from": ["local"], "sources": ["vendas", "politicas"],
                "mode": "restrict", "query": "answers", "budget": 2000 },
  "revisor":  { "model": "vertex/google/gemini-3.5-flash", "from": ["fatos"] } } } }
```

### No `/stackbuilder`

- **Card próprio**, com cor e ícone, o modo e as fontes; pode ser solto em qualquer ligação.
- **Painel do card:** fontes, modo, consulta, regras, contexto anexo, orçamento, `top` e o modelo opcional.
- **Painel lateral "Sources":** cadastrar as fontes de dados, conectar uma conta (o Google, por exemplo) e **Test
  source**, que roda uma busca e mostra os trechos.
- **No teste**, cada `ground` mostra o que injetou naquele momento: de que fontes, os trechos, as notas, os tokens e
  se cortou.

### Medidas, rastro e segurança

- **Medidas por fonte:** tempo, trechos, notas, tokens injetados e se cortou. Um evento `ground` no rastro diz o que
  entrou (respeitando o `sessions.content`).
- **Só leitura:** o SQL aceita só `SELECT`/`WITH`, com tempo-limite e limite de linhas (o ideal é um usuário de banco
  só de leitura); os arquivos, só nas pastas declaradas; o OAuth, só o escopo de leitura.
- **Para onde vai:** o contexto vai para o modelo do nó seguinte, local ou de API; a prévia do teste mostra
  exatamente o que entrou.

### Fatias

1. **Base:** o papel `ground`, a forma comum das fontes, a fonte `files` (texto, CSV, JSON), os modos, a consulta,
   as regras, o orçamento, o rastro, o card, o painel e a prévia no teste.
2. **Uma fatia por fonte de dados**, na ordem que o Alexandre escolher: `gdrive`, `qdrant` e `weaviate`,
   `ragnarock`, `sql`, e o `.xlsx` e o `.pdf` nos `files`.
3. **O modelo opcional no card:** extrair os termos e resumir.

## Decisões em aberto

- **Identidade no estudo.** Hoje vale o `pessoa` da configuração ou o usuário do sistema; a credencial ADC do
  `gcloud` entra junto com o Vertex.
- **Contexto que cresce.** A conversa manda o histórico inteiro a cada pergunta, e um `llama-server` dividido em
  slots pode dar só 16k a cada conversa. Falta decidir o que fazer quando estourar (cortar as mais antigas, resumir, avisar).
- **Balizamento, depois da base.** A ordem das fontes de dados; o `.pdf` e o SQL Server (dependência ou ferramenta
  externa); se um modelo pode escrever o SQL ou só consultas fixas com parâmetros; a API do RAGnaRock; o cliente
  OAuth do Google (de cada pessoa ou interno da organização); se a consulta de um `ground` passa a usar o contexto de
  um `ground` anterior (na base, não usa).
