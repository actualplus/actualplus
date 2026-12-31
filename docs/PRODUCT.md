# Princípios de produto

O que decide uma mudança de código. O nome de cada conceito está no [CONTEXT.md](../CONTEXT.md);
o visual, no [DESIGN.md](DESIGN.md); a segurança, no [THREAT-MODEL.md](THREAT-MODEL.md).

## Para quem é

- **Uma pessoa por instalação**, com conta em banco brasileiro, no próprio servidor. Não há
  multiusuário nem papéis.
- **Complemento do Actual Budget**, que continua dono do orçamento. O que o Actual decide
  (pago, transferência, categoria, agendamento), o app lê do jeito dele em vez de inferir.

## O que promete e o que não faz

- Promete: trazer e conferir os lançamentos, dizer quanto dá para gastar e avisar antes de faltar
  dinheiro.
- Não paga nem transfere dinheiro e não substitui o Actual.
- Não dá número sem base: o que os dados não sustentam fica em texto ou de fora.

## Verdade do número

- **Ausência não é zero.** Fonte que falhou, mês sem dado, campo ausente ou cobertura parcial
  aparecem como indisponível ou parcial, nunca como `0`, lista vazia ou total completo.
- **Um assunto, um número.** Receita, despesa, transferência e aporte saem de
  `actual/fluxo.js`; agendado sai de `actual/cash-events.js`. Consumidor novo usa essas fontes, não
  escreve o próprio SQL (`tests/um-assunto-um-numero.test.js`).
- **Saldo preserva o sinal.** Sem `Math.abs()`: negativo é cheque especial, fatura ou drawdown.
- **Conta e categoria se identificam por ID** (`actual/accounts.js`, `actual/categories.js`),
  porque o nome muda no Actual. Referência perdida não cai em outra por semelhança.
- **Relatório usa o valor pago**, não o agendado.

## Natureza do dinheiro

Todo lançamento, agendamento, parte de divisão e valor orçado ou projetado tem uma única natureza,
decidida por `naturezaDe` (`actual/classificacao.js`):

- **Receita**: dinheiro ganho. **Despesa**: consumo, juros e encargos; reembolso em categoria de
  despesa abate a despesa.
- **Transferência**: empréstimo, amortização de principal, aporte, resgate e movimento interno entre
  contas. Muda o caixa ou o patrimônio, nunca o resultado. Aporte, resgate, empréstimo e interna são
  subtipos dela.
- **Categoria de aporte**: só a configurada em Investimentos e Reserva. Configurada por ID, vale
  aquela categoria (ou o destino, se foi fundida), e outra com o mesmo nome segue a natureza do grupo;
  se o ID não existe mais, nenhuma vale. Configurada em texto, casa pelo nome, sem diferenciar
  maiúsculas.
- **Abertura**: o saldo inicial de conta. Não é receita, despesa nem transferência e não entra em
  total de nenhuma das três.
- Na parcela de dívida dividida, o principal é transferência e os juros são despesa.
- Em centavos: resultado = receita − despesa; variação do caixa = resultado + transferências que
  cruzam as contas do orçamento (+ abertura); o movimento interno soma zero.

| Caso | Natureza |
|---|---|
| Saldo inicial de conta, positivo ou negativo | abertura |
| Entrada sem categoria | despesa (abate) |
| Saída sem categoria | despesa |
| Reembolso em categoria de despesa | despesa (abate) |
| Estorno em categoria de receita | receita (abate) |
| Empréstimo recebido ou pago, com conta vinculada | transferência (empréstimo) |
| Empréstimo recebido ou pago no grupo de transferência, sem vínculo | transferência |
| Parcela dividida: principal / juros | transferência / despesa |
| Parcela de dívida não dividida, categoria de despesa | despesa (a conta inteira) |
| Juros lançados na conta da dívida | fora do resultado (conta fora do orçamento) |
| Aporte e resgate, com ou sem conta vinculada, em qualquer grupo | transferência (aporte, resgate) |
| Pagamento de fatura e movimento entre contas do orçamento | transferência (interna) |
| Transferência para conta fechada, fora do orçamento ou em dólar | transferência |
| Divisão | cada parte com a sua natureza |
| Categoria oculta | a do grupo |
| Categoria apagada | como sem categoria |
| Categoria fundida | a da categoria de destino |
| Grupo de transferência renomeado, fora dos padrões | a do grupo (receita ou despesa) |
| Lista de padrões de transferência vazia | grupo não marca transferência; vínculo e aporte marcam |

