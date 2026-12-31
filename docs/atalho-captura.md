# Atalho de captura do Apple Pay

Roteiro para montar, uma única vez no iPhone, o Atalho que envia as compras da
Wallet para o Actual+. Depois de pronto, compartilhe o link do iCloud e cole-o
no campo **Link do Atalho pronto** da Configuração: o painel passa a oferecer
**Instalar Atalho pronto** para os outros aparelhos.

## Antes de começar

1. Na Configuração, em **Automação → Captura pelo iPhone**, crie um token em
   **Aparelhos** e copie o texto `cp_…`; ele aparece uma única vez.
2. Mapeie o nome do cartão da Wallet para a conta do Actual em **Cartões da
   Wallet**.
3. Copie a **URL da captura** mostrada no guia (termina em `/api/captura`).
4. No app **Arquivos**, crie a pasta `Atalhos` dentro do iCloud Drive e, dentro
   dela, um arquivo vazio chamado `actualplus-pendentes.txt`. O Atalho
   acrescenta linhas a esse arquivo e o esvazia (sem apagar) quando a fila é
   drenada; criá-lo antes evita a primeira falha offline.

## Montar o Atalho (iOS 27)

Nesta versão a automação fica dentro do próprio atalho: não há mais a aba
**Automação** separada.

1. Abra **Atalhos** e toque em **Novo Atalho**.
2. Toque em **Adicionar Gatilho**. O seletor abre como uma busca: use o filtro
   **Automação** e escolha a seção **Apps** → **Carteira** ("Quando eu aproximar
   um Cartão ou Título…").
3. No topo do editor aparece **"Quando [Qualquer Cartão] for aproximado"**.
   Toque em **Qualquer Cartão** e marque os cartões da Wallet que devem avisar o
   Actual+.
4. Toque na seta **›** ao lado do bloco para abrir as opções de execução: deixe
   **Executar Imediatamente** ligado e desligue **Perguntar Antes de Executar**.
5. As ações entram pela barra **Buscar** na parte de baixo do editor.

### Alternativa no iOS 17–26

Nas versões anteriores, a automação ficava fora do atalho: **Atalhos →
Automação → ＋ → Transação**, marque os cartões, escolha **Executar
Imediatamente** e toque em **Novo Atalho em Branco**. Daqui em diante os passos
são os mesmos.

### 1. Data em ISO 8601

6. Busque e adicione a ação **Data Atual**.
7. Adicione **Formatar Data** com a entrada `Data Atual`.
8. Em **Formato da Data**, escolha **ISO 8601**, com segundos e fuso. O
   resultado inclui o fuso do iPhone, por exemplo
   `2026-11-11T18:30:00-03:00`.
9. Renomeie a variável de saída para `Data ISO` (toque no resultado → **Renomear
   Variável**). Ela é gerada uma vez, aqui, e reenviada igual no arquivo de
   pendentes: é esse mesmo texto que o servidor usa, junto com valor, favorecido
   e cartão, para reconhecer a compra e não gravá-la duas vezes.

### 2. Corpo JSON

10. Adicione a ação **Dicionário** e renomeie-a para `Compra`.
11. Crie as seis chaves abaixo. Em cada valor, toque no campo e escolha a
    variável indicada. Os nomes das propriedades da **Entrada do Atalho** mudam
    com a versão do iOS: escolha a que corresponde a valor, comerciante e cartão;
    os nomes prováveis aparecem entre parênteses.

| Chave | Variável do gatilho |
| --- | --- |
| `origem` | texto fixo `wallet` |
| `valor` | `Entrada do Atalho` → propriedade de valor (provável `Valor`/`Amount`), sem sinal de menos |
| `estabelecimento` | `Entrada do Atalho` → propriedade do comerciante (provável `Estabelecimento`/`Merchant`) |
| `cartao` | `Entrada do Atalho` → propriedade do cartão (provável `Cartão`/`Card`) |
| `nome` | `Entrada do Atalho` → propriedade do nome (provável `Nome`/`Name`), opcional |
| `data` | `Data ISO` (criada no passo 9) |

O servidor aceita o valor como texto no formato brasileiro (`R$ 32,04` ou
`32,04`) ou como número. Se a variável de valor vier com símbolo de moeda e
ponto decimal, passe-a por **Formatar Número → Decimal**, sem separador de
milhar e com vírgula decimal.

### 3. Enviar a compra

12. Adicione **Obter Conteúdo do URL**.
13. Em **URL**, cole a URL da captura.
14. Em **Método**, escolha **POST**.
15. Em **Cabeçalhos**, adicione `Authorization` com o valor `Bearer cp_…` (o
    token criado no começo).
16. Em **Corpo do Pedido**, escolha **JSON** e use o dicionário `Compra`.

### Nota e categoria sugeridas

O lançamento entra já com nota e categoria, sem você precisar preencher nada:

- **Categoria**: a mais frequente nas transações do mesmo estabelecimento nos
  últimos 12 meses, quando ela tem maioria clara (pelo menos 60% e duas
  ocorrências). O mesmo vale comparando o nome sem acento, espaço, caixa ou
  ordem das palavras ("Mercado Alfa", "Alfa Mercado" e "MercadoAlfa").
- **Nota**: a nota mais frequente desse histórico, com o mesmo critério de
  maioria. Notas vazias, genéricas de importação bancária e as notas da própria
  captura ("Wallet") não contam.
- **Sem histórico de nota, em estabelecimento de comida**: a nota vem do
  horário local da compra — até 10h59 **Café**, 11h–14h59 **Almoço**,
  15h–17h59 **Lanche** e 18h–23h59 **Jantar**. Conta como comida o nome do
  estabelecimento com palavra de comida (restaurante, lanchonete, pizzaria,
  padaria, café, bar, burger, food, bakery e afins) ou a categoria sugerida de
  alimentação.
- **Nos demais casos** (inclusive a madrugada, 0h–5h59, sem histórico de nota):
  a nota é informativa — `Wallet · HH:MM`, com o horário local da compra. O
  cartão como veio do aparelho só entra (`Wallet · <cartão> · HH:MM`) quando a
  conta de destino tem mais de um cartão mapeado; com um só, ele repete o que a
  conta já diz. Sem horário, sai só `Wallet`. Ela nunca vira sugestão para
  compras futuras.
- A categoria que uma regra do Actual definir no mesmo lançamento prevalece
  sobre a sugerida.

Se a sugestão falhar, a compra é gravada com a nota padrão (`Wallet · HH:MM`, ou
com o cartão quando a conta tem mais de um) e sem categoria; corrija no Actual.
A captura nunca deixa de gravar por causa disso.

### 4. Separar sucesso de falha

A resposta do envio é um dicionário JSON com a chave `ok`: o valor é
`verdadeiro` quando o servidor recebeu a compra e `falso` quando recusou (por
exemplo, valor acima do teto). O Atalhos lê essa chave, e não o código HTTP,
porque a ação nativa **Obter Conteúdo do URL** entrega só o corpo da resposta.

17. Adicione **Obter Valor do Dicionário** com a entrada `Conteúdo do URL` e a
    chave `ok`; renomeie o resultado para `Aceito`.
18. Adicione **Se** com a condição `Aceito` **é verdadeiro**. Sem rede ou com
    erro de conexão o `Aceito` fica vazio, então o `Se` cai no caso contrário e
    a compra vai para o arquivo.

### 5. Ramo de falha (`ok` falso ou envio sem resposta)

19. Dentro do `Se`, no ramo **Caso contrário**, adicione **Texto** e monte uma
    linha JSON com os mesmos campos do dicionário:

    ```json
    {"origem":"wallet","valor":"[Valor]","estabelecimento":"[Estabelecimento]","cartao":"[Cartão]","nome":"[Nome]","data":"[Data ISO]"}
    ```

    Troque cada `[Campo]` pela variável correspondente. Se o estabelecimento ou
    o nome tiver aspas (`"`), passe o texto por **Substituir Texto** trocando
    `"` por `\"` antes de montar a linha. A `[Data ISO]` é a mesma gerada no
    passo 9: não formate a data de novo aqui, senão o reenvio perde a chave da
    compra.
20. Adicione **Anexar ao Arquivo**:
    - **Arquivo**: `iCloud Drive/Atalhos/actualplus-pendentes.txt`
    - **Texto**: a linha JSON do passo 19
    - **Nova Linha**: ligado
21. Opcional: adicione **Mostrar Notificação** com "Compra guardada para
    reenviar" para saber que o ramo offline foi usado.

### 6. Ramo de sucesso (`ok` verdadeiro)

O `ok: true` só confirma que o lote foi **recebido**, não que cada compra
entrou. A resposta vem como `{"ok":true,"resultados":[…]}` e cada compra tem o
próprio `ok` e `status`: uma compra acima do teto, por exemplo, vem
`{"ok":false,"status":"recusada"}`. Apagar o arquivo inteiro no sucesso
perderia essa compra — só saem do arquivo as compras com `ok: true`.
`status: a-classificar` não entrou no Actual: resolva em Captura pelo iPhone → A classificar.

O servidor também recusa de uma vez o envio com mais de 50 compras: a resposta
vem `{"ok":false,"code":"lote-grande"}`. Por isso o arquivo sai em lotes de no
máximo 50: ao completar 50 linhas o lote é enviado na hora e a lista recomeça.
Fica em `Restantes` tudo o que não voltou com `ok: true` — a compra recusada e
também o lote inteiro que nem foi aceito, que precisa ser reenviado.
`Restantes` é o que sobra no arquivo no fim; o que foi aceito sai.

22. No ramo do `Se` (`Aceito` verdadeiro), adicione **Obter Conteúdo do
    Arquivo** com o caminho `iCloud Drive/Atalhos/actualplus-pendentes.txt`.
23. Adicione **Se** com a condição `Conteúdo do Arquivo` **tem qualquer valor**
    (o arquivo não está vazio). Com o arquivo vazio, o `Se` é falso e nada é
    enviado; por isso o arquivo continua existindo, apenas esvaziado.
24. Dentro desse `Se`, adicione **Dividir Texto** com o conteúdo do arquivo,
    separando por **Novas Linhas**, e renomeie o resultado para `Linhas`. Defina
    também `Pendentes` e `LinhasValidas` como **Lista vazia**.
25. Adicione **Repetir com Cada** sobre `Linhas`.
26. Dentro do laço, adicione **Se** com a condição `Item da Repetição` **tem
    qualquer valor** (descarta a linha vazia do fim do arquivo).
27. Dentro do `Se`, adicione **Obter Dicionário da Entrada** com o item da
    repetição e **Adicionar à Variável** `Pendentes` com esse dicionário.
28. Ainda no `Se`, adicione **Adicionar à Variável** `LinhasValidas` com o
    **Texto** do item. `Pendentes` e `LinhasValidas` ficam na mesma ordem.
29. Feche o `Se` e o laço.
30. Depois do laço, defina `Lote` como **Lista vazia**, `LoteLinhas` como
    **Lista vazia** e `Restantes` como **Lista vazia**.
31. Adicione **Repetir com Cada** sobre `Pendentes`.
32. Dentro do laço, **Adicionar à Variável** `Lote` com o `Item da Repetição` e
    `LoteLinhas` com **Obter Item da Lista** de `LinhasValidas` no **Índice da
    Repetição** (é a linha daquela compra).
33. Ainda no laço, adicione **Se** com a condição `Lote` → **Contagem** **é
    igual a** `50`.
34. Dentro desse `Se`, monte o **Bloco de envio** descrito abaixo e, logo
    depois, redefina `Lote` e `LoteLinhas` como **Lista vazia**.
35. Feche o `Se` e o laço.
36. Depois do laço, adicione **Se** com a condição `Lote` **tem qualquer valor**
    e, dentro, repita o mesmo **Bloco de envio**: é o resto que não chegou a 50.
    Aqui não é preciso redefinir `Lote`.
37. Depois desse `Se`, adicione **Se** com a condição `Restantes` **tem qualquer
    valor**:
    - **Sim**: **Salvar Arquivo** em
      `iCloud Drive/Atalhos/actualplus-pendentes.txt` com **Combinar Texto**
      sobre `Restantes`, separado por **Novas Linhas** (sobrescreve; ficam no
      arquivo só as compras que não foram aceitas).
    - **Caso contrário**: **Texto** sem conteúdo e **Salvar Arquivo** no mesmo
      caminho (sobrescreve com um arquivo vazio; não apague o arquivo, o
      próximo envio espera encontrá-lo).
38. Feche os `Se`.

### Bloco de envio

Este bloco entra no passo 34 e de novo no passo 36. No Atalhos, monte uma vez,
toque em **Selecionar**, escolha as ações e **Copie**/cole no outro ponto.

1. **Obter Conteúdo do URL** com a mesma URL, método **POST** e o mesmo
   cabeçalho `Authorization`.
2. Em **Corpo do Pedido → JSON**:
   - `origem`: `wallet`
   - `compras`: a variável `Lote`
3. **Obter Valor do Dicionário** em `Conteúdo do URL` → `ok`; renomeie o
   resultado para `LoteAceito`.
4. **Se** `LoteAceito` **é verdadeiro**:
   - **Obter Valor do Dicionário** em `Conteúdo do URL` → `resultados`.
   - **Repetir com Cada** sobre `resultados`.
   - Dentro do laço, **Se** `Item da Repetição` → `ok` **é falso**: **Obter Item
     da Lista** de `LoteLinhas` no **Índice da Repetição** e **Adicionar à
     Variável** `Restantes` com esse item.
   - Feche o `Se` e o laço.
5. **Caso contrário** (o lote nem foi processado ou a conexão falhou):
   **Repetir com Cada** sobre `LoteLinhas` e **Adicionar à Variável**
   `Restantes` com cada item. O lote inteiro continua no arquivo para a próxima
   compra.
6. Feche o `Se`.

## Testar

1. Faça uma compra pequena com Apple Pay e confira o lançamento na conta
   mapeada.
2. Ative o modo avião, faça outra compra e confira que
   `actualplus-pendentes.txt` ganhou uma linha.
3. Desligue o modo avião e faça uma terceira compra. A segunda e a terceira devem
   entrar juntas e o arquivo deve ficar vazio.
4. Recusa: em **Teto por compra**, coloque um valor abaixo de uma compra que
   está no arquivo de pendentes e faça uma nova compra com rede. A compra aceita
   sai do arquivo e a recusada continua nele, para você corrigir o teto e
   reenviar.
5. Lote grande: com o modo avião, acumule mais de 50 linhas no arquivo,
   desligue o modo avião e faça uma compra. As compras saem em lotes de até 50,
   todas entram e o arquivo fica vazio.

## Compartilhar o Atalho

Antes de gerar o link, o Atalho precisa perguntar a URL e o token a quem
instalar. Sem isso o link levaria a **sua** URL e o **seu** token para os outros
aparelhos, e cada um gravaria compras com as credenciais de quem montou o
Atalho — sem como revogar por aparelho. O Atalhos resolve isso com as
**Perguntas de Importação** (*Setup*), que limpam o campo no atalho
compartilhado e o preenchem com a resposta de quem instala
([documentação da Apple](https://support.apple.com/guide/shortcuts/apdf330fd3a0/ios)).

São três ações POST (passo 13 e as duas cópias do **Bloco de envio**). Crie uma pergunta de URL e
uma de Authorization para cada uma: seis no total.

1. Abra o Atalho e toque no botão de detalhes (**ⓘ**) e, no topo, em
   **Configuração** (*Setup*) → **Adicionar Nova Pergunta**.
2. Toque no parâmetro de **URL** da primeira ação **Obter Conteúdo do URL**
   (passo 13) e dê o nome de "URL da captura". A resposta sugerida pode ser a
   URL do guia, que é a mesma para todos os aparelhos.
3. Volte e repita para a **URL** das outras duas ações POST (as duas cópias do
   **Bloco de envio**, nos passos 34 e 36). São três campos diferentes: cada ação
   POST precisa da própria pergunta. Use o mesmo texto nas três.
4. Crie mais três perguntas, uma para o valor do cabeçalho **Authorization** de
   cada uma das três ações POST: "Token do aparelho (cp_…)". **Deixe a resposta
   sugerida vazia** — o token é pessoal e nunca pode ir no link.
5. Toque em **Concluir**. Com a pergunta no campo, o Atalhos limpa aquele valor
   ao compartilhar; quem instala responde as perguntas na primeira execução.
6. Confira antes de enviar: instale o link em outro iPhone (ou abra o link para
   você mesmo) e verifique se as perguntas aparecem e se os campos estão
   vazios. Se algum campo ainda mostrar a sua URL ou o seu token, falta a
   pergunta correspondente — o token do Atalho compartilhado não pode ser o de
   quem criou.
7. Em **Aparelhos**, crie o token do aparelho novo e responda com ele.
8. Toque no Atalho → **Compartilhar** → **Copiar Link do iCloud** e cole o link
   no campo **Link do Atalho pronto** da Configuração. Salve.

## Referências

- Apple, *Transaction triggers in Shortcuts*:
  <https://support.apple.com/guide/shortcuts/transaction-trigger-apd65c67538a/ios>
- Apple, *Add automations to Shortcuts*:
  <https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios>
- Apple, *Add import questions to shared shortcuts*:
  <https://support.apple.com/guide/shortcuts/apdf330fd3a0/ios>
- Apple, *Using Dictionaries in Shortcuts*:
  <https://support.apple.com/guide/shortcuts/dictionaries-apd43b69f337/ios>
- Apple, *Format Date timestamps*:
  <https://support.apple.com/guide/shortcuts/format-date-timestamps-apdfb33b0e17/ios>
