'use strict';
// @ts-check
// Comparação pura entre a fotografia do mês e o razão atual. Cada lançamento entra uma vez
// na diferença e é visto em duas camadas. Lançamento: os campos crus, explicados só pela
// cadeia de eventos, que sai do valor fotografado e chega ao atual sem salto. Configuração:
// a categoria gravada atual resolvida com a configuração da fotografia e com a atual; se
// diferir, não há evento que explique. Só é atribuído o que passa nas duas. Nada é rateado.

/**
 * @typedef {import('./fechamento-mes-leitura.js').Linha} Linha
 * @typedef {import('./fechamento-mes-leitura.js').Estado} Estado
 * @typedef {import('./fechamento-mes-leitura.js').Categoria} Categoria
 * @typedef {{id: string, seq: number, entidadeId: string|null,
 *   contaId?: string|null, operacao: string,
 *   antes: any, depois: any, ator: string, criadoEm: string}} Evento
 * @typedef {'incluido'|'excluido'|'valor_alterado'|'data_movida'|'categoria_alterada'
 *   |'transferencia'|'escopo_configuracao'} Tipo
 * @typedef {{id: string, antes: Linha|null, depois: Linha|Estado|null, noAtual: Linha|null,
 *   tipos: Tipo[], eventos: Evento[], atribuida: boolean}} Alteracao
 */

/** Datas vêm como inteiro do banco ou como texto do SDK; ausência e vazio viram null. */
function normal(campo, valor) {
  if (valor === undefined || valor === null || valor === '') return null;
  return campo === 'date' ? Number(String(valor).replaceAll('-', '')) : valor;
}

const noMes = (/** @type {number} */ data, /** @type {string} */ mes) =>
  String(data).startsWith(mes.replace('-', ''));

/** Campo da trilha → campo da linha lida do razão. */
const CAMPOS = { date: 'data', acct: 'contaId', category: 'categoriaOrigemId',
  amount: 'valor' };

/** Valor do campo num lado do evento; o patch do SDK chama a conta de `account`. */
const noEvento = (lado, campo) =>
  (campo === 'acct' ? lado?.acct ?? lado?.account : lado?.[campo]);

/**
 * Percorre os eventos a partir de `de`. Devolve se o campo mudou e onde parou, ou null se
 * um evento mudou o campo sem conhecer o antes ou partindo de outro valor.
 * @param {Evento[]} eventos @param {string} campo @param {unknown} de
 */
function percorrer(eventos, campo, de) {
  let atual = normal(campo, de);
  let mudou = false;
  for (const { antes, depois } of eventos) {
    if (noEvento(depois, campo) === undefined) continue;
    const seguinte = normal(campo, noEvento(depois, campo));
    if (seguinte === atual) continue;
    const anterior = noEvento(antes, campo);
    if (anterior === undefined || normal(campo, anterior) !== atual) return null;
    atual = seguinte;
    mudou = true;
  }
  return { atual, mudou };
}

/** De `de` chega a `para` sem salto, mesmo que nada precise mudar.
 * @param {Evento[]} eventos @param {string} campo @param {unknown} de @param {unknown} para */
const segue = (eventos, campo, de, para) =>
  percorrer(eventos, campo, de)?.atual === normal(campo, para);

/** Como `segue`, exigindo que algum evento tenha mudado o campo.
 * @param {Evento[]} eventos @param {string} campo @param {unknown} de @param {unknown} para */
const cadeia = (eventos, campo, de, para) =>
  Boolean(percorrer(eventos, campo, de)?.mudou) && segue(eventos, campo, de, para);

/** Vínculo de transferência depois do evento: `undefined` se ele não o toca, `null` se o
 * favorecido de destino é desconhecido. @param {Evento} evento
 * @param {Map<string, boolean>} favorecidos */
function vinculoDepois({ antes, depois }, favorecidos) {
  if (depois?.transfer_id !== undefined) return Boolean(depois.transfer_id);
  if (depois?.payee === undefined || depois.payee === antes?.payee) return undefined;
  return depois.payee === null ? false : favorecidos.get(depois.payee) ?? null;
}

/**
 * Percorre o vínculo a partir de `eraPar`. Devolve se mudou e onde parou, ou null se um
 * evento partiu de outro estado ou mudou o vínculo sem demonstrar o antes e o depois.
 * @param {Evento[]} eventos @param {boolean} eraPar @param {Map<string, boolean>} favorecidos
 */
