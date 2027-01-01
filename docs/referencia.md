# Referência

**Português** · [English](reference.en.md) · [Voltar ao README](../README.md)

Detalhes de operação do Actual+. Para instalar, atualizar e restaurar, veja o [README](../README.md#instalação).

## Uso

```bash
node sync.js --daemon          # processo longo: dorme até a próxima janela (é o que o Docker roda)
node sync.js                   # uma sincronização completa, agora
node sync.js --dry-run         # sem escrever nem enviar nada
```

Com o daemon no ar, os comandos abaixo viram **pedidos** para ele (atendidos em ~1 s); sem
daemon, rodam na hora. `--dry-run` é a exceção: roda na hora, mesmo com o daemon no ar e
com qualquer opção de força ou importação, e nunca enfileira pedido. No Docker, troque `node sync.js` por
`docker compose -f <seu arquivo> exec actualplus node sync.js`.

```bash
node sync.js --force                      # tudo, ignorando "nada mudou"
node sync.js --import-pluggy              # importa o que já foi coletado (sem pedir coleta)
node sync.js --import-account=<id>        # importa só uma conta já ligada à Pluggy
node sync.js --force-actual-sync          # bank sync completo do Actual
node sync.js --force-morning-email        # agenda do dia (idem: -daily-, -weekly-, -monthly-,
node sync.js --force-big4-email           #   -big4-, -monthly-spending, -budget-)
node sync.js --monthly-email-of=AAAA-MM   # executivo de um mês passado
```

As mesmas ações ficam na interface: botão de sincronizar no topo, sincronização por conta
em Contas e **Reenviar** um e-mail em Sobre. O e-mail forçado é gerado de novo com os dados
de agora e não conta como o envio agendado do dia; se não sair (falha de envio, SMTP ausente
ou canal desligado em Notificações), o comando termina com código 1.

## Configuração

**Tudo se configura pela página `/configuracao`**, gravada em
`~/.cache/actualplus/parameters.json` (modo 0600). A senha criada no primeiro
acesso fica em `frontend-credentials.json`, no mesmo diretório, também em modo 0600. A referência de cada parâmetro está em
[PARAMETERS.md](../PARAMETERS.md), gerado do schema.

Em **Contas e categorias → Categorias de viagens a trabalho**, escolha uma categoria de receita
para as diárias e uma de despesa para os gastos e reembolsos. Com ambas escolhidas, o Executivo
mensal mostra, nos meses com movimento, as diárias, os reembolsos, o gasto bruto e o saldo
(diárias + reembolsos − gasto bruto), além do saldo acumulado de janeiro ao mês do e-mail.

O `.env` guarda só **9 variáveis de bootstrap** — o caminho de recuperação: se o
`parameters.json` sumir ou ficar inválido, o daemon sobe assim mesmo e serve a página que
conserta o resto.

```ini
TZ=America/Sao_Paulo         # opcional para comandos avulsos; o daemon usa Brasília
ACTUALPLUS_CACHE_DIR=        # opcional; onde mora o parameters.json

FRONTEND_ENABLE=1            # serve a interface (e a própria página de configuração)
FRONTEND_HOST=0.0.0.0
FRONTEND_PORT=8765
FRONTEND_PASSWORD_HASH=      # opcional; sem hash, primeiro login com a senha inicial do log exige troca
FRONTEND_TRUST_PROXY=0       # 1 atrás de proxy reverso (nos compose é fixo em 1)

AB_DATA_DIR=                 # opcional; cache do SDK do Actual
AB_DIRECT_DB_PATH=           # opcional; SQL direto no db.sqlite
```

### Roteamento de notificações

Relatórios: `email` ou `off`. Erros: `pushover`, `email`, `both` ou `off`. Em **Avisos › Notificações**.

| Parâmetro | Quando | Padrão |
|---|---|---|
| `notify.errors` | Falhas do Actual Budget | `pushover` |
| `notify.morning` · `notify.daily` | 1×/dia (manhã · noite) | `email` |
| `notify.weekly` | Última janela do primeiro dia útil após a semana fechar (domingo a sábado) | `email` |
| `notify.monthly` · `big4` · `spending` · `budget` | Última janela do primeiro dia útil do mês; sobre o mês fechado, exceto `budget`, que projeta a partir do envio | `email` |
| `notify.annual` | Última janela de sincronização do segundo dia útil do ano; cobre o ano anterior fechado | `email` |

Em **Configurações → Avisos**, você pode ativar ou desativar a Revisão anual. Para enviar a revisão do último ano fechado, use **Sobre → Revisão anual → Reenviar**. **Sobre** mostra o último envio. Uma edição automática que falhar volta à fila na próxima sincronização completa. O bloco de viagens a trabalho aparece quando as duas categorias estão configuradas e houve movimento no ano.

Os dois envios cobrem de 1º de janeiro a 31 de dezembro e usam os meses observados na tabela, nos totais e na Leitura do ano. A leitura agrupa meses consecutivos pelo sinal do resultado e do caixa, com os valores de cada mês e as variações nas transições. A tabela mensal inclui o caixa depois dos aportes e do principal. Meses anteriores ao início do histórico ficam indisponíveis. O orçamento mostra a cobertura e o placar de receita e de despesa separadamente e concilia os realizados com os valores do resultado anual. Se faltar a decomposição, a diferença fica indicada. A dívida na renda usa a mediana dos três meses anteriores, inclusive do ano anterior, e indica os meses sem base positiva. A folha soma os créditos conciliados pela data de pagamento. As referências de salário fixo usam a competência, e o ganho real exige que elas coincidam com a janela de 12 meses do IPCA disponível. Quando falta uma abertura verificável, a variação patrimonial identifica quais fechamentos pôde comparar.

A evolução do fixo começa na primeira competência comparável. Gratificações temporárias ficam fora do bruto fixo quando uma folha normal próxima confirma as mesmas rubricas fixas e os mesmos valores. Quando faltam rubricas habituais, não é possível isolar o fixo ou a folha é afetada por férias, a Revisão informa o motivo da exclusão. A comparação do bruto ao crédito mostra seu próprio período e indica quando os descontos e o crédito da parcela temporária não podem ser separados. Essas parcelas continuam no recebido pela data do crédito.

O **Web Push** (`webpush.enable`) é um canal à parte: transações novas e alertas que pedem
ação vão por ele, com o Pushover como reserva quando nenhum aparelho recebe. Erros nunca
vão por Web Push. As chaves VAPID saem de `node sync.js --generate-vapid`.

### Open Finance na página Contas

- **Perfil financeiro** — cheque especial e limites de cartão vêm do banco; `Automático` usa o
  fato reportado e só recorre ao valor digitado quando o banco não informa, `Manual` força o
  digitado.
- **Faturas** — o painel de cada cartão separa o limite em uso (razão inteiro) da fatura em
  aberto (ciclo corrente mais a fatura fechada mais recente).
- **Dívidas** — um cartão por conta de empréstimo, com os dados do contrato registrados a
  partir do extrato (`scripts/divida-extrato.js`). Dívida fora da Pluggy sem lançamento há
  mais de 35 dias ganha o selo `desatualizada`.
  - **Condições do contrato** — empréstimo sem extrato e sem contrato da Pluggy ganha o botão
    "Condições do contrato" no cartão: tipo (sem correção, prefixado, índice ou índice + taxa),
    taxa ao mês ou ao ano, índice (IPCA, INPC, CDI com % do CDI, TR, Poupança ou Selic), dia da
    data-base e se a deflação reduz o saldo (padrão: não, índice negativo conta como 0). "Calcular a
    taxa pela parcela" deduz a taxa mensal pela tabela Price (valor contratado, parcela e número de
    parcelas). A cada data-base o daemon lança no razão da conta uma correção (juros compostos, pro
    rata die, mais o índice do mês anterior; CDI e Selic acumulados dia a dia) na categoria
    "💸 Juros e encargos de crédito", com a conta como favorecido e o cálculo na nota, e avisa por
    push. Sem retroatividade: o primeiro período começa quando as condições são salvas, e mudar as
    condições fecha o período corrente pro rata com as condições antigas. Índice ainda não
    divulgado adia o lançamento, que sai com a data da data-base. Lançamento apagado não é
    recriado. O cartão mostra as condições e a próxima correção (estimativa com o último índice
    conhecido); conta "sem correção" não ganha o selo `desatualizada`. Estado em
    `actualplus.sqlite`; API autenticada em `GET`/`PUT /api/condicoes-divida`.
  - **Juros e principal pelo extrato do contrato** — em empréstimo com extrato registrado, os
    juros e a mora vêm da prestação que casa com o pagamento (vencimento e valor); as parcelas
    agendadas são projetadas com os da prestação a vencer. A opção fica no cartão da dívida (ligada
    por padrão quando o extrato traz juros por prestação). Pagamentos já feitos só são divididos
    pelo botão "Dividir pagamentos já feitos", depois da pré-visualização.
  - **Juros e principal no pagamento** — com a opção ligada nas condições (padrão: só no
    prefixado, como a parcela Price), o daemon divide cada pagamento novo transferido de conta do
    orçamento para a dívida fora do orçamento: os juros lançados desde o pagamento anterior,
    limitados ao valor pago, vão para "💸 Juros e encargos de crédito" e o resto segue como
    transferência. Pagamento já dividido, conciliado, categorizado ou anterior à ativação não é
    tocado. Na API, `separarJuros` no `PUT /api/condicoes-divida`.