Entrada sem categoria, parcela não dividida e juros na conta da dívida dependem de decisão de
produto e estão assim até lá. Tendência, concentração e alertas de Insights, tags, totais do dia e
da semana, conciliação e regras de importação ainda têm critério próprio
(`tests/natureza-guarda.test.js` lista os arquivos; a lista só diminui).

## Tempo

- **Mês em andamento não é mês fechado.** O realizado termina hoje; `desvio`, `déficit` e
  `alvo atingido` só julgam período terminado.
- **Mês futuro não tem realizado nem veredito**: só agendado, lançamento futuro e orçado. O regime
  vem de `monthRegime` (`lib/format-shared.js`).
- **Regra temporal se testa** no dia 1, no 15, no 25, no último dia e no mês fechado (e no futuro,
  se a página navega até lá): salário e faturas mudam o resultado dentro do mês.
- **Pago é lançamento vinculado ao agendamento ou marcação manual**, nunca proximidade,
  favorecido ou valor. Ocorrência inferida é sempre pendente (`actual/schedule-occurrences.js`).
- **Pagar pela Agenda lança pelo caminho do Actual**, com a data de hoje e o vínculo do
  agendamento, e uma ocorrência nunca gera dois lançamentos. Repetir depois de uma falha conclui
  o que faltou, e um lançamento já criado nunca é relatado como não criado. "Pular" avança sem
  lançar. A confirmação e o pagamento sincronizam antes de decidir: sem conexão com o Actual
  Budget, nada é lançado e a tela diz por quê. Pagar uma vencida não encerra as seguintes: a que
  o Actual daria por quitada com o lançamento de hoje segue pendente, com **Pagar**, **Pular** e
  **Já paga**. A pendente continua na Agenda mesmo com a série encerrada, pagá-la não cria
  vencimento novo, e o lançamento da ocorrência seguinte nunca é oferecido como o dela.
  Sincronização que não responde em 20 segundos recusa o pagamento sem lançar. Quando o
  lançamento não pode ser confirmado, o **Pagar** daquela ocorrência fica bloqueado.

## Dinheiro

- **Transferência não é despesa e empréstimo não é receita**: mudam o caixa, não o resultado.
- **Caixa e resultado são perguntas diferentes.** Todo número diz qual dos dois é.
- **Crédito em categoria de despesa é abatimento**, não receita, e o total da categoria pode ficar
  negativo (no Envelope, só a célula do envelope fica sem negativo).
- **`Xfers` é grupo técnico**: fora da despesa operacional. Investimentos e Reserva moram nele:
  quem exclui o grupo precisa somar os dois explicitamente.
- **Parcela de empréstimo é split**: capital é transferência para a conta de dívida, juros é
  despesa. Saldo para liquidação informado pelo banco não é o principal restante.
- **Taxa do Open Finance é razão anual** (`0.112` = 11,2% ao ano).

## Orçamento

- **Tracking e Envelope não se misturam.** No Tracking, `balance` é o que resta da meta do mês; no
  Envelope, capacidade é saldo trazido + alocado e `balance` é o disponível. Alocação não é
  previsão.
- **Modo de orçamento nunca muda por SQL** (`preferences`, `reflect_budgets`, `zero_budgets`): só
  pela interface do Actual ou por `scripts/envelope-migration.js`, numa cópia.

