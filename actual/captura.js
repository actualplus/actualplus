'use strict';
// @ts-check
const { fold } = require('../lib/text.js');

// Regras puras da captura pelo iPhone (Atalhos → Apple Pay). Sem disco, sem
// SDK, sem HTTP: quem grava é `daemon/captura.js`, que chama estas funções.
//
// Unidade de dinheiro é CENTAVO, como no resto do projeto. A entrada chega como
// o Atalho a monta — texto no formato brasileiro, com "R$", ponto de milhar e
// vírgula decimal — e vira despesa (centavos NEGATIVOS).

/** Teto de texto de cada campo do corpo. O Atalho manda o que o iOS entrega. */
const LIMITES = Object.freeze({
  id: 200,
  estabelecimento: 120,
  cartao: 80,
  nome: 80,
  lote: 50,
});

/** Janela da idempotência por conteúdo, quando o aparelho não manda `id`. */
const JANELA_IDEMPOTENCIA_MS = 2 * 60 * 1000;

/** Idade máxima de uma compra; mais velha que isso só entra "a classificar". */
const IDADE_MAXIMA_DIAS = 30;

/** Tolerância de relógio do aparelho antes de a data ser "futura". */
const TOLERANCIA_FUTURO_MS = 5 * 60 * 1000;

const BRT = 'America/Sao_Paulo';
const _brtDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: BRT, year: 'numeric', month: '2-digit', day: '2-digit',
});

/** ISO 8601 COM fuso — o Atalho usa `Data ISO 8601` e o aparelho manda offset. */
const ISO_COM_FUSO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Motivos que NÃO recusam a compra: ela só não pode ser gravada agora. */
const MOTIVOS_CLASSIFICAR = Object.freeze({
  'data-ausente': 'sem data do aparelho',
  'data-invalida': 'data do aparelho ilegível',
  'data-futura': 'data no futuro',
  'data-antiga': 'data com mais de 30 dias',
});

/**
 * Valor brasileiro → centavos. Aceita `"R$ 1.234,56"`, `"1234,56"`,
 * `"1234"`, `"1.234"` (milhar) e espaço não separável entre símbolo e número.
 * Recusa negativo, zero, letras e mais de duas casas decimais.
 * @param {unknown} texto
 * @returns {number|null} centavos POSITIVOS, ou `null` quando inválido
 */
function valorEmCentavos(texto) {
  if (typeof texto === 'number') {
    if (!Number.isFinite(texto) || texto <= 0) return null;
    return Math.round(texto * 100);
  }
  if (typeof texto !== 'string') return null;
  const limpo = texto.replace(/[\u00a0\u202f\s]/g, '').replace(/^R\$/i, '');
  if (!limpo) return null;
  // Milhar com ponto, decimal com vírgula. Sem vírgula, o ponto só pode ser
  // milhar — "1.234" é mil duzentos e trinta e quatro, nunca 1,234.
  if (!/^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/.test(limpo)) return null;
  const normalizado = limpo.replace(/\./g, '').replace(',', '.');
  const valor = Number(normalizado);
  if (!Number.isFinite(valor) || valor <= 0) return null;
  return Math.round(valor * 100);
}

/**
 * Dia do orçamento (BRT) de um instante ISO. Devolve `YYYY-MM-DD`.
 * @param {string} iso
 * @returns {string|null}
 */
function diaNoOrcamento(iso) {
  const instante = Date.parse(iso);
  if (!Number.isFinite(instante)) return null;
  return _brtDay.format(new Date(instante));
}

/**
 * Classifica a data do aparelho. Data ausente/ilegível/futura/antiga não
 * recusa a compra: manda para "a classificar", onde o usuário decide.
 * @param {unknown} data
 * @param {Date} agora
 * @returns {{ok: boolean, dia?: string, data?: string, motivo?: string}}
 */
