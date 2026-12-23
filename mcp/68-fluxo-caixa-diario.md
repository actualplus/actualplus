# Ferramenta: fluxo_caixa_diario

| Ferramenta | O que devolve |
|---|---|
| `fluxo_caixa_diario` | Saldo projetado dia a dia das contas on-budget em BRL, com menor saldo, primeiro dia negativo e dias negativos até o próximo salário |

## Parâmetros

- `to` (opcional): último dia da série. Padrão: dia do próximo salário; sem salário conhecido,
  30 dias. O máximo é 90 dias a partir de hoje.

## Regras

- Parte do **saldo ao vivo** das contas on-budget em BRL (a mesma leitura da tela Contas) e aplica
  as ocorrências da mesma fonte de `agendamentos`: agendamentos futuros, valor do holerite mensal
  quando houver e as ocorrências atrasadas no dia de hoje.
- Cada linha traz `data`, `entradas`, `saidas`, `saldo`, `ocorrencias` (até 20, com `id`, `payee`,
  `category`, `amount`, `overdue` e a origem do holerite) e `ocorrenciasCount`.
- `menorSaldo` traz `valor` e `data`; `primeiroDiaNegativo` é a primeira data com saldo negativo (ou
  `null`) e `diasNegativos` conta os dias negativos.
- `saldoNoSalario` é o saldo no dia do salário quando ele está no período.
- Contas em USD e fora do orçamento ficam de fora, sem conversão.
- Sem saldo ao vivo disponível, `saldoAoVivoDisponivel=false` e todos os saldos vêm `null`, nunca 0;
  as entradas, saídas e ocorrências do dia continuam visíveis.
- O saldo final difere de `previsao_saldo` (que parte do fechamento do mês anterior e inclui
  lançamentos futuros) e de `livre_ate_salario` (que também desconta cartões, metas e essenciais).
  A fonte das ocorrências e o valor do holerite são os mesmos. A data do salário é a da agenda;
  `livre_ate_salario` pode usar o prazo útil (próximo dia útil).
