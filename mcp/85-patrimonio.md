# Ferramenta: patrimonio

| Ferramenta | O que devolve |
|---|---|
| `patrimonio` | Patrimônio líquido de hoje como no cabeçalho da tela Contas: `assets`, `liabilities` e `netWorth`, com a quebra por tipo de conta em `byType`; contas em USD convertidas pela PTAX (com `rate`, `rateDate` e `rateSource`, ou `null` sem cotação); histórico de até 24 meses (`history`, mês sem snapshot é `null`) e variação contra o mês anterior e contra 12 meses antes. Somente leitura |