function classificarData(data, agora = new Date()) {
  if (typeof data !== 'string' || !data.trim()) return { ok: false, motivo: 'data-ausente' };
  const iso = data.trim();
  if (!ISO_COM_FUSO.test(iso) || !Number.isFinite(Date.parse(iso))) return { ok: false, motivo: 'data-invalida' };
  const instante = Date.parse(iso);
  if (instante > agora.getTime() + TOLERANCIA_FUTURO_MS) return { ok: false, motivo: 'data-futura' };
  const dia = /** @type {string} */ (diaNoOrcamento(iso));
  const hoje = _brtDay.format(agora);
  const limite = new Date(agora.getTime() - IDADE_MAXIMA_DIAS * 24 * 60 * 60 * 1000);
  if (dia < _brtDay.format(limite)) return { ok: false, motivo: 'data-antiga', dia, data: iso };
  if (dia > hoje) return { ok: false, motivo: 'data-futura' };
  return { ok: true, dia, data: iso };
}

/** @param {unknown} texto @param {number} max */
function textoValido(texto, max) {
  return typeof texto === 'string' && texto.trim().length > 0 && texto.trim().length <= max;
}

/**
 * Chave estável do aparelho. O Atalho monta `data/hora + cartão + valor +
 * estabelecimento`; o servidor só confere tamanho e texto. Sem ela, cai na
 * janela de conteúdo (token + cartão + valor + estabelecimento).
 * @param {unknown} bruto
 * @returns {string|null}
 */
function chaveDoAparelho(bruto) {
  if (typeof bruto !== 'string') return null;
  const chave = bruto.trim();
  return chave && chave.length <= LIMITES.id ? chave : null;
}

/**
 * @typedef {{origem: 'wallet', id: string|null, valor: number, valorTexto: string,
 *   estabelecimento: string, cartao: string, nome: string, data: string|null,
 *   dia: string|null}} CompraCapturada
 */

/**
 * Valida uma compra avulsa.
 *
 * `recusada` é só o que nunca pode virar lançamento (origem errada, valor
 * inválido, texto grande demais). Data ruim é `classificar`: a compra existe e
 * o usuário resolve na Configuração.
 * @param {any} bruto
 * @param {{valorMaxCents: number, agora?: Date}} opts
 * @returns {{status: 'ok'|'classificar'|'recusada', motivo?: string, compra?: CompraCapturada}}
 */
function validarCompra(bruto, { valorMaxCents, agora = new Date() }) {
  if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) return { status: 'recusada', motivo: 'corpo-invalido' };
  if (bruto.origem !== 'wallet') return { status: 'recusada', motivo: 'origem-invalida' };
  const valor = valorEmCentavos(bruto.valor);
  if (valor == null) return { status: 'recusada', motivo: 'valor-invalido' };
  if (Number.isFinite(valorMaxCents) && valor > valorMaxCents) return { status: 'recusada', motivo: 'valor-acima-do-teto' };
  if (!textoValido(bruto.estabelecimento, LIMITES.estabelecimento)) return { status: 'recusada', motivo: 'estabelecimento-invalido' };
  if (!textoValido(bruto.cartao, LIMITES.cartao)) return { status: 'recusada', motivo: 'cartao-invalido' };
  if (bruto.nome != null && (typeof bruto.nome !== 'string' || bruto.nome.trim().length > LIMITES.nome)) {
    return { status: 'recusada', motivo: 'nome-invalido' };
  }
  if (bruto.id != null && chaveDoAparelho(bruto.id) == null) return { status: 'recusada', motivo: 'id-invalido' };

  /** @type {CompraCapturada} */
  const compra = {
    origem: 'wallet',
    id: chaveDoAparelho(bruto.id),
    valor: -valor,
    valorTexto: typeof bruto.valor === 'string' ? bruto.valor.trim() : String(bruto.valor),
    estabelecimento: bruto.estabelecimento.trim(),
    cartao: bruto.cartao.trim(),
    nome: typeof bruto.nome === 'string' ? bruto.nome.trim() : '',
    data: null,
    dia: null,
  };
  const data = classificarData(bruto.data, agora);
  compra.data = data.data ?? null;
  compra.dia = data.dia ?? null;
  if (!data.ok) return { status: 'classificar', motivo: data.motivo, compra };
  return { status: 'ok', compra };
}

/** UUID de transação do Actual. O SDK devolve `"ok"` em `addTransactions`, não
 * o id; quem gera o id no cliente precisa validá-lo antes de guardar. */
