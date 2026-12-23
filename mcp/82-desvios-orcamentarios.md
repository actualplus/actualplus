# Ferramenta: analise_desvios_orcamentarios

| Ferramenta | O que devolve |
|---|---|
| `analise_desvios_orcamentarios` | Os desvios do orçamento do mês por categoria, grupo, pilar ou total, reconciliados com o Plano, com ranking de excessos e de saldos favoráveis |

É uma ferramenta própria porque `comparar_orcado_previsto_realizado` compara a janela
de caixa mês a mês, sem categoria, grupo nem pilar; estendê-la criaria um segundo
motor dentro dela. Esta lê o que o `plano` já montou (mesmo escopo e corte da tela, mesmo
vínculo categoria → pilar de `actual/categoria-pilar.js`) e só decompõe a diferença.
Somente leitura.

## Fórmulas

Despesa, por categoria (em centavos, convertido para reais na saída):

- `desvio = realizado − orçado`
- `excesso = max(0, desvio)` e `favoravel = max(0, −desvio)`
- `líquido = excesso bruto − favorável bruto` (igual ao desvio quando todas as categorias têm desvio)
- `desvioPct = desvio / orçado × 100`, sem arredondar; `null` com orçado 0
- Estorno entra líquido: realizado negativo é favorável.

Receita (convenção própria, no total): `desvio = recebido − orçado`; `favoravel = max(0, desvio)`;
`desfavoravel = max(0, −desvio)`. O ranking de receitas é separado do de despesas.

Grupo e pilar somam os excessos e favoráveis **das categorias** (brutos), não o desvio do grupo.

## Ausente não é zero

- Orçado não gravado: `desvio`, `excesso` e `favoravel` vêm `null`, `estado: sem_orcamento`,
  `motivo: orcamento_ausente`; a categoria fica fora do excesso e `cobertura.parcial` é `true`.
- Orçado 0: não divide (`desvioPct: null`). A fonte não distingue zero gravado de orçamento não gravado;
  o gasto conta como excesso, com `estado: sem_orcamento` e `motivo: orcado_zero_ou_nao_gravado`.
- Realizado indisponível: `estado: indisponivel`, desvio `null`.
- Envelope com snapshot indisponível (`budgetSemantics.available: false`): o orçado de cada categoria é
  desconhecido; `orcado`, `desvio`, `excesso`, `favoravel` e `desvioPct` vêm `null`, `estado: indisponivel`,
  `motivo: snapshot_indisponivel`, a resposta traz `disponivel: false` e `motivo: snapshot_indisponivel`,
  `cobertura.parcial: true` com o mesmo motivo, e nenhum gasto realizado vira excesso contra zero. O
  `budgeted: 0` normalizado do relatório do Plano não é alterado.
- Categoria sem pilar aparece com `pilar: null` e `vinculo.motivo: categoria_fora_dos_pilares`;
  no agrupamento por pilar, vai para `sem_pilar`.

## Reconciliação e ranking

- `reconciliacao`: orçado e realizado do agrupamento contra os blocos Fixos, Gasto livre e Outros do
  plano, com `residual` (zero esperado; diferente de zero, como categoria oculta, é parte não explicada).
- `rows` vêm ordenadas por `excesso` (padrão) ou `favoravel` (`ordenar`), maior primeiro, paginadas por
  `limit` e `cursor` assinado. `participacaoExcessoPct` e `participacaoFavoravelPct` usam o universo
  elegível completo, não a página.
- `totais`, `contagens` e `cobertura` valem antes dos filtros; `escopo.filtros` traz os filtros aplicados
  (`categoria`, `grupo`, `pilar`, `estado`, `valorMinimo`). `filtrado` conta e soma exatamente as linhas
  agrupadas que sobrevivem a todos os filtros de escopo e de ranking (`estado` e `valorMinimo`), antes da
  paginação, preservando as bases comparáveis; sem linhas restantes, os totais monetários ficam `null`.
- A saída traz moeda, mês, `dataCorte`, `modo` (tracking ou envelope), escopo e cobertura.

## Fechamento projetado por categoria

