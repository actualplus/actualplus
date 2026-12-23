# Ferramenta: conciliacao_remuneracao

| Ferramenta | O que devolve |
|---|---|
| `conciliacao_remuneracao` | Cada folha do período (`from`, `to`) ligada ao crédito bancário do líquido: vencimentos, descontos, líquido, `residual`, `status` da conferência, `credit`, `difference`, `transactionRef`, `comprovado` e os totais por moeda |

- `recognition: competence` (padrão) filtra pela competência; `availability`, pelo mês da data de disponibilidade (sem a
  data, a competência).
- O vínculo é o da conferência do líquido da tela Holerite (mesma tolerância e janela). `comprovado` só é `true` com
  `status: ok`; fora disso a ferramenta não afirma que o líquido foi creditado.
- A paginação usa cursor assinado (competência + folha), preso ao orçamento e aos filtros e válido por 15 minutos;
  reiniciar o Actual+ também o invalida. `aviso` indica que os dados mudaram entre as páginas.

## Efeito de cada rubrica (`efeitos: true`)

Cada folha ganha o campo `efeitos`, e a página passa a ter 24 folhas.

| Campo | O que traz |
|---|---|
| `rubricas` | Por rubrica, mais o FGTS e a contrapartida da patrocinadora: `valor`, `natureza` (`observed` ou `estimated`), `cash`, `economic` e `wealth` |
| `ponte` | `liquido` + `impostos` + `retencoes` + `compensacao` + `residual` = `bruto`; `rendaEconomica` = `bruto` − `impostos` |
| `savingsContribution` | Previdência, contrapartida e FGTS, com o tipo de folha (13º, PLR e férias também entram) |
| `wealthBridge` | O que vira patrimônio: `total`, `jaReconhecido`, `aReconhecer` e `composicaoDesconhecida` |

- Retenção já está abatida do líquido: não é um novo débito. FGTS e contrapartida não passam pela conta.
- Consignado só separa principal e juros com o extrato do contrato; sem ele, `composicao` é `desconhecida`.
- A contrapartida sai do percentual configurado e é sempre `estimated`; o FGTS só é `observed` quando o extrato do FGTS
  comprova o valor da competência.
- `reconhecidoEm` marca o aporte já lançado e o consignado já orçado, para não contar duas vezes.
- A classificação não muda o cálculo do Plano.