- **Consentimentos** — a saúde de cada instituição fica visível, com link de reconexão.
  Contas do orçamento ainda não cadastradas aparecem com um papel sugerido; a confirmação
  é sempre manual.
- **Identidade** — o CPF/CNPJ do titular, usado para reconhecer autotransferências, é
  proposto mascarado e nunca trafega em texto puro.

## Agendamento

O daemon dorme até a próxima janela, com 1–9 min de variação aleatória:

| Janela | Hora | O que roda |
|---|---|---|
| Manhã | 07h | Importa o extrato do Actual Budget → agenda do dia |
| Tarde | 13h | Importa o extrato do Actual Budget → alertas se algo mudou |
| Vespertina | 19h | Importa o extrato do Actual Budget → alertas se algo mudou |
| Noite | 22h | Importa o extrato do Actual Budget → resumo diário e, quando devidos, resumo semanal e relatórios mensais |

O resumo diário sai na última janela configurada em `daemon.syncWindows` (`22h` no padrão).

Edições pendentes do semanal e dos mensais são retomadas na próxima sincronização completa. Se a
importação de alguma conta falhar, a edição espera até a última janela do dia seguinte ao vencimento e
então sai com os dados que há. Na atualização do app, só a edição vencida mais recente de cada relatório
fica pendente.

