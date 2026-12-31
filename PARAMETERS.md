# Parâmetros do Actual+

> **Gerado por `node scripts/generate-parameters-doc.js` a partir de
> `config/config-schema.js`. Não edite à mão** — a próxima geração sobrescreve.

A configuração vive em `~/.cache/actualplus/parameters.json` e se edita pela
página **/configuracao** do frontend web. Este documento é a referência do
arquivo; a mesma explicação aparece ao lado de cada campo no formulário.

O `.env` guarda apenas 9 variáveis de bootstrap — as que precisam existir antes
do arquivo que elas ajudam a consertar. Veja `.env.example`.

**Dinheiro está sempre em CENTAVOS** no arquivo. O formulário exibe e aceita
reais; a conversão acontece na página.

**Segredos** (marcados com 🔒) nunca voltam ao browser: o `GET /api/config`
informa apenas se o campo está preenchido, e o formulário só os envia quando você
digita um valor novo.

## Índice

- **Plano** — Plano Consciente · Quanto guardar, no total · Folga diária · Como projetar o futuro
- **Contas e categorias** — Contas · Pilares · Receita · Aporte · Viagens a trabalho · Categorias especiais · Envelope
- **Automação** — Sincronização · Automação · Captura pelo iPhone
- **Avisos** — Notificações · E-mail · Pushover · Web Push (PWA)
- **Conexões** — Actual Budget · Pluggy · IA · CoinGecko
- **Sistema** — Aparência · Acesso · Conector para Claude e ChatGPT

## Plano

### Plano Consciente

*Quanto cabe em cada pilar?* Defina os tetos e pisos de cada pilar.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `plano.fixedRatioMax` | percent | `0.7` | Ramit canônico é 50–60%; o padrão do projeto é 70%. No pilar realizado, atenção a partir de 80% do teto e reprovação acima do teto. No gráfico Rigidez, atenção depois do teto até 10 pontos percentuais acima dele; além disso, crítico. São duas leituras diferentes. (mín 0, máx 1) |
| `plano.guiltFreeRatioMax` | percent | `0.2` | Ramit canônico é 20–35%; o default do projeto é 20%. (mín 0, máx 1) |
| `plano.savingsRatioMin` | percent | `0` | Mínimo de aporte do mês na Reserva, em % da receita-base. O alvo é o maior entre este piso e o aporte agendado. Ramit canônico é 5–10%; 0 deixa só o agendado. (mín 0, máx 1) |
| `plano.investmentRatioMin` | percent | `0` | Mínimo de aporte do mês em Investimentos, em % da receita-base. O alvo é o maior entre este piso e o aporte agendado. Ramit canônico é 10%; 0 deixa só o agendado. (mín 0, máx 1) |
| `plano.extraordinarioReservaPct` | percent | `0.5` | Parte da Receita extraordinária (férias, PLR, 13º, bônus) que resta depois de cobrir o que passou dos tetos no mês e vai para a Reserva ou, se a regra Dívida × Reserva indicar, para a dívida cara. As três partes somam 100%. (mín 0, máx 1) (avançado) |
| `plano.extraordinarioInvestimentoPct` | percent | `0.3` | Parte da Receita extraordinária que resta depois de cobrir o que passou dos tetos no mês e vai para Investimentos. As três partes somam 100%. (mín 0, máx 1) (avançado) |
| `plano.extraordinarioGastoLivrePct` | percent | `0.2` | Parte da Receita extraordinária que resta depois de cobrir o que passou dos tetos no mês e fica para Gasto livre. As três partes somam 100%. (mín 0, máx 1) (avançado) |

### Quanto guardar, no total

*Quanto guardar, no total?* Defina os meses de reserva e o patrimônio-alvo de Reserva e Investimentos.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `plano.reserveTargetMonths` | number | `6` | Alvo dinâmico = este número × gasto médio dos últimos 3 meses. Default Ramit: 6. Enquanto a reserva estiver incompleta, o prompt do LLM bloqueia sugestões de aumentar Investimentos e manda para a Reserva o que sobrar. (mín 1) |
| `plano.savingsTarget` | money (R$) | `0` | Patrimônio-alvo da conta de reserva. 0 desabilita. (mín 0) (avançado) |
| `plano.investmentTarget` | money (R$) | `0` | Patrimônio-alvo na conta de Investimentos. 0 desabilita. Mostra progresso (saldo / patrimônio-alvo) no Executivo mensal. (mín 0) (avançado) |

