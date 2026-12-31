# Ferramentas do Pergunte

As nove ferramentas do [Pergunte](../PERGUNTE.md) no conector, com o mesmo código e as
mesmas validações.

| Ferramenta | O que devolve |
|---|---|
| `buscar_transacoes` | Lançamentos (data, favorecido, categoria, conta, valor, notas, tags) com filtros e ordenação, até 50 por página, com total e contagem. Cada linha traz `id`, `payeeId`, `accountId`, `origin` (`importacao`, `captura`, `agendamento` ou `manual`), `cleared`, `reconciled`, `tags` e `similarPayees`; com `payeeId` nulo, `payee` sai `null` e `payeeMissing: true` (a nota fica em `notes`), e `semFavorecido: true` devolve só lançamentos sem favorecido, fora transferências vinculadas; sem categoria, traz `suggestion` (categoria sugerida pelo histórico do favorecido em 12 meses ou o motivo de não haver) |
| `agregar` | Soma líquida por categoria, favorecido, mês, conta ou tag |
| `comparar_periodos` | Um mês contra o anterior (mês parcial compara dias equivalentes) |
| `listar_categorias`, `listar_favorecidos` | IDs e nomes para usar nos filtros; os favorecidos trazem `similar` (mesmo nome sem caixa/acentos ou prefixo truncado pelo banco) |
| `listar_contas` | Contas abertas (com `incluirEncerradas: true`, também as encerradas, marcadas com `closed`; saldo pelo livro e fora dos totais) com o saldo atual da tela Contas, o tipo (`checking`, `creditCard`, `loan`, `investment`, `savings`, `asset`) e a classe (`asset`/`liability`), saldo compensado (`clearedBalance`) e pendente (`unclearedBalance`), último lançamento (`lastTransactionDate`), totais em BRL separados em ativos, passivos e líquido (`totalsBrl`) e o bloco das contas em USD, com o total nativo e o convertido pela PTAX (ou `null` sem cotação) |
| `recorrentes` | Pagamentos mensais recorrentes detectados |
| `livre_ate_salario` | Valor livre até o salário, como no Dashboard, com `componentes` (saldo, agendados, faturas, reservas, essenciais e margem, com sinal, fonte, corte e motivo; `resultado` = total, `soma` = soma dos itens incluídos, `residual` = resultado − soma), calendário do salário e `estados.liquidez` |
| `listar_tags` | Tags nativas das notas (hashtags), cadastradas e observadas no período, com contagem e primeira/última data |

## Contas encerradas

`accountIds` de `buscar_transacoes`, `agregar`, `comparar_periodos` e `historico_saldo`
aceita o ID de uma conta encerrada (obtido em `listar_contas` com
`incluirEncerradas: true` ou em `transferAccountId`). Sem `accountIds`, nada muda.
Transferências e contas fora do orçamento continuam pedindo `incluir`.

## Tags

Tag é uma dimensão analítica das notas (`#viagem`), não substitui a categoria: o
orçamento e a finalidade continuam na categoria. Tudo aqui é somente leitura.

- **Correspondência**: exata, sem busca por trecho, com a caixa ignorada (a mesma
  semântica das regras nativas `hasTags`). `#noronha-2026` não casa
  `#noronha-2026-extra`. `##x` é escape e não vira tag. `tags` aceita o nome com ou
  sem `#`.
- **Filtros** de `buscar_transacoes` e `agregar`: `tags`, `tagMatch`
  (`any` padrão, `all`, `none`) e `hasTags` (`true` só com alguma tag, `false` só sem
  tag). `tagMatch` sem `tags` é erro; `hasTags: false` com `tags` exige
  `tagMatch: none`.
- **Agrupamento** (`agregar` com `groupBy: tag`): cada lançamento entra em cada uma de
  suas tags e, sem tag, no grupo explícito `(sem tag)`. `total` e `count` contam cada
  lançamento uma vez; `overlappingGroups: true` avisa que a soma dos grupos passa do
  total.
- **Catálogo** (`listar_tags`): une `getTags()` às tags observadas no período. Tag não
  cadastrada sai com `id: null` e `registered: false`; ocultas ficam de fora, salvo
  `incluirOcultas`. `coverage` informa o período varrido.
- **Perímetro**: as contagens e os filtros seguem as demais ferramentas — fora
  transferências, contas fora do orçamento e contas em USD; a moeda nunca é somada
  entre BRL e USD.
- **Divididas**: a tag vem da linha filha, que é a que entra na soma; o Actual não
  herda a nota do pai.
- **Limitações**: só as notas são lidas (não há tag em outro campo); o catálogo não
  cria nem sincroniza tags; a contagem é do período consultado, não histórica.
