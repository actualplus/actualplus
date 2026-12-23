# Changelog

Formato baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/);
versões seguem [SemVer](https://semver.org/lang/pt-BR/).

## [Não lançado]

- Pluggy: aviso (push, pendência e sino) quando a Pluggy recusa as credenciais (secret vencido, credenciais erradas ou
  aplicação desativada), com o que fazer, e alerta a 14 dias do vencimento do secret. Novo campo "Secret gerado em"
  (vencimento = data + 180 dias; vazio usa 24/11/2027, indicado como presumido), preenchido com hoje ao salvar um
  secret novo, e "vence em" ao lado das credenciais.
- Pluggy: a Configuração e as pendências mostram conexão em atualização ("Atualizando", só informativa) e conexão
  aguardando ação do usuário ("Aguardando você", com Reconectar e aviso), em vez de "Conectado".
- Dívidas: "Condições do contrato" para empréstimo sem extrato e sem Pluggy (taxa e/ou índice, taxa pela parcela
  pela tabela Price) e correção automática no razão a cada data-base, sem retroatividade, com aviso por push; a
  ferramenta MCP `dividas` e o custo do dinheiro passam a usar essas condições.
- MCP: `plano` ganha `memoria` (orçado, realizado, saldo orçamentário, teto e margem estratégica, percentual preciso, limiares,
  estados de orçamento e estratégia com motivo, categorias com ID e reconciliação) e `livre_ate_salario` ganha `componentes`
  (parcelas com sinal que somam o resultado, calendário do salário) e `estados.liquidez`; os campos anteriores não mudam.
- Dependências: `@actual-app/api` e imagens do servidor do Actual na 26.12.0.
- MCP: novas ferramentas `holerite_detalhe` (totais, bases e rubricas do holerite, com comparação entre meses) e `irpf`
  (estimativa do ajuste anual, base do IRRF por pagamento e simulação de bruto), ambas somente leitura.
- MCP: nova ferramenta `dividas` (empréstimos, cartões e cheque especial como em Contas > Dívidas, com moeda por linha)
  e parâmetro `incluir` (transferências, fora do orçamento e USD) em `buscar_transacoes`, `agregar` e `comparar_periodos`,
  que separa totais por moeda e avisa o que ficou de fora do filtro.
- MCP: novas ferramentas somente leitura `plano` (receita-base e sua origem, pilares, blocos e composição), `lancamento_origem`
  (dado cru do banco e da Pluggy, captura e texto enviado à IA) e `regras` (lista, busca, paginação e teste contra um lançamento).
- Transações: a categoria editável tem uma só parada de foco (o tooltip fica no botão); o meio de pagamento das
  propostas do Mercado Livre e da Amazon vem estruturado e é traduzido na tela (pt-BR e en); os totais da faixa de
  resumo usam a escala de 18/15 px.
- Plano: entrada agendada sem categoria abate a despesa, como no Calendário e no Fluxo, e deixa de entrar na receita
  agendada e no chip do próximo salário. O Dashboard avisa em Pendências ("entrada agendada sem categoria") para
  categorizar no Actual.
- MCP: nova ferramenta `agendamentos` (ocorrências futuras e atrasadas, com a origem holerite do salário) e o `holerite`
  passa a trazer, em cada linha do histórico, a disponibilidade e o estado da conferência do líquido.
- Painel inicial: a "Despesa média por dia" saiu do Resumo (valor dos meses fechados e ritmo do mês em andamento),
  junto do cálculo e dos textos que só existiam para ela.
- Painel inicial: "Pular" funciona em vencimento de fim de semana (a linha de Hoje leva o vencimento original);
  lançamento futuro aparece em Próximos mesmo com agendamento pendente; o mês corrente é decidido pelo servidor, não
  pelo fuso do aparelho; aporte, resgate e empréstimo da Agenda ficam sem cor de receita/despesa; o sino não guarda
  em cache a leitura de atrasados que falhou; sem Chart.js só somem os blocos de gráfico.
- Painel inicial: a data com ano (mês de outro ano no histórico) ganha coluna mais larga e não invade a descrição;
  as transações que chegam depois da primeira pintura passam a ter tooltip com foco por Tab; o nome padrão do
  lançamento futuro sem descrição é traduzido no cliente (o servidor devolve o nome vazio); o tooltip do total da
  Agenda conta os itens de "mostrar mais"; o servidor lê os agendamentos pendentes do mês uma vez por requisição do
  painel; o histórico monta as linhas do expansor só ao abri-lo.
- Importação: o pagamento de fatura feito pela conta corrente (débito "Pagamento de fatura", `OPERACAO_CREDITO`) e o
  crédito "Pagamento recebido" no cartão da mesma conexão, com valor igual e até 2 dias de diferença, viram
  transferência nativa (modo `autotransferencia.modo = apply`). Mais de um candidato, instituições diferentes ou
  débito sem crédito não vinculam e não criam contrapartida. A detecção de regras de categoria passa a propor regra
  pela descrição fixa quando o favorecido não tem categoria dominante (descrições genéricas são ignoradas).
  `pendencias` do MCP ganha `transferenciasPendentes` (até 20, com categoria da Pluggy e motivo).
- Conector MCP: `pendencias` lista os lançamentos sem categoria (ID, data, conta, valor, favorecido e sugestão),
  paginada; `buscar_transacoes` passa a trazer `id`, `payeeId`, origem, estado de conciliação, a sugestão de categoria
  (mesma regra da captura, com o motivo quando não há) e os favorecidos parecidos, que `listar_favorecidos` também
  informa. Consultas de exatamente 12 meses (ex.: 18/11 a 17/11 do ano seguinte), antes recusadas como `invalid_range`,
  passam a ser aceitas, no MCP e no Pergunte.
- Categorias: a sugestão de categoria passa a considerar o favorecido. A captura reconhece o favorecido existente
  mesmo com o nome truncado pelo banco (prefixo de ao menos 12 caracteres, só com candidato único) e grava com o id
  dele. A revisão de não categorizados mostra e envia ao modelo o favorecido junto com a nota (sem a nota genérica da
  carteira) e aplica antes o histórico do favorecido exato ou parecido; respostas em cache dadas só com a nota
  genérica deixam de valer.
- Conector MCP: o documento de metadados do Claude (que declara também `urn:ietf:params:oauth:grant-type:jwt-bearer`)
  deixa de ser recusado — o servidor exige `authorization_code` e `code` e ignora os tipos que não concede, em vez de
  recusar o cliente inteiro; o registro dinâmico devolve só os tipos suportados. O `/mcp` responde ao pré-voo CORS das
  origens `https://claude.ai` e `https://chatgpt.com` (e a elas expõe `WWW-Authenticate` e os cabeçalhos de sessão),
  para o diálogo "Add custom connector" verificar o servidor; as demais origens continuam recusadas.
- Conector MCP com URL pública própria (`mcp.publicUrl`, vazio por padrão): quem publica só os caminhos do MCP por um
  túnel ou proxy com lista fechada usa `https://mcp.exemplo.com` no conector sem trocar a URL pública do app, e os
  links dos e-mails de relatório continuam os mesmos. O emissor do OAuth, os metadados `/.well-known/oauth-*`, o
  `resource`, `GET /api/mcp/status` e a URL do quadro usam a URL efetiva (`mcp.publicUrl` ou, vazia, a do app).
- Conector MCP na Configuração (aba Sistema, quadro do conector): estado ligado/desligado com o motivo quando não dá
  para ligar (sem URL pública https, modo demonstração), URL do conector com botão copiar, lista de autorizados
  (nome, data da autorização e último uso) com revogação confirmada que atualiza sem recarregar, e o registro de
  acessos num expansor. Revogar um cliente agora também descarta os códigos de autorização pendentes dele: um código
  obtido segundos antes não troca mais por um par de tokens novo (`invalid_grant`). `GET /api/mcp/status` passa a
  devolver `reason`.
- Conector MCP para Claude e ChatGPT (`mcp.enabled`, desligado por padrão e sempre no demo): servidor MCP somente
  leitura em `/mcp` (Streamable HTTP sem sessão) com OAuth 2.1 embutido (PKCE S256, refresh com rotação, registro
  dinâmico e Client ID Metadata Document com proteção contra SSRF), 13 ferramentas (as 8 do Pergunte e
  `resumo_mes`, `previsao_saldo`, `insights`, `holerite`, `pendencias`), valores em reais, paginação por cursor,
  limite de 60 chamadas por minuto e registro de acessos sem valores. Encerrar todas as sessões ou trocar a senha
  revoga os acessos; `/api/mcp/*` lista clientes, revoga um deles e lê o registro. Exige `frontend.publicUrl` https
  sem caminho. Ver `MCP.md`.
- Contas: a fatura estimada do cartão não zera mais quando o banco informa a previsão de fatura com o mês da compra
  (compra depois do fechamento apontando para a fatura já fechada): o lançamento segue a data. O limite usado passa a
  vir da linha consolidada do banco mesmo quando ela chega sem moeda, em vez de travar no limite total.
- Relatórios: o card "Cobertura e aportes" mostra "Salário ÷ despesa média" (receita-base média ÷ despesa operacional
  média dos meses fechados, em múltiplo), "Aporte médio · 6 meses fechados" e "Aporte líquido no ano" (entradas
  menos saídas das contas de Investimentos e Reserva). Sem salário ou sem conta de aporte, o número fica "—", não zero.
- Dashboard: novo "Fluxo do dinheiro", um Sankey em SVG próprio no card de "Despesas por grupo" (alternador
  Grupos | Fluxo no cabeçalho, escolha lembrada no aparelho) que leva a receita do mês aos grupos de despesa,
  aos aportes de investimento e reserva, ao consignado e ao que ficou no saldo, com valor e percentual em cada fluxo e
  "Outros" sem duplicar categoria. Fontes e destinos fecham sempre: estornos de grupos com saldo negativo, resgates
  acima dos aportes e o déficit entram como fontes, e o saldo não gasto é o caixa do Resultado do mês. O Resumo ganha a "Despesa média por dia" dos meses fechados, comparada ao ritmo do mês corrente.
  O Plano do mês mostra o "% do mês decorrido" ao lado das barras dos pilares (100% em mês fechado).
- Vocabulário alinhado ao glossário (PT, EN e TARS): "Líquido do mês" vira "Aporte líquido do mês" no executivo e
  "Resultado do mês" em Transações; em Relatórios a linha "Não alocado" da grade vira "Saldo após aportes", porque
  parte da receita recebida e não da receita-base do Plano; "Saída de caixa do mês" e "Patrimônio-alvo" ganham
  verbete; vencida/prevista passam a atrasada/projetada; meta de pilar vira teto ou alvo. O guardião
  `tests/vocabulario.test.js` passa a medir feminino e plural, `pt-BR-tars`, `prompts/*.txt` e o inglês.
- Pergunte: a comparação de períodos vira tabela com atual, anterior e variação ("acima"/"abaixo"); datas em dd/mm e
  meses como "Nov/26"; gasto no texto da resposta sem sinal nos dois períodos; sem rodapé de tokens; aviso de envio
  em itens curtos; cota e limite em "perguntas"; "dados parciais" cita os insumos que faltam. O botão flutuante
  recolhe (menor e translúcido) enquanto a página rola para baixo e volta ao rolar para cima ou ao parar.
- iPhone: fechar o teclado ou o painel do Pergunte devolve a topbar ao topo — o documento não rola e a posição da
  lista é preservada. Em tela de toque, o campo do Pergunte só recebe foco quando o dedo toca nele.
- Transferências (entre contas ou para fora do orçamento) aparecem na cor padrão do texto em todas as listas de
  lançamentos: Últimas transações, Transações, Contas e Agenda. Receita continua verde e despesa, `val-out`.
- Agendamentos: as datas de cada ocorrência vêm de `getScheduleDates` da API do Actual (26.11+), as mesmas da UI:
  mensal no dia 31 não cai nos meses curtos, e sáb/dom que o ajuste de fim de semana junta na mesma segunda aparecem
  uma vez. Sem a API (ou se ela recusar o agendamento) vale o cálculo anterior. O fim das dívidas em Insights também
  conta as datas reais.
- Dashboard: quando os blocos do mês falham (rede, erro do servidor ou bloco que não pôde ser montado), a página
  mostra o aviso "Não foi possível carregar os blocos do mês" com "Tentar novamente", e a resposta parcial deixa de
  ficar guardada. `/api/mes` não envia mais `budgetSemantics` nem a projeção do mês, que nenhuma tela lia.
- Pergunte: com a preferência de tom TARS ligada, o painel e as respostas redigidas pelo modelo seguem o mesmo tom seco
  (no máximo um comentário curto; números, alertas e recusas continuam exatos). Desligada, nada muda.
- Contas: o patrimônio passa a somar as contas em dólar, convertidas pela PTAX que a página Mercado já baixa
  (com o sinal do saldo), na manchete, na série mensal, em Relatórios e no e-mail Executivo. O total "No exterior"
  agora mostra o sinal. Sem cotação disponível o dólar segue fora do total, com o aviso. Vale a partir de
  novembro de 2026; meses já fechados não são recalculados, e a variação do primeiro mês reflete essa mudança.
- Amazon Brasil (experimental) em Configuração → Integrações: conecta uma sessão própria (cookie colado em campo
  secreto, guardado cifrado), consulta até 3 páginas e 3 detalhes de pedidos e mostra produtos, totais, promoções
  e parcelas explícitas com origem e confiança; ver `AMAZON.md`.
- Amazon Brasil: reconhece a página real de detalhe do pedido (blocos `data-component`): o escopo é provado pelo
  `orderId`, a data vem de `orderDate`, `Total geral:` é o valor cobrado que casa com o débito e `Total:` (antes da
  promoção) fica só informativo; parcelas vêm de `paidInInstallmentsInformation`.
- Amazon Brasil: lê a data do pedido no cartão da lista e propõe a conciliação das compras com os lançamentos
  (beneficiário "Amazon" e descrição curta do produto), pelo mesmo motor do Mercado Livre. As propostas aparecem na
  revisão de Transações, com a fonte identificada, e só são aplicadas com a sua confirmação. Só dado confirmado
  gera proposta; um lançamento aplicado em uma fonte não vira proposta na outra. A etapa diária consulta a Amazon
  com a sessão ativa e, se a Amazon pedir login, verificação ou limitar as consultas, encerra o dia sem apagar a
  sessão e mostra o motivo na Configuração.
- Pergunte: consultas com ferramentas de leitura. O modelo passa a responder por um laço de até 4 rodadas com
  oito ferramentas somente leitura (lançamentos, soma por grupo, comparação de meses, categorias, favorecidos,
  contas, recorrências e Livre até o salário), o que permite perguntas compostas. A tela mostra o texto do modelo
  e, abaixo, a tabela ou lista e o link de cada consulta feita; os números vêm das ferramentas. A conversa
  continua no servidor (só em memória, 30 min, 6 turnos) por `conversationId`. A pergunta conta uma vez na cota,
  com os tokens somados. Provedor sem suporte a ferramentas usa o plano único anterior. O texto de consentimento
  mudou (versão 3) e o aceite anterior deixa de valer.
- Pergunte: conversa continuada (cada turno anterior volta ao modelo com o plano executado e um resumo do
  resultado, até 6 turnos), lista de lançamentos (data, favorecido, categoria, conta, valor e notas; ordenação e
  limite de 50, com o total encontrado), filtros por várias categorias, favorecidos, contas, faixa de valor, texto
  e fluxo, agrupamento por categoria/favorecido/mês/conta, perguntas de esclarecimento com botões e sugestão
  quando a consulta não é suportada. A resposta ganha 1–3 frases (segunda chamada curta; os números continuam
  vindo do servidor e, se ela falhar, volta o texto padrão). Plano inválido tem uma nova tentativa automática sem
  gastar outra pergunta da cota, e duas abas podem perguntar ao mesmo tempo. O modelo agora recebe valores,
  favorecidos e notas do resultado: o texto de consentimento mudou e o aceite anterior deixa de valer.
- Dashboard no celular: na aba Segurança do Resumo a barra de meses e a cobertura ("0,0 de 1 mês") dividem
  a mesma linha; os valores de Receita, Despesa e Resultado caem na altura da Reserva ao alternar as abas;
  "Faltam" passa para a linha do valor em "Mês à frente". "1 mês"/"6 meses" respeitam o plural em pt-BR e en.
- Cartão de crédito: três números de nome fixo em todo lugar — **Fatura atual (vence DD/MM)**, **Limite usado**
  e **Limite disponível** — no e-mail (uma linha por cartão), na página Contas (bloco "Fatura e limite" com
  tooltip em cada número) e no log do sync. A fatura atual é a publicada pela Pluggy, ou a estimada pelo razão
  (rotulada "estimada"); a recém-fechada e ainda não vencida vale até o vencimento. O limite usado vem do banco
  e não mais do saldo com corte de hoje; se divergir do razão completo em mais de R$ 0,01, um aviso mostra
  "razão · banco · coleta". Corrige a leitura do limite da Pluggy (`disaggregatedCreditLimits`), que fazia o
  usado ser sempre derivado de total − disponível.
- Dashboard no celular: a Segurança passa para dentro do card do Resumo, atrás de um seletor Mês | Segurança
  (a última aba fica salva no aparelho; fora do mês corrente o seletor some). A ordem vira Alertas · Resumo ·
  Despesas por grupo · Últimas transações · Agendamentos · Fluxo. O card de Despesas por grupo perde as linhas
  separadoras internas e, no celular, as linhas de grupo passam de 44 para 40 px. O desktop não muda.
- Dashboard: a rosca de despesas tem altura fixa. A legenda mostra no máximo 5 grupos e soma o resto em
  "Outros"; saem o "Mostrar todos", o detalhe dentro do cartão e o bloco "Além das despesas" (aportes e caixa já
  estão no resumo do topo). Cada grupo (ou fatia) leva às Transações já filtradas pelo grupo, no mês exibido.
- Transações: painel "Gráficos" recolhido por padrão (a escolha fica salva no aparelho) com resumo de uma
  linha. Aberto, mostra gasto por grupo, acumulado do mês contra a média dos 3 meses anteriores e os 5 maiores
  favorecidos, todos seguindo os filtros da lista. Clicar numa barra filtra a lista; o link `?grupo=` abre o painel.
- Dashboard (desktop): a rosca de despesas ganha destaque (até 220 px) à esquerda, com o Fluxo à direita na
  mesma altura (gráfico de ~250 px) e a Segurança em faixa de largura total embaixo; o bloco fica ~130 px mais
  baixo. A legenda mostra cada grupo em uma linha (ponto, nome, barra proporcional, valor e percentual), some a
  linha "N grupos com despesas" e "Investimentos líquidos" vira uma linha compacta com a explicação em tooltip.
- Dashboard: novo arranjo — resumo de receita, despesa e resultado no topo; Fluxo (gráfico ou calendário, na
  mesma área) à esquerda e, à direita, a rosca de despesas por **grupo** com Segurança abaixo. As colunas têm
  altura independente: expandir grupos ou detalhes da rosca não estica o Fluxo. O mês em andamento sempre
  projeta até o último dia (saldo realizado até hoje, sem somar o agendado do dia, e projetado ao fim do mês).
  A rosca deixa de ter o corte por pilar (o Plano mantém a classificação), com cores estáveis por grupo, cinco
  maiores + "Outros" e detalhe por clique que recolhe ao reclicar. Transações e Agendamentos usam as mesmas
  colunas (Data, Descrição, Conta, Grupo, Categoria, Valor) no desktop; no telefone, conta e categoria
  acompanham a descrição. Sem repetir "Hoje"/"Próximo" nas linhas, e o mês encerrado lista os lançamentos
  do mês.
- Relatórios mensais: o Executivo mensal, o Plano Consciente, o Orçado vs Realizado e o Orçamento e
  projeção passam a sair no **dia 1** de cada mês, mesmo em domingo, sábado ou feriado, mantendo a
  janela das 07h e o mês anterior fechado. O 1º dia útil continua valendo para banco, fatura e sync.
- Plano Consciente pela folha: a renda-base do mês passa a ser a receita de hoje − o líquido de todos os
  holerites creditados no mês + (bruto − impostos) do holerite regular (`mensal`/`adiantamento`); a renda
  extraordinária (férias, 13º, PLR, outro, rescisão) sai da base. Os descontos da folha entram nos pilares
  (consignado, contribuições, saúde e outros em Fixos; previdência do participante em Investimentos), com a
  parte "da folha" separada da "do orçamento". O que o empregador aporta (FGTS + contrapartida) fica fora da
  base e dos pilares e aparece numa linha própria; a taxa de poupança com a folha soma só ele. Mês sem
  holerite regular segue a regra anterior ("base sem holerite"); no mês em andamento a renda esperada usa
  bruto − impostos do último `mensal`. Novo bloco anual de renda extraordinária: o excedente do mês sobre os
  tetos abate primeiro e o resto segue a divisão padrão 50/30/20 (`plano.extraordinarioReservaPct`,
  `plano.extraordinarioInvestimentoPct`, `plano.extraordinarioGastoLivrePct`, que somam 100%).
- IRPF do holerite: nova natureza **Participação em plano de saúde** (`saude`), sugerida pela descrição
  (participação/coparticipação + odontológico/médico/saúde/assistência). A base calculada do mensal a
  subtrai, como o holerite faz, e o rendimento anual reconstruído a soma de volta (não é dedução legal no
  ajuste). Rubricas de desconto já gravadas como "outro" passam a `saude` na leitura do store, salvo
  escolha do usuário.
- IRPF do holerite: nova natureza **Provento isento** (auxílio-creche, reembolso), sugerida pela descrição
  e fora do rendimento tributável. A base calculada do mensal deixa de abater a previdência complementar
  que o holerite não deduz (plano família, PGBL) e ignora as rubricas de férias; o rendimento anual não a
  soma de volta (ela continua no teto de 12% do ajuste). O aviso de divergência só aparece com diferença
  acima de 1 centavo; a base impressa segue valendo. Rubricas já gravadas: reclassifique o código em
  "Naturezas por código".
- Previdência complementar: a conta com papel `previdencia` passa a aceitar **contrapartida da
  patrocinadora** (`contrapartida`, 0–200%, padrão 0 = sem contrapartida) e **teto mensal**
  (`contrapartidaTeto`, em branco = sem limite). O lançamento do holerite cria um item próprio na
  mesma conta e data, com a marca `…:pat:<código>`, conciliado como a rubrica do participante
  (ajuste, estorno e mudança de conta); a poupança na folha e a taxa com a folha mostram a
  "Patrocinadora" ao lado da previdência e do FGTS. Sem contrapartida configurada, nada muda. O IRPF
  continua usando só a rubrica do participante.
- Holerite: a página abre só com o essencial. O cartão do mês mostra **Bruto | Descontos | Líquido** lado a lado e a
  cascata virou blocos (Proventos → Bruto, Descontos → Total de descontos, Líquido em destaque), com a linha só com a
  descrição da rubrica (o código fica na dica e, se a descrição se repete no holerite, como sufixo). O raio-x virou a
  alternância "Por rubrica | Por natureza" da cascata, com um seletor de mês só. Conferência do líquido (abre sozinha
  se o mais recente diverge ou falta crédito, e mostra a conta onde o crédito caiu), imposto de renda e histórico
  ficam recolhidos com um resumo de uma linha, e naturezas por código e bancos do crédito passaram para "Ajustes do
  holerite". O estado aberto/fechado de cada seção é lembrado no aparelho.
- Holerite: **gráfico de cascata por rubrica** no topo do mês selecionado (proventos até o bruto, descontos por
  natureza até o líquido, com tooltip por item); compensações em par viram uma só marca de valor zero e itens
  abaixo de 1% do bruto são agrupados em "Outros"; com mais de um holerite no mês, seletor por tipo. O raio-x
  passa a usar as mesmas cores por natureza.
- Holerite, na página própria: **raio-x do salário** por mês (do bruto ao líquido em impostos, previdência,
  consignado e mensalidades/outros, com valor e % do bruto; férias, 13º e PLR em barras separadas; com 2+
  meses, a variação por rubrica contra o mensal anterior no tooltip); **conferência do líquido** contra o
  crédito no extrato (categoria de receita recorrente no mensal; data e valor nos demais; tolerância de
  R$ 1,00 e janela de ±3 dias), com alerta acionável para divergência ou crédito ausente; **naturezas por
  código** editáveis sem reimportar (a troca vale para o código e é reaplicada aos holerites gravados, com
  confirmação e sem chamar a IA); mapeamento **banco → conta do Actual** por banco impresso no holerite.
- O salário pendente do mês passa a usar o líquido e o dia de disponibilidade do último holerite mensal
  (agenda, projeção e "Posso gastar hoje"; o tooltip cita o holerite); sem holerite, segue o agendamento.
- A prévia só sugere `compensacao` quando há, no mesmo holerite, um provento e um desconto de mesmo valor
  com descrições relacionadas; rubrica sem par (ex.: "Férias no mês") cai para provento ou outro.
- Holerite por tipo de folha: a chave do registro passa a ser competência + tipo (mensal, férias,
  13º com parcela, adiantamento, PLR, rescisão, outro), então férias, 13º ou PLR não apagam mais o
  mensal; a prévia mostra o tipo e deixa trocar, e reimportar substitui só o mesmo par. Poupança na
  folha soma todos os tipos da competência; a prestação do consignado segue uma por mês (a do mensal).
  O saldo devedor do rodapé vai para a rubrica de consignado pela entidade (ambíguo: a prévia pede a
  escolha). Novos campos (base do IRRF das férias) e API de leitura na fachada (`payslipsOfMonth`,
  `payslipsOfYear`, `latestMonthly`, `natureTotals`). Store migrado para a versão 2.
- Holerite: natureza `compensacao` para proventos e descontos que só reapresentam ou anulam valor já
  pago (ex.: "reav."/"adiant." da folha mensal após o recibo de férias, ou pares de mesmo valor no mesmo
  holerite). A prévia sugere pares de mesmo valor com descrições relacionadas, mostra lado a lado e pede
  confirmação; `outro` já confirmado nesses códigos não muda sozinho. `natureTotals` passa a trazer
  `bruto` e `descontos` efetivos (sem compensação) e o `liquido` impresso. Holerite de férias guarda
  período aquisitivo, de fruição, data de retorno e usa a data de pagamento como disponibilidade.
- LLM com **provedor principal e reserva**: Anthropic, OpenAI, **DeepSeek** (plataforma
  oficial, chave própria) e **Customizado** (LLM local compatível com OpenAI — Ollama,
  LM Studio, llama.cpp, vLLM — com URL base, modelo, chave opcional e tempo limite). A
  Configuração mostra só os campos do provedor escolhido, agrupados sob o nome dele, com o
  status da IA e a lista de modelos acompanhando a escolha sem recarregar; chaves dos outros
  provedores continuam salvas. O botão **Testar conexão** confere URL, chave e modelo com os
  valores da tela (sem salvar) e devolve o motivo e a latência, sem expor a chave. A reserva
  entra em 429/5xx, falha de rede ou tempo esgotado, depois do modelo alternativo do principal
  e dentro do prazo total; erro de requisição não a aciona. O backoff de 429 passa a ser por
  provedor. Provedores sem leitura de PDF avisam em vez de quebrar. Trocar de provedor não
  exige mais reiniciar o daemon; `parameters.json` antigo segue válido sem reconfiguração.
- Holerite em PDF (cartão na tela Contas): o LLM só transcreve; validador aritmético
  (vencimentos, descontos e líquido, tolerância zero); natureza de cada rubrica sugerida e
  confirmada por código. A poupança na folha (previdência complementar + FGTS) ganha a
  "taxa de poupança com a folha" em Relatórios (a taxa e a meta atuais não mudam); o
  consignado do mês vem do holerite no indicador de dívida na renda, e o saldo do empréstimo
  que diverge do Actual aparece na prévia e no cartão da dívida.
- Paleta escura: foco de teclado com contorno opaco próprio (`--focus-ring`, ≥3:1
  em todas as superfícies); "Não alocado" na Projeção e receita variável em
  Relatórios com marcas mais legíveis; saída cotidiana em tom rosa suave
  (`--val-out`), deixando o vermelho forte para saldo negativo e desvios; barra
  dos pilares do Plano sempre na cor do pilar (estado no trilho e na Situação);
  patrimônio índigo em Projeção e Relatórios; borda de campo (`--ctrl-border`)
  na busca e nos selects. Tema claro fora de escopo.
- Dashboard: ação **Pular** na próxima ocorrência pendente de cada agendamento
  (Atrasados, Hoje, Próximos; não em ocorrências posteriores, pagas nem no mês
  futuro). O servidor revalida a data exibida contra o `next_date` vigente e
  recusa divergência com 409, sem gravar. Pula só a ocorrência — o agendamento avança para a próxima
  data no Actual Budget (como "Skip next date") e a transação **não** é
  lançada. Pede confirmação; agendamento de data única ou já concluído é
  recusado com mensagem clara (`POST /api/schedule-skip`). O botão só aparece
  na linha selecionada (clique, toque ou Enter/Espaço); outra linha, novo clique,
  clique fora ou Escape desselecionam. No celular em retrato o botão sai do
  layout: a coluna do nome fica com ~110px e ele forçava o nome a quebrar uma
  sílaba por linha; no celular deitado, no tablet e no desktop ele continua. A
  barra que marca a linha selecionada ganha uma calha fixa de 8px antes da data
  (reservada em toda linha, então nada se desloca ao selecionar).
- Interface, relatórios por e-mail, notificações e leituras da IA em inglês e
  português do Brasil; o idioma é escolhido no setup e na Configuração.
- Documentação em inglês (`README.en.md`, `SETUP.en.md`, `PARAMETERS.en.md`) e
  site com páginas por idioma, `hreflang` e capturas sintéticas em cada idioma.

## [1.0.0] — primeira versão pública

- Daemon com janelas de sincronização (07/13/19/22h) e ticks leves de hora em
  hora: refresh das conexões do Meu Pluggy, bank sync do Actual Budget,
  conferência de saldo contra o banco e integridade das importações.
- Frontend web instalável (PWA) com Dashboard, Contas, Transações, Plano
  Consciente, Projeção, Relatórios, Insights, Mercado, Automação de importação e
  Configuração; modo offline e Web Push.
- Sete relatórios por e-mail, resumo por LLM (Anthropic ou compatível com
  OpenAI) e notificações por Pushover.
- Imagem Docker e `compose.yaml` com o Actual Budget, e perfis opcionais de
  HTTPS com Caddy ou Tailscale.
- Sessões do frontend com logout, revogação de todas as sessões e defesa de
  CSRF; backup diário do estado.
