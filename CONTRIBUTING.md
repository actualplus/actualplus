# Contribuindo

Obrigado pelo interesse. O Actual+ é pequeno o bastante para uma pessoa entender
inteiro, e as regras abaixo existem para que continue assim.

## Issues e pull requests

Issues são bem-vindas.

Pull requests são revisados neste repositório. Quando um PR é aceito, a mudança é
incorporada ao desenvolvimento com o crédito do autor; ele é fechado quando sai
numa versão, com o link da versão correspondente. Por isso o PR aceito não é
mesclado diretamente aqui: o código entra na versão seguinte e aparece no
histórico dela.

Contribuições escritas por pessoas ou com IA são bem-vindas. Se usou IA, diga no PR.

## Princípios

Antes de mudar comportamento, leia:

- [Produto](docs/PRODUCT.md): para quem é, o que não faz e as regras de domínio;
- [Design](docs/DESIGN.md): larguras, dinheiro, tooltip, tabelas e gráficos;
- [Modelo de ameaças](docs/THREAT-MODEL.md): o que se protege, de quem e o risco aceito.

## Ambiente

```bash
npm ci
npx playwright install chromium webkit   # testes de navegador e gráficos dos e-mails
```

Node 24, o mesmo da imagem Docker. Não há build: o código roda como está.

| Comando | O quê |
|---|---|
| `npm test` | Suíte inteira (`node:test`, paralela por arquivo, ~1–3 min) |
| `npm run test:fast` | Só o que não abre navegador — o ciclo de edição |
| `npm run test:browser` | Só páginas, layout e PNGs (Chromium/WebKit) |
| `node scripts/test-subset.js changed [--base <ref>]` | Parte rápida inteira + só os de navegador que o diff `<ref>...HEAD` pode afetar (padrão `origin/main`) |
| `node --test tests/<arquivo>.test.js` | Um arquivo só |
| `npm run lint` | oxlint — zero avisos é a base |
| `npm run typecheck` | `tsc --noEmit` sobre JSDoc (`// @ts-check`) e, em seguida, a catraca `--strict` do servidor (fora de `tests/`): erro novo reprova; ao consertar um herdado, `node scripts/typecheck-strict.js --update` baixa o baseline |
| `npm run typecheck:web` | Typecheck do `web/` com catraca: erro novo reprova; ao consertar um herdado, `--update` baixa o baseline |
| `npm run i18n:check` | Confere namespaces, mensagens, plurais e parâmetros de inglês e pt-BR |
| `npm run i18n:inventory` | Levanta candidatos a mensagens nas superfícies do produto |
| `npm run docs` | Regenera `PARAMETERS.md` e `PARAMETERS.en.md` a partir do schema |
| `node tools/demo/servir.js` | Sobe o app com dados fictícios, sem Docker (`--vazio`, `--tela=`, `--rota=`) |
| `npm run changelog:release` | Junta os fragmentos de `changelog.d/` no `CHANGELOG.md` (no release) |
| `node tools/screenshots/generate.js` | Regenera as capturas pt-BR do README, do site e dos e-mails (dados sintéticos) |
| `node tools/screenshots/generate.js --locale=en` | Regenera as capturas inglesas (`assets/screenshots/en/`, `site/assets/shots/en/`) |

`changed` imprime antes a linha `seleção: ...` com a regra que decidiu. As regras
(`scripts/test-selection.js`) são determinísticas e só selecionam por mudança que o grafo resolve:
- `web/<pagina>.js` e `web/<pagina>-model.js` rodam os testes de navegador daquela página (nome
  do teste ou citação do arquivo, inclusive num helper `tests/_*.js` importado); o shell
  compartilhado (`app.js`, `app.css`, `components`, `lib/`, partials…) e página sem teste próprio
  rodam a suíte completa;
- `locales/<idioma>/<ns>.json` roda os testes da página do namespace também quando muda chave ou
  o valor antigo não é afirmável (a parte rápida, com o `i18n:check`, roda sempre); namespace
  compartilhado (`common`, `navigation`, `period`, `installments`...) roda a suíte completa;
- `tests/_*.js` roda quem o importa, direta ou transitivamente; helper sem importador conhecido
  roda a suíte completa;
- gatilho global (`lib/`, `config/`, `vendor/`, `package*.json`...) roda a suíte completa, com o
  arquivo como motivo; o mesmo vale para arquivo desconhecido, diff vazio e `git diff` que falha;
- arquivo apagado ou renomeado no diff (`git diff --name-status`, status `D`/`R`) roda a suíte
  completa (`apagado: <arquivo>` / `renomeado: <arquivo>`): os imports dele já não resolvem no disco;
- backend roda os testes de navegador que o importam, direta ou transitivamente (`require` com
  literais concatenados conta); teste ou helper com `require` não resolvível (variável, chamada)
  roda em qualquer mudança de backend. Aresta que não se lê vale como "depende de tudo";
- a parte rápida roda sempre inteira; se algum navegador roda, entram também a fumaça
  (`frontend-pages-smoke`, `a11y-axe-browser`) e os arquivos de teste do próprio diff; só docs
  não roda nenhum.

