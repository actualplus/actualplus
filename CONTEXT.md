# Actual+

Glossário do domínio. **Um conceito, um nome** — em toda superfície: web, e-mail, Pushover, Web
Push, leituras do LLM, prompt, rótulos da Configuração, README e site.

É a outra metade da lei "um assunto, um número" do CLAUDE.md: `tests/rotulos-canonicos.test.js`
barra o mesmo rótulo em conceitos diferentes; `tests/vocabulario.test.js` barra o mesmo conceito
com nomes diferentes, lendo as listas `_Evitar_` deste arquivo.

Aqui só mora vocabulário. Regra de cálculo, arquivo e chave ficam fora daqui. `_Evitar_` vale para o texto que o usuário lê, não para nome de variável,
classe CSS, chave de payload ou rota.

Entrada de `_Evitar_` com parêntese é juízo humano e o guardião não a mede — ela depende do
contexto da frase. As demais são medidas por palavra inteira, sem diferenciar maiúscula.

## Dinheiro que entra e sai

**Receita**:
Dinheiro que entra pelo trabalho ou por rendimento, categorizado no grupo de receita.
_Evitar_: renda, ganhos, recebimentos

**Receita recebida**:
A receita que já caiu na conta no período. Em mês em andamento, termina hoje.
_Evitar_: receita efetiva, receita líquida efetivamente recebida, receita realizada

**Receita-base**:
A receita sobre a qual os percentuais dos pilares são medidos. O método muda por superfície e
acompanha o nome ("receita-base recebida + agendada", "receita-base mediana de 3 meses").
_Evitar_: renda de referência, receita de referência, receita líquida

No Plano, com holerite lançado, a receita-base do mês é o bruto menos os impostos do holerite regular
(salário), no lugar do líquido; o que não é regular fica na Receita extraordinária.

**Holerite**:
O documento de pagamento, a página e o selo do que é montado por ele. O que não tem selo vem das transações.
A empresa pode chamá-lo de demonstrativo de pagamento ou contracheque; esses dois nomes só aparecem no
aviso de importação.
_Evitar_: folha, folhas, demonstrativo de pagamento, contracheque

**Vencimentos**:
As rubricas de vencimento do holerite (remuneração bruta).

**Tributos retidos na fonte**:
INSS e IRRF. "Retido" fica reservado a eles; INSS é contribuição, então o termo que cobre os dois é
"tributos".

