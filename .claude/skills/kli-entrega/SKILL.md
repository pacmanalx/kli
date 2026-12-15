---
name: kli-entrega
description: O fluxo de entrega do Kli: testes isolados das coisas de quem desenvolve, conferência na tela e com os provedores reais, docs, branch, commit, PR e release. Use ao testar, compilar, commitar, abrir PR ou publicar uma versão, e antes de dizer que uma entrega está pronta.
---

# Kli · Entrega

O repositório é público (`pacmanalx/kli`, MIT). Regras pessoais de quem mantém (máquinas, quando fazer push) ficam no
`CLAUDE.local.md`, que não faz parte do Kli publicado, e valem junto com esta skill.

## 1. Antes de dizer que está pronto

- **Verdes:** `bun test`, `bun run typecheck` e `bun run build`, aqui, antes de cada commit: num Mac, essa é a suíte
  do macOS. O workflow `test` roda os três **só no Linux** (~1 min), no PR e no `main`, e o `release` também: **o
  macOS só roda aqui**, e quem desenvolve sem um Mac diz isso no PR. Os runners de macOS do GitHub ficavam de 10 a 15
  minutos na fila e chegaram a ser cancelados sem rodar (30/11/2026), e o job de lá só repetia o que já rodou aqui. Um
  PR só de `docs/`, `landing/`, skills ou READMEs (`.md`) não dispara o CI.
- **O build pode trocar o Kli de quem desenvolve:** quem instalou do código tem o `kli` do PATH apontando para o
  `dist/kli` (link com caminho absoluto). Só compile com os testes verdes, e diga que é preciso reabrir o `kli`.
- **Mudou a tela:** veja de verdade num terminal falso (pty).
  - Use Python `pty` e `pyte`, 120×40, com `KLI_ANIMATION=off`.
  - Espere 3 s antes de digitar: a pergunta da cor de fundo (OSC 11) consome o que chega antes.
  - Leia a tela e confira cortes, sobras e alinhamento.
- **Mudou provedor ou CLI:** rode com o real (`kli -p`, `kli check <onde>`), usando uma cópia da configuração.
- **Mudou o `kli init` ou os exemplos:** rode o `kli init` com `KLI_CONFIG` de rascunho e uma stack de verdade com a
  configuração que ele gravou. O `test/examples.test.ts` confere que `examples/` e `kli.example.json` carregam.
- **Mudou algo de sistema (cópias, cerca, comandos):** rode a suíte também num Linux. Sem máquina Linux, um container
  serve: `oven/bun:<versão>` com `git`, `ripgrep`, `python3` e `bubblewrap`; sem `--privileged` o `bwrap` não cria a
  caixa e a cerca fica de fora, com `--privileged` ela entra.
- **Mudou o motor de linguagem, o `kli lsp` ou a extensão do VS Code:** `bun install --cwd editors/vscode`, `bun run
  vsix` e o teste dentro do VS Code (skill `kli-runbooks`, seção 7).
- **Página ou imagem:** capture com o Chrome sem janela (`--headless --screenshot`) e olhe, inclusive em largura de
  celular. Para o celular, o `--window-size=390,…` não basta: o Chrome não monta a página com menos de ~500 px e a
  captura engana. Ponha a página num `<iframe>` de 390 px e confira, no `onload`, que o `scrollWidth` dá 390.
- **Página que se usa (clicar, digitar, rodar):** dirija o Chrome sem janela pelo protocolo de depuração, como no
  `/stackbuilder` (skill `kli-stacks`, Testes) e no `/runbookbuilder` (skill `kli-runbooks`, seção 8): ali o celular sai certo com `Emulation.setDeviceMetricsOverride`.
- **Imagem com `loading="lazy"`** só carrega perto da tela: na captura, role até ela antes (`scrollIntoView`), senão
  ela sai vazia e parece quebrada.
- **Página servida pelo Kli: confira a do binário compilado**, não só a do `bun run`. Em 31/10/2026 a do código-fonte
  funcionava e a do `dist/kli` abria em preto (JSX de desenvolvimento com React de produção).
- **Se não viu ou não testou, diga.** Se um teste falhou, mostre a saída. Se pulou um passo, diga qual.

## 2. As coisas de quem desenvolve são dela

- **Rascunho sempre:** teste com `KLI_CONFIG` e `KLI_ENV` de rascunho, e `sessions.dir` também no rascunho. Nunca
  escreva em `~/.kli/sessions`, `~/.kli/.env` ou `~/.kli/config.json`. Para testar com as fontes da pessoa, copie a
  configuração para o rascunho e aponte o `sessions.dir` para lá **antes** de rodar.
- **A configuração da pessoa** muda pelo uso que ela faz do Kli (Save, `/model`). Você não muda.
- **`~/.ssh`:** nada é gravado no `known_hosts` nem no `config` sem perguntar.
- **O que a pessoa faz no Kli** (sessões, arquivos criados pelos modelos) é dela: leia para verificar, mas não apague.

