# `self-transfer-equivalence.json`

Regressão da troca de gatilho da autotransferência: o gatilho deixou de ser "CPF do
titular no `imported_payee`" e passou a ser
`category === 'Same person transfer'` no `raw_synced_data`. O teste
`tests/self-transfer-equivalence.test.js` exige que os dois predicados
selecionem **exatamente o mesmo conjunto** — diferença em qualquer direção
reprova.

## Origem

A fixture pública é integralmente sintética. Ela cobre casos positivos,
categorias comuns, payload sem categoria e o caso limítrofe
`Same person transfer - CASH`, sem reproduzir frequência, sequência ou volume de
qualquer orçamento real.

## Formato

Cada linha guarda só o que os dois predicados leem:

```json
[cpfNoImportedPayee, categoriaDoPayload]
```

- `cpfNoImportedPayee`: `1` quando o documento fictício aparece no
  `imported_payee`, `0` caso contrário.
- `categoriaDoPayload`: o valor de `category` do `raw_synced_data`, ou `null`.
  Os demais campos do payload não são necessários para esta regressão.
