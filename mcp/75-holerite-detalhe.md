# Ferramentas: holerite_detalhe e irpf

| Ferramenta | O que devolve |
|---|---|
| `holerite_detalhe` | Totais, bases (IRRF, INSS, FGTS, previdência) e rubricas dos holerites de uma competência (`mes`, `tipo` opcional); `compararCom` traz a diferença por rubrica e por base |
| `irpf` | Estimativa do IRPF do ano (não substitui a declaração): ajuste anual, base do IRRF por data de pagamento e `simularBruto` para o líquido de um bruto |

## Composição por data de pagamento (IRPF)

A mesma regra (`figuresByPayment`, em `actual/holerite-figures.js`) vale para a página Holerite, a Projeção e o MCP:

- Holerites com a mesma `disponibilidade` formam um pagamento; 13º e PLR ficam sempre de fora (tributação exclusiva).
- A base impressa no mensal é **consolidada** quando fecha, a menos de 1 centavo, com a soma dos holerites da data.
  Cada holerite vale então o tributável das próprias rubricas (isentas fora), sem somar de novo o que a base já cobre.
- Base que não fecha nem sozinha nem somada é **ambígua**: valem as rubricas e a diferença é mostrada. O recibo de
  férias (base própria) e holerites sem valores tributáveis não tornam a base ambígua.
- Cada IRRF retido não exclusivo entra uma vez, inclusive o do holerite `outro`. `rescisao` fica fora do ajuste.
- Restituição de IRRF paga como vencimento não é rendimento e não altera o retido: é sinalizada para conferência com o
  informe de rendimentos.
- Meses projetados repetem o último mensal só com o que é dele, inclusive o IRRF retido nele; se a base dele for
  consolidada, o IRRF projetado é recalculado pela tabela mensal sobre a base individual do mensal.

Na comparação de IRRF em `pagamentos`, o recibo de férias usa sua base impressa quando disponível. A diferença
entre essa base e a que se obtém pelas deduções conhecidas aparece em `outrasDeducoes`. Quando o mensal
reapura as férias da mesma competência, `irrfComplementarFerias` mostra o imposto sobre a base de férias
reapurada menos o IRRF já retido no recibo. O complemento integra `irrfCalculado` do mensal, cuja
`baseIrrf` corresponde ao salário. Quando os holerites não permitem separar as bases com segurança,
`composicaoBase` vem como `ferias-compensada` e `irrfCalculado` vem nulo. O ajuste anual soma o IRRF
retido nos holerites.