### Folga diária

*Qual é a sua folga diária?* Escolha a origem e a margem da folga diária.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `plano.safetyMarginModo` | enum | `"manual"` | No Tracking, reserva o valor manual, o custo mensal do cabeçalho de Agendamentos ou a despesa média · 3 meses completos (a do Executivo mensal). Se a leitura automática falhar, a folga fica parcial. — valores: `manual`, `agendado`, `media` |
| `plano.safetyMargin` | money (R$) | `null` | Valor usado na origem Manual, descontado do saldo bancário antes de calcular a folga diária. Vazio = margem não definida. Nas origens automáticas, o valor vem de Agendamentos ou da média de 3 meses. (mín 0) |

### Como projetar o futuro

*Como projetar o futuro?* Ajuste o retorno real esperado e as cadências da projeção.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `plano.expectedRealReturn` | percent | `0` | Taxa de retorno real anual usada na projeção de patrimônio de 10 anos do card Patrimônio. 0 = acumulação pura (só o alvo de aporte do mês), sem inventar precisão. A projeção é extrapolação de poucos meses de histórico e vem com uma faixa de sensibilidade — não é promessa de receita. (mín 0, máx 0.2) (avançado) |
| `forecast.cadenceFollows` | pairs | `[]` | Categorias cuja cadência na Projeção segue um AGENDAMENTO em vez do próprio histórico. O total anual realizado da categoria é dividido igualmente entre as ocorrências do agendamento nos 12 meses à frente; meses sem ocorrência ficam zerados. Serve para gasto que acontece por CAUSA de um evento agendado — viagem nas férias. Sem isso, categoria esporádica repete os meses do ano anterior, o que erra quando o evento muda de mês. O padrão casa por substring, sem diferenciar maiúsculas. (avançado) |

## Contas e categorias

### Contas

*Quais contas entram?* A lista de contas é chaveada por ID, que é o que sobrevive a uma renomeação no app do Actual. O papel de cada conta substitui as seis listas por nome que existiam antes (cheque especial, cartão, empréstimo, ilíquida, Pluggy, investimento/reserva).

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `contas` | accounts | — | Cada conta precisa do código dela no Actual (Configurações → Contas) e de um rótulo. O rótulo é a chave do histórico de patrimônio: renomeá-lo reescreve só o mês em andamento, e os meses fechados ficam órfãos. **obrigatório** |
| `contas[].id` | text | — |  **obrigatório** |
| `contas[].rotulo` | text | — |  **obrigatório** |
| `contas[].papel` | enum | `"corrente"` | corrente = conta comum · cartao = fatura em aberto não é estouro · emprestimo = saldo devedor esperado · reserva = liquidez para imprevistos (Reserva/Tesouro) · investimento = crescimento de patrimônio · patrimonio = bem sem liquidez imediata (imóvel) · fgts = FGTS, conta fora do orçamento alimentada pelo holerite (ilíquida) · previdencia = previdência complementar, conta fora do orçamento alimentada pelo holerite (ilíquida; pode haver várias, uma por plano). — valores: `corrente`, `cartao`, `emprestimo`, `reserva`, `investimento`, `patrimonio`, `fgts`, `previdencia` |
| `contas[].chequeEspecial` | money (R$) | — | No modo Automático, este valor só é usado quando o banco não informa o limite; em branco não apaga o limite informado pelo banco. No Manual, um valor preenchido tem prioridade. Zero não permite calcular percentual de uso. A faixa do cheque especial vem dos últimos 30 dias: atenção com mais de 3 dias no negativo; crítico com ≥70% de uso em algum dia ou mais de 10 dias no negativo; estouro ≥100% ou excesso não contratado informado pelo banco. (mín 0) |
| `contas[].chequeEspecialModo` | enum | `"auto"` | Automático usa o fato do banco, inclusive quando ele informa zero, e só recorre ao valor digitado quando o banco não relata nada. Manual força o valor digitado sem ocultar excesso não contratado. — valores: `auto`, `manual` |
| `contas[].limiteCartao` | money | — | Usado só quando a Pluggy não informa o limite do cartão, na moeda da conta (inclusive USD). O limite da Pluggy, quando existe, prevalece. Em branco o cartão fica sem limite informado e sem percentual. (mín 0) |
| `contas[].contrapartida` | percent | `0` | Percentual do valor do participante que a patrocinadora deposita na mesma data. 0 (padrão) não lança contrapartida; 100 deposita o mesmo valor. Só vale em conta com papel "previdencia". (mín 0, máx 2) |
| `contas[].contrapartidaTeto` | money (R$) | — | Valor máximo da contrapartida por holerite. Em branco não limita. Só vale em conta com papel "previdencia". (mín 0) |
| `contas[].pluggy` | boolean | `false` | Marca as contas que o bank sync do Actual importa pela Pluggy, separando-as de SimpleFIN e outras conexões. Vazio = todas as contas vão pelo caminho Pluggy. Vincule cada banco pela Pluggy dentro do próprio Actual Budget. |
| `contas[].extratoDiaUtil` | boolean | `false` | Para banco que atualiza o saldo no fim de semana mas só publica as transações no dia útil. Em sábado, domingo, feriado nacional e no dia útil seguinte, a diferença entre o razão e o saldo do banco desta conta fica no log e não vira alerta. |
| `contas[].dividaId` | text | — | Preenchido pela Central de dívidas (página Contas) ao confirmar o vínculo com um contrato de crédito ativo. Só é válido em conta papel "emprestimo"; vazio desvincula. |
| `contas[].investimentoItemIds` | list | `[]` | Preenchido pela seção "Investimentos" (página Contas) ao confirmar o vínculo com um ou mais itens Pluggy que compõem esta conta. Só é válido em conta papel "investimento" ou "reserva"; uma conta pode agregar vários itens, mas cada item só pode estar vinculado a uma conta. |

