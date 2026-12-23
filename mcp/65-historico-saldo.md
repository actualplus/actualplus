# Ferramenta: historico_saldo

| Ferramenta | O que devolve |
|---|---|
| `historico_saldo` | Saldo de cada conta ao fim de uma data ou série por período (dia, semana ou mês), com entradas e saídas |

## Parâmetros

- `accountIds` (opcional): IDs exatos de `listar_contas`, inclusive de contas encerradas (saldo reconstruído pelo livro). Sem ele, entram as contas abertas.
- `data`: saldo de cada conta ao fim daquele dia, nos últimos 24 meses.
- `from`/`to`: série de até 12 meses, terminando até hoje.
- `granularidade`: `dia` (padrão), `semana` ou `mes`.
- `cursor`: `nextCursor` da chamada anterior.

Use `data` **ou** `from`/`to`; os dois juntos são erro de entrada.

## Regras

- Cada linha traz `period`, `periodEnd`, `accountId`, `account`, `currency`, `entradas`, `saidas` e `saldo`.
- O saldo é o da conta ao **fim** do período: um lançamento no próprio dia entra nele.
- `currency` é a moeda nativa da conta (`BRL` ou `USD`). Nada é convertido entre moedas.
- `totals` soma só as contas em BRL; se algum saldo em BRL não foi lido, o saldo do total vem `null`.
- Sem a leitura dos saldos vivos (`accountBalances`), a conta aberta fica com `saldo` `null` e `balancesAvailable=false`; a encerrada carregada mantém o saldo do livro. Nunca zero.
- `entradas` e `saidas` são magnitudes positivas; `saldo` tem sinal.
- A semana começa na segunda-feira; o primeiro e o último período são recortados por `from`/`to`.
- No máximo 200 linhas por chamada, com `nextCursor` para a próxima página. `totals` cobre o período inteiro.
