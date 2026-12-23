# Ferramenta: irpf_simular

| Ferramenta | O que devolve |
|---|---|
| `irpf_simular` | Cenários anuais hipotéticos do IRPF e a comparação entre deduções legais e desconto simplificado. Somente leitura; é estimativa, não gera nem envia declaração |

## Entrada

- `ano`: ano-calendário.
- `mode`: `projected` (padrão; o mesmo cálculo do `irpf`, com meses e 13º projetados pelo último mensal) ou
  `realized` (só folhas disponíveis até hoje, sem projeção; `meta.partial` enquanto o ano não fechou).
- `scenarios`: de 1 a 10, cada um com `id` único, `label`, `filingMethod` (`legal_deductions`, padrão;
  `simplified`; `compare`) e acréscimos anuais em reais, não negativos e já líquidos de reembolso:
  `additionalEligiblePensionContribution`, `additionalTaxableIncome`, `additionalWithheldTax`,
  `additionalEligibleMedicalExpenses`, `additionalEligibleEducationExpenses`,
  `additionalEligibleSocialSecurityContribution`. Campo desconhecido é rejeitado.

## Regras

- Previdência complementar: soma-se à já paga, com teto de 12% dos rendimentos do cenário.
- Instrução extra: conta como do titular, até o limite individual restante.
- Desconto simplificado: 20% dos rendimentos tributáveis, até R$ 16.754,34 (2025) ou R$ 17.640,00 (2026)
  (Lei 9.250/1995, art. 10). Substitui todas as deduções legais.
- Redutor de 2026: calculado sobre os rendimentos tributáveis nos dois métodos.
- `compare` escolhe o menor imposto; no empate, deduções legais (`methodTie`).
- 13º e PLR ficam em `exclusiveTaxation`, fora da base.
- Ano sem tabela verificada ou sem holerite: `available: false` com `reason`, nunca zero.

`taxRulesVersion` e `officialSources` (URL, vigência e data de verificação) identificam as regras usadas.
`coverageByIncomeType` separa o realizado do projetado. Em `projected`, o realizado considera só folhas
disponíveis até hoje; a folha futura já importada conta como projetada na separação, sem mudar o cálculo do
`irpf`. Sem folha até hoje, o realizado é zero com lista de meses vazia, e o cenário projetado continua
disponível. A projeção usa o último mensal.

## Fórmulas dos comparativos

Os dois lados usam o `filingMethod` do cenário (em `compare`, o menor imposto de cada lado, informado em
`baselineMethod` e `scenarioMethod`). O `baseline` do topo é sempre pelas deduções legais.

- `taxSavingsVsBaseline` = imposto devido do baseline − imposto devido do cenário.
- `incrementalCashOutflow` = soma das despesas e dos pagamentos de previdência hipotéticos (retenção adicional não entra).
- `estimatedNetCashImpact` = rendimento adicional − `incrementalCashOutflow` − (imposto do cenário − imposto do
  baseline). O efeito no acerto ocorre em data futura.
- `settlementBalance` = imposto devido − retido: positivo a pagar, negativo a restituir.
