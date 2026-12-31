'use strict';
// @ts-check
// Definições das ferramentas MCP `plano`, `lancamento_origem` e `regras` (somente leitura).
// Os executores ficam em `mcp-plano.js`; o registro do grupo fica em
// `ferramentas/modulos/80-plano.js`.

const CURSOR = { type: 'string', maxLength: 200, description: 'nextCursor da chamada anterior, para a próxima página' };
const MONTH = { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$', description: 'YYYY-MM; padrão: mês em andamento' };
const out = (/** @type {Record<string, any>} */ properties) => ({ type: 'object', properties: { currency: { const: 'BRL' }, ...properties }, required: ['currency'] });

const PLANO_DESCRIPTION = 'Plano Consciente do mês como a tela Plano mostra, para explicar a barra e o cabeçalho. '
  + 'receitaBase: a base dos percentuais. valor é a receita-base; tipo diz como foi escolhida (mediana = a maior entre a mediana dos '
  + 'meses fechados e a receita conhecida; projetada = orçado ou recebido + agendado pendente; recebida = o que já entrou; '
  + 'esperada = mês futuro); origem é de onde vem o valor (orcado-receita, recebido-mais-agendado ou so-recebido); '
  + 'mesesDeReferencia conta os meses da mediana; recebida, agendada, orcada e mediana são as parcelas que a compõem (null = sem o dado). '
  + 'pilares: Fixos e Gasto livre têm teto (percentual máximo da receita-base) e Investimentos e Reserva têm alvo (aporte esperado). '
  + 'Cada um traz valor (realizado), pct (% da receita-base), alvoPct, alvoValor, estado (ok, warn, fail, zero ou unavailable) e '
  + 'motivo quando indisponível: sem receita-base o percentual vem null, não 0%. '
  + 'blocos: orçado e realizado por bloco (fixos, gastoLivre, outros, investimentos, reserva); em investimentos e reserva, '
  + 'blocos.orcado é o alvo de aporte derivado, não um orçamento. '
  + 'Natureza do valor: os campos {valor, natureza, motivo} usam observed, budgeted, scheduled, estimated, target_derived, simulated '
  + 'ou unavailable (valor null, com motivo). '
  + 'receitaBase.parcelas repete recebida (observed), agendada (scheduled), orcada (budgeted) e mediana (estimated) com a natureza. '
  + 'pilares.*.orcamentoExplicito é o que foi orçado de fato nas categorias do pilar: 0 só quando o zero foi gravado; null com motivo '
  + 'sem_orcamento, sem_categoria, orcamento_indisponivel, nao_se_aplica (receita no Envelope) ou sem_dado. '
  + 'Pilares de aporte sem conta têm motivo not_configured, sem valor ou alvo, e configurarEm aponta para Contas. '
  + 'pilares.investimentos.alvo e pilares.reserva.alvo trazem o aporte esperado (target_derived), com tipo piso (percentual da '
  + 'receita-base, em percentual) ou agendado (aporte agendado do mês); Fixos e Gasto livre têm alvo null, pois usam teto. '
  + 'receitaBase.ponte: do crédito recebido à receita-base usada. parcelas {rotulo, valor, natureza}: credito-recebido, '
  + 'retencoes-folha (descontos da folha, exceto impostos e compensação), compensacoes-folha, extraordinario-fora-da-base, '
  + 'agendado-pendente, ajuste-folha-ultimo-mensal (salário ainda pendente: estimated, pelo último holerite mensal) e '
  + 'diferenca-mediana ou diferenca-orcamento (quanto a mediana ou o orçamento somam ao já conhecido). Sem folha não há parcela de folha. '
  + 'residual = receita-base menos a soma das parcelas (0 quando a ponte fecha; diferente de 0 é parte sem explicação). '
  + 'regra é o candidato que venceu (orcamento, mediana, recebida ou agendada) e candidatos traz os quatro; mediana lista os meses '
  + '{mes, valor} lidos. Sem receita-base, parcelas, residual e regra vêm null com motivo; no Envelope a ponte é parcial e motivo diz por quê. '
  + 'pilares.ponte: base dividida em fixos, gasto-livre, outros, investimentos, reserva, previdencia-em-folha (sem conta de investimento), amortizacao-consignado (quando há), consignado-composicao-desconhecida (quando há), '
  + 'receita-extraordinaria (quando há, valor negativo: a fonte sai da base e entra no não alocado) e '
  + 'nao-alocado, com residual; no Envelope nao-alocado e residual vêm null, e mês futuro não tem composição (motivo). '
  + 'composicao: a barra do Plano. receitaBase = a base da barra (sem a receita extraordinária); '
  + 'receitaExtraordinaria {valor, natureza} = fonte extraordinária do mês: líquido de 13º/PLR/abono/férias creditado, '
  + 'fora da receita-base dos pilares e sem a previdência descontada nessas folhas; '
  + 'pilares.investimentos.previdenciaExtraordinaria = previdência descontada em folha extraordinária e ainda não lançada como '
  + 'aporte (reais, observado). Sem conta de investimento, aparece em composicao.previdenciaExtraordinaria. '
  + 'É informativa e já foi descontada da receita extraordinária líquida. '
  + 'usos.previdenciaEmFolha = previdência descontada no holerite mensal quando não há conta de investimento; '
  + 'usos = despesas e aportes do mês; resgates = retiradas que financiaram o mês (entrada, não aporte); '
  + 'naoAlocado = receita-base + receita extraordinária menos o uso realizado; deficit = uso acima dessa soma. '
  + 'amortizacaoConsignado = principal comprovado do consignado da folha; consignadoSemComposicao {valor, natureza} = prestação sem extrato '
  + 'do contrato nem correção automática: saiu do caixa, mas não se sabe quanto é principal ou encargo (não é despesa nem amortização). '
  + 'disponivel=false e motivo quando o mês não tem plano calculado (sem receita-base nem categorias configuradas). '
  + 'memoria: a memória de cálculo, só leitura, em reais. Vocabulário: orçado, realizado, teto estratégico (percentual máximo × receita-base), '
  + 'saldo orçamentário = orçado − realizado, margem estratégica = teto − realizado e livre até salário (liquidez, na ferramenta livre_ate_salario). '
  + 'Margem estratégica positiva não é dinheiro disponível. Por pilar (fixos, gastoLivre, investimentos, reserva): orcado, realizado, receitaBase, '
  + 'saldoOrcamentario, tetoEstrategico e margemEstrategica (Fixos e Gasto livre; investimentos e reserva têm alvo), pctPreciso (sem arredondar para inteiro; '
  + 'o estado decide pela razão exata, então 19,52% de um teto de 20% não é tratado como 20%), limiares (atenção em 80% do teto, e o teto), '
  + 'estados {orcamento: dentro, excedido ou unavailable; estrategia: ok, warn, fail, zero ou unavailable}, cada um com motivo, e '
  + 'categorias (id canônico, orçado, realizado, saldo) com reconciliacao: soma das categorias, total do pilar e residual (0 quando fecha). '
  + 'memoria.pilares.fixos.ponteRealizado detalha categorias líquidas, retenções da folha aplicadas, demais ajustes e residual após a ponte, '
  + 'com fontes, corte e cobertura. saldoPorCategorias e comparacaoEconomica usam o mesmo orçamento explícito com realizados distintos. '
  + 'Valor ausente é null com motivo, nunca 0: receita-base zero não dá percentual nem teto; orçamento não gravado não dá saldo. '
  + 'categoriasSemPilar: categorias de despesa fora de Fixos e Gasto livre. dataCorte: o dia até o qual o realizado vale (hoje no mês em andamento, o último dia no fechado, null no futuro). '
  + 'Limitações: no mês futuro o realizado é o orçado; categorias sem movimento nem orçamento não aparecem; investimentos e reserva não listam categorias; '
  + 'orçado 0 numa categoria não distingue zero gravado de orçamento ausente (só o total do pilar distingue).';

const LANCAMENTO_DESCRIPTION = 'O que veio cru de um lançamento (id de buscar_transacoes): para explicar por que ele tem ou não categoria ou favorecido. '
  + 'banco: descricaoBruta (como o banco enviou, antes da limpeza), nota (a nota gravada), favorecido atual, valor e currency (BRL ou USD, a moeda da conta: '
  + 'o valor não é convertido). currency no topo é só a moeda de referência. '
  + 'pluggy: do dado da Pluggy gravado na importação, descricao, descricaoOriginal, categoria (em inglês, como a Pluggy classifica), tipo (DEBIT ou CREDIT), '
  + 'status, operacao e nomeLoja (merchant); null quando o lançamento não veio da Pluggy. Tokens, chaves e ids internos da Pluggy nunca saem. '
  + 'origem: importacao, captura, agendamento ou manual. captura (só origem captura): o registro da captura de carteira, com nome bruto da loja, '
  + 'valor, dia e quando foi gravada. textoParaIA: o texto que a revisão envia à IA de categorização (favorecido e nota, sem a nota genérica da carteira); '
  + 'gravado=false indica que o texto foi reconstruído agora, pois o envio original não é guardado. '
  + 'Lançamento manual sem dado cru vem com banco.descricaoBruta e pluggy null; id inexistente é erro.';

const REGRAS_DESCRIPTION = 'Regras de categorização do orçamento (Actual): cada uma com id, etapa (stage: pre, null ou post), condicoes (campo, operador e valor; '
  + 'favorecido e categoria já com o nome, em valorNome), condicoesOperador (and ou or), acoes (o que a regra define: categoria, favorecido, nota...), '
  + 'categoria e favorecido de destino (null se a regra não define), criadaEm (quando a Automação adotou a regra; null se não há registro) e semCategoria (true quando a regra '
  + 'não define categoria). busca filtra por texto nas condições, no favorecido ou na categoria de destino. '
  + 'testar (id de um lançamento) restringe rows às regras que casariam com ele, na ordem de aplicação (etapa pre, sem etapa, post; em conflito vale a última que define o campo), '
  + 'e inconclusivas conta as regras que não podem ser avaliadas só com esse lançamento (ex.: condição com opções). '
  + 'Condições de valor (amount) estão em centavos no banco do Actual e aqui vêm em reais. Pagina com nextCursor.';

/** @type {any[]} */
const PLANO_TOOLS = [
  { name: 'plano', title: 'Plano Consciente do mês', description: PLANO_DESCRIPTION,
    inputSchema: { type: 'object', properties: { mes: MONTH }, required: [], additionalProperties: false },
    outputSchema: out({ month: { type: 'string' }, regime: { type: 'string' }, disponivel: { type: 'boolean' }, motivo: { type: 'string' },
      budgetMode: { type: ['string', 'null'] }, receitaBase: { type: ['object', 'null'] }, pilares: { type: 'object' },
      blocos: { type: 'object' }, composicao: { type: ['object', 'null'] }, memoria: { type: ['object', 'null'] } }) },
  { name: 'lancamento_origem', title: 'Origem de um lançamento', description: LANCAMENTO_DESCRIPTION,
    inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 80, description: 'id do lançamento, de buscar_transacoes' } },
      required: ['id'], additionalProperties: false },
    outputSchema: out({ id: { type: 'string' }, origem: { type: 'string' },
      banco: { type: 'object', properties: { currency: { type: 'string', enum: ['BRL', 'USD'] } }, required: ['currency'] },
      pluggy: { type: ['object', 'null'] }, captura: { type: ['object', 'null'] }, textoParaIA: { type: ['object', 'null'] } }) },
  { name: 'regras', title: 'Regras de categorização', description: REGRAS_DESCRIPTION,
    inputSchema: { type: 'object', properties: { busca: { type: 'string', maxLength: 120, description: 'texto a procurar nas condições, no favorecido ou na categoria' },
      testar: { type: 'string', maxLength: 80, description: 'id de um lançamento: devolve as regras que casariam com ele' },
      limite: { type: 'integer', minimum: 1, maximum: 100, description: 'regras por página (padrão 25)' }, cursor: CURSOR },
    required: [], additionalProperties: false },
    outputSchema: out({ total: { type: 'integer' }, rows: { type: 'array', items: { type: 'object' } }, nextCursor: { type: 'string' },
      inconclusivas: { type: 'integer' } }) },
];

module.exports = { PLANO_TOOLS };
