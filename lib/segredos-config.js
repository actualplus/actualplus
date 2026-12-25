'use strict';
// @ts-check
// Segredos do parameters.json fora do arquivo vivo: a retirada na cópia do backup, o que ficou
// faltando depois de restaurar e a restauração que não apaga o segredo que ainda existe.
//
// Caminhos vêm do schema (`secret: true`), com `[]` para linha de lista. O caminho concreto troca
// `[]` pelo id da linha (`contas[abc].token`). Nenhuma mensagem daqui leva valor.

const { allVars, defaultFor, secretPaths } = require('../config/config-schema.js');
const { migrateLegacyPluggyConfig } = require('./parameters.js');

/** Chave do parameters.json com os caminhos cujo valor o backup retirou. */
const MARCA = '_credenciaisRemovidas';

/** @param {any} v @returns {boolean} */
const vazio = v => v === undefined || v === null || v === ''
  || (Array.isArray(v) && v.length === 0);
/** @param {any} v @returns {boolean} */
const ehObjeto = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
/** @param {string} caminho */
const noSchema = caminho => caminho.replace(/\[[^\]]*\]/g, '[]');

/**
 * Junta em `saida` os campos preenchidos sob um caminho do schema. Estrutura fora do esperado
 * lança: sem saber onde o segredo está, não há como prometer que ele saiu.
 * @param {any} no @param {string[]} partes @param {string} prefixo
 * @param {{dono: any, chave: string, caminho: string}[]} saida
 */
