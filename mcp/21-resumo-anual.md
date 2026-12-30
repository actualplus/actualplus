# Resumo financeiro do ano

`resumo_anual` recebe `ano` no formato `YYYY` e consulta o resumo financeiro em
modo somente leitura. A resposta traz valores monetários em reais (BRL) e
indicadores em frações. `year` é o ano civil solicitado, como inteiro, inclusive
quando o período ainda está em andamento. `asOf` é a data da consulta e
`through` indica até quando os lançamentos entram no resumo.

A dívida na renda informa os meses comparados. O ganho real informa o mês do
IPCA e as duas referências salariais. A ponte do holerite compara a primeira e
a última remuneração fixa do ano. O patrimônio identifica o mês da
abertura e os meses de orçamento indisponível ou sem orçamento têm um motivo
no bloco `budget`.

No patrimônio, os saldos vêm dos lançamentos de todas as contas, inclusive as encerradas, e
`closing` = `assets` − `debt`. Conta em moeda estrangeira entra no fechamento pela cotação gravada
no mês; sem ela, fica fora e aparece em `unquotedAccounts`. A variação de cada conta em reais é o
saldo no fechamento menos a base (`comparableOpening`): o saldo na abertura ou, no ativo aberto
depois dela, a soma dos saldos iniciais lançados. O cadastro não vira ganho, e todo movimento conta.
Dívida nova parte de zero, e conta quitada termina em zero. Só a conta em moeda estrangeira fica
fora da comparação, em `excludedAccounts`. `transfersToExcluded` é o dinheiro enviado a ela (negativo
quando volta), e `change` = soma de `change` das classes + `transfersToExcluded`.

O IPCA do ganho real é o último publicado até a consulta cuja competência não passa do mês de `through`; sem ele, `no_ipca`.
O limite de crédito só entra se foi lido até 31 dias depois de `through` (o digitado na configuração conta como lido na consulta); se faltar em uma conta, o uso inteiro fica indisponível, com `no_period_limit`.

Campos indisponíveis vêm com `null` e um motivo no bloco correspondente.
