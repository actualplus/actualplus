# Resumo financeiro do ano

`resumo_anual` recebe `ano` no formato `YYYY` e consulta o resumo financeiro em
modo somente leitura. A resposta traz valores monetários em reais (BRL) e
indicadores em frações. `year` é o ano civil solicitado, como inteiro, inclusive
quando o período ainda está em andamento. `asOf` é a data da consulta e
`through` indica até quando os lançamentos entram no resumo.

A dívida na renda informa os meses comparados e se havia histórico nos três
meses anteriores usados para a mediana de renda. O ganho real informa o mês do
IPCA e as duas referências salariais. `payroll.start` e `payroll.finish` mostram
a primeira e a última competência com remuneração fixa comparável. Uma parcela
temporária fica fora do bruto fixo quando uma folha normal próxima confirma as
mesmas rubricas fixas e os mesmos valores. `payroll.salaryMonths` informa o
motivo quando faltam rubricas habituais (`incomplete_fixed_pay`) ou faltam
evidências para isolar o fixo (`variable_pay`).

`payroll.bridge.from` e `payroll.bridge.to` usam a primeira e a última referência
fixa elegível à conciliação. `excludedMonths`, quando presente, indica as competências
cuja parcela temporária impede isolar descontos e crédito (`temporary_payroll_unseparated`).
Sem dois pontos elegíveis ou se a conciliação falhar, a ponte fica indisponível com
motivo. `payroll.receivedByType` soma os pagamentos conciliados pela data do crédito,
incluindo as parcelas temporárias. O patrimônio identifica o mês da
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

O IPCA de 12 meses é o último publicado até a consulta cuja competência não passa
do mês de `through`. O ganho real requer referências salariais no começo e no fim
da janela do índice. Se não há índice disponível, o motivo é `no_ipca`. Se as
janelas não coincidem, o motivo é `ipca_window_mismatch`.
O limite de crédito só entra se foi lido até 31 dias depois de `through` (o digitado na configuração conta como lido na consulta); se faltar em uma conta, o uso inteiro fica indisponível, com `no_period_limit`.

Campos indisponíveis vêm com `null` e um motivo no bloco correspondente.