function percorrerVinculo(eventos, eraPar, favorecidos) {
  let par = eraPar;
  let mudou = false;
  for (const evento of eventos) {
    const conhecido = evento.antes?.transfer_id !== undefined;
    if (conhecido && Boolean(evento.antes.transfer_id) !== par) return null;
    const seguinte = vinculoDepois(evento, favorecidos);
    if (seguinte === undefined || seguinte === par) continue;
    if (seguinte === null || !conhecido) return null;
    par = seguinte;
    mudou = true;
  }
  return { par, mudou };
}

/** Os eventos demonstram a mudança do vínculo e chegam ao estado atual?
 * @param {Evento[]} eventos @param {boolean} eraPar @param {boolean} ePar
 * @param {Map<string, boolean>} favorecidos */
function vinculoExplica(eventos, eraPar, ePar, favorecidos) {
  const vinculo = percorrerVinculo(eventos, eraPar, favorecidos);
  return Boolean(vinculo?.mudou) && vinculo?.par === ePar;
}

/** Criação conhecida que, seguida dos eventos posteriores, chega à linha atual, sem
 * vínculo de transferência. @param {Evento[]} eventos @param {Linha} linha
 * @param {Map<string, boolean>} favorecidos */
function criacaoExplica(eventos, linha, favorecidos) {
  const indice = eventos.findIndex(e => e.operacao === 'create' && e.depois);
  if (indice < 0) return false;
  const { depois, contaId } = eventos[indice];
  const criada = { ...depois, acct: noEvento(depois, 'acct') ?? contaId };
  const resto = eventos.slice(indice + 1);
  // Criação que não cita vínculo nem favorecido nasce sem transferência.
  const inicial = vinculoDepois(eventos[indice], favorecidos);
  const nasceuPar = inicial === undefined ? false : inicial;
  if (nasceuPar === null) return false;
  if (percorrerVinculo(resto, nasceuPar, favorecidos)?.par !== false) return false;
  return Object.entries(CAMPOS)
    .every(([campo, nome]) => segue(resto, campo, criada[campo], linha[nome]));
}

/** A categoria gravada resolve diferente na fotografia e hoje?
 * @param {Map<string, Categoria>} foto @param {Map<string, Categoria>} atual
 * @param {string|null} id */
function configuracaoMudou(foto, atual, id) {
  const antes = foto.get(id ?? '');
  const depois = atual.get(id ?? '');
  return ['categoriaId', 'grupoId', 'receita', 'transferencia']
    .some(campo => (antes?.[campo] || null) !== (depois?.[campo] || null));
}

/** @param {Linha} antes @param {Linha} depois @returns {Tipo[]} */
function tiposEntreLinhas(antes, depois) {
  /** @type {Tipo[]} */
  const tipos = [];
  if (antes.valor !== depois.valor) tipos.push('valor_alterado');
  if (antes.categoriaOrigemId !== depois.categoriaOrigemId) tipos.push('categoria_alterada');
  if (antes.contaId !== depois.contaId) tipos.push('escopo_configuracao');
  return tipos;
}

/** Por que um lançamento fotografado saiu do perímetro.
 * @param {Linha} antes @param {Estado|undefined} estado @param {string} mes @returns {Tipo[]} */
function tiposDaSaida(antes, estado, mes) {
  if (!estado || estado.apagado || estado.dividido) return ['excluido'];
  const trocou = antes.categoriaOrigemId !== estado.categoriaOrigemId;
  /** @type {Tipo[]} */
  const tipos = [];
  if (!noMes(estado.data, mes)) tipos.push('data_movida');
  if (estado.transferencia || (estado.grupoDeTransferencia && trocou)) {
    tipos.push('transferencia');
  } else if (!tipos.length) tipos.push('escopo_configuracao');
  if (antes.valor !== estado.valor) tipos.push('valor_alterado');
  if (trocou && !tipos.includes('transferencia')) tipos.push('categoria_alterada');
  return tipos;
}

/** Categoria de transferência, na configuração fotografada, de onde o lançamento saiu
 * segundo a trilha; `undefined` se não saiu de uma.
 * @param {Evento[]} eventos @param {Linha} linha @param {Map<string, Categoria>} foto */