Use `incluirProjecao: true` com `agrupar: "categoria"` (padrão). A opção acrescenta
`rows[].projecao` e um resumo `projecao`. O ranking, os filtros e os totais usam o
realizado e o orçado do contrato original. Use a mesma opção ao avançar o cursor.

- `referencia` é a data de corte inclusiva. No mês corrente, `metodo: projecao_canonica`
  usa a leitura atual da Projeção. Em mês fechado, `realizado_mes_fechado` usa o realizado
  final e zera as parcelas futuras.
- `realizadoNoCorte` vem do Plano. `agendamentosPendentes` contém as ocorrências ainda por
  materializar no mês, inclusive as vencidas que a Projeção coloca nesse mês.
  `lancamentosFuturos` contém os lançamentos após o corte até o fim do mês, inclusive os
  vinculados a uma ocorrência já materializada. Os fatos projetados vêm do caixa BRL de
  contas abertas e on-budget.
- `estimativaRestante` é apenas o saldo atribuível da estimativa canônica da categoria
  após reconciliar os fatos. `projetado` soma o realizado, os dois tipos de compromisso
  e a estimativa restante em centavos. `desvioProjetado` subtrai o `orcado`, que fica
  `null` quando ausente ou indisponível. Um zero comprovado entra na subtração.
- `cobertura` e `motivo` indicam se o cálculo é completo, parcial ou indisponível.
  Com fatos disponíveis e estimativa desconhecida, `projetado` e `desvioProjetado`
  descrevem o subtotal conhecido. Se a composição canônica divergir, `residualCanonico`
  informa a diferença assinada entre o canônico e o subtotal. Sem fonte compatível ou sem
  categoria na fonte, os componentes futuros e o projetado ficam `null`.
- O resumo considera o universo antes dos filtros e da paginação. `semCategoria` é a
  despesa que a Projeção agrupa sem uma categoria visível. `foraDasLinhas` informa o valor
  líquido e a quantidade de categorias projetadas sem linha elegível no Plano.
  `linhasIncompletas` conta as linhas com cobertura parcial ou indisponível.

## Orçado atual contra o primeiro registro do mês

```json
{"name":"analise_desvios_orcamentarios","arguments":{"mes":"2026-06","incluirRevisao":true}}
```

Use `incluirRevisao: true` com `agrupar: "categoria"` (padrão). A base é o **primeiro registro do mês**: a
primeira projeção válida que o app guardou para o orçamento da sessão, com o orçado de cada categoria. Não é
o orçamento aprovado, e há só dois pontos (o registro e o orçado de agora): revisões intermediárias não
são guardadas. A consulta só lê; nunca grava, emite nem migra o registro. O ranking, os filtros e os totais
originais não mudam. Use a mesma opção ao avançar o cursor.

Com `budgetId` configurado, vale o registro gravado com ele. Configurado só por nome, o registro do mês é
gravado e lido pelo id do grupo do orçamento, nunca pelo nome: um orçamento recriado com o mesmo nome não
herda o do antigo. Sem grupo resolvido (nenhuma cópia local com o nome e o id), a captura não grava e avisa.
Também vale o registro antigo sem id, desde que todas as categorias dele (fora as sintéticas da Projeção)
existam no orçamento atual, contando as excluídas, e ao menos uma não seja das categorias iniciais que todo
orçamento novo do Actual traz. Havendo os dois, vale o de emissão mais antiga.

Cada linha traz, em reais (calculados em centavos):

- `orcadoRegistrado` e `orcadoAtual`;
- `revisao = orcadoAtual − orcadoRegistrado`;
- `desvioContraRegistrado = realizado − orcadoRegistrado`, igual a `desvio` (atual) `+ revisao`;
- `motivoRevisao`: `null` quando tudo se compara. `registrado_zero_ou_nao_gravado` (registrado 0 e atual
  diferente de 0) mantém a conta, mas a revisão pode ser só o orçamento preenchido depois do registro.
  Registrado 0 e atual 0 fica sem motivo.

`revisaoOrcamento` considera o universo antes dos filtros e da paginação:

- `fonte`: `emitidoEm`, `asOf`, `origem` (`opening` ou `mid-month`) e `versao` do registro. Com `mid-month`,
  `aviso` diz que revisões anteriores ao registro não aparecem.