- **Sincronização leve** — de hora em hora das 8h às 18h (`daemon.lightSyncWindows`): só bank
  sync, autotransferência e Web Push de transações novas. Sem e-mail, sem LLM.
- **Silêncio noturno** — entre 00h e 06h nenhuma janela agendada importa o extrato.
- **Sem internet** — o ciclo é pulado sem gravar estado e tenta de novo em 2, 5, 10 e 15 min.

## Segurança e backup

- **Acesso** — uma senha (hash scrypt em `frontend-credentials.json`; o `FRONTEND_PASSWORD_HASH`
  no `.env` é opcional e tem precedência). As sessões duram `frontend.sessionDays` (7
  dias, renovadas com o uso) e ficam no servidor guardadas por hash. Em **Sobre** há **Sair
  deste aparelho** (apaga também o cache offline) e **Encerrar todas as sessões** (aparelho
  perdido). Trocar a senha encerra todas.
- **Proxy** — atrás de Caddy, nginx ou Tailscale, ligue `FRONTEND_TRUST_PROXY=1` para o limite de
  tentativas de login valer por cliente e o cookie ganhar `Secure`. Deixe `0` se a porta 8765
  for alcançável sem proxy. Nos compose o valor é fixo em 1; não exponha a 8765 sem proxy. Há
  também um teto global de 30 tentativas a cada 15 min.