function categoriaDeSaida(eventos, linha, foto) {
  // Criado depois da fotografia não estava nela: quem prova a entrada é a criação.
  if (eventos.some(e => e.operacao === 'create')) return undefined;
  const origem = eventos.find(e => e.antes?.category !== undefined)?.antes.category;
  if (origem === linha.categoriaOrigemId) return undefined;
  return foto.get(origem ?? '')?.transferencia ? origem : undefined;
}

/** Lançamento ausente da fotografia: o que a trilha diz sobre a entrada.
 * @param {Evento[]} eventos
 * @param {{mes: string, linha: Linha, foto: Map<string, Categoria>}} contexto
 * @returns {Tipo[]} */
function tiposDaEntrada(eventos, { mes, linha, foto }) {
  /** @type {Tipo[]} */
  const tipos = [];
  if (eventos.some(e => e.antes?.date !== undefined && !noMes(normal('date', e.antes.date), mes))) {
    tipos.push('data_movida');
  }
  if (eventos.some(e => e.antes?.transfer_id)
    || categoriaDeSaida(eventos, linha, foto) !== undefined) tipos.push('transferencia');
  return tipos.length ? tipos : ['incluido'];
}

/** Deixou de ser transferência: o vínculo chega a desfeito e, se a saída foi de uma
 * categoria de transferência, a cadeia de categoria chega à atual. @param {Evento[]} eventos
 * @param {Linha} linha
 * @param {{favorecidos: Map<string, boolean>, foto: Map<string, Categoria>}} contexto */
function transferenciaExplica(eventos, linha, { favorecidos, foto }) {
  const vinculado = eventos.some(e => e.antes?.transfer_id);
  if (percorrerVinculo(eventos, vinculado, favorecidos)?.par !== false) return false;
  const origem = categoriaDeSaida(eventos, linha, foto);
  return origem === undefined
    || cadeia(eventos, 'category', origem, linha.categoriaOrigemId);
}

/** Entrada no mês: os eventos partem de fora do perímetro e chegam à linha atual.
 * @param {Tipo} tipo @param {Alteracao} item
 * @param {{mes: string, favorecidos: Map<string, boolean>,
 *   foto: Map<string, Categoria>}} contexto */
function explicaEntrada(tipo, { noAtual, eventos }, contexto) {
  const { mes, favorecidos } = contexto;
  const linha = /** @type {Linha} */ (noAtual);
  // Não há evento de restauração: exclusão seguida de presença é um salto.
  if (eventos.some(e => e.operacao === 'delete')) return false;
  if (tipo === 'incluido') return criacaoExplica(eventos, linha, favorecidos);
  const base = eventos.find(e => e.antes)?.antes;
  const chega = Object.entries(CAMPOS).every(([campo, nome]) =>
    noEvento(base, campo) === undefined
      || segue(eventos, campo, noEvento(base, campo), linha[nome]));
  if (!chega) return false;
  if (tipo === 'transferencia') return transferenciaExplica(eventos, linha, contexto);
  const origem = eventos.find(e => e.antes?.date !== undefined)?.antes.date;
  return !noMes(normal('date', origem), mes) && cadeia(eventos, 'date', origem, linha.data);
}

/** A exclusão é o último registro e parte do que foi fotografado.
 * @param {Linha} antes @param {Evento[]} eventos */
function exclusaoExplica(antes, eventos) {
  const exclusao = eventos.at(-1);
  if (exclusao?.operacao !== 'delete') return false;
  const anteriores = eventos.slice(0, -1);
  return Object.entries(CAMPOS).every(([campo, nome]) => {
    const excluido = noEvento(exclusao.antes, campo);
    return excluido === undefined || segue(anteriores, campo, antes[nome], excluido);
  });
}

/** Mudança de um lançamento fotografado: todo campo cru segue a cadeia de eventos, e cada
 * tipo tem causa no próprio lançamento. @param {Alteracao} item
 * @param {{estado: Estado|undefined, favorecidos: Map<string, boolean>}} contexto */
function explicaFotografado(item, { estado, favorecidos }) {
  const { noAtual, eventos, tipos } = item;
  const antes = /** @type {Linha} */ (item.antes);
  if (tipos.includes('excluido')) return exclusaoExplica(antes, eventos);
  const depois = noAtual ?? estado;
  if (!depois) return false;
  const segueTudo = Object.entries(CAMPOS)
    .every(([campo, nome]) => segue(eventos, campo, antes[nome], depois[nome]));
  if (!segueTudo) return false;
  if (tipos.includes('transferencia')) {
    return 'transferencia' in depois && depois.transferencia
      ? vinculoExplica(eventos, false, true, favorecidos)
      : antes.categoriaOrigemId !== depois.categoriaOrigemId;
  }
  // Saída ou escopo sem troca de conta vem de fora do lançamento.
  return !tipos.includes('escopo_configuracao') || antes.contaId !== depois.contaId;
}