- `totais.orcadoRegistrado` soma o registrado conhecido, inclusive das categorias que saíram.
  `totais.comparavel` soma só as categorias com registrado, atual e realizado, e nele a identidade fecha.
  `totais.comparavel.revisaoRegistradoZero` é a parcela de `totais.comparavel.revisao` vinda das linhas
  `registrado_zero_ou_nao_gravado`; a diferença entre as duas é a revisão que parte de valor registrado.
- `contagens` (`categorias`, `comparaveis`, `semComparacao`, `registradoZeroOuNaoGravado`,
  `ausentesSemMovimento`, `somenteNoRegistro`) e `cobertura`. `registradoZeroOuNaoGravado` conta todas as
  linhas marcadas, mesmo as sem realizado. `ausentesSemMovimento` são as ausentes no registro com orçado
  atual 0 e realizado 0: ficam `null` com motivo, fora de `semComparacao`, sem tornar a cobertura parcial.
  `cobertura.motivo` é `categorias_sem_comparacao` ou, sem categorias a comparar de fora,
  `registrado_zero_ou_nao_gravado`.
- `somenteNoRegistro`: categorias de despesa do registro, com orçado diferente de zero, que não têm linha no
  Plano (removidas, ocultas ou fora das linhas atuais), por ID. Em Tracking, a categoria visível zerada e sem
  movimento segue no Plano e recebe a revisão na própria linha.

Sem comparação, os valores são `null`, nunca zero. No bloco inteiro (`disponivel: false` e `motivo`):
`sem_registro`, `registro_de_ausencia` (a projeção do mês não pôde ser registrada), `versao_nao_suportada`,
`modo_indisponivel`, `modo_diferente`, `envelope_sem_orcado_no_registro` (o registro de Envelope não guarda
orçado), `mes_fora_do_registro`, `mes_sem_orcamento_no_registro`, `orcamento_ambiguo` (o nome configurado é de
mais de um orçamento), `registro_sem_prova` (orçamento configurado por nome, sem projeção do grupo no mês, e o
registro antigo sem id não tem prova: é de outro orçamento, só tem categorias iniciais ou é uma ausência sem
outro registro ao lado), `fonte_indisponivel`,
`mes_futuro_sem_realizado` e `mes_sem_plano_calculado`. Na linha: `categoria_sem_id`,
`categoria_ausente_no_registro` (criada depois, ou sem valor nem orçado quando o registro foi feito),
`orcado_atual_ausente`, `snapshot_indisponivel` e `realizado_indisponivel`.

O registro guarda zero tanto para o zero gravado quanto para a categoria sem orçamento num mês orçado, como o
orçado do Plano em Tracking.

## Histórico de mudanças do orçamento

```json
{"name":"analise_desvios_orcamentarios","arguments":{"mes":"2026-06","incluirHistorico":true}}
```

Use `incluirHistorico: true` com `agrupar: "categoria"` (padrão). A fonte são as observações que o app grava
quando o orçamento muda, por orçamento, modo, mês e categoria. A consulta só lê: nunca captura, grava nem
migra. O ranking, os filtros e os totais originais não mudam. Use a mesma opção ao avançar o cursor.

A série é a do `budgetId` configurado; por nome, a do grupo resolvido. Série de outro modo não é misturada.

Cada linha traz `historicoOrcamento`, em reais (calculados em centavos):

- `primeiroValor`: o primeiro valor **observado**, não o orçamento original nem o aprovado. É `null` se a
  categoria ainda não tinha valor quando a captura começou;
- `valorRegistrado` (o último observado) e `orcadoAtual` (o da linha);
- `mudancas`: quantas vezes o valor mudou. De ausente (`null`) para 0 não conta;
- `revisoes`: as 10 mais recentes, em ordem, com `observadoEm`, `valorAnterior`, `valorNovo`, `diferenca` e
  `motivoDiferenca` (`valor_ausente` quando um dos lados é `null`); `revisoesOmitidas` conta as anteriores;