**Salário líquido de tributos**:
Vencimentos menos tributos: a receita do holerite no mês, igual ao líquido creditado mais os descontos
feitos nele e o desconto de adiantamento. Holerite extraordinário não usa o termo: a linha dele ("13º salário
creditado") vale só o líquido creditado, e a previdência descontada nele fica fora.

**Descontos do holerite**:
Os descontos que não são tributo (previdência complementar, consignado, contribuições, saúde, outros).
São destino do dinheiro. Valem Fixos, Investimentos, amortização do consignado e consignado de
composição desconhecida, mais o que já está lançado no orçamento. O mesmo valor em Relatórios e no Plano.

**Líquido creditado**:
O que entrou na conta.

**Previdência do 13º, férias ou PLR**:
Previdência descontada nos holerites que não são mensal nem adiantamento — 13º, férias, PLR,
rescisão e outros —, sem o que já foi lançado como aporte. É informativa: não entra na
receita-base, no pilar Investimentos, na composição, no Não alocado nem na receita de Relatórios.
A Taxa de aporte também não a conta, porque a base não tem a renda extraordinária; só a variante
com o holerite a soma nos dois lados. O e-mail Executivo e as dicas a mostram à parte.

**Despesas descontadas no holerite**:
O grupo de Fixos com a parte dos descontos do holerite que é despesa: juros e encargos do consignado,
contribuições, saúde e outros.

**Linha do holerite**:
Desconto do holerite mostrado em Transações como linha somente leitura da conta "Holerite", no mês do
pagamento. Sai das mesmas parcelas da fatia do Dashboard e nada é gravado no Actual. Fica fora do
resultado, dos totais por dia, dos gráficos, da maior despesa, dos favorecidos e da comparação de
meses, porque o salário creditado já vem sem esses descontos. Grupos: "Despesas descontadas no
holerite" (soma a fatia), "Previdência", "Amortização do consignado" e "Consignado sem composição
conhecida". INSS e imposto de renda não viram linha.

**Desconto de adiantamento**:
Parcela já recebida antes e abatida agora (1ª parcela do 13º, férias). Pode ser negativo. Na grade, com
o holerite casado por inteiro, está no salário líquido de tributos; só com ele casado em parte tem linha
própria.

**Pela conta**:
A parte de um pilar que veio das transações, ao lado da parte do holerite.

**Receita extraordinária**:
Pagamento fora do salário regular (13º, PLR, férias, bônus). Fica fora da receita-base. Abate primeiro o
que passou dos tetos no mês; o restante segue a divisão padrão (Reserva ou dívida, Investimentos, Gasto
livre), editável na Configuração.

**Despesa**:
Dinheiro que sai e não volta como patrimônio. É a palavra dos totais e das métricas; "gasto" fica
para o pilar Gasto livre e para o verbo "gastar".
_Evitar_: gastos (como total), custos, saídas (fora de Transações)

**Despesa operacional**:
A despesa do perímetro do orçamento, sem transferência nem aporte. É o que entra em "Para onde foi
o dinheiro" e no Resultado do mês.
_Evitar_: gasto operacional, despesa externa

**Abatimento**:
Crédito lançado em categoria de despesa. Abate a despesa daquela categoria; nunca vira receita.
No código é o campo `refund`/`reembolso` do fluxo (chave de payload, não texto).
_Evitar_: reembolso realizado, reembolso agendado, reembolso maior que o gasto, estorno positivo, devolução

**Reembolso**:
Dinheiro que um terceiro devolve, lançado em categoria de RECEITA (a ↩️ Reembolsos do orçamento).
É receita variável, como 13º e bônus. Crédito em categoria de despesa não é reembolso: é Abatimento.

**Estorno**:
Débito lançado em categoria de receita. Abate a receita.
_Evitar_: abatimento de receita

**Entradas** / **Saídas**:
Os filtros de Transações e de Agendamentos, e só deles. Em Transações, Entradas = receita +
estorno + abatimento e Saídas = despesa bruta + estorno; nos agendamentos, saída é o valor que o
agendamento paga. Não são sinônimo de receita e despesa: fora dessas duas páginas, diga receber e
pagar, ou receita e despesa. Em inglês, "Incoming / Outgoing" só nos filtros.
_Evitar_: entradas e saídas fora de Transações e de Agendamentos (nos tooltips do Dashboard e de Relatórios)

**Transferência**:
Movimento que muda o caixa, não o resultado: empréstimo, amortização, aporte e resgate. Nas
grades mês a mês, aporte e resgate ficam em Aportes líquidos e o resto é **Outras
transferências** — as duas linhas somam o card Transferências.
_Evitar_: fluxo técnico, transferência e empréstimo, movimentação interna, Xfers

**Aporte**:
Dinheiro enviado para Investimentos ou Reserva.
_Evitar_: contribuição, depósito

**Resgate**:
Dinheiro que volta de Investimentos ou Reserva para o caixa. Em Investimentos, é sinal de alerta.

**Aporte líquido**:
O aporte menos o resgate de Investimentos e Reserva no mês: o aporte soma, o resgate reduz. É a
base de Poupança do mês e de Ficou em caixa. No relatório executivo, "Aporte líquido do mês".
_Evitar_: líquido do mês (para aporte)

## Plano Consciente

**Plano Consciente**:
O plano de gastos de Ramit Sethi aplicado ao orçamento: quatro pilares sobre a receita-base.
_Evitar_: Big 4, plano de gastos, CSP, destinos da renda

**Pilar**:
Cada uma das quatro partes do Plano Consciente. Em código, o termo é `pillar` — não `bucket` nem
`zone`.
_Evitar_: destino da renda

**Fixos**:
O que se repete todo mês e é difícil de cortar a curto prazo. Julgado por teto.
_Evitar_: custos fixos, custos essenciais

**Gasto livre**:
O que sobra para gastar sem culpa, dentro do teto. Julgado por teto. Não se abrevia.
_Evitar_: G. livre, guilt-free, gastos sem culpa, discricionário

**Investimentos**:
Aporte para fazer o patrimônio crescer. Julgado por alvo. Conta só a previdência do holerite
regular (mensal ou adiantamento) ainda não lançada como aporte.
_Evitar_: investimento (singular), Invest.

**Reserva**:
Colchão de liquidez para imprevistos. Usar faz parte. Enquanto incompleta, vem antes de
Investimentos. Julgado por alvo. Completa é o que dá para resgatar hoje cobrir o alvo, com a
liquidez confirmada pelas posições da conta; o saldo cobrir o alvo é outro fato, dito ao lado.
_Evitar_: economias, poupança (como nome do pilar), colchão, reservas e objetivos

**Taxa de aporte**:
O quanto da receita-base virou aporte no mês. Entram os aportes líquidos de Investimentos e Reserva
(resgate reduz), com a previdência descontada no holerite regular. A do 13º, férias ou PLR fica
fora, como a renda extraordinária fica fora da base. Não olha
caixa nem dívida: pode ser positiva num mês em que o caixa caiu, por isso o destaque de Relatórios
mostra Ficou em caixa ao lado. A variante "com o holerite" soma a contrapartida da patrocinadora e o
FGTS. É métrica, não pilar.
_Evitar_: taxa de poupança

**Outros**:
Despesa categorizada que não pertence a nenhum pilar.
_Evitar_: fora dos pilares, outras despesas, não classificado

**Teto**:
O limite de um pilar de gasto (Fixos, Gasto livre), como fração da receita-base. Ficar abaixo é
cumprir.
_Evitar_: limite (para pilar), meta (para pilar de gasto)

**Alvo**:
O compromisso de um pilar de aporte (Investimentos, Reserva) no mês: o maior entre o piso e o aporte
agendado do mês. Sem piso e sem ocorrência no mês, o alvo é R$ 0 e a leitura é "Sem aporte
agendado".
_Evitar_: meta (para pilar de aporte), referência percentual, compromisso

**Piso**:
O mínimo de aporte de um pilar de aporte, como fração da receita-base, configurado ao lado dos
tetos. Tetos e pisos dos quatro pilares somam no máximo 100%.

**Pilar em dia**:
Pilar dentro do teto ou no alvo, no período medido. O agregado se lê "N de M pilares em dia": M conta
os pilares com resultado no período. Fica de fora o pilar de aporte com alvo zero em reais e nada aportado.
_Evitar_: na meta, fora da meta, pilar ok

**Não alocado**:
O que sobra da receita-base, somada a Receita extraordinária creditada, depois dos pilares e de
Outros, descontados os aportes líquidos, a amortização do consignado e o consignado de composição
desconhecida (que saem do caixa sem ser despesa). No Envelope, o histórico mede receita menos usos.
É um número do Plano: o saldo que
Relatórios mostra depois dos aportes parte da receita do mês e chama-se Saldo após aportes.
_Evitar_: sobra, saldo livre, excedente

**Saldo após aportes**:
Em Relatórios, a receita do mês menos a despesa total e os aportes, antes de empréstimo e
amortização, que ficam em Outras transferências. Não é o Não alocado do Plano nem Ficou em caixa.

**Patrimônio-alvo**:
O saldo total a atingir em Reserva ou Investimentos. Não é o Alvo mensal do pilar.
_Evitar_: meta total, meta (para saldo)

## Orçamento do Actual

**Orçado**:
O valor planejado no Actual para a categoria no mês. O par de leitura é "orçado vs realizado".
_Evitar_: planejado, budget (em texto)

**Envelope** / **Tracking**:
Os dois modos de orçamento do Actual. São nomes do Actual e ficam em inglês.

**Capacidade**:
No modo Envelope, quanto o mês tem reservado numa categoria: saldo trazido + alocado.
_Evitar_: financiado, financiada, financiamento (quando é o Envelope), verba

**Cobertura**:
A comparação entre a despesa projetada e a capacidade. Sem capacidade suficiente, a categoria fica
"sem cobertura"; a diferença é o "gap de cobertura".
_Evitar_: gap de financiamento, subfinanciado

**Saldo trazido**:
No modo Envelope, o saldo que a categoria trouxe do mês anterior (carry-in). Entra na capacidade
junto com o alocado, e gastar além do alocado é "usar saldo trazido". Não é o caixa.
_Evitar_: saldo acumulado (do Envelope), carry-in (em texto)

**A orçar**:
O dinheiro recebido que ainda não foi colocado em envelope. Negativo significa sobrealocação.
_Evitar_: a alocar, to budget

**Meta**:
No modo Tracking, o objetivo da categoria no mês, do próprio Actual. Nunca nomeia teto nem alvo de
pilar.

## Tempo

**Mês em andamento**:
O mês que ainda não terminou. Nele o realizado termina hoje e palavra de juízo não vale.
_Evitar_: mês corrente, mês atual

**Mês fechado**:
Mês que terminou. É onde cabe veredito.
_Evitar_: mês encerrado, mês passado

**Mês futuro**:
Mês que ainda não começou. Nele não há realizado: só agendado, lançamento futuro e orçado, e
palavra de juízo não vale. Cada página navega até o último mês em que tem dado.

**Lançamento futuro**:
Transação que já existe no orçamento com data depois de hoje — a parcela de cartão já lançada,
por exemplo. Não é agendado (o agendamento promete; o lançamento já está no razão) nem realizado.

**Mês anterior**:
O mês imediatamente antes do mês exibido, quando o texto compara os dois.

**Realizado**:
O que aconteceu de fato até agora, por lançamento.
_Evitar_: efetivo, gasto real

**Agendado**:
O que um agendamento do Actual promete para uma data. É valor conhecido, não estimado.
_Evitar_: previsto, compromisso, contas a pagar

**Projetado**:
A estimativa da Projeção: agendamento mais a mediana histórica das categorias sem agendamento.
_Evitar_: previsão, estimado

**Pendente**:
Agendamento que ainda não foi pago, esteja a data por vir ou não.

**Atrasado**:
Agendamento ou parcela pendente com data passada. É um recorte de Pendente, não sinônimo.
_Evitar_: vencido, em atraso

**Custo mensal agendado**:
Quanto as saídas dos agendamentos ativos custam por mês, cada uma convertida para um mês: mensal
pelo valor, semanal × 52 ÷ 12, anual ÷ 12. Ficam fora o agendamento de uma vez, o que termina no
mês em andamento e o que não mexe no caixa. É a manchete da página Agendamentos.
_Evitar_: custo fixo mensal, compromisso mensal, equivalente mensal

**Por mês**:
O valor de um agendamento convertido para um mês, pela regra do custo mensal agendado.
_Evitar_: mensalizado

**Agendado em cada mês**:
A soma das ocorrências de saída que caem num mês, pagas e pendentes, pelo valor agendado. Não é o
custo mensal agendado: muda de mês para mês com os anuais e com o que começa ou termina.

## Caixa, contas e dívida

Caixa e resultado respondem a perguntas diferentes. **Caixa** é "vou ter dinheiro na conta?" — o
saldo que muda com transferências. **Resultado** é "ganhei ou perdi no mês?" — receita menos
despesa, sem transferência. Toda superfície que mostra um dos dois diz no tooltip qual é.

**Caixa**:
A soma dos saldos das contas no orçamento, em reais.
_Evitar_: saldo acumulado, saldo on-budget, posição de caixa

**Caixa do dia**:
Quanto o caixa muda num dia: receita menos despesa, mais as transferências que entram ou saem do
orçamento (empréstimo recebido, devolução de empréstimo, aporte, resgate). É o número do
calendário. Não é resultado. Cada movimento segue sua data contábil: transferências internas
na mesma data somam zero; em datas distintas cada ponta afeta seu dia, sem virar receita ou despesa.
_Evitar_: resultado do dia (no Calendário), líquido do dia (no Calendário)

**Saldo previsto do mês**:
No Dashboard de um mês futuro: resultado dos agendamentos, mais transferências, menos o orçado
sem agenda (o que o orçado de cada categoria passa do que já está agendado ou lançado), mais a
receita só orçada. Não inclui o saldo das contas e, sem orçado do mês, não existe. Mistura o
agendado com o que só está orçado, por isso não se chama Agendado.
_Evitar_: sobra do mês

**Saldo**:
O saldo de uma conta. Preserva o sinal: negativo é cheque especial, fatura ou drawdown.
No orçamento, todas as contas seguem o mesmo corte: até hoje no mês corrente e até o fim do
mês no passado. Parcelas futuras e retratos de dívida total não substituem esse saldo datado.

**Saldo bancário**:
A soma dos saldos das contas bancárias no orçamento — sem cartão e sem empréstimo. O limite do
cheque especial não entra: aparece ao lado. Nos 60 dias da Projeção a compra fica no cartão e a
fatura sai do saldo bancário no prazo de pagamento.

**Sem conta pagadora**:
Fatura ou agendamento que nenhuma conta bancária tem agendado para pagar. Entra no saldo bancário
somado, nunca no de uma conta: o app não escolhe de onde o dinheiro sai.

**No orçamento** / **Fora do orçamento**:
O perímetro da conta no Actual.
_Evitar_: on budget, off budget, on-budget, off-budget

**Folga diária**:
Quanto dá para gastar por dia até o próximo salário, depois de separar do saldo bancário o que já
tem destino: agendamentos e lançamentos futuros, faturas de cartão, o aporte do mês que falta, os
essenciais projetados e a margem de segurança. Receita ainda não recebida e cheque especial não
entram. No Envelope é a do pool de envelopes, até o fim do mês.
_Evitar_: discricionário diário, verba diária, orçamento diário

**Folga até o salário**:
O total da folga, antes de dividir por dia. Negativa, lê-se "falta até o salário" e não tem teto
diário. É outro número, e não se chama só "folga".

**Folga do mês**:
O total que sobra até o fim do mês, no Envelope. É outro número, e não se chama só "folga".

**Resultado do mês**:
Receita recebida menos despesa operacional, sem transferência: empréstimo recebido ou devolvido e
aporte mudam o caixa, não o resultado — aporte não é despesa. Positivo se lê "Superávit do mês";
negativo, "Déficit do mês"; zero, "Resultado do mês". A mesma conta vale no mês fechado e no mês
em andamento, com a receita e a despesa até hoje. Quando o holerite muda a receita ou a despesa, a
tela diz "Resultado com o holerite" (e "Receita com o holerite", "Despesa com o holerite"); sem isso,
o número é o mesmo de Entradas − saídas nas contas.
_Evitar_: sobra do mês, resultado operacional, déficit operacional

**Entradas − saídas nas contas**:
A manchete de Transações no mês: o que entrou menos o que saiu das contas do orçamento em reais, até
hoje no mês em andamento. Ficam de fora transferências, contas fora do orçamento, outras moedas e os
descontos do holerite, que não passam pelas contas. Não é o Resultado do mês: com holerite, os dois
diferem pelos aportes e pela amortização do consignado descontados nele.

**Contas do mês sem o dinheiro do dia 1º**:
No Mês à frente, a parte das despesas do mês que o saldo do começo do mês não paga. Entram as
despesas já feitas e as agendadas do mês inteiro, menos esse saldo. Ficam de fora a receita do mês e
o gasto não agendado. Não é a Folga até o salário, que vai de hoje ao próximo salário.
_Evitar_: falta para cobrir o mês

**Contribuição do empregador**:
FGTS e contrapartida da patrocinadora, fora da receita-base e dos pilares. No Plano soma todos os
holerites do mês e, quando há mais de um, diz quais ("mensal + 13º"); a página Holerite mostra só o
escolhido.

**Poupança do mês**:
Aportes líquidos de Investimentos e Reserva — aporte soma, resgate reduz — mais a poupança do
holerite — contrapartida da patrocinadora e FGTS — quando existe, com a taxa de aporte ao lado.
Valor e percentual usam a mesma base: a taxa de aporte com o holerite é a poupança líquida mais a
do holerite dividida pela receita-base mais essa mesma poupança. Nela contam só a contrapartida da
patrocinadora e o FGTS, diferente da "Poupança no holerite" da página, que inclui a previdência
descontada. Não é a sobra do mês. Negativa, aparece com sinal.
_Evitar_: sobra do mês

**Ficou em caixa**:
O Resultado do mês menos os aportes líquidos, a amortização do consignado e o consignado de
composição desconhecida: o que sobrou
depois de guardar, já devolvendo ao caixa o que foi resgatado. É a linha de caixa, não a sobra do mês.
_Evitar_: sobra do mês

**Composição desconhecida**:
Parcela de consignado do holerite sem extrato do contrato nem correção automática que separe juros e
principal. Se lançada numa categoria de despesa, a parcela continua na despesa do mês. A parcela
que aparece apenas no holerite sai do caixa e fica fora da despesa, da poupança e da amortização
até haver uma fonte para a composição.

**Saída de caixa do mês**:
Despesa operacional mais as transferências líquidas que saem do orçamento (aporte, resgate,
empréstimo, amortização). Não inclui receita e não é o Resultado do mês.
_Evitar_: saída líquida de caixa

**Fatura em aberto**:
O ciclo corrente do cartão mais a fatura fechada a pagar e o saldo em rotativo. Não é o mesmo
que limite em uso.

**Fatura fechada a pagar**:
O restante da fatura cujo ciclo já terminou e que ainda está no prazo de pagamento, incluindo
a carência de confirmação. Pode ser real, informada pelo banco, ou estimada pelas compras
do ciclo menos pagamentos vinculados após o fechamento. A estimativa aparece como tal e
é substituída pela fatura real. O prazo de pagamento avança para o próximo dia útil.

**Limite em uso**:
O razão inteiro do cartão — o "usado" do limite.

**Cheque especial**:
O crédito da conta corrente usado quando o saldo fica negativo.

**Dívida**:
Obrigação a pagar: empréstimo ou financiamento. "Financiamento" só nomeia dívida, nunca o
Envelope.

## Dados e integração

**Sincronização**:
Trazer as transações do banco para o Actual.
_Evitar_: sync (no texto), atualização de extrato

**Open Finance**:
O regime de compartilhamento de dados bancários. **Pluggy** é o provedor, e **conexão** é o
vínculo com uma instituição.

**Conectar banco**:
Criar uma conexão pelo widget da Pluggy na Configuração, restrito ao MeuPluggy (até 5 conexões); um
item pode trazer contas de vários bancos. Renovar abre o mesmo widget para uma conexão existente.
Toda conexão entra na lista própria do Actual+ e alimenta os dados complementares (consentimentos,
faturas, limites, dívidas, investimentos, identidade); a sincronização de lançamentos é do Actual.
O **vínculo de contas** (`pluggy.vinculos`, conta Pluggy → conta do orçamento) fica só no Actual+ e
vale antes do vínculo que o Actual já tem.

**Favorecido**:
Quem recebeu o dinheiro da transação.
_Evitar_: beneficiário, comerciante, estabelecimento, payee (em texto)

**Sem categoria**:
Transação que ainda não tem categoria.
_Evitar_: não categorizada, não classificada, uncategorized (em texto)

**Regra de favorecido**:
Regra do Actual que troca o favorecido de uma transação importada pelo favorecido de sempre,
reconhecido pelo texto que o banco manda.
_Evitar_: PRE (em texto), normalização (em texto)

**Regra de categoria**:
Regra do Actual que preenche a categoria de uma transação que chega sem categoria, a partir do
favorecido.
_Evitar_: REGULAR (em texto)

**Proposta**:
Regra sugerida pela Automação a partir do histórico. Só chega ao Actual quando você a aprova.
_Evitar_: sugestão de regra, candidato (em texto)

**Conflito**:
Proposta que não pode ser aplicada como está: outra regra, um agendamento ou o próprio orçamento
contradiz o que ela faria. Um conflito se dispensa; não se aplica.

**Juntar regras**:
Proposta que deixa uma regra só por destino: a regra que fica recebe as alternativas das outras
("notas contiver “a” ou “b”") e as que saem são apagadas no Actual. Também é o que acontece com uma
proposta nova cujo destino já tem regra: ela entra na regra existente em vez de criar outra.

**Baixa confiança**:
Proposta com evidência fraca. Fica fora da fila de revisão até você pedir para vê-la.
_Evitar_: Analytics (em texto)

## E-mails

Cada e-mail tem um nome só, e o rótulo na Configuração é esse nome: **Agenda do dia**, **Resumo
diário**, **Resumo semanal**, **Executivo mensal**, **Plano Consciente**, **Orçado vs Realizado**,
**Orçamento e projeção**. Rótulo genérico na Configuração (Manhã, Diário, Mensal) é o mesmo
problema com outra cara.
_Evitar_: e-mail matinal, relatório mensal

A grafia é **e-mail**.

**Viagens a trabalho** (*Work trips*):
Bloco do Executivo mensal com diárias recebidas, reembolso de transporte, gasto bruto e saldo das
viagens.

## Indicadores do mercado

**Mercado**:
A página de indicadores do Brasil e de preços de criptomoedas. Um indicador entra nela ao lado do
dado que ele afeta — não é um portal de economia.

**Indicador**:
Um valor oficial do Banco Central ou do IBGE que encosta no orçamento: Dólar, Euro, Guarani e Peso
argentino PTAX, Selic, CDI, Juros médios PF, Rotativo médio PF, Poupança, IPCA mensal e 12m, INPC
mensal e 12m, TR. Cada um carrega a data de referência da série. O preço de uma criptomoeda não é indicador oficial: é preço de mercado,
lido da CoinGecko, e a página diz a hora da leitura.

**Variação** (de um indicador):
O quanto a leitura mudou HOJE. Série diária compara com a leitura anterior e fica "estável" em dia
não útil; série mensal só tem variação no dia em que a competência nova foi lida; criptomoeda
compara com 24 horas atrás ("em 24h").

**Indexador**:
O índice que corrige um contrato de dívida, transcrito do extrato (`TR` no financiamento de exemplo,
`INPC` no CREDORA). Não é sinônimo de "indicador".

**Referência de liquidez**:
O que a Reserva usa para se comparar: CDI/Selic. Nunca é rendimento esperado — a Reserva não tem
taxa de produto cadastrada.

**Custo de oportunidade**:
Para Investimentos (ações), o que a renda fixa livre de risco (CDI) pagaria no lugar. Nunca
"rendimento esperado".

## Configuração

**Próximos passos**:
Lista consultiva, na página Configuração, do que falta configurar sem impedir o sync — cada item
pode ser dispensado. Nunca bloqueia como o erro obrigatório de `setupNeeded`.

**Registros do sistema**:
O log do daemon lido do journal do systemd, nos Detalhes técnicos da página Sobre (menu ⋯), numa
seção que só existe no desktop (a partir de 1024px). Filtra por nível e texto; as linhas de dados só entram com o nível "Tudo, com
dados" e nunca com o modo privacidade ligado.
_Evitar_: "Logs" (como título na interface)

## Equivalentes em inglês

Os nomes ingleses abaixo descrevem os mesmos conceitos das definições em português.
O idioma muda o nome apresentado, não o significado financeiro. Nomes de contas,
categorias, favorecidos e notas do orçamento continuam no idioma em que foram escritos.

| Português (Brasil) | English |
|---|---|
| Receita | Income |
| Receita recebida | Income received |
| Receita-base | Base income |
| Receita extraordinária | Extraordinary income |
| Holerite | Payslip |
| Vencimentos | Earnings |
| Tributos retidos na fonte | Withholding taxes |
| Salário líquido de tributos | Salary net of taxes |
| Líquido creditado | Net amount credited |
| Descontos do holerite | Deductions from pay |
| Previdência do 13º, férias ou PLR | Pension from extraordinary payslips |
| Despesas descontadas no holerite | Payroll deductions |
| Linha do holerite | Payslip line |
| Desconto de adiantamento | Advance deduction |
| Pela conta | From the account |
| Despesa | Expense |
| Despesa operacional | Operating expense |
| Abatimento | Expense credit |
| Reembolso | Reimbursement |
| Estorno | Income reversal |
| Entradas / Saídas | Incoming / Outgoing |
| Transferência | Transfer |
| Aporte | Contribution |
| Resgate | Withdrawal |
| Plano Consciente | Conscious Spending Plan |
| Pilar | Pillar |
| Fixos | Fixed costs |
| Gasto livre | Guilt-free spending |
| Investimentos | Investments |
| Reserva | Emergency fund |
| Taxa de aporte | Contribution rate |
| Outros | Other |
| Teto | Cap |
| Alvo | Target |
| Piso | Minimum |
| Pilar em dia | Pillar on track |
| Não alocado | Unallocated |
| Orçado | Budgeted |
| Envelope / Tracking | Envelope / Tracking |
| Capacidade | Capacity |
| Cobertura | Coverage |
| Saldo trazido | Carryover balance |
| A orçar | To budget |
| Meta | Budget goal |
| Mês em andamento | Month in progress |
| Mês fechado | Closed month |
| Mês futuro | Future month |
| Lançamento futuro | Future transaction |
| Mês anterior | Previous month |
| Realizado | Actual |
| Agendado | Scheduled |
| Projetado | Projected |
| Pendente | Pending |
| Atrasado | Overdue |
| Custo mensal agendado | Monthly scheduled cost |
| Por mês | Per month |
| Agendado em cada mês | Scheduled by month |
| Caixa | Cash |
| Caixa do dia | Daily cash flow |
| Saldo previsto do mês | Expected month balance |
| Saldo | Balance |
| Saldo bancário | Bank balance |
| Sem conta pagadora | Without a paying account |
| No orçamento / Fora do orçamento | On budget / Off budget |
| Folga diária | Daily spending allowance |
| Folga até o salário | Allowance until payday |
| Folga do mês | Monthly spending allowance |
| Resultado do mês | Monthly result |
| Entradas − saídas nas contas | Incoming − outgoing in accounts |
| Contas do mês sem o dinheiro do dia 1º | Month's bills without money from day 1 |
| Contribuição do empregador | Employer contribution |
| Superávit do mês | Monthly surplus |
| Déficit do mês | Monthly deficit |
| Poupança do mês | Monthly savings |
| Ficou em caixa | Left in cash |
| Composição desconhecida | Unknown breakdown |
| Saída de caixa do mês | Cash outflow for the month |
| Aporte líquido | Net contribution |
| Saldo após aportes | Balance after contributions |
| Patrimônio-alvo | Target balance |
| Fatura em aberto | Open card bill |
| Fatura fechada a pagar | Closed card bill due |
| Limite em uso | Credit limit used |
| Cheque especial | Overdraft |
| Dívida | Debt |
| Sincronização | Synchronization |
| Open Finance | Open Finance |
| Conectar banco | Connect bank |
| Favorecido | Payee |
| Sem categoria | Uncategorized |
| Regra de favorecido | Payee rule |
| Regra de categoria | Category rule |
| Proposta | Proposal |
| Conflito | Conflict |
| Juntar regras | Merge rules |
| Baixa confiança | Low confidence |
| Agenda do dia | Daily agenda |
| Resumo diário | Daily summary |
| Resumo semanal | Weekly summary |
| Executivo mensal | Monthly executive report |
| Orçado vs Realizado | Budgeted vs Actual |
| Orçamento e projeção | Budget and Projection |
| Mercado | Market |
| Indicador | Indicator |
| Variação | Change |
| Indexador | Contract index |
| Referência de liquidez | Liquidity benchmark |
| Custo de oportunidade | Opportunity cost |
| Próximos passos | Next steps |
| Registros do sistema | System logs |
