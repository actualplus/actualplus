'use strict';
// @ts-check
// Cadastro de tags no Actual: as quatro operações da API 26.12 (`getTags`,
// `createTag`, `updateTag`, `deleteTag`) e as duas que mexem nas notas dos
// lançamentos (renomear a tag e removê-la ao excluir o cadastro). A validação
// é a mesma para a rota e para o teste.
const { tagKey, TAG_NAME_MAX } = require('./tags.js');

/** Camada de notas carregada só na operação (o SDK pode nem ter sido iniciado). */
function notesLayer() {
  return require('./tags-notes.js').tagNotes();
}

// O cadastro e as notas usam o mesmo teto de nome: o menor dos dois, senão um
// renomear aceito aqui falha em cada nota ao gravar `#nome`.
const MAX_DESCRIPTION = 280;
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** @param {string} code @param {string} message */
function tagError(code, message) {
  const error = new Error(message);
  /** @type {any} */ (error).code = code;
  return error;
}

/** Nome da tag: sem `#`, sem espaço, de 1 a `TAG_NAME_MAX` caracteres.
 * @param {unknown} value */
function normalizarTag(value) {
  if (typeof value !== 'string') throw tagError('invalid_tag', 'tag deve ser texto');
  const tag = value.trim();
  if (!tag || tag.length > TAG_NAME_MAX || /[#\s]/.test(tag)) {
    throw tagError('invalid_tag', `tag deve ter de 1 a ${TAG_NAME_MAX} caracteres, sem # nem espaço`);
  }
  return tag;
}

/** Cor do chip: `#rgb` ou `#rrggbb`, em minúsculas; vazio é sem cor. @param {unknown} value */
function normalizarCor(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !COLOR.test(value.trim())) throw tagError('invalid_color', 'cor deve ser #rgb ou #rrggbb');
  return value.trim().toLowerCase();
}

/** Descrição livre, sem controles, até 280 caracteres; vazio é sem descrição. @param {unknown} value */
function normalizarDescricao(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw tagError('invalid_description', 'descrição deve ser texto');
  const text = value.replace(/\p{Cc}/gu, ' ').trim();
  if (text.length > MAX_DESCRIPTION) throw tagError('invalid_description', `descrição deve ter até ${MAX_DESCRIPTION} caracteres`);
  return text || null;
}

/** @param {any} tag */
function publicTag(tag) {
  return { id: tag.id, tag: tag.tag, color: tag.color ?? null, description: tag.description ?? null, hidden: !!tag.hidden };
}

/** Resultado das notas que impede o cadastro de mudar: falha, sync pendente ou
 * ocorrência residual. A repetição da mesma operação conclui sem duplicar. */
function notasPendentes(result) {
  return Boolean(result && (result.falhas > 0 || result.syncPending === true || (result.restantes ?? 0) > 0));
}

/** @param {unknown} id */
function normalizarId(id) {
  if (typeof id !== 'string' || !id.trim() || id.length > 128) throw tagError('invalid_request', 'id inválido');
  return id;
}

/**
 * Cadastro atual, na ordem do Actual. Só leitura.
 * @param {{getTags: () => Promise<any[]>}} api
 */
async function listarTags(api) {
  return (await api.getTags()).map(publicTag);
}

/**
 * Cria uma tag. Duplicata exata — ou que só difere na caixa, porque o catálogo
 * compara sem caixa — é recusada antes de escrever.
 * @param {{getTags: () => Promise<any[]>, createTag: (tag: any) => Promise<string>}} api
 * @param {{tag: unknown, color?: unknown, description?: unknown}} input
 */
async function criarTag(api, input) {
  const tag = normalizarTag(input?.tag);
  const color = normalizarCor(input?.color);
  const description = normalizarDescricao(input?.description);
  const key = tagKey(tag);
  const existing = await api.getTags();
  if (existing.some(item => tagKey(item?.tag) === key)) throw tagError('duplicate_tag', 'já existe uma tag com esse nome');
  const id = await api.createTag({ tag, color, description });
  return { id, tag, color, description, hidden: false };
}