- `motivo`: `categoria_sem_id`, `sem_registro_da_categoria` (nada se sabe, `mudancas` é `null`) ou o do bloco;
- `motivoDivergencia`: `valor_registrado_difere_do_atual` (os dois valores são informados, sem escolher),
  `registrado_ausente_no_plano_zero` (último registro `null` e 0 no Plano, que não distingue os dois: não é
  divergência de valor) ou `orcado_atual_indisponivel` (nada a comparar).

`observadoEm` é a data e hora da observação, não a da edição; mudanças entre duas observações aparecem
como uma.

O resumo `historicoOrcamento` considera o universo antes dos filtros e da paginação:

- `inicioCaptura`, `modo`, `moeda` e `aviso`;
- `contagens`: `categorias`, `comMudanca`, `comparaveis` (primeiro e último conhecidos), `semComparacao`,
  `semRegistro`, `divergentes` (só `valor_registrado_difere_do_atual`), `orcadoAtualIndisponivel`,
  `excluidas` (categorias de despesa excluídas com valor diferente de zero em algum registro; sem cadastro,
  o tipo é desconhecido e a categoria conta), `foraDasLinhas` (categorias de despesa vivas, com valor na
  série, sem linha no Plano, como as ocultas), `foraDasLinhasComMudanca` e `foraDasLinhasSemComparacao`
  (das que mudaram, as sem primeiro ou último valor);
- `somaDasDiferencas`: soma de `valorRegistrado − primeiroValor` das comparáveis; `null` sem nenhuma.
  Excluídas e fora das linhas não entram;
- `somaDasDiferencasForaDasLinhas`: a mesma conta, em separado, das comparáveis fora das linhas que
  mudaram; `null` sem nenhuma;
- `mudaramSemLinha`: em Envelope o Plano omite a categoria visível com alocado, saldo trazido e realizado
  zero. Se ela tem registro no mês, entra nas contagens e em `somaDasDiferencas`, sem criar linha; as que
  mudaram aparecem aqui com `categoriaId`, `primeiroValor`, `valorRegistrado` e `mudancas`, até 20.
  `mudaramSemLinhaOmitidas` conta as demais;
- `cobertura`: `parcial`, `motivo` e `motivos`: `captura_apos_inicio_do_mes` (captura iniciada depois do dia 1
  do mês, no fuso do app), `categorias_sem_registro`, `categorias_sem_comparacao`,
  `categorias_fora_das_linhas`.

Sem histórico, `disponivel: false` e `motivo`, com os valores `null`: `sem_captura`, `mes_sem_registro`,
`orcamento_ambiguo`, `orcamento_nao_resolvido`, `historico_sem_tabela`, `banco_indisponivel`,
`fonte_indisponivel`, `modo_indisponivel`, `mes_anterior_ao_envelope` (mês anterior a `actual.envelopeDesde`: o
Plano o lê sem alocação e a série guarda o valor gravado), `mes_futuro_sem_realizado` e
`mes_sem_plano_calculado`.

Limite: com o banco do orçamento aberto por caminho direto (`AB_DIRECT_DB_PATH`) fora de `dataDir` e o
orçamento configurado por nome, a captura usa o grupo do arquivo aberto e a consulta o procura em `dataDir`:
a série existe, mas a resposta é `orcamento_nao_resolvido`.

Limite: redefinir a sincronização no Actual troca o id do orçamento e começa outra série; as duas não são
ligadas.

## Limitações

- Só BRL: contas em USD ficam fora do escopo, sem conversão nem soma.
- Investimentos e Reserva não têm categoria no plano; transferências e aportes não são consumo.
- Mês futuro não tem realizado: `disponivel: false`.
- Envelope com snapshot indisponível também fica `disponivel: false`, sem orçado nem desvio conhecidos.
- O realizado líquido pode ser negativo quando os estornos superam os débitos.
- Receitas só no total: a fonte não traz categoria de receita com id.
- Categorias sem movimento nem orçamento não aparecem.

## Evidências do realizado por categoria

Use `incluirEvidencias: true` e `categoria` com o ID de `listar_categorias`, mantendo
`agrupar: "categoria"` (padrão). A categoria precisa passar pelos filtros da consulta.
O bloco `evidencias` é somente leitura e pagina por data decrescente e ID do lançamento
crescente. Use `limiteEvidencias` (1 a 100, padrão 25) e devolva `evidencias.nextCursor`
em `cursorEvidencias` com o mesmo escopo. O cursor do ranking pagina apenas `rows`
do relatório.