### Pilares

*O que é fixo e o que é livre?* Grupos ou categorias do orçamento que formam os pilares Fixos e Gasto livre. Match exato — vale tanto o nome de um grupo quanto o de uma categoria. O que não está em nenhum dos dois é Outros.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `categorias.fixos` | refList | `[]` | O que conta como custo fixo, para a razão fixos/receita (saudável < 50%) e para o pilar Fixos do Plano Consciente. |
| `categorias.gastoLivre` | refList | `[]` | O 4º pilar do Plano Consciente. Vazio omite o pilar e o sistema volta aos três originais. |

### Receita

*O que é salário?* A receita que se repete todo mês. O resto da receita conta como variável.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `categorias.receitaRecorrente` | refList | `["💼 Salário Líquido"]` | Salário. Qualquer categoria de receita FORA desta lista (13º, férias, bônus, reembolsos, receita avulsa) conta como receita variável no card "Receita" de Relatórios. Fora da lista, a Projeção só estima a receita pelo histórico com 9 meses e valor em 80% deles; dentro dela, com 4 meses e valor em metade. |

### Aporte

*Onde entra o aporte?* A categoria que categoriza o aporte de cada pilar. É por ela que o sistema acha o AGENDAMENTO de aporte; o alvo mensal é o maior entre ele e o piso dos pilares.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `categorias.reserva` | ref | — | Categoria (no orçamento) que categoriza o aporte à conta de reserva. Antes ela herdava do nome da CONTA quando vazia, o que fazia renomear a conta mudar a categoria por tabela. Agora são chaves independentes: preencha as duas. |
| `categorias.investimento` | ref | — | Categoria (no orçamento) que categoriza o aporte à conta de Investimentos. É por ela que o sistema acha o AGENDAMENTO de aporte; o alvo mensal é o maior entre ele e o piso de Investimentos. |

### Viagens a trabalho

*Categorias de viagens a trabalho* Escolha a categoria de receita das diárias e a de despesa dos gastos e reembolsos para mostrar o saldo das viagens no Executivo mensal.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `categorias.diariasViagem` | ref | — | Categoria em que você registra as diárias recebidas. |
| `categorias.viagensTrabalho` | ref | — | Categoria em que você registra os gastos e recebe os reembolsos de transporte. |

### Categorias especiais