/**
 * @param {{mes: string, fotografadas: Linha[], atuais: Linha[],
 *   estados: Map<string, Estado>, favorecidos: Map<string, boolean>,
 *   eventos: Evento[], configuracao: {foto: Categoria[], atual: Categoria[]}}} input
 *   `favorecidos`: id → é de transferência
 *   `eventos`: confirmados e posteriores à captura, em ordem de `seq`
 * @returns {Alteracao[]} só os lançamentos alterados, por id
 */
function comparar(
  { mes, fotografadas, atuais, estados, favorecidos, eventos, configuracao }) {
  const porCategoriaGravada = lista => new Map(lista.map(item => [item.id, item]));
  const foto = porCategoriaGravada(configuracao.foto);
  const hoje = porCategoriaGravada(configuracao.atual);
  /** @type {Map<string|null, Evento[]>} */
  const porId = new Map();
  for (const evento of eventos) {
    porId.set(evento.entidadeId, [...(porId.get(evento.entidadeId) ?? []), evento]);
  }
  const antes = new Map(fotografadas.map(linha => [linha.id, linha]));
  const agora = new Map(atuais.map(linha => [linha.id, linha]));
  const ids = [...new Set([...antes.keys(), ...agora.keys()])].sort();
  return ids.flatMap(id => {
    const velha = antes.get(id) ?? null;
    const nova = agora.get(id) ?? null;
    const estado = nova ? undefined : estados.get(id);
    const proprios = porId.get(id) ?? [];
    const tipos = velha && nova ? tiposEntreLinhas(velha, nova)
      : velha ? tiposDaSaida(velha, estado, mes)
        : tiposDaEntrada(proprios, { mes, linha: /** @type {Linha} */ (nova), foto });
    const gravada = (nova ?? estado)?.categoriaOrigemId;
    const mudou = gravada !== undefined && configuracaoMudou(foto, hoje, gravada);
    if (mudou && !tipos.includes('escopo_configuracao')) tipos.push('escopo_configuracao');
    if (!tipos.length) return [];
    const depois = nova ?? (estado && !estado.apagado ? estado : null);
    const item = { id, antes: velha, depois, noAtual: nova, tipos, eventos: proprios,
      atribuida: false };
    item.atribuida = !mudou && (velha
      ? explicaFotografado(item, { estado, favorecidos })
      : tipos.every(tipo => explicaEntrada(tipo, item, { mes, favorecidos, foto })));
    return [item];
  });
}

/** Quanto uma linha soma nos totais; despesa positiva. @param {Linha|null} linha */
const parcela = linha => ({
  receita: linha?.tipo === 'receita' ? linha.valor : 0,
  despesa: linha?.tipo === 'despesa' ? -linha.valor : 0,
});

/** @param {Alteracao[]} alteracoes */
function diferencaDe(alteracoes) {
  let receita = 0;
  let despesa = 0;
  for (const { antes, noAtual } of alteracoes) {
    receita += parcela(noAtual).receita - parcela(antes).receita;
    despesa += parcela(noAtual).despesa - parcela(antes).despesa;
  }
  return { receita, despesa, saldo: receita - despesa };
}

/** Toda categoria tocada por um lançamento alterado, mesmo com soma zero.
 * @param {Alteracao[]} alteracoes */
function porCategoria(alteracoes) {
  const mapa = new Map();
  const somar = (linha, sinal) => {
    if (!linha) return;
    const chave = linha.categoriaId ?? null;
    const item = mapa.get(chave)
      ?? { categoriaId: chave, grupoId: linha.grupoId ?? null, receita: 0, despesa: 0 };
    item.receita += sinal * parcela(linha).receita;
    item.despesa += sinal * parcela(linha).despesa;
    mapa.set(chave, item);
  };
  for (const { antes, noAtual } of alteracoes) {
    somar(antes, -1);
    somar(noAtual, 1);
  }
  return [...mapa.values()];
}

module.exports = { comparar, diferencaDe, porCategoria };
