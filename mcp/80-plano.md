# Ferramentas: plano, lancamento_origem e regras

| Ferramenta | O que devolve |
|---|---|
| `plano` | Plano Consciente do mês como a tela: receita-base (valor, tipo e origem), pilares com teto ou alvo, blocos orçado × realizado e a composição da barra (usos, resgates, não alocado, déficit); mês sem plano calculado vem `disponivel=false`; `memoria` traz a memória de cálculo por pilar e categoria (orçado, realizado, saldo orçamentário = orçado − realizado, teto estratégico, margem estratégica = teto − realizado, percentual preciso, limiares, estados de orçamento e estratégia com motivo e reconciliação com residual) |
| `lancamento_origem` | O que veio cru de um lançamento: descrição bruta do banco, nota, dado da Pluggy (descrição, categoria, tipo), origem, registro da captura e o texto que a revisão envia à IA de categorização (reconstruído, `gravado=false`); sem tokens nem ids da Pluggy |
| `regras` | Regras de categorização (condições, ações, categoria e favorecido de destino, data de adoção quando há), com busca por texto, paginação e `testar` (id de um lançamento) para ver quais casariam |

Em `plano`, `receitaBase.ponte.creditoRecebido` identifica o crédito observado em
conta, enquanto `receitaBase.ponte.parcelas` distingue retenções, compensações,
exclusões e ajustes projetados conforme a natureza de cada parcela.
`liquidezAteSalario` traz o resultado em reais, o calendário e os componentes
de `livre_ate_salario` no mês corrente em Tracking. Quando a leitura está
indisponível, `componentes` é nulo e `estados.liquidez.motivo` descreve a lacuna.

## Ponte do realizado de Fixos

`memoria.pilares.fixos.ponteRealizado` é somente leitura. O relatório mensal calcula em centavos e o MCP publica em reais. A ponte usa a atividade até `dataCorte` inclusive, com o mesmo perímetro de categorias e valores líquidos de estornos e reembolsos de `analise_desvios_orcamentarios`.

- `categoriasLiquidas` é a soma do detalhamento categorizado. `retencoes` traz as parcelas da folha regular que o relatório incluiu em Fixos, com fonte por parcela. O recorte é o da disponibilidade ou, na falta dela, o da competência, conforme o relatório. O casamento com o crédito bancário é uma regra da receita-base. O consignado identificado como já categorizado pelo relatório sai da soma da folha.
- `retencoes.aplicado` registra a parcela efetivamente somada pelo relatório. `retencoes.valor` pode ser nulo se faltar cobertura da folha, mesmo quando o motor aplicou zero. A decomposição usa o extrato do contrato ou a correção automática que o motor selecionou. Se o motor limitar encargos à prestação, publica o montante aplicado sem atribuí-lo a juros ou a outro encargo.
- `ajustes` traz a diferença identificável entre o subtotal de Fixos antes da folha e a soma das categorias detalhadas. `residual` é o que sobra entre o pilar e as parcelas identificadas. `reconciliacao.realizado.residual` mantém o significado anterior, a diferença inteira entre o pilar e as categorias.
- `consignado` informa à parte o principal, a prestação sem composição e a quantidade de contas já reconhecidas. Impostos excluídos da base e previdência ficam fora da ponte de consumo.
- `saldoPorCategorias` subtrai as categorias líquidas do orçamento explícito de Fixos. `comparacaoEconomica` subtrai o realizado econômico do mesmo orçamento. No Envelope, a referência é a alocação explícita do mês. Os campos legados de saldo e estado continuam usando o realizado do pilar.
- `cobertura.estado` informa `completa`, `parcial` ou `indisponivel`, com `motivos` quando houver lacunas. Cada valor traz sua `natureza` e, quando nulo, seu `motivo`. Mês futuro mantém a projeção no contrato legado e tem ponte econômica indisponível.