*Categorias especiais* Categorias de transferência e dívida usadas pelo sistema.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `categorias.transferencia` | list | `["xfer"]` | Substrings em minúsculas que identificam grupos de transferência interna, excluídos da despesa operacional. "xfer" casa "🔄 Xfers". Ao renomear o grupo no Actual, acrescente o novo termo aqui — senão transferências passam a contar como despesa. (avançado) |
| `categorias.dividas` | refList | `[]` | Grupo ou categoria dos AGENDAMENTOS de parcela (cartão renegociado, financiamento, imposto parcelado). Alimenta "Dívida na renda" no Dashboard: cada agendamento vale o último pagamento ligado a ele. Empréstimo lançado em split entra sozinho pela conta de papel "emprestimo". Vazio oculta a linha. (avançado) |
| `categorias.irpfSaude` | refList | `[]` | Marca candidatas à dedução para revisão; não confirma dedutibilidade. Uma categoria só pode estar em uma das três listas fiscais. Vazio não lista nada. (avançado) |
| `categorias.irpfInstrucao` | refList | `[]` | Marca candidatas à dedução para revisão; não confirma dedutibilidade. Uma categoria só pode estar em uma das três listas fiscais. Vazio não lista nada. (avançado) |
| `categorias.irpfPrevidencia` | refList | `[]` | Marca candidatas à dedução para revisão; não confirma dedutibilidade. Uma categoria só pode estar em uma das três listas fiscais. Vazio não lista nada. (avançado) |

### Envelope

*Envelope* Escolha as categorias da folga diária e desde quando contar o Envelope.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `categorias.envelopeDiario` | categoryPairs | `[]` | Pool explícito de categorias de Gasto livre. A folga diária Envelope só usa o saldo destas categorias — dinheiro reservado em outros envelopes nunca vira valor disponível. A seleção é gravada por ID para sobreviver à renomeação; categorias removidas ficam indisponíveis até serem corrigidas. (avançado) |
| `actual.envelopeDesde` | text | `""` | Primeiro mês com orçado Envelope de verdade. Os meses anteriores são lidos como sem orçado — inclusive o mês que a abertura zerou, que o Actual guarda como "orçado igual ao gasto". Gravado pelo finalize-opening da migração. Só vale em Envelope; vazio lê todos os meses como o Actual os devolve. (avançado) |

## Automação

### Sincronização

*Quando sincroniza?* Quando o Actual+ busca os dados do banco e quando faz as atualizações rápidas.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `daemon.syncWindows` | hours | `[7,13,19,22]` | Horas em que o Actual+ busca tudo: banco, orçamento e leituras. A primeira janela envia a agenda do dia a partir das 7h e a última, o resumo diário, qualquer que seja o horário. A primeira e a última têm novas tentativas automáticas. Informe as horas de 0 a 23 separadas por vírgula, por exemplo 7,13,19,22. |
| `daemon.lightSyncWindows` | hours | `[8,9,10,11,12,13,14,15,16,17,18]` | Atualizações rápidas nas horas informadas (0 a 23, separadas por vírgula): o Actual busca transações novas e avisa no celular. Não envia e-mail nem usa IA. Horário que também está na sincronização completa roda a completa. Lista vazia desliga. |

### Automação

*O que faz sozinho?* O que o sistema escreve no orçamento sem perguntar. Autotransferência: Pix/TED entre contas próprias, detectados pela classificação do Open Finance ("mesma pessoa") e vinculados como transferência nativa do Actual. Categorias: sugestão da IA para transações sem categoria.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `autotransferencia.modo` | enum | `"off"` | Desligado, só detecta e registra. Ligado, transforma o Pix/TED entre contas próprias em transferência e apaga a duplicata que veio do banco. Se houver zero ou mais de um candidato na janela de ±2 dias, não vincula — o sistema não adivinha. — valores: `off`, `apply` |
| `autotransferencia.documentos` | list | `[]` | CPF/CNPJ do próprio usuário, com ou sem pontuação — normalizado para dígitos. NÃO é mais o gatilho do vínculo, que passou a vir da classificação do banco: serve para não repropor um documento já confirmado na fila de identidade e para manter autotransferência fora do aprendizado de regras de importação. Vazio é válido — o vínculo continua funcionando. — visível quando `autotransferencia.modo` = `apply` (avançado) · 🔒 |
| `llm.autoCategorize` | enum | `"off"` | Ligado, grava no orçamento a categoria que a IA sugerir para lançamentos sem categoria — só quando o nome bate exatamente e a confiança passa do mínimo. Dá para desfazer no Actual. Nunca grava em simulação. — valores: `off`, `apply` |
| `llm.autoCategorizeMinConfidence` | enum | `"alta"` | Piso de confiança da sugestão para gravar sozinho. — visível quando `llm.autoCategorize` = `apply` — valores: `alta`, `média`, `baixa` (avançado) |
| `llm.suggestPayees` | boolean | `false` | Sugere o favorecido de transações de cartão que a regra determinística nativa do Actual não resolveu. Só aparece no card de revisão manual — nunca grava sozinho. |