const UUID_TRANSACAO = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** @param {unknown} valor @returns {boolean} */
function ehUuidTransacao(valor) {
  return typeof valor === 'string' && UUID_TRANSACAO.test(valor);
}

/** Texto comparável: sem acento, minúsculo e com espaços normalizados. */
function normalizarNome(nome) {
  return fold(nome);
}

/** Nome do cartão comparável entre Wallet e Configuração. */
function normalizarCartao(nome) {
  return normalizarNome(nome);
}

/** Tokens comparáveis do nome: sem acento, minúsculos e sem vazios. */
function tokensDeNome(nome) {
  return normalizarNome(nome).split(' ').filter(Boolean);
}

/**
 * Chave de comparação que ignora a ordem das palavras e os espaços: tokens
 * ordenados separados por espaço. "Mercado Alfa", "Alfa Mercado" e
 * "AlfaMercado" compartilham a mesma chave.
 * @param {unknown} nome
 * @returns {string}
 */
function chaveDeNome(nome) {
  return tokensDeNome(nome).sort().join(' ');
}

/**
 * `compacto` é exatamente a concatenação, em qualquer ordem, dos `tokens`?
 * Cobre o nome colado com as mesmas palavras ("MercadoAlfa" × "Alfa Mercado")
 * sem abrir espaço para anagramas de palavras diferentes.
 * @param {string} compacto @param {string[]} tokens
 * @returns {boolean}
 */
function cobreTokens(compacto, tokens) {
  // Nome de estabelecimento real tem poucas palavras; o teto evita que uma
  // sequência patológica faça a busca combinatoria crescer sem limite.
  if (!compacto || !tokens.length || tokens.length > 12) return false;
  /** @type {Map<string, boolean>} */
  const memo = new Map();
  /**
   * @param {number} posicao @param {boolean[]} usados
   * @returns {boolean}
   */
  const busca = (posicao, usados) => {
    if (posicao === compacto.length) return usados.every(Boolean);
    const chave = posicao + '|' + usados.map(Number).join('');
    const guardado = memo.get(chave);
    if (guardado !== undefined) return guardado;
    let achou = false;
    for (let i = 0; i < tokens.length && !achou; i++) {
      if (usados[i] || !compacto.startsWith(tokens[i], posicao)) continue;
      usados[i] = true;
      achou = busca(posicao + tokens[i].length, usados);
      usados[i] = false;
    }
    memo.set(chave, achou);
    return achou;
  };
  return busca(0, tokens.map(() => false));
}

/** Tamanho mínimo (normalizado) do nome truncado pelo banco para valer como
 * prefixo: abaixo disso, "Mercado" casaria com qualquer "Mercado ...". */
const MIN_PREFIXO_TRUNCADO = 12;

/**
 * O nome truncado pelo banco ("SUPERMERCADO ALF") é prefixo do nome completo
 * ("Supermercado Alfa")? Compara o nome normalizado (sem caixa e acento) e
 * exige o prefixo com ao menos `MIN_PREFIXO_TRUNCADO` caracteres.
 * @param {unknown} a @param {unknown} b
 * @returns {boolean}
 */
function nomeTruncado(a, b) {
  const nomeA = normalizarNome(a);
  const nomeB = normalizarNome(b);
  const [curto, longo] = nomeA.length <= nomeB.length ? [nomeA, nomeB] : [nomeB, nomeA];
  return curto.length >= MIN_PREFIXO_TRUNCADO && curto.length < longo.length && longo.startsWith(curto);
}

/**
 * Mesmo nome para efeito de captura, tolerando a ordem das palavras, o espaço
 * ausente e o truncamento do banco. A chave ordenada resolve "Mercado Alfa" ×
 * "Alfa Mercado"; a forma colada resolve "MercadoAlfa" × "Alfa Mercado"; o
 * prefixo resolve "MERCADO ALFA CENTR" × "Mercado Alfa Central".
 * @param {unknown} a @param {unknown} b
 * @returns {boolean}
 */