/**
 * Renomeia a tag no cadastro e reescreve o token exato nas notas de TODOS os
 * lançamentos que a têm. Nome que já existe no cadastro (sem diferenciar caixa,
 * como `tagKey`) é recusado antes de qualquer escrita. O cadastro só muda se
 * nenhuma nota falhou, o sync terminou e a tag antiga não sobrou em nota
 * alguma: com pendência, as contagens voltam e o nome antigo permanece, para
 * repetir a operação concluir o que faltou sem duplicar mudanças.
 * @param {{getTags: () => Promise<any[]>, updateTag: (id: string, fields: any) => Promise<void>}} api
 * @param {{id?: unknown, nome?: unknown}} input
 * @param {{renomear: (de: string, para: string, options?: {sincronizado?: boolean}) => Promise<{alterados: number, falhas: number, ignorados: number, restantes?: number, syncPending?: boolean}>,
 *   sincronizar?: () => Promise<boolean>}} [notes]
 */
async function renomearTag(api, input, notes) {
  const id = normalizarId(input?.id);
  const nome = normalizarTag(input?.nome);
  const layer = notes || notesLayer();
  // Sincroniza antes de ler o cadastro: o retrato local pode não ter a tag como
  // outro aparelho a deixou. Com sync pendente nada é escrito.
  const sincronizado = typeof layer.sincronizar === 'function' ? !(await layer.sincronizar()) : true;
  const existing = await api.getTags();
  const found = existing.find(item => item.id === id);
  if (!found) throw tagError('not_found', 'tag não encontrada');
  if (!sincronizado) {
    return { ...publicTag(found), alterados: 0, falhas: 0, ignorados: 0, restantes: 0, syncPending: true };
  }
  const key = tagKey(nome);
  if (existing.some(item => item.id !== id && tagKey(item?.tag) === key)) {
    throw tagError('duplicate_tag', 'já existe uma tag com esse nome');
  }
  const result = tagKey(found.tag) === key
    ? { alterados: 0, falhas: 0, ignorados: 0, restantes: 0, syncPending: false }
    : await layer.renomear(found.tag, nome, { sincronizado });
  // Nenhuma nota pode ficar presa ao nome antigo depois que o cadastro muda.
  // Com pendência o cadastro fica como está e o resultado devolve as
  // contagens; repetir alcança só as notas que ainda têm a tag antiga.
  if (notasPendentes(result)) return { ...publicTag(found), ...result };
  // O sync das notas pode ter trazido um rename ou outra tag de outro
  // aparelho. Revalida origem e destino antes de tocar no cadastro.
  const current = await api.getTags();
  const atual = current.find(item => item.id === id);
  if (!atual) throw tagError('not_found', 'tag não encontrada');
  if (tagKey(atual.tag) !== tagKey(found.tag)) {
    throw tagError('tag_changed', 'a tag mudou no cadastro; tente de novo');
  }
  if (current.some(item => item.id !== id && tagKey(item?.tag) === key)) {
    throw tagError('duplicate_tag', 'já existe uma tag com esse nome');
  }
  await api.updateTag(id, { tag: nome });
  return { ...publicTag({ ...atual, tag: nome }), ...result };
}

/**
 * Edita cor, descrição e ocultação. O nome só muda em `renomearTag`, que
 * também reescreve as notas.
 * @param {{getTags: () => Promise<any[]>, updateTag: (id: string, fields: any) => Promise<void>}} api
 * @param {{id?: unknown, color?: unknown, description?: unknown, hidden?: unknown}} input
 */
async function editarTag(api, input) {
  const id = normalizarId(input?.id);
  const allowed = new Set(['id', 'color', 'description', 'hidden']);
  if (Object.keys(input || {}).some(key => !allowed.has(key))) throw tagError('invalid_request', 'campo não permitido');
  /** @type {any} */
  const fields = {};
  if (Object.hasOwn(input || {}, 'color')) fields.color = normalizarCor(input.color);
  if (Object.hasOwn(input || {}, 'description')) fields.description = normalizarDescricao(input.description);
  if (Object.hasOwn(input || {}, 'hidden')) {
    if (typeof input.hidden !== 'boolean') throw tagError('invalid_request', 'hidden deve ser booleano');
    fields.hidden = input.hidden;
  }
  if (!Object.keys(fields).length) throw tagError('invalid_request', 'nada para editar');
  const existing = await api.getTags();
  const found = existing.find(item => item.id === id);
  if (!found) throw tagError('not_found', 'tag não encontrada');
  await api.updateTag(id, fields);
  return publicTag({ ...found, ...fields });
}

