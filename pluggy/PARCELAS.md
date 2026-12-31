# Pesquisa: compras parceladas na Pluggy

Verificação: 10/10/2026. Fontes primárias oficiais e implementação no Actual+. O contrato de
`creditCardMetadata` foi conferido também nos SDKs oficiais: `pluggy-sdk` 0.92.0 (npm) e o
`pluggy-sdk` Python gerado do OpenAPI, cujas descrições vêm da referência da API. O comentário
do SDK JS chama `totalAmount` de "amount of the installment"; o OpenAPI diz "Total amount of the
purchase. Only available on direct connectors" — vale o OpenAPI.

## O que a API entrega

Em `creditCardMetadata`, `installmentNumber` identifica a parcela e `totalInstallments` a quantidade. `totalAmount` soma a compra, mas **só existe nos conectores diretos**, não no Open Finance. `purchaseDate` é a data original; `payeeMCC` classifica o estabelecimento. `billForecastDate` identifica o mês previsto da fatura (`YYYY-MM`), inclusive pendentes e futuras, exclusivamente Open Finance. `paymentType` distingue `SINGLE` de `INSTALLMENT`; dados antigos podem não trazer esse campo até nova sincronização. [Schema Retrieve](https://docs.pluggy.ai/en/reference/transaction/transactions-retrieve).

O mesmo schema documenta `billPostDate` (dia original de lançamento na fatura, nullable) e `transactionDateTime` (horário reportado pelo banco). São campos Open Finance, sem preenchimento retroativo garantido. Há uma divergência documental: o guia de parcelas ainda afirma que `billPostDate` não é exposto. Portanto, tratá-lo como opcional e conferir no payload importado. [Schema Retrieve](https://docs.pluggy.ai/en/reference/transaction/transactions-retrieve), [guia de parcelas](https://docs.pluggy.ai/en/docs/products/credit-card-installments).

`amount` é o valor de cada parcela. A primeira pode ter a data da compra; seguintes podem usar o mês de lançamento da fatura. Bancos podem entregar todas imediatamente ou acrescentar cada parcela mensalmente. **Não existe identificador garantido para agrupar a compra**: a Pluggy propõe heurísticas com número de parcelas, estabelecimento e data inicial. [Guia de parcelas](https://docs.pluggy.ai/en/docs/products/credit-card-installments).

`PENDING` inclui compras em fatura aberta e parcelas futuras. `POSTED` indica confirmação/lançamento, não comprovação de quitação pelo consumidor. O campo `billId` aparece quando a fatura é disponibilizada; a transição depende da instituição. [Transactions](https://docs.pluggy.ai/en/docs/products/transactions), [schema Retrieve](https://docs.pluggy.ai/en/reference/transaction/transactions-retrieve).

## Sincronização e endpoints

Consumidores usam `GET /v2/transactions?accountId=…`, paginam seguindo `next` e podem filtrar `dateFrom`, `dateTo`, `createdAtFrom` ou `ids`. O limite padrão é 500 por página. `GET /transactions/{id}` consulta uma transação. [List por cursor](https://docs.pluggy.ai/en/reference/transaction/transactions-list-by-cursor), [Retrieve](https://docs.pluggy.ai/en/reference/transaction/transactions-retrieve).

`transactions-current` e `/bills/:billId/transactions`, descritos no guia, são fluxos do **Open Finance usados pela Pluggy**, não uma justificativa para inventar esses caminhos na API pública. Atualizações de parcelas antigas podem escapar de consultas somente pelos últimos dias. O guia recomenda processar `transaction/created`, `transaction/updated` e `transaction/deleted`; bancos podem apagar e recriar movimentos com novo ID. [Guia de parcelas](https://docs.pluggy.ai/en/docs/products/credit-card-installments).

O Meu Pluggy oferece acesso a dados por API, mas sua página pública não comprova o comportamento de importação do Actual. Esse elo precisa ser confirmado no código e nos dados locais. [Meu Pluggy](https://meu.pluggy.ai/).

### Importador oficial do Actual: v26.10.0 (versão pesquisada)

A versão em uso no projeto é a do `package.json` (26.12.0). A pesquisa abaixo foi feita na v26.10.0.
Verificado por GitHub API no código da versão, não por relato de issue: `getTransactionsByAccountId` chama `fetchAllTransactions(accountId, { dateFrom: startDate })`. O handler itera os movimentos recebidos, preserva `transactionId`, separa pendentes e confirmados e achata o objeto em chaves pontuadas. **Esse código não fabrica as N parcelas de uma compra.** [Cliente](https://github.com/actualbudget/actual/blob/v26.10.0/packages/sync-server/src/app-pluggyai/pluggyai-service.js), [handler](https://github.com/actualbudget/actual/blob/v26.10.0/packages/sync-server/src/app-pluggyai/app-pluggyai.js).

**O `raw_synced_data` perde e congela campos.** O pluggy-sdk revive instantes ISO completos
(`YYYY-MM-DDTHH:mm:ss.sssZ`) como `Date` (`deserializeJSONWithDates`) e o `flattenObject` do
handler percorre o `Date` como objeto vazio: `creditCardMetadata.purchaseDate`,
`creditCardMetadata.transactionDateTime` e `createdAt` **nunca chegam ao payload gravado**. Ficam
`originalDate` (o `date` da Pluggy, em UTC) e `id` (o id da transação na Pluggy). Além disso,
`loot-core/src/server/accounts/sync.ts` grava `existing.raw_synced_data ?? trans.raw_synced_data`:
o payload é o da **primeira importação** e nunca é regravado — `billId`, `billPostDate`, `status`
e `paymentType` ficam como estavam (em geral pendente, sem fatura). `tests/_pluggy-import.js`
reproduz esse caminho, e toda fixture de parcelas passa por ele.
[sync.ts da versão](https://github.com/actualbudget/actual/blob/v26.10.0/packages/loot-core/src/server/accounts/sync.ts).

A data é corrigida por `addMonthsClamped(purchaseDate || date, installmentNumber - 1)`, e a data anterior fica em `originalDate`. A correção usa o `purchaseDate` em memória, antes do achatamento. O dia é limitado ao último dia válido do mês. Portanto, a data no razão é **compra + meses**, não vencimento bancário comprovado. Se `purchaseDate` faltar e a Pluggy já avançou a data da parcela, existe risco de avanço duplo; requer comparar dados reais e a versão instalada, sem reescrever o razão nesta feature. [Handler da versão](https://github.com/actualbudget/actual/blob/v26.10.0/packages/sync-server/src/app-pluggyai/app-pluggyai.js).

Não encontrei `monthlyBills` no contrato público de contas ou faturas consultado nem nas buscas oficiais. Isso não demonstra ausência em respostas internas: qualquer futura projeção/enriquecimento do Meu Pluggy precisa ser identificada e marcada como tal no payload concreto. Já `allowsInstallments` pertence à fatura; informa possibilidade de parcelar **a fatura**, e `payments.valueType` descreve pagamentos dela. Esses campos não identificam compras parceladas. [Conta](https://docs.pluggy.ai/en/docs/products/accounts), [Faturas](https://docs.pluggy.ai/en/docs/products/credit-card-bills).

## Implicações para R$ 600 em 3 × R$ 200 — propostas, não garantias da API

- Se houver três movimentos importados, mostrar cada um como R$ 200, com `Parcela 1/3`, `2/3`, `3/3` e seu período. Não somar também um movimento de compra total R$ 600.
- Se só a primeira chegou, `3 × R$ 200 = R$ 600` é **estimativa** de parcelas iguais. O saldo de duas parcelas ainda não importadas seria R$ 400 estimados; arredondamento, ajuste, estorno e parcelas desiguais exigem cautela.
- Não criar movimentos futuros confirmados a partir dessa estimativa: reconciliar os movimentos que efetivamente vierem do banco. Exibir explicitamente cobertura incompleta quando faltar informação.
- “Sem juros” não pode ser inferido de três parcelas iguais, `totalAmount` ou ausência de tarifa. O schema consultado não oferece uma flag de compra sem juros. `otherCreditsType: BILL_INSTALLMENT` descreve parcelamento **da fatura**, uma operação de crédito diferente de compra parcelada. [Schema Retrieve](https://docs.pluggy.ai/en/reference/transaction/transactions-retrieve).
- Projeção: separar compromisso futuro do cálculo projetado. Transações: valor da parcela como principal, progresso e total da compra em apoio; agrupamento só quando confiável. `PENDING` deve aparecer como pendente, sem traduzir automaticamente para “parcela futura”.
- Datas UTC, data da compra, mês previsto e data do razão têm funções distintas. Não substituir a data do movimento importado nem atribuir dia de vencimento a `billForecastDate`, que tem precisão apenas mensal.

## Evidência local já observada

`pluggy/payload.js` é a porta de leitura do `transactions.raw_synced_data`; documenta chaves achatadas (`creditCardMetadata.totalInstallments`) e reconhece quantidade de parcelas na normalização. O parser também aceita o formato público aninhado defensivamente. A exibição preserva a data existente no razão, sem apresentá-la como vencimento comprovado.

## Leitura direta da Pluggy

Para recuperar o que o importador perde, a fase `installmentsCheck` relê as parcelas e as compras à vista
de fatura recente por `GET /v2/transactions?accountId=…&ids=…` (lotes de 100 ids: a API aceita 500,
mas 500 UUIDs passam de 18 KB de URL; cursor seguido até o fim), usando o `id` preservado no payload e o `account_id` da conta ligada. O JSON
é lido sem reviver datas. `installmentDetailsOf` guarda só `purchaseDate`, `billId` e
`billForecastDate` no documento `installments`, por conta Actual e id da Pluggy.
Resposta incompleta ou erro mantém o cache anterior; sucesso substitui a conta (id que a Pluggy
não devolve mais sai). Sem credencial, sem conta ligada ou com cache ilegível, tudo volta ao
payload importado — nunca a zero.

O `billId` atual cruza com `bills.json` (`/bills?accountId=`, faturas fechadas) para chegar ao
**vencimento real** da fatura em que a parcela caiu. Fatura futura não tem `billId`; aí vale
`billForecastDate`.

## Comportamento implementado

- Dashboard: chips nas transações recentes, sem quadro de parcelas futuras.
- Projeção: card no padrão da página (como Avulsos), com tabela por mês (da fatura quando o banco informa; senão, do lançamento) — quantidade de parcelas e valor como saída, mais o total — das parcelas futuras existentes no razão — data do razão depois de hoje ou fatura informada para um mês seguinte, porque a compra parcelada recente cai na próxima fatura com data já passada: vencimento da fatura fechada, depois `billForecastDate` (atual, ou do payload) e, sem nenhum dos dois, o mês do razão. Cada mês abre ali mesmo as parcelas que o compõem. Considera contas abertas do orçamento em BRL e não altera os cálculos projetados nem o gasto realizado. Banco ilegível produz estado indisponível.
- Transações: chip `1/3` alinhado à direita da descrição na mesma linha, detalhes por toque ou teclado e filtro `Parceladas`, combinável com período, conta e categoria. Total da compra só aparece quando informado pela importação. O detalhe mostra o vencimento da fatura quando ela já fechou, ou o mês previsto pelo banco.
- Crédito contratado e tarifa numerados em parcelas não são compra parcelada: `otherCreditsType` `BILL_INSTALLMENT`, `LOAN` ou `REVOLVING_CREDIT`, e `feeType` nomeado (anuidade, saque, SMS…), ficam fora do chip, do filtro, do vínculo e das parcelas futuras. `OTHER` não exclui: há banco que o manda nos dois campos em toda compra, inclusive com `paymentType: INSTALLMENT`.
- O vínculo usa conta, data da compra (leitura direta; sem ela, `originalDate`), descrição original normalizada, quantidade e número do cartão quando disponível. Nota, categoria e favorecido editáveis não participam da identidade. Quando duas compras coincidem nesses campos, só se separam se CNPJ do estabelecimento, total informado e valor da parcela (tolerando o arredondamento de centavos) deixam cada série inequívoca. Número duplicado, total conflitante, série incompleta ou falta de evidência bloqueiam a edição conjunta.
- A revalidação antes da escrita usa as mesmas fontes (payload e leitura direta) que montaram o grupo, para não acusar mudança onde só a fonte mudou.
- Nota, categoria e favorecido atualizam todas as parcelas da série, inclusive em outros meses, em uma chamada `transactions-batch-update` ao motor do SDK. Todos os membros são revalidados após sincronizar e antes de escrever. Splits, transferências e contas bloqueadas abortam a compra inteira. Revisão manual de categorias segue a mesma regra; escolhas conflitantes para a mesma compra são recusadas.
- O teste com o Actual 26.12.0 força uma falha SQLite na segunda parcela: as linhas e as mensagens CRDT permanecem integralmente iguais ao estado anterior. Falha de rede depois do commit aparece como sincronização pendente, sem fingir rollback. A atomicidade é local ao orçamento, sem promessa de transação distribuída entre aparelhos.
- Cache financeiro e meses afetados são invalidados após editar; respostas iniciadas antes da edição não podem repintar nem repovoar o cache com dados antigos.
- Nenhuma parcela é fabricada. Parcelas que o banco ainda não enviou não entram no resumo nem recebem a edição. Edições feitas na interface nativa do Actual e futuras importações permanecem fora da operação conjunta do Actual+.