function mesmoNome(a, b) {
  const chaveA = chaveDeNome(a);
  const chaveB = chaveDeNome(b);
  if (!chaveA || !chaveB) return false;
  if (chaveA === chaveB) return true;
  const compactoA = chaveA.replace(/ /g, '');
  const compactoB = chaveB.replace(/ /g, '');
  if (compactoA === compactoB) return true;
  return cobreTokens(compactoA, chaveB.split(' ')) || cobreTokens(compactoB, chaveA.split(' '))
    || nomeTruncado(a, b);
}

/** Limiar da sugestão: maioria clara exige 60% e ao menos 2 ocorrências. */
const LIMIAR_MAIORIA = 0.6;
const MIN_OCORRENCIAS = 2;

/** Notas de importação/conciliação que não descrevem a compra e nunca viram
 * sugestão. Já normalizadas (sem acento, minúsculas). A origem da captura
 * ("Wallet") é passada pelo chamador, porque é i18n; além da nota exata, a
 * nota padrão da captura ("Wallet · HH:MM" ou, com mais de um cartão na
 * conta, "Wallet · cartão · HH:MM") também não conta. */
const NOTAS_GENERICAS = Object.freeze([
  /^(compra|pagamento|pgto|debito|credito|pix|ted|doc|transferencia|boleto|fatura|saldo|lancamento|saque|deposito)(\b|$)/u,
  /^(remuneracao|rendimento|aplicacao|resgate|juros|iof|tarifa|estorno|devolucao|reembolso)(\b|$)/u,
]);

/** Palavras (sem acento, minúsculas) que identificam categoria ou grupo de
 * alimentação. Palavras curtas ("bar") só valem inteiras para não casar
 * "barbearia"; as longas valem como prefixo ("restaurante" → "restaurantes"). */
const PALAVRAS_ALIMENTACAO = Object.freeze([
  'alimenta', 'restaurante', 'restaurant', 'food', 'lanche', 'cafe', 'padaria',
  'bar', 'pizza', 'hamburguer', 'burger', 'delivery', 'ifood', 'mercado',
  'supermercado', 'grocery', 'bakery', 'dining', 'meal',
]);

/** Categoria de alimentação pela palavra da categoria ou do grupo.
 * @param {{categoriaNome?: string|null, grupo?: string|null}} [nomes] */
function ehAlimentacao({ categoriaNome, grupo } = {}) {
  const palavras = normalizarNome([grupo, categoriaNome].filter(Boolean).join(' ')).split(' ').filter(Boolean);
  return palavras.some(palavra => PALAVRAS_ALIMENTACAO.some(termo =>
    palavra === termo || (termo.length >= 5 && palavra.startsWith(termo))));
}

/** Palavras (sem acento, minúsculas) que indicam estabelecimento de COMIDA no
 * nome do favorecido, em pt-BR e en. Curta ("bar", "food") só vale inteira,
 * para "barbearia" não virar refeição; longa vale como prefixo ("restaurante"
 * cobre "restaurantes"). A categoria nunca é inferida por essas palavras: só a
 * categoria vinda do histórico conta, e a regra do Actual prevalece. */
const PALAVRAS_COMIDA = Object.freeze([
  'restaurante', 'restaurant', 'lanche', 'lanchonete', 'hamburgueria', 'hamburguer',
  'burger', 'choperia', 'chopp', 'pizzaria', 'pizza', 'padaria', 'panificadora',
  'cafe', 'cafeteria', 'coffee', 'bar', 'boteco', 'churrascaria', 'churrasco',
  'sushi', 'temakeria', 'sorveteria', 'doceria', 'confeitaria', 'pastelaria',
  'bistro', 'cantina', 'grill', 'food', 'bakery',
]);

/** O nome do estabelecimento indica comida? Normaliza antes de comparar.
 * @param {unknown} nome
 * @returns {boolean} */
function ehComida(nome) {
  const palavras = normalizarNome(nome).split(' ').filter(Boolean);
  return palavras.some(palavra => PALAVRAS_COMIDA.some(termo =>
    palavra === termo || (termo.length >= 5 && palavra.startsWith(termo))));
}

/** Valor mais frequente, se tiver maioria clara (60% e 2 ocorrências).
 * @param {Array<{chave: string, valor: string}>} itens */
