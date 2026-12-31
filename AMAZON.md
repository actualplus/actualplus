# Amazon Brasil (experimental)

A integração consulta pedidos da Amazon Brasil com a **sua própria sessão** do navegador e mostra data, produtos,
totais, parcelas e a **cobrança de cada pagamento** com a origem de cada dado. A página **Seus pagamentos**
(`/cpe/yourpayments/transactions`) é a fonte principal de data, valor e meio de pagamento das compras, inclusive
**reembolsos**; o nome dos produtos vem dos cartões da lista de pedidos. Com esses dados ela **propõe** a conciliação
das compras com os lançamentos do orçamento (veja [Conciliação com os lançamentos](#conciliação-com-os-lançamentos));
nada é alterado sem a sua confirmação. Não usa e-mail, SP-API, login automático nem navegador remoto.
É independente da importação bancária e usa o mesmo motor de conciliação da integração Mercado Livre.

## Conectar, renovar e desconectar

Abra **Configuração → Conexões → De onde vêm os detalhes das compras?** e toque em **Configurar** na linha
**Amazon (experimental)**.

1. No seu navegador, entre em amazon.com.br e abra Meus pedidos. Use o **mesmo navegador em que você abre o
   Actual+** e marque **Mantenha-me conectado** no login.
2. Nas ferramentas do desenvolvedor (aba Rede), copie o valor do cabeçalho `Cookie` de uma requisição para
   amazon.com.br.
3. Cole no campo secreto e clique em **Salvar sessão**. A colagem precisa ter ao menos um dos cookies de sessão
   `at-acbbr`, `x-acbbr` ou `sess-at-acbbr`; sem eles a tela recusa com `AMAZON_SESSION_INCOMPLETE` e mantém a
   sessão anterior. Com eles, a Amazon é consultada na hora; só uma resposta que reconhece como lista de pedidos
   conecta. Login, desafio (CAPTCHA/verificação) ou página desconhecida não salvam nada e não substituem a sessão
   anterior.
4. **Consultar compras** lista até 3 páginas e lê o detalhe de até 3 pedidos.
5. **Renovar**: na consulta manual a sessão é descartada quando a Amazon pede login de novo; na consulta
   automática ela é mantida e a coleta pausa até o dia seguinte ou até uma sessão nova. Cole uma sessão nova
   (passos 1–3). Colar outra sessão por cima também substitui a atual e o navegador associado a ela.
6. **Desconectar** apaga os registros da Amazon no banco e a chave; o resto permanece. Os resultados da
   consulta só existem na tela; só as propostas de conciliação são guardadas.

A página envia automaticamente o identificador do navegador (`navigator.userAgent`) junto com o cookie, para
que as consultas usem a mesma assinatura que criou a sessão. Ele fica no mesmo registro cifrado do cookie e
nunca vai para log, erro, métrica ou resposta HTTP; a tela só sabe se existe um salvo. Sessões antigas, sem
esse valor, usam o identificador genérico anterior.

**Renovação por cookie.** A Amazon rotaciona cookies de sessão (por exemplo `session-token` e variantes
`*-acbbr`) nas respostas. A cada consulta, o Actual+ lê os `Set-Cookie` de `www.amazon.com.br`, atualiza os
cookies existentes e inclui os novos, no mesmo armazenamento cifrado, no máximo uma gravação por consulta.
A Configuração mostra "Sessão renovada em {data}" quando isso acontece.

- Entram cookies sem `Domain` (host `www.amazon.com.br`) e com `Domain` `amazon.com.br`, `.amazon.com.br` ou
  `www.amazon.com.br`, com `Path` ausente ou `/`.
- O nome precisa ser um token válido e o valor, ASCII sem `;`, CR/LF ou caracteres de controle. Um valor de até
  4096 bytes entra; acima disso, é ignorado.
- Cookies existentes são renovados mesmo com o cabeçalho `Cookie` acima de 8 KB, até o limite de 12 KB da
  sessão salva. A inclusão de cookie novo fica limitada a 60 cookies e ao cabeçalho resultante de até 8 KB:
  o novo que não couber é ignorado, sem impedir as renovações da mesma resposta; o log registra só a contagem,
  nunca nome ou valor.
- Remoção (`Max-Age=0`, `Expires` no passado, valor vazio) é ignorada: o valor atual é mantido.
- Nada é gravado se a consulta terminar em login, verificação (CAPTCHA/código) ou limite de consultas (429),
  nem a partir de uma resposta que seja uma dessas páginas. Falha ao gravar não interrompe a consulta e a sessão
  anterior continua valendo.
- Valores de cookie nunca vão para log, erro ou resposta HTTP.

**O que não é renovado:** login, MFA e CAPTCHA continuam exigindo colar o cookie de novo. A renovação não contorna
verificação nem faz login; só evita que a sessão expire por usar valores antigos.
A consulta da Configuração é uma ação sua. Além dela, a etapa do pipeline consulta a Amazon em toda
sincronização completa, só com a sessão ativa, para gerar propostas (veja abaixo).

## Armazenamento, backup e perda da chave

- `<ACTUALPLUS_CACHE_DIR>/actualplus.sqlite`, tabelas `amazon_secrets`, `amazon_proposals` e
  `amazon_coverage`: o cookie e o identificador do navegador ficam cifrados com AES-256-GCM antes de entrar no
  banco (mesma solução da integração Mercado Livre, com contexto de autenticação próprio da Amazon); as propostas
  de conciliação guardam ids, título, descrição curta, texto do lançamento (até 80 caracteres), nome da conta,
  datas, valores em centavos e meio de pagamento com o final do cartão, sem segredo.
- `<ACTUALPLUS_CACHE_DIR>/amazon.key`: chave aleatória de 32 bytes, fora do banco, permissão 0600
  (diretório 0700). Não é enviada ao navegador nem exportada.

Faça backup do banco e da chave. O backup automático não preserva a conexão: copie o banco e a chave à parte, ou
reconecte depois de restaurar. **Sem a chave não há recuperação do segredo antigo**: a aplicação não gera outra
chave sobre payload cifrado existente. Use **Desconectar** (apaga os registros da Amazon e a chave) e conecte de
novo. Dado corrompido recebe o mesmo tratamento.

Como no Mercado Livre, a conexão é **por instalação**: há uma sessão por diretório de cache, sem separação por
usuário dentro da mesma instalação. Instalações diferentes não compartilham nada. Todas as rotas exigem login e
as de escrita passam pela defesa de origem do daemon.

O cookie e o identificador do navegador nunca são devolvidos ao navegador, registrados em logs, métricas, erros
ou testes. Erros devolvem apenas um código; corpos remotos, cabeçalhos e HTML não são guardados nem repetidos.

## Como a coleta funciona

- Somente HTTPS para `www.amazon.com.br`, nas rotas `/gp/your-account/order-history`,
  `/cpe/yourpayments/transactions` e `/your-orders/order-details?orderID=<ID>`. Nenhuma URL vem do navegador ou do
  HTML (a próxima página da lista só vira um índice numérico validado; a de transações só usa o formulário da própria
  página).
- Os cabeçalhos acompanham o `User-Agent` salvo (ou o fallback genérico). Chrome/Chromium/Edge recebem o conjunto
  completo do navegador: `Accept` de documento, `Accept-Encoding: gzip, deflate, br`, `Accept-Language`,
  `Sec-Ch-Ua`, `Sec-Ch-Ua-Mobile`, `Sec-Ch-Ua-Platform` e `Sec-Fetch-*`. Safari e Firefox recebem o mesmo
  `Accept`, `Accept-Encoding` e `Sec-Fetch-*`, sem `Sec-Ch-Ua*`; o Safari não envia `Sec-Fetch-User` nem
  `Upgrade-Insecure-Requests`. A primeira lista da consulta usa `Sec-Fetch-Site: none`, sem `Referer`; as páginas
  seguintes e os detalhes usam `Sec-Fetch-Site: same-origin` e o `Referer` da última lista lida. Sem
  `User-Agent` salvo, valem os cabeçalhos genéricos anteriores.
- **Seus pagamentos** é lido por GET e paginado pelo próprio formulário da página, por **POST**
  `application/x-www-form-urlencoded` com o campo oculto `ppw-widgetState` e o nome do evento de próxima página
  (`ppw-widgetEvent:DefaultNextPageNavigationEvent:...`) vazio. O POST leva `Origin`, o `Referer` da página anterior
  e `Sec-Fetch-Site: same-origin`; o botão "Página anterior" desativado é ignorado. A coleta para ao passar da janela
  de 60 dias, em página repetida, sem próxima página ou no limite de **3 páginas** por consulta.
- Redirecionamentos **não** são seguidos e o cookie não é reenviado: para `/ap/signin` é sessão inválida; para
  `/ap/cvf`, `/ap/challenge` ou `/errors/validateCaptcha` é verificação necessária; qualquer outro é inconclusivo.
- Login, desafio ou página não reconhecida são detectados mesmo com HTTP 200 e nunca viram "lista vazia". Lista
  vazia exige texto e container reconhecidos. A página de transações não reconhecida não interrompe a consulta: o
  fluxo antigo (detalhes) segue e o log registra `[amazon] transacoes: nao_reconhecida`, sem dado do pedido.
- Falha de rede, timeout, 429 ou 5xx não apagam o cookie nem declaram expiração.
- Limites: 3 páginas de pedidos, 3 páginas de transações, 3 detalhes, 4 MiB por resposta, 15 s por requisição e 60 s
  por consulta. Nenhum script remoto é executado.
- IDs vêm só do marcador completo `data-csa-c-slot-id="amzn1.yourorders.order-card.<ID>"` (formato
  `NNN-NNNNNNN-NNNNNNN`), sem scripts, comentários ou links. Pedidos são deduplicados; página repetida ou sem IDs
  novos encerra a paginação. O nome dos produtos vem dos links de produto do cartão; o detalhe só é aberto quando
  falta título ou o cartão indica parcelamento, respeitando o limite de 3 detalhes.
- O detalhe confirma o ID pedido e restringe produtos, valores e parcelas ao bloco desse pedido. Na página real
  de detalhe (um pedido só, blocos `data-component`), o escopo é provado quando `orderId` contém exatamente o ID
  pedido e cobre data, `chargeSummary`, itens e parcelas; `orderId` com outro ID recusa a página. Sem esse
  componente valem o marcador, o link canônico ou "Pedido nº". Sem bloco provado, tudo é **candidato** e a tela avisa.

## O que significa cada dado

| Dado | Regra |
| --- | --- |
| Data e valor | Página **Seus pagamentos**: data por extenso em pt-BR vira ISO; o valor com sinal (`-R$` cobrança, `+R$` reembolso), `&nbsp;`, milhar `.` e decimal `,` viram centavos inteiros. O pedido dela é a vaga de pagamento; sem pedido ou sem valor, a linha é descartada e contada no parser |
| Meio de pagamento | "Visa ****1234" vira cartão com bandeira e final 1234; "Pix" vira Pix; outros meios ficam sem bandeira. Só os 4 últimos dígitos que a página já mostra; nunca o número completo |
| Reembolso | Linha com valor positivo e sinal `+` (classe de sucesso ou link "Reembolso: Número do pedido"). Vira proposta própria ligada ao pedido de origem e casa com um **crédito** no Actual |
| Loja | Normalizada sem espaços: "Amazon BR Retail" e "AmazonBRRetail" são a mesma loja |
| Valores do detalhe | Centavos inteiros (sem ponto flutuante), rotulados: subtotal, frete, total antes da promoção, promoção, total (geral) |
| Promoção | Mostrada como a página mostra; nunca é somada ou descontada de novo |
| Total geral (`Total geral:`) | O valor cobrado: é o que casa com o débito, rotulado `total` |
| Total antes da promoção (`Total:`) | Só informativo (`total_antes_promocao`); sem `Total geral:`, só vira `total` se não houver promoção |
| Parcelas | Lidas de `paidInInstallmentsInformation` quando preenchido ("N x R$ valor"); vazio ou ausente **não** prova pagamento à vista |
| Data do pedido | Lida do cartão da lista ou, no detalhe, de `orderDate` (rótulo em `orderDateLabel`) ("Pedido realizado" ou "Data do pedido", em pt-BR) e guardada em ISO (`AAAA-MM-DD`), com a origem do texto. Sem data reconhecida, o pedido não gera proposta |
| Título do produto | Links de produto do cartão da lista; sem título no cartão, o detalhe provado é aberto, respeitando o limite. Sem título em nenhum dos dois, a descrição usa "Compra Amazon" (ou "Reembolso: Compra Amazon") |
| Confiança | `confirmed` (bloco do pedido) ou `candidate` (escopo não provado), com a origem do texto |

## Conciliação com os lançamentos

O motor é o do Mercado Livre (`integrations/mercado-livre-{match,reconcile,proposals}.js`), parametrizado pela
fonte (`mercado-livre` ou `amazon`): casamento por valor e janela, vagas por pagamento ou parcela, propostas
obsoletas, lançamentos divididos e a aplicação só com confirmação são os mesmos. As propostas da Amazon ficam no
SQLite da conexão Amazon (cada fonte guarda as suas; desconectar a Amazon apaga os registros dela no banco e a
chave) e a tela de revisão de Transações mostra as duas fontes, com o rótulo "Amazon" ou "Mercado Livre" em cada
compra.

- **Só dado `confirmed` vira proposta**: data e valor da página de pagamentos ou, no caminho antigo, data do cartão,
  escopo do pedido provado (bloco do pedido) e total confirmados. Dado `candidate` nunca gera proposta. Promoção e
  frete nunca são recalculados.
- **Cobrança**: cada linha de "Seus pagamentos" vira uma vaga do pedido, com a data, o valor e o meio de pagamento
  da própria linha. Pedido com várias cobranças (entregas separadas) gera várias vagas; o valor não é somado nem
  dividido. O índice numérico da vaga (`0`, `1`...; parcelas `0.1`, `0.2`...) é a posição da cobrança na lista do
  pedido em ordem **cronológica crescente** (data, valor, ordem de aparição na página). Cobrança nova é mais
  recente e entra no fim, então os índices existentes não mudam.
  **Limitação:** uma cobrança MAIS ANTIGA que apareça depois (por exemplo, fora da janela de páginas lida antes)
  desloca os índices. É raro; nesse caso a proposta da vaga pode ser refeita.
- **Reembolso**: linha positiva gera proposta própria, com id `<pedido>#reembolso` (um pedido de reembolso por
  pedido de origem; cada reembolso é uma vaga numerada em ordem cronológica, então dois reembolsos iguais no mesmo
  dia viram duas vagas), descrição "Reembolso: <título>" e vaga que só aceita **crédito** de valor igual, na mesma
  janela de 5 dias usada para as compras. Nunca é aplicado sobre o lançamento da compra original. O título é
  guardado com a compra de reembolso no registro de cobertura, sem reler o detalhe.
- **Débito candidato**: valor igual ao total geral ou ao valor da parcela e data de 0 a 5 dias depois da data
  da cobrança. Débito de crédito, transferência, lançamento dividido e conta em dólar ficam de fora. O meio de
  pagamento aparece na proposta ("Visa final 1234", "Pix"), mas ainda não escolhe a conta do Actual.
- **Parcelado** ("N x R$ valor" confirmado no caminho antigo): cada parcela é uma vaga própria. A 1ª vaga vale perto
  da data do pedido e aceita o valor da parcela ou o total (cobrança à vista); as seguintes valem no mês
  correspondente. Quando o débito não tem o valor da parcela, a tela explica num tooltip que pode ser o total geral.
- **Parcelas pelo dado do banco**: quando "Seus pagamentos" mostra o total do pedido, a cobrança 1x também casa com
  uma série de parcelas do lançamento (`creditCardMetadata`: parcela, total e final do cartão, lidos por
  `purchaseInstallmentOf`). A prova exige: total de parcelas conhecido e todas, de 1 a N, presentes (uma por mês, na
  mesma conta); a soma em centavos exatamente igual à cobrança (a sobra de centavos da 1ª parcela não aumenta a
  tolerância); a parcela 1 na janela da cobrança ou até 5 dias antes dela (texto da Amazon, como na janela para
  trás); e o mesmo final de cartão quando os dois lados informam. Sem a prova, nada é sugerido. Só vale uma única
  série possível: com mais de uma (do mesmo tamanho ou não), nenhuma série é proposta e nunca se misturam parcelas
  de séries diferentes. Uma proposta cobre a série inteira (vagas `0.1`..`0.N`, com o meio de pagamento da
  cobrança). As parcelas já importadas com data futura ficam num conjunto separado, visto só pela prova de série: o
  conjunto comum de candidatos (1x, 1x com janela para trás e parcelado pelo detalhe) termina em hoje, então uma
  parcela futura alheia de mesmo valor nunca vira candidata. Débito à vista do total sozinho segue como antes; débito
  à vista e série provada na mesma cobrança não propõem nada (nem a vaga 1x), porque a sugestão `pick: null` gravada é
  ignorada pela leitura global, que pré-selecionaria o único débito cheio. O mesmo vale com mais de uma série e um
  débito cheio. A aplicação pode ser parcial: cada vaga `0.N`
  aplicada conclui só ela, as demais continuam propostas (a prova da série inclui as parcelas já aplicadas desta
  mesma compra e vaga; parcela aplicada em outra compra ou fonte tira a prova) e a vaga 1x nunca volta depois da
  primeira parcela aplicada (um débito cheio que apareça depois não interrompe a série). Vaga descartada ou toda aplicada não reabre, e a disputa com o Mercado Livre continua
  pela avaliação global dos lançamentos. Nada disso vale para o Mercado Livre.
- **Data da cobrança estável**: a Amazon pode adiantar ou atrasar a data de uma cobrança. A data guardada na primeira
  vez continua sendo a âncora: quando a página traz uma única cobrança do pedido (mesmo valor e tipo) e o registro
  guarda uma só com outra data a até 5 dias, vale a data guardada. Duas cobranças iguais na página nunca são
  tratadas como a mesma. As chaves de ambas as datas ficam em `charges`, então o detalhe não é relido à toa.
- **Janela para trás**: o lançamento até 5 dias **antes** da data da cobrança também é candidato, só com valor exato,
  texto da Amazon e o mesmo cartão quando informado; na série, a cobrança e todas as parcelas (também as já aplicadas e as futuras) só podem informar um final de cartão; mais de um candidato fica sem pré-seleção. A busca de lançamentos
  começa 5 dias antes da cobrança mais antiga. Reembolso mantém a janela de 0 a +5 dias.
- **Fallback**: se a página de transações não for reconhecida, vale o fluxo anterior (data e total do cartão/detalhe)
  e o log registra só `[amazon] transacoes: nao_reconhecida`.
- **Duplicidade entre fontes**: um lançamento já aplicado ao Mercado Livre nunca vira proposta da Amazon, e o
  inverso vale. Sugestões pendentes das duas fontes para o mesmo lançamento ficam sem pré-seleção, e aplicar em
  uma fonte descarta as pendentes da outra para esse lançamento.
- **Aplicar** define o beneficiário "Amazon" (reusa ou cria) e troca a nota pela descrição curta do produto
  (até 60 caracteres; vários itens viram "primeiro +N"). Nada mais é alterado: nem valor, data, conta nem categoria.
  **Descartar** só esconde a proposta.
- **Etapa em toda sincronização completa** (logo após a do Mercado Livre): só com a sessão ativa, com os mesmos
  limites da consulta (3 páginas, 3 detalhes, timeouts). Cada consulta bem-sucedida renova os cookies por
  `Set-Cookie`, então consultas mais frequentes mantêm a sessão viva. Sessão inválida, verificação ou 429
  bloqueiam novas tentativas **até o dia seguinte ou até salvarem uma sessão nova** (sem apagar o cookie); o
  código aparece em **Configuração → Conexões → Amazon (experimental)**, na frase "Coleta automática de {data}:
  {motivo}", e some na próxima coleta bem-sucedida.
  Falha de rede ou timeout tenta de novo na próxima sincronização. O Actual+ não contorna login, CAPTCHA nem MFA.
- Pedido cujo detalhe não foi lido na rodada (limite de 3) mantém a proposta anterior; pedido lido e não
  confirmado perde a proposta pendente.

### Cobertura gradual dos últimos 60 dias

O limite de 3 detalhes por consulta não muda; o que muda é **quais** pedidos recebem o detalhe. A etapa de cada
sincronização completa guarda no SQLite da conexão Amazon (tabela `amazon_coverage`) os pedidos já analisados: ID,
data do pedido, instante da análise, a compra normalizada mínima (ID, data, total, parcelas, meio de pagamento e
títulos curtos; nunca HTML nem cookie) e as chaves das cobranças já vistas (`pedido + data + valor + reembolso`).
No fluxo principal (quando "Seus pagamentos" é reconhecida), só abre pedido com cobrança nova sem título ou
parcelado, na ordem da lista de pedidos, sem aplicar a janela nem a ordenação. Quando "Seus pagamentos" não é
reconhecida, vale o fluxo alternativo, que aplica os 60 dias e a ordem do mais recente ao mais antigo: o detalhe vai,
nesta ordem, para:

1. pedidos da lista ainda não detalhados, do mais recente ao mais antigo, dentro de 60 dias;
2. se sobrar vaga, pedidos já detalhados há mais de 7 dias (o estado pode mudar: cancelamento, parcelas).

Em ambos os casos o limite de 3 detalhes por consulta continua valendo. Cobrança já registrada não relê o detalhe só
para recuperar o título. Pedido já analisado e confirmado continua valendo como compra a partir do registro, sem novo
GET. Pedido com mais de 60 dias é ignorado e sai do registro. Sessão inválida, verificação ou 429 encerram a etapa sem
marcar como analisado o pedido que não foi lido; falha transitória o mantém pendente. A consulta manual da
Configuração continua lendo os 3 primeiros e não altera o registro.

**Quanto leva:** com 3 detalhes por sincronização completa, os pedidos que precisam de detalhe levam ⌈N/3⌉ rodadas
(10 pedidos: 4 rodadas; uma janela de 60 dias com 30 pedidos: 10 rodadas). No fluxo alternativo, depois disso as
vagas sobrantes revisitam os pedidos analisados há mais de 7 dias. O log da etapa traz só contagens:
`[amazon] cobertura: analisados=13 pendentes=4`. Desconectar a Amazon apaga os registros da Amazon no banco
(inclusive o de cobertura) e a chave; o resto permanece.

## Limites conhecidos

- A cobertura é sempre uma amostra: sem link de próxima página reconhecido não prova que todo o histórico foi
  lido, e o período da lista (janela padrão da Amazon) não é identificado.
- Os seletores (marcador do cartão, `a-last` da paginação, rótulos em português) vêm de observação de páginas reais
  e podem mudar; mudança vira "página inesperada" ou dado candidato, não dado errado.
- A Amazon pode pedir verificação a qualquer momento; o Actual+ não contorna MFA, CAPTCHA nem login.

## Rotas

Prefixo `/api/integrations/amazon`.

| Método | Sufixo | Finalidade |
| --- | --- | --- |
| GET | `/status` | `connected`, `state` (`none`, `active`, `invalid`), `validatedAt`, `userAgentSaved` (booleano) e, quando houver, `renewedAt` e `lastSync` (`code` e `at`) |
| PUT | `/session` | Valida e salva o cookie e, opcionalmente, o `userAgent` do navegador; corpo `{ "cookie": "...", "userAgent": "..." }` |
| POST | `/query` | Consulta pedidos; corpo vazio |
| POST | `/disconnect` | Apaga os registros da Amazon no banco e a chave; corpo vazio |
| GET | `/proposals` | Propostas pendentes, uma por pedido e, dentro dela, uma vaga por pagamento ou parcela |
| POST | `/proposals/apply` | Aplica; corpo `{ "orderId": "...", "transactionIds": ["..."] }` (um lançamento por vaga) |
| POST | `/proposals/apply-batch` | Aplica em lote revalidando a proposta; mesmo corpo de `/proposals/apply` |
| POST | `/proposals/dismiss` | Descarta; corpo `{ "orderId": "..." }` |

`/status` também devolve `lastSync` (`code` e `at`) quando a última coleta automática foi bloqueada.

Códigos de erro: `AMAZON_SESSION_REQUIRED`, `AMAZON_SESSION_INVALID`, `AMAZON_VERIFICATION_REQUIRED`,
`AMAZON_CONFIG_INVALID`, `AMAZON_SESSION_INCOMPLETE` (400, colagem sem `at-acbbr`, `x-acbbr` ou `sess-at-acbbr`),
`AMAZON_RATE_LIMITED`, `AMAZON_NETWORK_ERROR`, `AMAZON_TIMEOUT`, `AMAZON_TOO_LARGE`,
`AMAZON_UNEXPECTED_PAGE`, `AMAZON_REDIRECT_UNKNOWN`, `AMAZON_UPSTREAM_ERROR`, `AMAZON_STORAGE_ERROR`; nas propostas,
`AMAZON_REQUEST_INVALID` (400), `AMAZON_PROPOSAL_NOT_FOUND` (404), `AMAZON_TRANSACTION_ALREADY_APPLIED`,
`AMAZON_SPLIT_UNSUPPORTED` e `AMAZON_PROPOSAL_CONFLICT` (409).