- A fonte é o fluxo realizado do Plano, com a mesma janela, mapeamento de categoria
  e perímetro de contas on-budget em BRL, inclusive contas encerradas. Transferências
  comuns ficam fora. A exceção canônica de transferências categorizadas para dívidas
  integra o realizado. Em splits, cada parcela contribui pelo próprio valor.
- `contribuicaoCentavos` é positiva para gasto e negativa para estorno, em Tracking e
  Envelope. `participacaoGastoPct` divide a contribuição pelo realizado líquido da
  categoria e fica `null` quando ele é zero. Esses valores descrevem a composição
  do realizado. O desvio continua sendo a diferença entre realizado e orçado.
- `reconciliacao` usa todos os lançamentos elegíveis, antes da paginação. O residual
  é o realizado menos a soma das contribuições. Divergência marca cobertura parcial.
  Um lançamento com valor indisponível contribui com zero à soma, como no Plano,
  e marca a cobertura como parcial com motivo `valor_lancamento_indisponivel`,
  mesmo quando o residual é zero.
  Categoria fora do resultado ou fonte indisponível tem motivo e soma desconhecida.
- A origem usa o identificador de importação ou o vínculo de agendamento gravado
  no lançamento. Um split pode herdar metadados do pai vinculado. Favorecido ou
  vínculo ausente vem como `null`. Sem indicador de origem, ela é `desconhecida`.
- As referências de auditoria e automação usam o ID exato do lançamento ou do pai
  verificado, no orçamento da sessão. Cada fonte pode devolver a alteração
  confirmada ou execução mais recente ainda disponível para esse ID, com cobertura
  e motivo próprios. Os registros disponíveis podem ter sido produzidos depois do
  corte financeiro. A ausência de referência indica uma lacuna na evidência.

## Diagnósticos por categoria

Use `incluirDiagnosticos: true` para acrescentar `rows[].diagnosticos` ao
agrupamento por categoria. O campo pode ser uma lista vazia. Use a mesma opção
ao avançar o cursor. A leitura usa os componentes da Projeção. Para receber
também o detalhamento dela, solicite `incluirProjecao: true`.

```json
{"name":"analise_desvios_orcamentarios","arguments":{"mes":"2026-06","incluirDiagnosticos":true,"limit":10}}
```

Cada item traz `codigo`, `condicao`, `evidencia`, `valor`, `unidade`, `fonte`,
`natureza`, `cobertura`, `motivo` e `referencias`. A evidência monetária usa
centavos, exceto campos com unidade no nome. O valor de destaque vem em BRL
ou em percentual. A cobertura e o motivo informam a base disponível para a
condição. As referências apontam para campos e chamadas MCP já publicados, com
o mês e o ID da categoria quando aplicável.

| Código | Condição e base |
|---|---|
| `excesso_observado` | Excesso positivo no Plano contra um orçado conhecido, inclusive zero comprovado. |
| `orcamento_ausente` | Orçado ausente no Plano ou zero normalizado cuja ausência foi verificada na fonte de orçamento gravado. O valor do desvio é desconhecido. |
| `compromisso_futuro` | Soma líquida positiva das ocorrências pendentes e dos lançamentos futuros conhecidos. A natureza observada se refere aos registros existentes no corte. |
| `estouro_projetado` | Desvio projetado positivo em mês corrente com cobertura completa para a categoria. A natureza projetada se refere ao fechamento projetado. |
| `concentracao_gasto` | Mais de 50% da soma dos realizados líquidos positivos por categoria no universo elegível. Estornos já compõem o líquido de cada categoria. O denominador precede filtros e paginação. A participação descreve a composição do gasto. |
| `categoria_sem_pilar` | O vínculo canônico do Plano coloca a categoria fora dos pilares. |
| `cobertura_insuficiente` | Uma base de comparação, a projeção ou a evidência solicitada está parcial ou indisponível. Pode ocorrer em mais de uma fonte na mesma categoria. |