- **Escritas** só aceitam requisições da própria origem (defesa de CSRF), e a CSP não permite
  script inline.
- **Credenciais** ficam no `parameters.json` (0600) e nunca voltam ao navegador. O
  bank sync importa o que já foi coletado pelo Actual/Pluggy; a coleta manual é pedida no Passport.
- **Backup** — depois de cada ciclo bom, uma vez por dia, o daemon copia o estado que um sync
  não reconstrói (configuração, estado, faturas, contratos de dívida, perfis) para
  `backups/AAAA-MM-DD/` dentro do diretório de estado, guardando 7 dias. Sessões, tokens de
  acesso (captura e MCP) e a antiga sessão do portal ficam de fora. As cópias do orçamento que a automação de regras
  e os scripts de manutenção fazem antes de escrever são apagadas depois de 30 dias (dos scripts,
  ficam sempre as 3 mais recentes). O orçamento em si é do Actual Budget: faça backup do volume
  `actual-data` (ou do diretório de dados do servidor) pelo seu processo de sempre.
- **Credenciais no backup** — a cópia diária do `parameters.json` sai sem o valor dos campos
  secretos (marcados com 🔒 em [PARAMETERS.md](../PARAMETERS.md)); `_credenciaisRemovidas` lista
  quais havia. Para restaurar sem apagar as credenciais que o arquivo atual ainda tem, rode
  `node scripts/restaurar-parametros.js <diretório de estado>/backups/AAAA-MM-DD/parameters.json`
  e reinicie o daemon (copiar o arquivo por cima apaga as atuais). O script não lê nem altera o
  `.env`. O que faltar aparece em Configuração, onde se preenche.
  Se o destino ou o par público de uma credencial atual (servidor, orçamento e nome dele; URL da IA;
  chave pública do Web Push; servidor e usuário SMTP; client ID da Pluggy) diferir entre a cópia e o
  arquivo atual, o script não grava nada e lista os campos. Escolha com `--par=atual` (destino e
  credenciais do arquivo atual) ou `--par=copia` (destino da cópia, credenciais em branco); a escolha
  vale para todos os pares listados. O ID do orçamento não vai para o backup: se a cópia o tinha, não
  dá para comparar, e a escolha é sempre pedida quando há credencial atual do Actual.
- **Backup sem a configuração** — se o `parameters.json` não puder ser copiado, o backup leva só o
  banco, Configuração mostra o motivo e a última cópia boa é mantida (no máximo um diretório além dos
  7). Corrigido o arquivo, a rodada seguinte completa o backup do dia.
