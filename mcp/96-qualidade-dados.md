# Ferramenta: qualidade_dados

| Ferramenta | O que devolve |
|---|---|
| `qualidade_dados` | Painel de integridade, completude e atualização: métricas explicáveis, cobertura medida e índice ponderado versionado |

- `de`/`ate` (`YYYY-MM-DD`) delimitam o período (padrão: os últimos 30 dias). `accountIds` restringe as
  métricas por conta; `metrics` escolhe as métricas publicadas, na ordem do índice; `includeExamples`
  acrescenta exemplos limitados por `exampleLimit` (1 a 10, padrão 5).
- Cada métrica traz `id`, `label`, `numerator`, `denominator`, `valuePct`, `weight`, `coverageState`,
  `coverageReason`, `definition`, `byCurrency`, `issuesCount`, `evidenceRefs` e, quando pedido,
  `examples`. `evidenceRefs` apontam a ferramenta de origem (`completude_importacao`,
  `auditoria_conciliacao`, `pendencias`, `insights`, `listar_contas`).
- Pesos da versão `qdi-1`: `import_completeness` 25, `reconciliation` 25, `categorization` 15,
  `transfer_integrity` 15, `freshness` 10 e `debt_cost_coverage` 10.
- `coverageState` é `complete` quando a métrica mediu toda a população aplicável, `partial` quando a
  fonte cobre só parte, `unavailable` quando a fonte não respondeu e `not_applicable` quando o
  denominador é zero. Denominador zero nunca vira 100% e fonte indisponível nunca vira zero.
- `scoreCoverage` é o peso com medição completa sobre o peso aplicável. `score` é a média ponderada só
  das métricas completas e fica `null` quando a cobertura é menor que 80% ou quando uma métrica crítica
  aplicável (`import_completeness` ou `reconciliation`) está indisponível; `scoreStatus` diz o motivo e
  `meta.scoreCriteria` lista os critérios não atendidos. Entre 80% e 100% de cobertura o score é
  publicado como `partial`, nunca como comparável ao índice completo.
- `import_completeness` fica `partial` quando o período começa antes do início da captura da fonte, tanto
  nas contagens da coleta quanto no caminho da conciliação; o que não foi capturado não conta como medido.
- `reconciliation` mede contas com transações comparáveis e saldo com evidência no corte. Conta sem
  fotografia de saldo, com fotografia defasada ou adiada sai do numerador e do denominador e deixa a
  métrica `partial` com o motivo; só divergência confirmada conta como falha.
- `transfer_integrity` filtra os pares vinculados por `de`/`ate` e lê as transferências pendentes na mesma
  janela pedida, em vez da janela curta do tick; assim um período histórico não fecha 100% por falta de dado.
  Pares vinculados são identificados pelo id do lançamento e da contraparte (duas transferências idênticas no
  mesmo dia contam separado) e as duas pernas de um par pendente já reconhecido contam uma vez; perna sem par
  conta sozinha. O par vinculado entre conta no orçamento e conta fora do orçamento usa o mesmo perímetro das pendências:
  conta pelo `transferId` e pelas contas do orçamento, não pela classificação do fluxo de caixa.
- `freshness` usa SLA de 2 dias para conta com Open Finance e 35 dias para conta manual; conta sem data
  comparável entra no denominador e rebaixa a métrica para `partial`.
- `debt_cost_coverage` reaproveita o custo do dinheiro de `insights`: prestações do extrato contam uma vez
  por competência/origem/conta e os juros por split ou correção automática também entram no numerador.
  A métrica respeita `accountIds`/`de`/`ate`; quando a fonte (janela fixa de 365 dias) não cobre o período
  ou a pendência não tem data, publica `partial` com o motivo em vez de misturar períodos.
  `coverageComplete=false` também publica a métrica como `partial`, com o valor medido, nunca como zero.
- `criticalIssues` resume as métricas críticas com estado, motivo, contagem e exemplos opcionais.
- Somente leitura: não sincroniza, não grava, não cria migration e respeita o orçamento da sessão.