function escolherMaioria(itens) {
  if (!itens.length) return null;
  /** @type {Map<string, {total: number, valor: string}>} */
  const contagem = new Map();
  for (const item of itens) {
    const atual = contagem.get(item.chave);
    if (atual) atual.total++;
    else contagem.set(item.chave, { total: 1, valor: item.valor });
  }
  const vencedor = [...contagem.values()].sort((a, b) => b.total - a.total)[0];
  if (vencedor.total < MIN_OCORRENCIAS) return null;
  if (vencedor.total / itens.length < LIMIAR_MAIORIA) return null;
  return vencedor.valor;
}

/**
 * Categoria sugerida pelo histórico do favorecido e, quando não há, o motivo.
 * É a regra da captura (maioria clara: 60% e ao menos 2 ocorrências entre as
 * transações COM categoria), a mesma que `sugerirNotaECategoria` usa.
 * Motivos: `sem-favorecido`, `sem-historico` (nenhum lançamento do favorecido),
 * `sem-categoria-no-historico` (há lançamentos, nenhum categorizado),
 * `ocorrencias-insuficientes` (a mais frequente tem menos de 2) e `sem-maioria`
 * (a mais frequente tem menos de 60% dos categorizados).
 * @param {{favorecido: string, historico?: HistoricoCaptura[]}} entrada
 * @returns {{categoria: string|null, motivo: string|null, lancamentos: number, categorizados: number}}
 */
function diagnosticarCategoria({ favorecido, historico = [] }) {
  const estabelecimento = String(favorecido ?? '').trim();
  if (!chaveDeNome(estabelecimento)) return { categoria: null, motivo: 'sem-favorecido', lancamentos: 0, categorizados: 0 };
  const doFavorecido = historico.filter(item => mesmoNome(item.favorecido, estabelecimento));
  const categorizados = doFavorecido.filter(item => item.categoria);
  const base = { lancamentos: doFavorecido.length, categorizados: categorizados.length };
  if (!doFavorecido.length) return { categoria: null, motivo: 'sem-historico', ...base };
  if (!categorizados.length) return { categoria: null, motivo: 'sem-categoria-no-historico', ...base };
  const categoria = escolherMaioria(categorizados.map(item => ({ chave: item.categoria, valor: item.categoria })));
  if (categoria) return { categoria, motivo: null, ...base };
  /** @type {Map<string, number>} */
  const contagem = new Map();
  for (const item of categorizados) contagem.set(item.categoria, (contagem.get(item.categoria) || 0) + 1);
  const topo = Math.max(...contagem.values());
  return { categoria: null, motivo: topo < MIN_OCORRENCIAS ? 'ocorrencias-insuficientes' : 'sem-maioria', ...base };
}

/** Faixa de refeição do horário local (hora cheia, 0–23). A madrugada
 * (0h–5h59) não é refeição: cai na nota padrão, com cartão e horário. */
function janelaDeRefeicao(horario) {
  if (!Number.isInteger(horario)) return null;
  if (horario >= 6 && horario <= 10) return 'cafe';
  if (horario >= 11 && horario <= 14) return 'almoco';
  if (horario >= 15 && horario <= 17) return 'lanche';
  if (horario >= 18 && horario <= 23) return 'jantar';
  return null;
}

/** A nota (já normalizada) é a da origem ("Wallet") ou a padrão da captura
 * ("Wallet · HH:MM")? @param {string} normalizada @param {string[]} ignoradas */
function ehNotaIgnorada(normalizada, ignoradas) {
  return ignoradas.some(ignorada => normalizada === ignorada || normalizada.startsWith(ignorada + ' ·'));
}

/**
 * Descrição da transação para a revisão e para o modelo: favorecido e nota,
 * sem a nota genérica da carteira. Sem favorecido, vale a nota (ou o favorecido
 * importado). `ignorarNotas` vem do chamador (i18n), como na captura.
 * @param {{favorecido?: string|null, nota?: string|null, ignorarNotas?: string[]}} entrada
 * @returns {string}
 */