## Cartão e caixa

- **A compra fica no cartão; o banco só vê a fatura.** Pagamento agendado para o cartão substitui
  a fatura estimada, nunca soma.
- **Limite em uso não é fatura em aberto**: o primeiro é o razão inteiro do cartão.
- **A folga não conta receita não recebida nem cheque especial.** Sem folga não há teto diário.
- **Projeção não inventa receita esporádica**: ela entra só se agendada, orçada ou com cadência
  ligada. Fora de `categorias.receitaRecorrente`, só é regular a receita com 9 meses desde o
  primeiro lançamento e valor em 80% deles; dentro dela, 4 meses e metade (`actual/forecast.js`).
- **A janela da Projeção é o mês em curso mais os 12 meses completos seguintes** (`PAGE_WINDOW`).
  Grade, gráficos e caixa acumulado mostram os 13; totais, médias e comparações somam só os 12
  completos e dizem o período.
- **A tabela mês a mês termina em Acumulado e Média nas duas páginas.** Acumulado soma os meses
  da janela em centavos, com o sinal e a cor da linha; Média divide pelos meses com dado. Mês
  sem dado fica fora dos dois, e o tooltip do Acumulado diz quantos meses entraram. Linhas de
  saldo (Caixa no fechamento e, no Envelope, Capacidade, Saldo trazido, Saldo final, A orçar e
  Gap de cobertura) mostram "—" no Acumulado para não contar o mesmo dinheiro várias vezes; a
  Média delas segue como em Relatórios.
- **Ano civil** (`GET /api/forecast/ano`, `actual/ano-civil.js`): o ano do primeiro mês somado pela
  Projeção, de janeiro a dezembro, na base de caixa: receita e despesa que passam pela conta. Mês
  fechado é o realizado de caixa (o mesmo de `comparar_orcado_previsto_realizado`); o mês em curso e
  os seguintes são os da Projeção. A grade "Realizado mês a mês" mostra mais nos meses com holerite:
  ela soma os descontos em folha. Aporte não é despesa, mesmo lançado em categoria de um grupo de
  despesa (a grade o mostra à parte, em Aportes). Envelope não tem orçado; o que falta fica indisponível com o
  motivo, nunca zero.
- **Visão do ano na Projeção** (`?visao=ano`): o seletor "Próximos 12 meses | Ano AAAA" abre o ano
  civil; a janela de 12 meses é a padrão. Mostra resultado, receita, despesa e caixa no fim de
  dezembro contra o orçado, o resultado acumulado e até seis categorias que passam do orçado.
  "Pode por mês" divide o orçado menos o gasto dos meses fechados pelos meses ainda abertos.

## Plano

- A base é a ideia de Morgan Housel (sobreviver antes de crescer, margem de erro) com os pilares
  de Ramit Sethi. Gasto livre dentro do teto não se julga.
- **Alvo de Investimentos e Reserva** é o maior entre o piso configurado e o aporte agendado
  (`aporteTargets`, `actual/aportes.js`).
- **Reserva vem antes de Investimentos**: enquanto incompleta, não se sugere aumentar
  Investimentos.
- **Não se cria indicador** para sorte e risco, mudança de gostos, status, pessimismo,
  "suficiente" ou taxa de retirada segura: o dado coletado não sustenta o número.
  Resultado de simulação com premissa informada pela pessoa é permitido, sempre rotulado como
  simulação; indicador do app com taxa escolhida pelo app, não.
- **Nunca se sugere antecipar recebimento**: salário tem data.

## Escrita no orçamento

- Grava-se pela API do Actual, por ação da pessoa ou por automação que ela ligou.
- Categorização automática por IA nasce desligada e só aceita categoria existente, sem
  ambiguidade, acima da confiança configurada.
- MCP e Pergunte são **somente leitura**.