## 3. Docs na mesma entrega

- **`docs/kli.md`:** o que o Kli faz e como se usa, em português, com o porquê de cada decisão. Atualize quando o
  comportamento mudar.
- **`README.md` e `README.pt-BR.md`:** a porta de entrada; mudou a instalação, o começo rápido ou o que o Kli faz,
  atualize os dois.
- **`docs/instalacao.md`:** escrito para a IA de quem instala; mudou o build, o binário, a configuração ou um
  pré-requisito, atualize.
- **`landing/index.html`:** a vitrine, em português; além da versão, ela mostra o que o Kli faz. Uma função que se vê
  (um comando, uma página, uma linguagem) entra nela na mesma entrega: os runbooks ficaram fora da página da 0.4.0 à
  0.11.2 (04/12/2026).
- **Skills (`.claude/skills/kli-*`):** mudou uma regra, atualize a skill no mesmo PR.

## 4. Branch e commit

- **A pasta pode ter o trabalho de outra sessão.** Quem desenvolve pode usar o próprio Kli, com um CLI como agente,
  nesta mesma pasta. Por isso:
  - antes de abrir uma branch, confira `git branch --show-current` e `git status`;
  - abra a branch a partir do `main`, sempre: `git switch -c <tipo>/<nome> main`;
  - comite só os arquivos da entrega, com `git add <arquivos>`, nunca `git add -A`;
  - arquivo mudado que não é seu: pergunte, ou deixe fora;
  - se você tirou a pasta da branch de outra sessão, devolva quando acabar.
- **Branch por entrega:** `feat/<nome>`, `fix/<nome>`, `docs/<nome>`, `refactor/<nome>` ou `test/<nome>`. Nunca
  commite direto no `main`.
- **Mensagem:** `tipo(escopo): o que muda`, em português (`feat(tools): …`, `fix(harness): …`, `docs(skills): …`).
  Ponha um corpo quando a decisão não for óbvia. O agente acrescenta a linha de coautoria.
- **Repositório público:** nem a mensagem nem o diff levam segredo, IP ou usuário de rede, nem nome de máquina ou de
  projeto de alguém. Exemplos e testes usam nomes genéricos.
- **Fora do Git:** `dist/`, `node_modules/`, `.*.bun-build`, `.claude/settings.local.json` e `CLAUDE.local.md`. Antes
  do commit, confira com `git status` o que entra.
- **Quando commitar e quando fazer push:** quando quem mantém pedir (o `CLAUDE.local.md` diz como).

## 5. PR e release

- **PR para o `main`:** o que muda, como foi testado e o que **não** foi. Termina com a linha do Claude Code. O
  workflow `test` (o Linux) precisa passar. Espere por ele com uma consulta em segundo plano, nunca com um `--watch`
  em primeiro plano: em 30/11/2026, um `gh pr checks --watch` prendeu a sessão por 10 minutos.
- **Uma versão por entrega:** cada feature ou correção que chega ao `main` sai numa versão própria, no mesmo PR.
  Feature sobe o segundo número (`0.2.0` → `0.3.0`); correção, o terceiro (`0.3.0` → `0.3.1`). Mudança só de docs,
  skills ou testes não muda de versão. A `landing/index.html` mostra a versão em dois lugares: suba junto. Até 28/11/2026 as versões ficaram para trás: a `0.2.0` reuniu as cinco
  features de 23/11.
- **Release:** a versão sobe no `package.json` dentro do PR. Depois do merge, uma tag `v<versão>` no `main` dispara
  o workflow `release`, que confere a tag contra o `package.json`, roda os testes, compila os quatro binários
  (`bun run release`) e publica o release com o `SHA256SUMS`. Confira com `gh release view v<versão>` e o `curl` do
  README; num Mac, rode o binário baixado e o `codesign -v` nele.
  - **No Linux, inclusive os binários do macOS** (15/12/2026): o `bun build --compile` assina o de arm64 também de lá.
    Até a 1.5.0 o workflow usava um Mac do GitHub: em 5 de 41 versões ele esperou 15 minutos na fila e foi cancelado
    sem máquina, e repetir dobrava a espera. Não volte para o `macos-latest`. Ao trocar a versão do Bun, confira a
    assinatura de novo.
  - **Espere no máximo 5 minutos,** com uma consulta em segundo plano: ele leva 1 ou 2. Se nenhum passo começou até
    lá, não tente de novo na fila: cancele o run (`gh run cancel`), avise e publique daqui, do commit da tag, com os
    mesmos passos do workflow (os testes, o `bun run release` e o `gh release create`).
- **O que relatar ao fechar:** branch, commit e PR, com o hash; o que mudou e para quem; o que foi testado e como, e
  o que não foi; se o binário foi recompilado e se é preciso reabrir o `kli`; o que ficou pendente (uma decisão, um
  comando com `!`, uma chave).
