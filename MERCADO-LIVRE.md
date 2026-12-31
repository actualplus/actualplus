# Mercado Livre

A integração conecta a conta e permite consultar produtos, pagamentos, parcelas
e descontos dos pedidos. A consulta só lê. Ao aplicar uma proposta, o favorecido
vira Mercado Livre e a nota é substituída; valor, data, conta e categoria não
mudam. Não usa e-mail.

## Configurar pela interface

Depois que esta versão estiver instalada, abra **Configuração → Conexões** e, no cartão **De onde vêm os detalhes das compras?**, toque em
**Configurar** na linha do Mercado Livre.
Cada instalação cadastra sua própria aplicação no Mercado Livre. O projeto não
opera um serviço OAuth central nem compartilha uma aplicação entre instalações.

1. Abra o [DevCenter](https://developers.mercadolivre.com.br/devcenter) usando a
   conta das compras e crie uma aplicação.
2. Habilite PKCE. Mantenha **Usuários** no padrão obrigatório e selecione
   **Leitura** em **Venda e envios de um produto**. Ative também a opção **Refresh
   token** na configuração da aplicação (corresponde ao escopo `offline_access`); sem ela o Mercado Livre não devolve o
   `refresh_token` e a conexão falha. Demais permissões podem ficar sem acesso. Notificações/webhooks não são necessárias nesta etapa.
3. Cadastre exatamente a URL de retorno exibida na tela. Use o mesmo domínio e
   navegador em que faz login no Actual+, com HTTPS. Um endereço privado funciona
   quando o navegador está conectado à sua rede; não é necessário expô-lo à
   internet para receber o redirecionamento no navegador.
4. Preencha **Código do aplicativo**, **Chave secreta do aplicativo** e **Endereço de retorno (HTTPS)**
   e clique em **Salvar aplicativo**. Não há configuração por `.env`.
5. Clique em **Conectar Mercado Livre** e autorize sua conta. Ao terminar, o
   navegador volta à aba Conexões. Erros de autorização também voltam à tela,
   sem deixar o código temporário na URL atual.
6. Use **Consultar compras** e **Ver pagamentos** para conferir os dados.

Em branco, o campo da chave secreta mantém o valor salvo para o mesmo código do
aplicativo. Trocar a aplicação exige informar a nova chave secreta. Alterar as credenciais ou a URL de
retorno encerra a conexão anterior e exige nova autorização. A chave secreta nunca é
reenviada ao navegador. Alterações no aplicativo são salvas pelo botão próprio,
separadamente das preferências gerais da Configuração.

O status de conexão indica existência de credenciais. O acesso efetivo aos
pedidos só é comprovado pela consulta da conta. O teste desta implementação
comprovou acesso como comprador, mas a concessão para outras aplicações depende
do Mercado Livre.

## Entender os valores

A consulta inicial mostra até dez pedidos recentes. O total do pedido pode
ser diferente da cobrança: é necessário abrir seus pagamentos e descontos.
O detalhe confirma que o comprador é a própria conta autorizada antes de
mostrar os dados. Não retorna endereço, identificação pessoal ou cartão completo.

Um caso validado retornou total do pedido de R$ 38,00, cupom de R$ 1,90 e pagamento
aprovado com `total_paid_amount` de R$ 36,10. Outro retornou total de R$ 699,00,
cupom de R$ 40,00, pagamento de R$ 659,00, `installments: 2` e
`installment_amount: 329.50`.

Esses exemplos não são regras universais de conciliação. Cashback fica separado
da cobrança; não se deve subtrair novamente todos os descontos promocionais.
Não se soma automaticamente pagamentos recusados com aprovados. As datas das
parcelas na fatura não são deduzidas da data da compra. Os `payments` internos de cada pedido do Mercado Livre
não correspondem à cobrança do cartão (ids que não existem no Mercado Pago e valor cheio por pedido); a conciliação
usa a cobrança do Mercado Pago (ver abaixo). Juros e estornos parciais seguem a cobrança pelo total pago
(`total_paid_amount`), inclusive com estorno parcial.

## Armazenamento e recuperação

Os registros ficam no banco único, em tabelas próprias, e a chave continua em
arquivo:

- `<ACTUALPLUS_CACHE_DIR>/actualplus.sqlite`, tabelas `meli_secrets`,
  `meli_proposals` e `meli_proposal_state`: configuração e tokens cifrados em
  AES-256-GCM antes de entrar no banco. A estrutura do SQLite não é cifrada por
  SQLCipher. Em `meli_proposal_state` também ficam `open_installments` e
  `closed_installments`, só com id do pagamento, data e mês-limite das compras
  parceladas abertas/encerradas (sem títulos, cartão ou dado pessoal).
- `<ACTUALPLUS_CACHE_DIR>/mercado-livre.key`: chave aleatória de 32 bytes,
  gerada automaticamente, fora do banco. Não é enviada ao navegador ou incluída
  na exportação das configurações gerais.

Banco e chave ficam no diretório de cache e recebem permissão 0600.
Faça backup dos dois arquivos correspondentes. O backup automático não preserva a conexão: copie o
banco e a chave à parte, ou reconecte depois de restaurar. Perder a chave torna os registros
ilegíveis. A aplicação não substitui a chave silenciosamente.

Na tela, **Reconfigurar conexão → Reconfigurar conexão** exige confirmação
e apaga os registros do Mercado Livre (inclusive propostas e histórico) e a chave, aguardando operações
em curso (inclusive as de conciliação); escritas posteriores nunca recriam os dados sem as credenciais.
Depois, informe novamente o aplicativo e autorize a conta. Isso também permite
recuperar uma configuração cujo banco ou chave foram corrompidos. O banco do
orçamento e seus lançamentos permanecem intactos.

**Desconectar** apaga apenas os tokens locais e mantém o aplicativo cadastrado.
Não revoga a concessão no Mercado Livre; remova também o acesso da aplicação na
sua conta se desejar a revogação na plataforma.

## Operação

OAuth usa PKCE S256 e state de uso único, vinculado à sessão e válido por dez
minutos. Autorizações pendentes não sobrevivem ao reinício do daemon. A renovação
de tokens é serializada e persiste o refresh token rotacionado antes de usá-lo.
Cada chamada externa tem timeout de 15 s, limite de 256 KiB e nenhuma repetição
automática, exceto um 401, que renova o token e repete uma vez. É suportado um processo do daemon por diretório de cache.

Todas as rotas sob `/api/integrations/mercado-livre` exigem login. Escritas de
configuração/conexão passam pela defesa de origem existente do daemon:

| Método | Sufixo | Finalidade |
| --- | --- | --- |
| GET / PUT | `/settings` | Consultar metadados públicos / salvar aplicativo |
| GET | `/status` | Consultar existência de credenciais |
| POST | `/authorize` | Iniciar autorização na sessão atual |
| GET | `/callback` | Receber retorno OAuth e voltar à Configuração |
| POST | `/probe` | Consultar amostra de pedidos do comprador |
| POST | `/order` | Detalhar pedido, pagamentos e descontos; corpo `{ "id": "..." }` |
| GET | `/proposals` | Propostas pendentes, com candidatos e se a sugestão é automática |
| POST | `/proposals/apply` | Aplicar; corpo `{ "orderId": "...", "transactionIds": ["..."] }` |
| POST | `/proposals/apply-batch` | Aplicar em lote revalidando a proposta; mesmo corpo de `/proposals/apply` |
| POST | `/proposals/dismiss` | Descartar; corpo `{ "orderId": "..." }` |
| POST | `/disconnect` | Desconectar conta localmente |
| POST | `/reset` | Reconfiguração destrutiva da conexão; corpo `{ "confirm": true }` |

### Propostas de conciliação

Em cada sincronização completa (só com a integração conectada) as compras dos últimos 60 dias são casadas com
débitos das contas do orçamento. A fonte da cobrança são os pagamentos do Mercado Pago, que é o que chega à fatura:
`GET https://api.mercadopago.com/v1/payments/search` (ordenado por `date_created`, paginado, do mesmo período), com o
mesmo token da conexão e a mesma política de erro, limite de taxa e retomada da leitura de pedidos. O resultado fica
como propostas na tabela `meli_proposals` do mesmo SQLite (ids, títulos, descrição curta, texto do lançamento até 80
caracteres, nome da conta, datas, valores em centavos e meio de pagamento com o final do cartão; sem segredos). Nada é gravado em
lançamento sem `POST /proposals/apply` (ou `/proposals/apply-batch`), que define o beneficiário "Mercado Livre" (criado se não existir) e
substitui a nota por uma descrição breve do produto (até 60 caracteres; vários itens terminam em ` +N`).
Valor, data, conta e categoria nunca mudam.

- Campos lidos de cada pagamento: `id`, `date_created`, `status`, `payment_type_id`, `currency_id`, `installments`,
  `transaction_details.total_paid_amount` (valor da fatura) e `installment_amount`, `transaction_amount` e
  `transaction_amount_refunded` (estorno), `order.type`/`order.id` e `additional_info.items[].id`. Nada de cartão,
  pagador, nome ou documento.
- Elegível: `status` `approved`, `order.type` `mercadolibre`, `currency_id` `BRL`, tipo `credit_card`, `debit_card` ou
  `bank_transfer` (Pix: débito imediato na conta) e sem estorno total. Saldo do Mercado Pago (`account_money`), boleto e
  movimentos sem `order` (Pix e transferências avulsas, `money_exchange`) ficam fora: não geram um débito datável da compra.
- Cada pagamento é uma vaga (1x) ou N vagas (parcelado), de valor `total_paid_amount` (ou do valor da parcela). Uma compra
  de vários pedidos com cupom é um só pagamento: uma proposta do valor da fatura, com a descrição dos itens. Id da proposta: `mp<id do pagamento>`.
- A descrição vem dos títulos dos pedidos do Mercado Livre cujos `order_items[].item.id` estão em
  `additional_info.items[].id`; sem pedido lido para os itens, vale o texto padrão.
- 1x: lançamento do dia do pagamento a 5 dias depois. Parcelado: uma parcela por mês a partir do mês do pagamento,
  com ±1 centavo; qualquer dia do mês.
- Parcelas futuras já importadas: a consulta aos débitos vai até 400 dias depois de hoje e separa os lançamentos
  até hoje dos futuros. Um lançamento futuro só vira candidato de uma vaga parcelada se o payload bancário trouxer
  metadado de parcela (`creditCardMetadata.installmentNumber` e `totalInstallments`) compatível com a posição e a
  quantidade de parcelas do pagamento, além de valor dentro de ±1 centavo, mês da vaga e cartão compatível quando
  conhecido. Série com contas ou cartões divergentes entre parcelas fica fora, inclusive contra as parcelas atuais
  ainda não aplicadas: se elas conflitam ou têm identidade ambígua, a compra não fica aplicável em lote misturando
  contas/cartões (a parcela atual compatível continua podendo ser aplicada parcialmente). Vários candidatos no mesmo
  mês ou duas compras disputando o mesmo lançamento ficam sem pré-seleção. Valor e mês sozinhos, descrição genérica
  ou um débito futuro avulso sem metadado não bastam para pré-selecionar. A revisão e a confirmação continuam
  iguais e o lote revalida a disputa.
- Compras parceladas abertas: uma compra parcelada permanece candidata até o fim do mês da última parcela (e
  pelos primeiros 5 dias do mês seguinte, margem limitada para recuperar a última parcela importada com data do mês
  anterior após a virada; a vaga continua aceitando só o mês dela), mesmo que alguma parcela ainda não exista no
  banco, o serviço reinicie ou uma parcela chegue depois de 60 dias. O estado `open_installments` guarda só id, data
  e mês-limite (teto de 24 meses de parcelas e 200 compras; acima disso valem as mais recentes). Enquanto houver
  compra aberta, a janela de `/v1/payments/search` e `/orders/search` recua até a compra aberta mais antiga (5 dias
  de margem), sem ampliar além disso. A janela ampliada serve só para localizar as compras parceladas abertas já
  registradas ou recuperadas de propostas parciais antigas: antes do corte ordinário de 60 dias, só essas compras
  geram propostas e alimentam o estado aberto (a data do pagamento é comparada como instante); compras antigas à
  vista e parceladas sem vínculo ficam de fora. O corte ordinário da mesma varredura é preservado nas retomadas e
  após reinício, mesmo com `ordersSince` ampliado e `resumeFrom` salvo, e o resultado filtrado não altera a paginação
  da API. O piso de recuperação é aplicado ao estabelecer ou ampliar a varredura; na retomada depois de limite de
  páginas ou de taxa, a busca de pagamentos continua do último ponto e a paginação de pedidos é preservada quando a
  janela correspondente não mudou. Compras já parcialmente conciliadas antes desse estado são recuperadas pelas
  próprias linhas de proposta com `installments > 1` ainda não concluídas, sem registro novo.
  Cancelamento ou estorno total (`ineligibleIds`) descarta pendentes, remove a compra aberta e grava
  `closed_installments` até o fim do prazo (incluída a margem limitada) para a recuperação legada não reabri-la;
  vaga concluída não reabre; sincronizações repetidas não duplicam. Compra à vista e a fonte Amazon mantêm o
  comportamento anterior, inclusive a janela original da Amazon mesmo com linhas parceladas legadas no store; a
  leitura/recuperação das compras abertas e o ajuste de cursor são só do Mercado Livre.
- Compatibilidade: conclusões antigas, gravadas por pedido do Mercado Livre, não reabrem. Um lançamento já aplicado
  a um dos pedidos da cobrança (ligados pelos ids dos itens ou pelo `order.id`) conclui a vaga do pagamento quando o valor
  é o da vaga e a data cai na janela dela (no parcelado, o valor integral conclui todas as parcelas). O mapeamento antigo
  posição -> id de pagamento deixa de ser usado: a conclusão é reconhecida só por pedido, data e valor. Propostas
  pendentes antigas por pedido ou carrinho (`pack`) são descartadas a cada sincronização e recalculadas pela cobrança.
  Descartes (não aplicações) antigos não são herdados: o débito pode voltar como candidato da nova proposta.
- Cada vaga pertence a no máximo uma proposta pendente; a conclusão é por vaga real e monotônica, e o apply
  revalida. Lançamento disputado entre propostas fica sem pré-seleção.
- Permissão: a leitura de `/v1/payments/search` usou o mesmo token OAuth da conexão. Se a conta recusar o acesso (HTTP
  403), a sincronização registra `MELI_ACCESS_DENIED` sem interromper as demais fontes; nesse caso reautorize a conexão.
- Contas em dólar (nome terminado em ` USD` ou `(USD)`) ficam fora da conciliação: só contas em reais geram candidatos.
- Descartar ou aplicar vale por proposta, vaga e lançamento: o mesmo débito segue elegível para outras vagas da compra.
- Lançamentos com "MERCADO"/"MP" no beneficiário ou na descrição importada têm preferência.
- Só um candidato exato por parcela/pagamento vem pré-selecionado; empates ficam sem seleção.
- Um lançamento já aplicado não volta a ser candidato de outra compra.
- Lançamento dividido (o pai e as partes) fica fora da conciliação: compra paga em lançamento dividido
  é conciliada à mão, e `POST /proposals/apply` e `/proposals/apply-batch` recusam esses ids (`MELI_SPLIT_UNSUPPORTED`)
  sem gravar.
- `POST /proposals/apply` (e `/proposals/apply-batch`) e a fase de cada sincronização completa usam a trava
  compartilhada do SDK; ocupada, o apply responde `409 sdk_busy` e a fase espera a próxima execução.
- Limite de taxa interrompe a busca e a próxima execução retoma do ponto guardado. Falha do
  Mercado Livre só registra o código e não interrompe a sincronização.

As respostas desabilitam cache. Configure o proxy para omitir a query string do
callback nos logs de acesso, pois ela contém o código temporário de autorização.
A integração é por instalação, com uma conta conectada; um serviço compartilhado
por vários usuários exige isolamento adicional por usuário e orçamento.

Referências oficiais: [permissões](https://developers.mercadolivre.com.br/pt_br/api-docs-pt-br/permissoes-funcionais),
[OAuth](https://developers.mercadolivre.com.br/autenticacao-e-autorizacao),
[pedidos e descontos](https://developers.mercadolivre.com.br/pt_br/gerenciamento-de-vendas).