function visitar(no, partes, prefixo, saida) {
  if (vazio(no)) return;
  if (!ehObjeto(no)) throw new Error(`estrutura inesperada em ${prefixo || '(raiz)'}`);
  const [parte, ...resto] = partes;
  const lista = parte.endsWith('[]');
  const chave = lista ? parte.slice(0, -2) : parte;
  const nome = prefixo ? `${prefixo}.${chave}` : chave;
  if (lista) {
    const linhas = no[chave];
    if (vazio(linhas)) return;
    if (!Array.isArray(linhas)) throw new Error(`estrutura inesperada em ${nome}`);
    linhas.forEach((linha, i) => visitar(linha, resto, `${nome}[${linha?.id ?? `#${i}`}]`, saida));
  } else if (resto.length) {
    visitar(no[chave], resto, nome, saida);
  } else if (!vazio(no[chave])) {
    saida.push({ dono: no, chave, caminho: nome });
  }
}

/** @param {any} documento @param {string[]|Set<string>} caminhos */
function preenchidos(documento, caminhos) {
  /** @type {{dono: any, chave: string, caminho: string}[]} */
  const saida = [];
  for (const caminho of caminhos) visitar(documento, caminho.split('.'), '', saida);
  return saida;
}

/**
 * Caminhos marcados como removidos que continuam sem valor. Entrada que não é segredo do schema
 * é ignorada. Com a estrutura estragada, a marca inteira continua valendo.
 * @param {any} documento @param {string[]|Set<string>} [caminhos] @returns {string[]}
 */
function credenciaisFaltantes(documento, caminhos = secretPaths()) {
  const conhecidos = new Set(caminhos);
  const marca = documento?.[MARCA];
  const marcados = (Array.isArray(marca) ? marca : [])
    .filter(c => typeof c === 'string' && conhecidos.has(noSchema(c)));
  if (!marcados.length) return [];
  let atuais;
  try { atuais = new Set(preenchidos(documento, conhecidos).map(f => f.caminho)); }
  catch { return marcados; }
  return marcados.filter(c => !atuais.has(c));
}

/** @param {any} documento @param {string[]} candidatos @param {string[]|Set<string>} caminhos */
function marcar(documento, candidatos, caminhos) {
  documento[MARCA] = [...new Set(candidatos)].sort();
  documento[MARCA] = credenciaisFaltantes(documento, caminhos);
  if (!documento[MARCA].length) delete documento[MARCA];
}

/**
 * Cópia do documento sem o valor de nenhum segredo, com {@link MARCA} dizendo quais havia.
 * @param {Record<string, any>} documento @param {string[]|Set<string>} [caminhos]
 * @returns {Record<string, any>}
 */
function removerSegredos(documento, caminhos = secretPaths()) {
  if (!ehObjeto(documento)) throw new Error('o topo não é um objeto');
  const lista = [...caminhos];
  const copia = structuredClone(documento);
  migrateLegacyPluggyConfig(copia);
  const anteriores = Array.isArray(copia[MARCA]) ? copia[MARCA] : [];
  const achados = preenchidos(copia, lista);
  for (const { dono, chave } of achados) delete dono[chave];
  marcar(copia, [...anteriores, ...achados.map(f => f.caminho)], lista);
  return copia;
}

/** @param {any} documento @param {string} caminho concreto @param {any} valor */
function gravar(documento, caminho, valor) {
  const partes = caminho.match(/[^.[\]]+(\[[^\]]*\])?/g) ?? [];
  let no = documento;
  for (const parte of partes.slice(0, -1)) {
    const [, chave, id] = /** @type {RegExpMatchArray} */ (parte.match(/^([^[]+)(?:\[(.*)\])?$/));
    if (id === undefined) {
      if (vazio(no[chave])) no[chave] = {};
      no = no[chave];
    } else {
      no = Array.isArray(no[chave]) ? no[chave].find(linha => String(linha?.id) === id) : null;
    }
    if (!ehObjeto(no)) throw new Error(`a cópia não tem onde guardar o valor atual de ${caminho}`);
  }
  no[partes[partes.length - 1]] = valor;
}

/** @param {any} documento @param {string} caminho sem lista */
const ler = (documento, caminho) => caminho.split('.').reduce((no, parte) => no?.[parte], documento);

/**
 * Deixa o campo como está em `vivo`; ausente lá (ou sem `vivo`), ausente aqui.
 * @param {any} documento @param {string} caminho @param {any} [vivo]
 */
function copiarCampo(documento, caminho, vivo) {
  const valor = ler(vivo, caminho);
  if (!vazio(valor)) return gravar(documento, caminho, valor);
  const partes = caminho.split('.');
  const chave = /** @type {string} */ (partes.pop());
  const dono = partes.length ? ler(documento, partes.join('.')) : documento;
  if (ehObjeto(dono)) delete dono[chave];
}

/**
 * Conjuntos de campos que andam juntos: cada segredo com seu destino ou par público
 * (`pairedWith` no schema). Conjuntos com campo em comum viram um só.
 * @param {string[]} segredos @returns {{campos: Set<string>, destinos: Set<string>}[]}
 */
function conjuntos(segredos) {
  const pares = new Map(allVars().map(v => [v.path, v.pairedWith ?? []]));
  /** @type {{campos: Set<string>, destinos: Set<string>}[]} */
  let saida = [];
  for (const segredo of segredos) {
    const destinos = pares.get(segredo) ?? [];
    if (!destinos.length) continue;
    const campos = new Set([segredo, ...destinos]);
    const juntar = saida.filter(c => [...campos].some(campo => c.campos.has(campo)));
    saida = saida.filter(c => !juntar.includes(c));
    saida.push({
      campos: new Set([...campos, ...juntar.flatMap(c => [...c.campos])]),
      destinos: new Set([...destinos, ...juntar.flatMap(c => [...c.destinos])]),
    });
  }
  return saida;
}

/**
 * O destino é comprovadamente o mesmo na cópia e no arquivo vivo? Um que a cópia teve e o backup
 * retirou não dá para comparar.
 * @param {string} caminho @param {any} copia @param {any} vivo
 */
function mesmoDestino(caminho, copia, vivo) {
  const marcado = Array.isArray(copia[MARCA]) && copia[MARCA].includes(caminho);
  if (marcado && vazio(ler(copia, caminho))) return false;
  const [a, b] = [copia, vivo].map(doc => {
    const valor = ler(doc, caminho);
    return JSON.stringify(vazio(valor) ? defaultFor(caminho) || null : valor);
  });
  return a === b;
}

/**
 * Conjuntos em que o arquivo vivo tem credencial e o destino não é o da cópia.
 * @param {any} copia @param {any} vivo @param {string[]} segredos
 */
function divergencias(copia, vivo, segredos) {
  const marcados = Array.isArray(copia[MARCA]) ? copia[MARCA] : [];
  return conjuntos(segredos).flatMap(({ campos, destinos }) => {
    const doConjunto = segredos.filter(c => campos.has(c));
    const noVivo = doConjunto.filter(c => !vazio(ler(vivo, c)));
    const diferentes = [...destinos].filter(c => !mesmoDestino(c, copia, vivo)).sort();
    if (!noVivo.length || !diferentes.length) return [];
    const credenciais = doConjunto
      .filter(c => noVivo.includes(c) || marcados.includes(c) || !vazio(ler(copia, c)))
      .sort();
    return [{ campos: diferentes, credenciais, todos: [...campos], noVivo }];
  });
}

/**
 * Aplica a escolha aos conjuntos divergentes e diz quais credenciais do vivo entraram.
 * @param {any} documento @param {any} vivo
 * @param {ReturnType<typeof divergencias>} achados
 * @param {{escolha: 'atual'|'copia'|undefined, segredos: string[]}} opcoes
 * @returns {string[]}
 */
function aplicarEscolha(documento, vivo, achados, { escolha, segredos }) {
  for (const campo of achados.flatMap(a => a.todos)) {
    if (escolha === 'atual') copiarCampo(documento, campo, vivo);
    else if (segredos.includes(campo)) copiarCampo(documento, campo);
  }
  return escolha === 'atual' ? achados.flatMap(a => a.noVivo) : [];
}

/**
 * Credenciais que a restauração deve continuar listando como faltantes.
 * @param {any} copia @param {ReturnType<typeof divergencias>} achados
 * @param {'atual'|'copia'|undefined} escolha @returns {string[]}
 */
function marcaRestaurada(copia, achados, escolha) {
  const marca = Array.isArray(copia[MARCA]) ? copia[MARCA] : [];
  // O conjunto atual veio inteiro: o que a cópia tinha nele era de outro destino.
  if (escolha === 'atual') {
    const doVivo = new Set(achados.flatMap(a => a.todos));
    return marca.filter(c => !doVivo.has(c));
  }
  return marca.concat(achados.flatMap(a => a.credenciais));
}

/**
 * Junta a cópia do backup com o arquivo vivo: tudo vem da cópia, menos o segredo que o vivo ainda
 * tem, que prevalece. Se o destino dele diverge, sem `escolha` nada é montado (`documento: null`).
 * `atual` leva o conjunto inteiro do vivo; `copia`, o destino da cópia com a credencial em branco.
 * @param {Record<string, any>} copia @param {Record<string, any>} vivo
 * @param {{caminhos?: string[]|Set<string>, escolha?: 'atual'|'copia'}} [opcoes]
 * @returns {{documento: Record<string, any>|null, mantidas: string[], faltantes: string[],
 *   conflitos: {campos: string[], credenciais: string[]}[]}}
 */
function restaurarSegredos(copia, vivo, { caminhos = secretPaths(), escolha } = {}) {
  if (!ehObjeto(copia)) throw new Error('o topo da cópia não é um objeto');
  const segredos = [...caminhos];
  const atuais = preenchidos(vivo, segredos);
  const achados = divergencias(copia, vivo, segredos);
  const conflitos = achados.map(({ campos, credenciais }) => ({ campos, credenciais }));
  if (achados.length && !escolha) {
    return { documento: null, mantidas: [], faltantes: [], conflitos };
  }
  const documento = structuredClone(copia);
  const emConflito = new Set(achados.flatMap(a => a.todos));
  const livres = atuais.filter(f => !emConflito.has(f.caminho));
  for (const { dono, chave, caminho } of livres) gravar(documento, caminho, dono[chave]);
  const mantidas = livres.map(f => f.caminho)
    .concat(aplicarEscolha(documento, vivo, achados, { escolha, segredos })).sort();
  // A data acompanha o secret que ficou: a da cópia falaria de outro.
  if (mantidas.includes('pluggy.clientSecret')) {
    copiarCampo(documento, 'pluggy.clientSecretCriadoEm', vivo);
  }
  marcar(documento, marcaRestaurada(copia, achados, escolha), segredos);
  return { documento, mantidas, faltantes: documento[MARCA] ?? [], conflitos };
}

module.exports = { MARCA, removerSegredos, credenciaisFaltantes, restaurarSegredos };
