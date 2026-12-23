# Favorecidos duplicados

`favorecidos_duplicados` lista grupos sugeridos com o ID, nome, número de lançamentos
e número de regras de cada favorecido. `keepId` indica quem tem mais lançamentos.
Em caso de empate, o menor ID na ordenação é sugerido. O parâmetro opcional
`cursor` recebe o `nextCursor` da página anterior.

## API autenticada

- `GET /api/payees/duplicates` lista os grupos completos.
- `POST /api/payees/merge` com `targetId` e `mergeIds` devolve o ensaio por padrão.
  Para confirmar, envie os mesmos IDs com `dryRun: false` e o valor de `preview`
  recebido no ensaio. Se o grupo ou as contagens selecionadas mudarem, refaça
  o ensaio. `syncPending: true` indica que a junção foi gravada no orçamento local
  e a sincronização com o servidor ficou pendente.