- **Auto-reparo do SDK** (`actual.sdkAutoRepair`, desligado por padrão) — quando o servidor
  Actual sobe de versão, instala a versão correspondente do `@actual-app/api` e reinicia. Baixa
  código do npm sem revisão e não funciona na imagem Docker (veja [Atualizar](../README.md#atualizar)); o caminho normal é atualizar o
  Actual+ e o servidor juntos.

Vulnerabilidades: veja [SECURITY.md](../SECURITY.md).

## Arquitetura

Node.js CommonJS, sem build. `sync.js` (CLI) → `orchestration/pipeline.js` (só encadeia fases)
→ módulos por propósito:

```
actualplus/
├── sync.js              # CLI: flags, pedido ao daemon ou execução direta, métricas
├── orchestration/       # pipeline declarativo (PHASES) — sem cálculo
├── config/              # schema (validação, defaults, formulário), projeção e editor
├── lib/                 # bootstrap, estado, gates, locks, datas, formatação, backup
├── actual/              # SDK + SQLite: fluxo, agendamentos, pilares, projeção, contas, dívidas…
│   └── import-rules/    # automação supervisionada de regras de importação
├── integrations/
│   ├── llm/             # Anthropic, OpenAI, DeepSeek e LLM local compatível
│   ├── webpush/         # Web Push (RFC 8291/8292) sobre node:crypto
│   └── notify.js        # corpo dos pushes e envio pelo Pushover
├── pluggy/              # leitura pela API oficial da Pluggy e utilitários de catálogo
├── daemon/              # loop, agenda, pedidos, servidor HTTP (tabela ROUTES) e sessões
├── db/migrations/       # esquema do banco da aplicação, em ordem
├── email/               # HTML dos relatórios, gráficos e SMTP
├── web/                 # frontend sem framework (PWA)
├── prompts/             # prompts das leituras dos e-mails e regras de domínio comuns
├── vendor/              # Chart.js e plugins, versões e hashes em VERSIONS.json
├── tools/screenshots/   # gera as capturas do README e do site com dados sintéticos
└── tests/               # node:test — SQLite em memória e navegador (Chromium/WebKit)
```

### Regras de lint

O `npm run lint` roda o oxlint e uma catraca própria (`scripts/lint/ap-plugin.mjs` + `scripts/lint-baseline.json`) com oito regras para padrões que a história mostra virarem defeito: **catch-mudo** (erro capturado sem uso: trate ou registre com `warn(errMsg(e))` de `lib/utils.js`, ou `console.warn` no navegador); **innerhtml** (página troca o DOM direto: preserve o foco com `setMonthNavHtml`, `_syncCard` ou `_focusPage`); **relogio** (`new Date()`/`todayMonth()` direto: receba `now`/`hoje` por parâmetro e derive com `dates.monthKey`/`dates.isoDate`, ou use `currentMonth`/`currentToday` do payload no navegador); **por-nome** (casar ou indexar por nome: use o `id` estável em `Map`); **dia-utc** (`toISOString().slice()` e `new Date(texto)`: use `isoDate`/`parseIso`/`addDays` de `lib/dates.js`, ou `Fmt.fmtDayMonth`/`fmtDayHeader`); **escrita-direta** (`writeFile*` direto: use `saveState`, `saveParameters`, `documents.gravar`, `writeCredentials` ou tmp + `renameSync`); **mapa-objeto** (objeto literal como mapa: use `new Map()` ou `Object.create(null)` para chave de dado); e **html-sem-escape** (dado cru em HTML: use `esc()` de `web/components.js` ou `escapeHtml()` de `lib/localized-template.js`). As ocorrências herdadas estão congeladas por arquivo e regra: arquivo que piora reprova, arquivo novo entra limpo e quem melhora baixa o número com `node scripts/lint-catraca.js --update`. Exceção pontual só com `// ap-lint-disable-next-line <regra> -- motivo` (ou `ap-lint-disable-line`), e exceção sem motivo ou sem uso reprova.

Estado em `~/.cache/actualplus/` (no Docker, `/data`):

| Arquivo | Conteúdo |
|---|---|
| `parameters.json` | Configuração (0600), editada em `/configuracao` |
| `actualplus.sqlite` | Banco da aplicação (0600). Não se reconstroem: estado das execuções, sessões da interface (hash do token), preferências, inscrições de push, contratos e condições de dívida, holerites, campos manuais do IRPF, extrato do FGTS, projeções emitidas e ocorrências de agendamentos. Também guarda conector MCP, captura, sugestões do LLM, faturas, empréstimos, guarda de saldo, parcelas, investimentos, perfil financeiro, identidade, consentimentos, reconciliação, indicadores e feriados. Os JSON de instalações anteriores são importados uma vez e deixam de ser lidos |
| demais `*.json` | Notificações e outros estados do daemon |
| `backups/` | Cópia diária do que não se reconstrói (7 dias) |
| `actual-budget/` | Cache local do SDK do Actual |

| Dependência | Uso |
|---|---|
| `@actual-app/api` | SDK do Actual Budget |
| `better-sqlite3` | Banco da aplicação e leitura direta do SQLite do orçamento |
| `nodemailer` | Envio dos relatórios por SMTP |
| `playwright` | Gráficos dos e-mails (e testes de interface) |
| `adm-zip` | Pacote de exportação na migração para o modo Envelope |

<details>
<summary><strong>Saída estruturada (stdout)</strong> — para integrar com outros sistemas</summary>

O `stdout` emite linhas parseáveis; os logs de progresso vão para o `stderr`.

| Linha | Significado |
|---|---|
| `STATUS:OK` | Sync concluído |
| `STATUS:FAIL:<código>` | Erro fatal (código do erro, nome da exceção ou motivo curto em texto, como `email não configurado`) |
| `STATUS:LOCKED` | Outro sync em execução |
| `STATUS:QUEUED:<tipo>` | Trigger enfileirado para o daemon |
| `STATUS:OFFLINE` | Tick pulado por falta de rede; novo probe em 2–15min |
| `AB_FAIL:<conta>` | Conta AB que falhou no bank sync (não fatal) |
| `STALE_ACCOUNT:<conta>` | Conta sem transações nos últimos 5 dias |
| `STALE_DEBT:<conta>:<data>` | Dívida fora da Pluggy sem lançamento há mais de 35 dias (`nenhum` se nunca lançada) |
| `BALANCE_NEGATIVE:<conta>:<valor>` | Conta com saldo negativo |
| `OVERDRAFT:<conta>:<valor>:<pct>/<limite>` | Cheque especial em uso |
| `CREDIT_CARD:<conta>:<valor>` | Limite de cartão em uso |
| `SCHEDULE_DUE:<nome>:<valor>` · `SCHEDULE_INCOME:…` | Pagamento (ou receita) agendado para hoje |
| `OVERDUE_SCHEDULE:<nome>:<valor>:<N>d_atraso` | Agendamento atrasado e não pago |
| `DAY_TOTAL:<resumo>` | Total de transações do dia |
| `DAY_CAT:<categoria>:<valor>` | Despesas do dia por categoria |
| `UNCATEGORIZED:<sugestões>` | Sugestões de categoria via IA |
| `ATYPICAL:<categoria>:<valor> (média <média>)` | Compra fora do padrão da categoria |
| `NET_WORTH:<atual>:delta <d> (<pct>)` | Variação de patrimônio vs mês anterior |
| `RESERVE:<atual>m/<alvo>m:<valor>/<alvo_R$>:<ok\|incompleta>` | Saúde da reserva de emergência |
| `FIXED_RATIO:<pct>%:<status>` | Despesa fixa sobre a receita |
| `GOAL:<pct>%:<atual>/<meta>` · `GOAL_SAVINGS:…` | Progresso das metas de investimento e poupança |
| `INCOME_TARGET:<meta>:realized:<realizado>:gap:<falta>` | Receita do mês contra a meta |
| `SUBSCRIPTIONS:<n>:<total>/mês` | Pagamentos recorrentes detectados |
| `LOAN:<conta>:<valor>` | Saldo de conta de empréstimo |
| `SAVINGS_RATE:<pct>%` | Taxa de poupança = aportes / receita-base do mês; no mês em andamento, a base inclui a receita orçada e a agendada |
| `DAILY_BUDGET:<valor>/dia por <N>d` | Folga diária restante |
| `DAILY_BUDGET_SHORT:<valor> até <data>` | Sem folga até o salário: quanto falta |
| `DEBT_TIMELINE:<nome>:<R$/mês>:<Nx>:<total>:<data_fim>` | Dívida com prazo definido |
| `CASH_FLOW_PIVOT:<nome>:<Nm>:+<R$/mês>` | Dívida grande terminando em ≤12 meses |
| `METRIC:<nome>:<valor>` | Métricas de execução (duração, tokens, retries) |

</details>

<details>
<summary><strong>Modo Envelope e diagnóstico do orçamento</strong></summary>

O Actual+ lê se o orçamento está em **Tracking** ou **Envelope** e falha fechado quando o
snapshot Envelope não está disponível. `/api/health` (sem login) informa só o modo e se a
tabela existe; `/api/diagnostics` (com login) mostra idade do snapshot e contadores, sem
nomes de favorecidos ou transações.

Para avaliar uma troca de modo numa cópia do orçamento, sem baixar nem alterar nada:

```bash
node scripts/audit-envelope-readiness.js [--json]
```

A troca em si usa `npm run envelope:migrate` (`-- help` lista os comandos, na ordem da troca):
dry-run por padrão, só em cópia com Sync ID distinto, com backup, cenários de aceitação e
rollback. Nunca troque o modo editando o SQLite.

</details>