/**
 * Exclui do cadastro. Sem `tambemDasTransacoes`, as notas ficam intactas e a
 * tag volta a aparecer como observada. Com a opção, remove o `#nome` das notas
 * antes de apagar o cadastro; se alguma escrita falhar, o sync ficar pendente
 * ou sobrar ocorrência, o cadastro é mantido e o erro informa quantos
 * lançamentos já foram alterados.
 * @param {{getTags: () => Promise<any[]>, deleteTag: (id: string) => Promise<void>}} api
 * @param {{id?: unknown, tambemDasTransacoes?: unknown}} input
 * @param {{remover: (tag: string, options?: {sincronizado?: boolean}) => Promise<{alterados: number, falhas: number, ignorados: number, restantes?: number, syncPending?: boolean}>,
 *   sincronizar?: () => Promise<boolean>}} [notes]
 */
async function excluirTag(api, input, notes) {
  const id = normalizarId(input?.id);
  if (Object.hasOwn(input || {}, 'tambemDasTransacoes') && typeof input.tambemDasTransacoes !== 'boolean') {
    throw tagError('invalid_request', 'tambemDasTransacoes deve ser booleano');
  }
  const limparNotas = input?.tambemDasTransacoes === true;
  const layer = notes || notesLayer();
  // Só a limpeza das notas depende do sync; excluir apenas o cadastro não toca
  // nelas. Com sync pendente a operação para antes de qualquer escrita.
  const sincronizado = !limparNotas
    ? true
    : (typeof layer.sincronizar === 'function' ? !(await layer.sincronizar()) : true);
  const existing = await api.getTags();
  const found = existing.find(item => item.id === id);
  if (!found) throw tagError('not_found', 'tag não encontrada');
  if (!sincronizado) {
    const error = tagError('partial_write', '0 lançamento(s) alterado(s); cadastro mantido');
    /** @type {any} */ (error).alterados = 0;
    /** @type {any} */ (error).falhas = 0;
    /** @type {any} */ (error).syncPending = true;
    throw error;
  }
  if (limparNotas) {
    const result = await layer.remover(found.tag, { sincronizado });
    if (notasPendentes(result)) {
      const error = tagError('partial_write', `${result.alterados} lançamento(s) alterado(s); cadastro mantido`);
      /** @type {any} */ (error).alterados = result.alterados;
      /** @type {any} */ (error).falhas = result.falhas;
      if (result.restantes) /** @type {any} */ (error).restantes = result.restantes;
      if (result.syncPending) /** @type {any} */ (error).syncPending = true;
      throw error;
    }
    // O sync das notas pode ter renomeado a tag em outro aparelho. Excluir
    // pelo id depois disso deixaria as notas com o nome novo para trás.
    const atual = (await api.getTags()).find(item => item.id === id);
    if (!atual) throw tagError('not_found', 'tag não encontrada');
    if (tagKey(atual.tag) !== tagKey(found.tag)) {
      throw tagError('tag_changed', 'a tag mudou no cadastro; tente de novo');
    }
    await api.deleteTag(id);
    return { id, tag: atual.tag, ...result };
  }
  await api.deleteTag(id);
  return { id, tag: found.tag };
}

/**
 * Serviço com a API carregada na hora de cada operação (o SDK pode ser
 * reiniciado entre uma escrita e outra).
 * @param {() => Promise<any>} loadApi
 * @param {any} [notes]
 */
function createTagsManage(loadApi, notes) {
  return {
    listar: async () => listarTags(await loadApi()),
    criar: async (/** @type {any} */ input) => criarTag(await loadApi(), input),
    renomear: async (/** @type {any} */ input) => renomearTag(await loadApi(), input, notes),
    editar: async (/** @type {any} */ input) => editarTag(await loadApi(), input),
    excluir: async (/** @type {any} */ input) => excluirTag(await loadApi(), input, notes),
  };
}

module.exports = {
  normalizarTag, normalizarCor, normalizarDescricao,
  listarTags, criarTag, renomearTag, editarTag, excluirTag, createTagsManage,
};