### Captura pelo iPhone

*Receber compras do Apple Pay?* Compras feitas com Apple Pay no iPhone entram no orçamento no mesmo dia, antes da sincronização bancária. A importação do banco funde as duas depois.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `captura.valorMax` | money (R$) | `5000000` | Compra acima deste valor é recusada. Protege o orçamento de um Atalho mal montado. (mín 100, máx 100000000) |
| `captura.diasSemPar` | number | `5` | Dias de espera pela importação bancária antes de avisar que a compra da Wallet ficou sem par. (mín 1, máx 60) |
| `captura.atalhoUrl` | url | `""` | Opcional. Cole o link de compartilhamento do iCloud (https://www.icloud.com/shortcuts/…). Com ele, o painel oferece "Instalar Atalho pronto"; sem ele, mostra só o guia. |

## Avisos

### Notificações

*O que chega, e por onde?* Canal de envio por tipo de notificação. Relatório sai só por e-mail; o Pushover fica com as falhas. Um valor inválido cai no padrão com aviso no log, em vez de invalidar a configuração inteira — o sistema segue notificando.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `notify.morning` | enum | `"email"` | Agendamentos do dia, prioridades e saldos. — valores: `email`, `off` |
| `notify.daily` | enum | `"email"` | O que aconteceu no dia, contra o plano do mês. — valores: `email`, `off` |
| `notify.weekly` | enum | `"email"` | Resumo semanal: gastos da semana contra a anterior. — valores: `email`, `off` |
| `notify.monthly` | enum | `"email"` | Gráficos, KPIs e Plano Consciente do mês fechado. — valores: `email`, `off` |
| `notify.big4` | enum | `"email"` | Plano Consciente dos meses fechados. — valores: `email`, `off` |
| `notify.spending` | enum | `"email"` | Orçado vs Realizado do mês anterior fechado. — valores: `email`, `off` |
| `notify.budget` | enum | `"email"` | Orçado por categoria e projeção até dezembro. — valores: `email`, `off` |
| `notify.annual` | enum | `"email"` | Balanço do último ano fechado, com despesas, dívidas e viagens a trabalho. — valores: `email`, `off` |
| `notify.errors` | enum | `"pushover"` | Falhas de banco ou de sincronização. Nunca sai por Web Push: alerta de erro não pode compartilhar destino com o que está quebrado. — valores: `pushover`, `email`, `both`, `off` |

### E-mail

*Por onde saem os e-mails?* Agenda do dia, resumos diário e semanal, Executivo mensal, Plano Consciente, Orçado vs Realizado, Orçamento e projeção e Revisão anual.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `email.smtpHost` | text | — | Ex.: smtp.gmail.com |
| `email.smtpPort` | number | `587` | 465 = conexão segura direta · qualquer outra = conexão segura negociada. Sem conexão segura, o e-mail não sai. (mín 1, máx 65535) |
| `email.smtpUser` | email | — | Normalmente o próprio e-mail. |
| `email.smtpPass` | password | — | Senha ou app password. 🔒 |
| `email.to` | email | — | Para onde os relatórios vão. |
| `email.from` | text | — | Formato: nome seguido do endereço de e-mail entre < e > (avançado) |

### Pushover

*Para onde vão os alertas de falha?* Notificação push no celular: falhas e o fallback do alerta acionável. Opcional.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `pushover.user` | password | — | User key do Pushover. 🔒 |
| `pushover.token` | password | — | App token do Pushover. 🔒 |

### Web Push (PWA)

*O que chega no iPhone?* Notificação entregue pelo próprio PWA. Canal PRÓPRIO, fora dos canais acima: leva as transações novas importadas e o alerta acionável, porque são as duas que precisam ABRIR o app — no iOS o link do Pushover cai no Safari, que é outro pote de cookies, e o usuário chega deslogado. Exige HTTPS e, no iPhone, o app instalado na tela de início (iOS 16.4+). Ative cada aparelho na página Sobre.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `webpush.enable` | boolean | `false` | Exige o par de chaves VAPID e o contato. Ligar troca o canal do alerta acionável, que perde o som de sirene do Pushover — o Web Push no iOS não expõe som nem prioridade. |
| `webpush.detail` | enum | `"full"` | O corpo mostra favorecido, valor e conta (ou só a contagem, em Discreto) na tela bloqueada, sem desbloquear o aparelho. — visível quando `webpush.enable` = `true` — valores: `full`, `discreet` |
| `webpush.publicKey` | text | — | Gerada por: node sync.js --generate-vapid. Trocar o par invalida TODAS as inscrições — cada aparelho precisa ser reativado na página Sobre. (avançado) |
| `webpush.privateKey` | password | — | Do mesmo par. Nunca sai do servidor. (avançado) · 🔒 |
| `webpush.subject` | text | — | Exigido pela spec: mailto:voce@exemplo.com ou https://seu-dominio. A Apple recusa o push com 403 BadJwtToken, sem explicar, quando está ausente ou torto — por isso é validado aqui e não na hora do envio. (avançado) |

## Conexões

### Actual Budget

*Onde está o orçamento?* Conexão ao servidor Actual Budget self-hosted.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `actual.serverUrl` | url | — | https://seu-servidor-actual-budget.exemplo.com · http:// só na rede local ou interna (no Docker: http://actual:5006). **obrigatório** |
| `actual.password` | password | — | Senha do Actual Budget. Opcional quando houver chave de API. 🔒 |
| `actual.apiKey` | password | — | Chave de API por orçamento criada em Configurações → Segurança no Actual Budget (26.12+). Quando preenchida, vale no lugar da senha; revogue-a lá sem trocar a senha do servidor. 🔒 |
| `actual.budgetName` | text | — | Nome do orçamento no Actual Budget. Substitui o código de sincronização — resiste a uma troca desse código, porque ele é resolvido a cada carga. Opcional se o código estiver preenchido. ♻️ exige restart |
| `actual.budgetId` | text | — | Código de sincronização do orçamento (Configurações → Mostrar configurações avançadas). Opcional se o nome do orçamento estiver preenchido. (avançado) · 🔒 · ♻️ exige restart |
| `actual.publicUrl` | url | `""` | Para onde aponta o botão "Abrir Actual Budget". Só é preciso quando a URL do servidor acima não abre no navegador — no Docker ela é http://actual:5006, um nome que só existe dentro do compose. Vazio usa a URL do servidor. (avançado) |
| `actual.sdkAutoRepair` | boolean | `false` | Quando o servidor Actual sobe de versão e a biblioteca instalada fica para trás, o Actual+ instala a versão do servidor e reinicia. Baixa e executa código do npm sem revisão, e não funciona na imagem Docker (a pasta do app é só leitura). Desligado, o Actual+ só avisa; o conserto é atualizar o Actual+. (avançado) |

### Pluggy

*Como os bancos sincronizam?* O Actual+ importa periodicamente o que o Actual Budget já tem, sem abrir navegador nem forçar coleta no portal. Vincule cada banco pela Pluggy dentro do Actual Budget; quando precisar de dados mais novos, acione a coleta manualmente no Passport (passport.pluggy.ai). As credenciais abaixo são opcionais e só alimentam leituras complementares pela API oficial (consentimentos, faturas, dívidas, investimentos, saldo, identidade e arquivo).

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `pluggy.clientId` | text | — | Client ID da aplicação em dashboard.pluggy.ai com o conector MeuPluggy habilitado. Opcional: só para leituras complementares da API oficial. Grátis para uso pessoal e reusa os consentimentos já feitos — não precisa reconectar bancos. |
| `pluggy.clientSecret` | password | — | O Client Secret da mesma aplicação. 🔒 |
| `pluggy.clientSecretCriadoEm` | text | — | Dia em que o Client Secret foi gerado no painel da Pluggy. O secret vale 180 dias; o vencimento aparece ao lado do secret e avisa 14 dias antes. Secrets gerados antes de 24/11/2026 vencem em 24/11/2027. Vazio: presume-se um deles. Preenchido com a data de hoje ao salvar um secret novo. |
| `pluggy.itemIds` | list | `[]` | IDs dos itens originais copiados do Dashboard (Aplicações → sua aplicação → Demo → Itens Conectados) ou do guia do Passport. A API pessoal não lista itens (GET /v2/items não está disponível); cada ID registrado aqui complementa o catálogo salvo para consentimentos, faturas, dívidas, investimentos, identidade e arquivo. Não use IDs de /accounts/{id} (item agregador). (avançado) |

### IA

*Qual IA escreve as leituras?* Provedor de IA para as leituras dos e-mails e a sugestão de categorias.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `llm.provider` | enum | `"anthropic"` | Quem responde primeiro. Os campos abaixo mostram só o provedor escolhido (e o de reserva). As chaves dos outros provedores continuam salvas. — valores: `anthropic`, `openai`, `deepseek`, `custom` |
| `llm.backupProvider` | enum | `""` | Assume quando o principal (e o modelo alternativo dele) falha por limite de uso (429), erro do servidor (5xx), rede ou tempo esgotado. Erro de requisição (400, chave inválida) não aciona a reserva. Diferente do principal; vazio desliga. — valores: `anthropic`, `openai`, `deepseek`, `custom` |
| `llm.anthropic.apiKey` | password | — | Obrigatória quando a Anthropic é o provedor principal ou a reserva. — visível quando `llm.provider` = `anthropic` ou `llm.backupProvider` = `anthropic` 🔒 |
| `llm.anthropic.model` | text | `"claude-opus-5-5"` | Modelos disponíveis na sua conta Anthropic, lidos da API com a chave salva. — visível quando `llm.provider` = `anthropic` ou `llm.backupProvider` = `anthropic` — escolhido na lista de modelos da conta Anthropic |
| `llm.anthropic.fallbackModel` | text | `""` | Mesmo provedor: usado quando o modelo acima responde 429 ou 5xx. Vazio desliga. Não é o provedor de reserva. — visível quando `llm.provider` = `anthropic` ou `llm.backupProvider` = `anthropic` — escolhido na lista de modelos da conta Anthropic (avançado) |
| `llm.openai.apiKey` | password | — | Obrigatória quando a OpenAI é o provedor principal ou a reserva. — visível quando `llm.provider` = `openai` ou `llm.backupProvider` = `openai` 🔒 |
| `llm.openai.model` | text | `""` | Modelos de chat disponíveis na conta, lidos de Base URL + /models com a chave salva. — visível quando `llm.provider` = `openai` ou `llm.backupProvider` = `openai` — escolhido na lista de modelos da conta OpenAI |
| `llm.openai.fallbackModel` | text | `""` | Mesmo provedor: usado quando o modelo acima responde 429 ou 5xx. Vazio desliga. Não é o provedor de reserva. — visível quando `llm.provider` = `openai` ou `llm.backupProvider` = `openai` — escolhido na lista de modelos da conta OpenAI (avançado) |
| `llm.openai.baseUrl` | url | `"https://api.openai.com/v1"` | Padrão: a API da OpenAI. Para outras APIs compatíveis use o provedor DeepSeek ou Customizado. http:// só na rede local ou interna. — visível quando `llm.provider` = `openai` ou `llm.backupProvider` = `openai` (avançado) |
| `llm.deepseek.apiKey` | password | — | Chave da plataforma oficial da DeepSeek (api.deepseek.com). Obrigatória quando a DeepSeek é o provedor principal ou a reserva. — visível quando `llm.provider` = `deepseek` ou `llm.backupProvider` = `deepseek` 🔒 |
| `llm.deepseek.model` | text | `""` | Modelos da sua conta DeepSeek, lidos de GET /models com a chave salva. Escolha um: não há modelo padrão. — visível quando `llm.provider` = `deepseek` ou `llm.backupProvider` = `deepseek` — escolhido na lista de modelos da conta DeepSeek |
| `llm.deepseek.fallbackModel` | text | `""` | Mesmo provedor: usado quando o modelo acima responde 429 ou 5xx. Vazio desliga. Não é o provedor de reserva. — visível quando `llm.provider` = `deepseek` ou `llm.backupProvider` = `deepseek` — escolhido na lista de modelos da conta DeepSeek (avançado) |
| `llm.custom.displayName` | text | `""` | Opcional. Como este servidor aparece na tela (ex.: "Ollama da sala"). — visível quando `llm.provider` = `custom` ou `llm.backupProvider` = `custom` |
| `llm.custom.baseUrl` | url | `""` | Servidor local compatível com a API da OpenAI (Ollama, LM Studio, llama.cpp, vLLM), até o /v1. Ex.: http://localhost:11434/v1. Aceita http:// ou https://, localhost e IP da rede local. — visível quando `llm.provider` = `custom` ou `llm.backupProvider` = `custom` |
| `llm.custom.model` | text | `""` | Obrigatório. Sugestões vêm de GET /models quando o servidor oferece; senão, digite o nome do modelo. — visível quando `llm.provider` = `custom` ou `llm.backupProvider` = `custom` — digitado ou escolhido na lista do servidor local |
| `llm.custom.apiKey` | password | — | Opcional: a maioria dos servidores locais não pede. — visível quando `llm.provider` = `custom` ou `llm.backupProvider` = `custom` 🔒 |
| `llm.custom.format` | enum | `"openai"` | Hoje só o compatível com a OpenAI (/chat/completions). — visível quando `llm.provider` = `custom` ou `llm.backupProvider` = `custom` — valores: `openai` (avançado) |
| `llm.custom.timeoutSec` | number | `120` | Modelo local é lento: o padrão (120 s) é maior que o dos provedores em nuvem. De 5 a 1800. — visível quando `llm.provider` = `custom` ou `llm.backupProvider` = `custom` (mín 5, máx 1800) (avançado) |

### CoinGecko

*Quem cota as criptomoedas?* Preço em reais de Bitcoin, Ethereum, Monero e XRP na página Mercado, lido da CoinGecko. Nas sincronizações completas, consulta o preço das quatro e, sem chave, o histórico de uma; com a chave gratuita, o histórico das quatro. Leituras recentes são reaproveitadas. Opcional.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `coingecko.apiKey` | password | — | Chave do plano gratuito (Demo), criada em coingecko.com/en/api. Chave de plano pago não é aceita. 🔒 |

## Sistema

### Aparência

*Aparência* Escolha o idioma da interface.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `localization.locale` | enum | `"pt-BR"` | Idioma da interface, dos relatórios por e-mail, das notificações e das leituras da IA. Instalações existentes sem esta chave continuam em português. — valores: `en`, `pt-BR` |

### Acesso

*Acesso* Configure o endereço público e a duração da sessão.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `frontend.publicUrl` | url | `""` | Ex.: https://host.tailnet.ts.net:8765. Vira deep link no push do Pushover e nos links "Detalhe no dashboard" dos e-mails. Vazio = notificações sem link. |
| `frontend.sessionDays` | number | `7` | A sessão dura este tanto de dias sem uso e é renovada a cada acesso válido. (mín 1) |

### Conector para Claude e ChatGPT

*Conversar com seus dados no Claude ou no ChatGPT?* Servidor MCP somente leitura: o Claude (web, Desktop, celular) e o ChatGPT acessam lançamentos, saldos, orçamento, projeção e insights desta instância, com a sua autorização. Não usa a cota do Pergunte nem chave de API aqui. Veja MCP.md.

| Caminho | Tipo | Padrão | Descrição |
|---|---|---|---|
| `mcp.enabled` | boolean | `false` | Exige uma URL pública em https:// e sem caminho (ex.: https://financas.exemplo.com), alcançável pela internet. O endereço do conector é essa URL com /mcp. Encerrar todas as sessões (página Sobre) revoga os acessos. |
| `mcp.publicUrl` | url | `""` | Vazio usa a URL pública do app (em Acesso). Preencha quando um túnel ou proxy expõe só os caminhos do MCP, como https://mcp.exemplo.com: os links dos e-mails continuam usando a URL do app. |