function descricaoDaRevisao({ favorecido, nota, ignorarNotas = [] }) {
  const nome = String(favorecido ?? '').trim();
  const texto = String(nota ?? '').trim();
  const ignoradas = ignorarNotas.map(normalizarNome).filter(Boolean);
  const util = texto && !ehNotaIgnorada(normalizarNome(texto), ignoradas) ? texto : '';
  if (nome && util && normalizarNome(nome) !== normalizarNome(util)) return `${nome} · ${util}`;
  return nome || util;
}

/**
 * Descrição de um lançamento como a revisão a envia à IA: sem favorecido
 * resolvido, vale a nota ou o favorecido importado, com o mesmo fallback final
 * da revisão. Usada também pelo diagnóstico `lancamento_origem`.
 * @param {{favorecido?: string|null, nota?: string|null, favorecidoImportado?: string|null, ignorarNotas?: string[]}} entrada
 * @returns {string}
 */
function descricaoDoLancamento({ favorecido, nota, favorecidoImportado, ignorarNotas = [] }) {
  const montada = descricaoDaRevisao({ favorecido, nota: nota || favorecidoImportado, ignorarNotas });
  return montada || nota || favorecidoImportado || '';
}

/**
 * @typedef {{payeeId?: string|null, favorecido: string, categoria: string,
 *   categoriaNome?: string|null}} HistoricoCategorizado
 */

/**
 * Categoria do histórico para um favorecido, na ordem: (1) o favorecido exato
 * (mesmo id ou mesmo nome normalizado); (2) um único favorecido parecido (nome
 * truncado, ordem ou espaço diferentes). Dois favorecidos parecidos distintos
 * são ambíguos e não sugerem nada. Cada etapa exige maioria clara.
 * @param {{favorecido?: string|null, payeeId?: string|null, historico: HistoricoCategorizado[]}} entrada
 * @returns {{categoria: string, categoriaNome: string|null, origem: 'exato'|'parecido'}|null}
 */
function categoriaDoHistorico({ favorecido, payeeId = null, historico }) {
  const nome = String(favorecido ?? '').trim();
  const alvo = normalizarNome(nome);
  if (!alvo && !payeeId) return null;
  const exatos = historico.filter(item => (payeeId && item.payeeId === payeeId)
    || (alvo && normalizarNome(item.favorecido) === alvo));
  const escolher = (/** @type {HistoricoCategorizado[]} */ itens) => {
    const categoria = escolherMaioria(itens.map(item => ({ chave: item.categoria, valor: item.categoria })));
    const achado = categoria ? itens.find(item => item.categoria === categoria) : null;
    return categoria ? { categoria, categoriaNome: achado?.categoriaNome ?? null } : null;
  };
  if (exatos.length) {
    const achado = escolher(exatos);
    return achado && { ...achado, origem: /** @type {const} */ ('exato') };
  }
  if (!alvo) return null;
  const parecidos = historico.filter(item => mesmoNome(item.favorecido, nome));
  const identidades = new Set(parecidos.map(item => item.payeeId || normalizarNome(item.favorecido)));
  if (identidades.size !== 1) return null;
  const achado = escolher(parecidos);
  return achado && { ...achado, origem: /** @type {const} */ ('parecido') };
}

/**
 * @typedef {{favorecido: string, nota?: string|null, categoria?: string|null,
 *   categoriaNome?: string|null, grupo?: string|null}} HistoricoCaptura
 */

/**
 * Nota e categoria sugeridas para uma compra. Recebe o favorecido já resolvido,
 * o horário local da compra em hora cheia, o histórico dos últimos meses e a
 * nota padrão já montada pelo chamador; devolve `{nota, categoria}`, com
 * `categoria` = id do banco (ou `null`).
 *
 * A nota do histórico manda. Sem nota do histórico, o horário decide, mas só
 * quando o estabelecimento é de comida: palavra de comida no nome ou a
 * categoria sugerida (que só vem do histórico) sendo de alimentação. Nos
 * demais casos — e na madrugada (0h–5h59) — a nota é a padrão informativa
 * (`notaPadrao`, montada pelo chamador com origem, cartão e horário local).
 * Tudo puro: sem disco e sem i18n — os textos chegam prontos em `textos` e em
 * `notaPadrao`, e as notas a ignorar em `ignorarNotas`.
 *
 * @param {{favorecido: string, horario?: number|null, historico?: HistoricoCaptura[],
 *   textos?: Record<string, string>, ignorarNotas?: string[], notaPadrao?: string}} entrada
 * @returns {{nota: string, categoria: string|null}}
 */