Para consultar os lançamentos que compõem o realizado e suas referências de
auditoria e automação, use os argumentos da referência de evidências.

```json
{"name":"analise_desvios_orcamentarios","arguments":{"mes":"2026-06","categoria":"c1","incluirDiagnosticos":true,"incluirProjecao":true,"incluirEvidencias":true}}
```

### Cobertura das hipóteses

- A conciliação de importações (`actual/import-reconciliation.js`) registra `identity-duplicate` para repetições de
  identidade externa na mesma conta e na janela inspecionada. A ferramenta `auditoria_conciliacao`
  publica `ambiguous_match` para empates entre candidatos. Essas leituras têm
  perímetro próprio de contas e coleta. As evidências do realizado publicam a
  origem e referências de auditoria e automação por lançamento, sem um vínculo
  com essas ocorrências de conciliação. Duplicidade e classificação candidatas
  permanecem pendentes no diagnóstico por categoria.
- A Projeção (`actual/forecast.js`) pode usar o mesmo mês do ano anterior
  para despesas esporádicas com uma janela de pelo menos 12 meses, desde que
  o mês correspondente esteja coberto e a cadência de agendamento não prevaleça. A
  decomposição por categoria publica a estimativa restante agregada, sem
  atribuição sazonal nem cobertura da amostra nessa linha. Sazonalidade e evento
  extraordinário permanecem pendentes.
- O Plano e a verificação de orçado gravado dão a base do mês consultado. O
  contrato de caixa identifica a base como `current_budget`. O primeiro registro
  do mês (`incluirRevisao`) tem data e versão, mas não é o orçamento aprovado e
  não guarda revisões intermediárias. Os diagnósticos não atribuem causa à
  revisão.

## Comparação histórica por categoria

```json
{"name":"analise_desvios_orcamentarios","arguments":{"mes":"2026-06","categoria":"c1","incluirComparacaoHistorica":true}}
```

Use `incluirComparacaoHistorica: true` com o agrupamento por categoria. Repita a
opção ao avançar o cursor do ranking. A comparação acompanha as linhas da página
e preserva o ranking, os filtros e os totais da consulta mensal.

- O bloco `comparacaoHistorica` informa a fonte (`plano`), a moeda (BRL), o
  corte do mês consultado e a janela inclusiva de três meses fechados
  imediatamente anteriores. Cada linha traz `mesAnterior`, `anoAnterior`
  (mesmo mês do ano anterior) e `trimestre`.
- Cada mês de referência traz mês, corte, modo, orçado, realizado, desvio e
  motivo da indisponibilidade. As categorias são identificadas pelo ID
  canônico, inclusive após renomeação. As referências usam o mesmo perímetro
  BRL e modo do mês consultado. Filtros explícitos de grupo e pilar também se
  aplicam às referências. Cada mês histórico é lido uma vez por chamada.
- `trimestre.meses` lista os três meses da janela, do mais recente ao mais antigo.
  `trimestre.amostra` lista os meses com desvio comparável. Média e mediana dos
  desvios exigem os três meses. Uma amostra incompleta traz estatísticas nulas
  e os motivos de cada lacuna nos meses correspondentes.
- As diferenças subtraem o desvio da referência do desvio do mês consultado.
  Os valores monetários saem em reais. Média e diferença em relação à média
  podem conter fração de centavo. No mês aberto, as referências fechadas
  continuam disponíveis com seus cortes, e as diferenças ficam nulas com
  motivo quando faltam dias equivalentes.
- A comparação confirma um zero do Plano, inclusive de categoria omitida,
  pelo valor gravado no SQLite para o mesmo mês, modo e ID. Se o valor gravado
  divergir, o mês de referência conserva o realizado, traz orçado, desvio e
  diferença nulos com `orcamento_inconsistente` e fica fora da amostra trimestral.
  São duas leituras separadas, e a conferência se limita aos zeros do Plano.
  Se a comparação mudar entre páginas, o cursor pode retornar `dados_alterados`,
  inclusive quando a categoria afetada ficou em outra página.
  A reconstrução do orçamento original e de suas revisões exige evidência
  histórica de data e versão.