`tests/quarentena.txt` lista testes instáveis sob carga. Com `TEST_QUARENTENA=excluir`,
`all`, `changed` e `browser` os omitem (e imprimem `quarentena: excluídos ...`), menos os que
estão no diff `<base>...HEAD` (também em `all` e `browser`; se o git falhar, nada é excluído);
sem a variável nada muda.

Os três `npm test*` limitam cada teste a 180 s e a rodada a 30 min (`TEST_RUN_TIMEOUT_MIN`),
via `scripts/test-subset.js`. Em máquina fraca: `npm test -- --test-concurrency=2`.

O CI roda lint, typecheck e testes em Node 24 e procura segredos no histórico.
Um PR só entra verde. A imagem Docker é construída e testada na tag de release e nos PRs que mexem
nesses arquivos; quem mexe no `Dockerfile`, no `Dockerfile.completo` ou nos arquivos compose pode
ensaiar antes pela execução manual do workflow "Imagem Docker".

## Onde cada coisa mora

A tabela completa está em [Referência → Arquitetura](docs/referencia.md#arquitetura). O que
mais importa:

- `sync.js` só interpreta flags; `orchestration/pipeline.js` só encadeia fases.
  **Nenhum cálculo nesses dois arquivos** — ele vai para `actual/`, `lib/`,
  `email/` ou `integrations/`.
- Todo acesso ao orçamento passa por `actual/`. Consumidor novo de receita,
  despesa, transferência ou agendamento **usa a fonte que já existe**
  (`actual/fluxo.js`, `actual/cash-events.js`); o guardião
  `tests/um-assunto-um-numero.test.js` reprova dois números para o mesmo
  assunto.
- No frontend (`web/`), página só orquestra DOM: formatação mora em
  `lib/format-shared.js`, markup compartilhado em `web/components.js`, regra de
  domínio em `web/*-model.js`. Script novo em `web/` entra em três lugares:
  `buildScripts` (`daemon/chrome.js`), `_STATIC_MAP` (`daemon/http.js`) e o
  precache de `web/sw.js`.
- Rota HTTP nova entra na tabela `ROUTES` de `daemon/http.js` com `auth`
  declarado.
- Configuração nova entra em `config/config-schema.js` (validação e default num
  lugar só) e sai projetada por `config/config.js`.
- O vocabulário do produto está em [CONTEXT.md](CONTEXT.md): texto novo para o
  usuário usa o termo de lá.
- Traduções ficam em `locales/en/` e `locales/pt-BR/`, com chaves semânticas e
  frases completas. `createLocaleContext(locale)` de `lib/i18n.js` vincula
  tradução, formatação e parsing ao idioma de uma operação. No navegador,
  `Locale` usa os mesmos catálogos do shell; não traduza nomes do orçamento.
  O renderer escapa a interpolação uma vez, no destino. O CI confere os dois
  catálogos; `locales/inventory.json` também inclui candidatos técnicos que
  precisam de triagem, e não mede a cobertura concluída da tradução.
  **Ao mudar texto de produto, atualize `locales/en/` e `locales/pt-BR/` no mesmo
  PR**; `npm run i18n:check` reprova namespace, chave, parâmetro ou plural
  divergente.
  Para acrescentar um idioma: crie `locales/<tag>/` com todos os namespaces e
  os plurais exigidos pelo locale, registre a tag em `SUPPORTED_LOCALES`
  (`lib/i18n-shared.js`), nas `choices` de `localization.locale`
  (`config/config-schema.js`) e nos fallbacks de `web/locale.js`; acrescente os
  testes de plural, formato, parsing e layout nas duas engines. Um idioma novo
  não muda moeda-base, calendário financeiro, indicadores do BCB nem nomes do
  orçamento.
  `localization.locale` governa a instância; a ausência em configuração antiga
  mantém pt-BR. O documento `installation` do banco da aplicação registra primeiro acesso e o último
  idioma persistido para recuperação; detectar o navegador não grava parâmetros.
  O inglês é uma escolha liberada no setup e na Configuração.
  O setup persiste a sugestão temporária apenas no primeiro save de instalação nova;
  recuperação preserva a preferência anterior. `actualplus.locale` no localStorage
  espelha somente uma preferência confirmada pelo servidor; a retomada offline desse
  espelho ainda está em implementação. Modelos de formulário no browser recebem
  `Locale`; campos de texto usam `fromField`, controles numéricos nativos usam
  `fromControl`, e entrada inválida bloqueia save sem apagar o valor digitado.

## Tooltips

Número que pode ser lido de mais de um jeito leva tooltip dizendo o que soma e o
que fica de fora — em especial se inclui ou não transferências, aportes,
resgates e empréstimos (Caixa × Resultado, ver [CONTEXT.md](CONTEXT.md)), se é
realizado, agendado ou projetado, e o período. Vale para manchete, card, linha
de tooltip de gráfico e e-mail (nota curta). Use o componente de tooltip
existente (`data-tooltip`, `initTooltip`, `mountPageHead({tooltip})`), nunca
`<title>`.

O tooltip explica para leigo o que é, o que entra e o que fica fora. Não repete número, rótulo nem
frase já visível na tela; sem nada a acrescentar, não existe.

## Testes

- Teste novo usa `os.tmpdir()` normalmente: o `scripts/test-subset.js` cria um diretório temporário próprio da execução (`TMPDIR`/`TMP`/`TEMP` dos filhos) e o apaga ao fim, inclusive em falha ou interrupção; `ACTUALPLUS_TESTES_MANTER_TMP=1` preserva e imprime o caminho para depuração.
- Teste comportamento, não implementação. Todo caminho de erro que o código trata
  merece um teste que o dispare.
- Página que muda visualmente tem teste de navegador; layout de celular se prova
  em **WebKit**, não em Chromium a 390px. Sem o binário do WebKit o teste se
  declara pulado, não falha.
- Nunca `require('./sync.js')` num teste: ele dispara um sync real.

## Changelog

Cada PR acrescenta **um arquivo** em `changelog.d/<data>-<assunto>.md` (ex.:
`changelog.d/2026-11-21-mcp-exemplo.md`) com as linhas da mudança, no formato do
[Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/). Não edite o
`CHANGELOG.md` no PR: o arquivo único era ponto de conflito entre PRs paralelos.
No release, `npm run changelog:release` insere os fragmentos, em ordem de nome, no
topo da seção `## [Não lançado]` e apaga os arquivos; `-- --dry-run` mostra o
resultado sem gravar. O `changelog.d/README.md` não é fragmento.

## Ferramentas do catálogo único (MCP e Pergunte)

Cada grupo de ferramentas vive em `daemon/ferramentas/modulos/NN-assunto.js` e exporta
`{ definicoes, executores, argsDeTeste }`. `daemon/ferramentas/registro.js` descobre os
módulos pelo nome do arquivo e monta a lista publicada, os executores e os argumentos de
teste, nessa ordem — não existe lista central para editar. O mesmo catálogo alimenta o
conector MCP (`daemon/mcp-tools.js`) e o laço de ferramentas do Pergunte
(`daemon/pergunte-tools.js`, com bloco genérico e `DEFINICOES_PERGUNTE`). O prefixo `NN`
define a ordem publicada: escolha um número livre entre os vizinhos (dois PRs de
ferramentas diferentes acrescentam arquivos de nomes diferentes e não conflitam).
Ferramenta nova:

1. crie `daemon/ferramentas/modulos/NN-assunto.js` com a definição (nome, descrição,
   `inputSchema` e `outputSchema`), o executor e uma entrada em `argsDeTeste` para cada
   ferramenta do módulo;
2. crie `mcp/NN-assunto.md` com a linha da ferramenta na tabela (uma página por
   módulo, como em `mcp/`);
3. crie `daemon/ferramentas/modulos/NN-assunto.json` com os nomes publicados, na ordem
   do módulo (o snapshot que pega mudança acidental da lista, ao lado do módulo);
4. se a ferramenta não tiver bloco próprio no Pergunte, acrescente a projeção do bloco
   genérico em `daemon/pergunte-blocos.js` (colunas e linhas em centavos) e as chaves de
   texto em `locales/*/pergunte.json`;
5. acrescente o fragmento em `changelog.d/`.

`tests/mcp-tools.test.js` reprova módulo sem página ou sem snapshot, nome repetido,
ferramenta sem `argsDeTeste` e lista publicada diferente dos snapshots; os testes de
conformidade e de HTTP derivam a contagem de `TOOLS`, nunca de um número fixo.
`tests/pergunte-paridade.test.js` reprova ferramenta (ou schema de saída) que exista em
um canal e não no outro.

## Dados

Este repositório é público e **não carrega dado financeiro real**, nem em
fixture, nem em comentário, nem em mensagem de commit:

- Fixture nova é sintética desde o primeiro commit.
- Comentário descreve a regra ("a mesma despesa saía com dois valores"), não o
  caso real com os números. O hook `scripts/check-publicavel.js` recusa CPF/CNPJ
  válido, `.env`, banco `.sqlite` e valores com cara de medição em comentário.
- Captura de tela só pelo `tools/screenshots/generate.js`, que usa as fixtures
  públicas.

Instale os hooks com [prek](https://github.com/j178/prek) (`prek install`) ou
`pre-commit install`: eles rodam gitleaks, o guardião acima, lint e os testes
sem navegador (`test:fast`). Os de navegador ficam com o CI; rode
`npm run test:browser` antes do push quando mexer em `web/`.

## Atualizando o Actual Budget

O `@actual-app/api` do `package.json` e a imagem `actualbudget/actual-server` do
`compose.yaml` sobem **juntos**, na mesma versão
(`tests/compose-versoes.test.js`). O Dependabot ignora os dois; a troca é manual.

## Commits e PRs

Mensagem no imperativo, até 72 caracteres no título, uma mudança lógica por
commit. A descrição do PR diz o que o código faz agora.