function sugerirNotaECategoria({ favorecido, horario = null, historico = [],
  textos = {}, ignorarNotas = [], notaPadrao = '' }) {
  const estabelecimento = String(favorecido ?? '').trim();
  const alvo = chaveDeNome(estabelecimento);
  const doFavorecido = alvo ? historico.filter(item => mesmoNome(item.favorecido, estabelecimento)) : [];
  // A categoria só é sugerida quando tem maioria clara (60% e 2 ocorrências)
  // entre as transações COM categoria. Sem categoria sugerida, o nome decide.
  const { categoria } = diagnosticarCategoria({ favorecido: estabelecimento, historico });

  const ignoradas = ignorarNotas.map(normalizarNome).filter(Boolean);
  const notas = doFavorecido.map(item => {
    const original = String(item.nota ?? '').trim();
    return { original, normalizada: normalizarNome(original) };
  }).filter(item => item.original
    && !ehNotaIgnorada(item.normalizada, ignoradas)
    && !NOTAS_GENERICAS.some(padrao => padrao.test(item.normalizada)));
  const notaHistorico = escolherMaioria(notas.map(item => ({ chave: item.normalizada, valor: item.original })));
  if (notaHistorico) return { nota: notaHistorico, categoria };

  const nomesCategoria = categoria
    ? doFavorecido.filter(item => item.categoria === categoria)
      .map(item => ({ categoriaNome: item.categoriaNome, grupo: item.grupo }))
    : [];
  const comida = ehComida(estabelecimento) || nomesCategoria.some(nomes => ehAlimentacao(nomes));
  if (comida) {
    const janela = janelaDeRefeicao(horario);
    if (janela && textos[janela]) return { nota: textos[janela], categoria };
  }
  return { nota: notaPadrao, categoria };
}

/** Chave de deduplicação por conteúdo, para compra sem `id` do aparelho.
 * O horário da compra entra na chave: duas compras iguais em dias distintos são
 * despesas diferentes, e o reenvio do mesmo pedido traz o mesmo instante. */
function chaveDeConteudo(tokenId, compra) {
  const instante = typeof compra.data === 'string' ? Date.parse(compra.data) : NaN;
  const horario = Number.isFinite(instante) ? String(instante) : (compra.dia ?? 'sem-horario');
  return ['janela', tokenId, normalizarCartao(compra.cartao), compra.valor, normalizarCartao(compra.estabelecimento), horario].join('|');
}

/**
 * Chave que vale além da janela curta: a do aparelho, quando veio, ou a de
 * conteúdo quando ela carrega o instante da compra. Sem `id` e sem `data`
 * parseável, só a janela protege — duas compras iguais no mesmo dia não podem
 * ser fundidas pela chave de conteúdo.
 * @param {string} tokenId
 * @param {Partial<CompraCapturada>} compra
 * @returns {string|null}
 */
function chaveEstavel(tokenId, compra) {
  if (compra.id) return compra.id;
  const instante = typeof compra.data === 'string' ? Date.parse(compra.data) : NaN;
  return Number.isFinite(instante) ? chaveDeConteudo(tokenId, compra) : null;
}

module.exports = {
  LIMITES, JANELA_IDEMPOTENCIA_MS, IDADE_MAXIMA_DIAS, TOLERANCIA_FUTURO_MS, MOTIVOS_CLASSIFICAR,
  LIMIAR_MAIORIA, MIN_OCORRENCIAS,
  valorEmCentavos, diaNoOrcamento, classificarData, validarCompra, normalizarCartao, normalizarNome,
  chaveDeNome, mesmoNome, nomeTruncado, MIN_PREFIXO_TRUNCADO, descricaoDaRevisao, descricaoDoLancamento, categoriaDoHistorico,
  chaveDeConteudo, chaveDoAparelho, chaveEstavel, ehUuidTransacao, sugerirNotaECategoria,
  ehComida, PALAVRAS_COMIDA, diagnosticarCategoria,
};
