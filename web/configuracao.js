/* configuracao.js — página de Configuração. Depende de app.js e lib/page.js.
 *
 * Só orquestração de DOM, como manda a tabela de modularização do frontend:
 * adquire refs, chama o modelo (`web/configuracao-model.js`), chama os
 * componentes e registra em `window.Pages`. Zero cálculo, zero formatação
 * própria — as conversões arquivo↔campo moram no modelo, que é testável sem
 * browser.
 *
 * O formulário inteiro é gerado do schema que o servidor manda. Campo novo em
 * `config/config-schema.js` aparece aqui sozinho; não há lista de campos
 * duplicada nesta página, e é de propósito — duas listas divergiriam.
 */
(function () {
'use strict';
// @ts-check

window.Pages = window.Pages || {};
window.Pages['configuracao'] = { init: initConfiguracao, teardown: teardownConfiguracao, canLeave: canLeaveConfiguracao, refresh: _refresh };

const M = /** @type {any} */ (window).ConfiguracaoModel;
/** @param {string} key @param {Record<string, any>} [values] */
const t = (key, values) => Locale.t('config:' + key, values);
/** Texto localizado escapado uma vez no destino HTML/atributo.
 * @param {string} key @param {Record<string, any>} [values] */
const h = (key, values) => esc(t(key, values));
const { fmtBRL, fmtDateFull, fmtDateTime } = Locale.fmt;

/** @param {string} id @returns {HTMLElement} */
const _e = id => /** @type {HTMLElement} */ (document.getElementById(id));

/** O papel no chip da linha fechada: o rótulo do schema, sem o complemento. */
const PAPEL_CHIP = {
  corrente: t('accounts.roles.corrente'),
  cartao: t('accounts.roles.cartao'),
  emprestimo: t('accounts.roles.emprestimo'),
  reserva: t('pillars.savings'),
  investimento: t('accounts.roles.investimento'),
  patrimonio: t('accounts.roles.patrimonio'),
  fgts: t('accounts.roles.fgts'),
  previdencia: t('accounts.roles.previdencia'),
};

/** @type {any} */ let _payload = null;
const EMPTY_SOURCES = { available: false, accounts: [], categories: [], groups: [] };
/** @type {any} */ let _sources = EMPTY_SOURCES;
let _saving = false;
/** Modelos de LLM da conta, por provedor. `null` = ainda carregando (a página
 * abre antes: a API do provedor não pode atrasar a Configuração).
 * @type {Record<string, any>} */
let _llmModels = { anthropic: null, openai: null, deepseek: null, custom: null };
/** Última prova de conexão de cada provedor. É estado mais recente que a lista
 * de modelos: vale para o principal e para a reserva até alguém mexer nas
 * credenciais. @type {Record<string, {ok: boolean, model?: string, error?: string}>} */
let _llmProbe = {};
/** Geração da prova de cada provedor: uma resposta pendente de uma
 * configuração que já mudou não pode repovoar o cache.
 * @type {Record<string, number>} */
let _llmProbeRev = { anthropic: 0, openai: 0, deepseek: 0, custom: 0 };
/** @type {any} */ let _original = null;
/** @type {string} */ let _abaAtiva = '';

/** Cartões de conexão abertos pelo "Editar". @type {Set<string>} */ let _editando = new Set();
/** @type {Map<string, string[]>} */ let _erros = new Map();
/** Campo com erro ou revelado pela busca fica visível mesmo com a condição `showWhen` falsa:
 * é o que o usuário vê e edita, então é também o que conta como alteração e é salvo. */
const _mostrar = { has: /** @param {string} path */ path => _erros.has(path) || _revealed.has(path) };
/** Erros da tabela de contas por linha (`contas[i]`) e da tabela inteira.
 * @type {{rows: Map<number, string[]>, rest: string[]}} */
let _errosContas = { rows: new Map(), rest: [] };

let _form = null, _tabs = null, _actions = null, _actionsInfo = null;
let _btnSave = null, _btnReset = null, _steps = null, _state = null;
let _more = null, _menu = null;
let _pal = null, _palQ = null, _palList = null, _searchBtn = null;
/** Resultados da busca na tela e o destacado. */
let _palResults = [], _palAtivo = 0;
/** Quem tinha o foco antes da paleta abrir, para devolvê-lo. @type {HTMLElement|null} */ let _palDe = null;
/** Elementos que ficaram inertes enquanto o diálogo da busca está aberto. @type {HTMLElement[]} */
let _palInertes = [];

/** Campos revelados pela busca até a próxima mudança de condição. */
const _revealed = new Set();

const loader = createPageLoader({
  loading: () => _e('cfg-loading'),
  error:   () => _e('cfg-error'),
  content: () => _e('cfg-content'),
});

// ─── Leitura do formulário ───────────────────────────────────────────────────

/** Todas as declarações do schema, achatadas. @returns {any[]} */
function _allVars() {
  return (_payload?.schema || []).flatMap(s => s.vars);
}

/**
 * Lê o formulário inteiro e devolve o documento a gravar.
 *
 * Parte de `_payload.values`, que é a CÓPIA DE TRABALHO, e não de `_original`.
 * A distinção é load-bearing: só a aba ativa existe no DOM, e partir do
 * original faria o que o usuário digitou em outra aba reverter em silêncio ao
 * trocar de volta.
 * @returns {any}
 */
function _readForm() {
  const doc = JSON.parse(JSON.stringify(_payload?.values || {}));

  for (const spec of _allVars()) {
    if (spec.type === 'accounts') {
      // A lista de contas só existe no DOM quando a aba dela está aberta.
      if (_form.querySelector('#cfg-contas')) {
        M.setPath(doc, spec.path, _readContas());
      }
      continue;
    }

    if (spec.type === 'categoryPairs') {
      const campo = /** @type {HTMLSelectElement|null} */ (_form.querySelector(`[data-path="${spec.path}"]`));
      if (campo) {
        M.setPath(doc, spec.path, [...campo.selectedOptions].map(option => ({
          id: option.value,
          rotulo: option.dataset.label || option.textContent.trim(),
        })));
      }
      continue;
    }

    const caixas = _form.querySelectorAll(`[data-channel-path="${spec.path}"]`);
    if (caixas.length) {
      _readChannel(doc, spec, caixas);
      continue;
    }

    const campo = /** @type {HTMLInputElement} */ (_form.querySelector(`[data-path="${spec.path}"]`));

    if (spec.secret) {
      if (!campo && M.getPath(doc, spec.path) !== undefined) continue;
      // Campo de segredo vazio — ou fora do DOM, porque está em outra aba —
      // significa "não toquei". A sentinela diz ao servidor para manter o que
      // já está gravado; mandar '' apagaria a credencial. Explícita, e não
      // "ausente = manter": o servidor aceita os dois, mas a ausência é
      // implícita demais para um campo que decide se o bank sync autentica.
      const digitado = campo ? campo.value : '';
      M.setPath(doc, spec.path, digitado === '' ? _payload.keepSentinel : M.fromField(spec, digitado));
      continue;
    }

    if (!campo) continue;
    // Campo desabilitado não é enviado — o valor dele não vale mais (ex.: a
    // margem manual quando a origem é agendado/média). Ler mesmo assim faria
    // uma entrada inválida derrubar o salvamento de um valor que não é usado.
    if (campo.disabled) continue;
    // Slider parado não escreve: 0,655 no arquivo com o cursor em 66 viraria
    // alteração que ninguém fez. Até ser mexido, vale o que está gravado.
    if (spec.control === 'slider' && campo.dataset.touched !== '1') continue;
    // Horários nunca gravados mostram o padrão: sem edição, continuam fora do arquivo.
    if (spec.type === 'hours' && M.getPath(_payload.values, spec.path) === undefined
      && campo.value === M.toField(spec, undefined)) {
      continue;
    }
    if (spec.control === 'switch') {
      M.setPath(doc, spec.path, M.switchValue(spec, campo.checked));
      continue;
    }

    const bruto = spec.type === 'boolean' ? campo.checked : campo.value;
    let valor = campo.type === 'range' || campo.type === 'number' ? M.fromControl(spec, bruto) : M.fromField(spec, bruto);
    // Grupo/categoria vira REFERÊNCIA por ID quando o catálogo vivo permite
    // decidir. É a migração — sem script, sem formato novo obrigatório: o nome
    // literal continua válido, e quem tem o orçamento baixado sobe de nível no
    // primeiro save. Ver actual/categories.js.
    if (spec.type === 'ref' || spec.type === 'refList') {
      valor = _readReference(spec, campo, valor);
    }
    if (valor === undefined) {
      // Numérico em branco: deixa o default do schema valer em vez de gravar
      // `null`, que o validador recusaria como tipo errado.
      const partes = spec.path.split('.');
      const pai = partes.slice(0, -1).reduce((o, k) => (o && o[k]) || {}, doc);
      delete pai[partes[partes.length - 1]];
    } else {
      M.setPath(doc, spec.path, valor);
    }
  }
  return doc;
}

/** @param {import('../config/config-schema.js').SchemaVar} spec
 * @param {Element} campo @param {unknown} valor */
function _readReference(spec, campo, valor) {
  const anterior = M.getPath(_payload.values, spec.path);
  if (!spec.categoryKind) return M.upgradeRefs(valor, _sources, anterior);
  if (!valor) return anterior === undefined ? undefined : '';
  if (anterior?.id === valor) return anterior;
  if (typeof anterior === 'string' && valor === anterior.trim()) return anterior;
  const rotuloAnterior = anterior && typeof anterior === 'object' && !anterior.id
    && typeof anterior.rotulo === 'string' ? anterior.rotulo.trim() : '';
  if (rotuloAnterior && valor === rotuloAnterior) return anterior;
  const option = /** @type {HTMLSelectElement} */ (campo).selectedOptions[0];
  return { id: valor, rotulo: option.textContent, tipo: 'categoria' };
}

/**
 * Uma linha da matriz de canais → `notify.*`. Quando as caixas dizem o mesmo
 * que o valor gravado já dizia, o gravado fica como está: `undefined` (que vale
 * o default) e um canal inválido (que cai no default) não viram texto novo só
 * por a página ter sido aberta.
 * @param {any} doc @param {any} spec @param {NodeListOf<Element>} caixas
 */
function _readChannel(doc, spec, caixas) {
  /** @param {string} canal */
  const marcada = canal => [...caixas].some(c => c.getAttribute('data-channel') === canal
    && /** @type {HTMLInputElement} */ (c).checked);
  const novo = M.channelFromChecks({ email: marcada('email'), pushover: marcada('pushover') });
  const atual = M.getPath(doc, spec.path);
  if (novo === M.channelFromChecks(M.channelChecks(spec, atual))) return;
  M.setPath(doc, spec.path, novo);
}

/** @returns {any[]} */
function _readContas() {
  const linhas = Array.from(_form.querySelectorAll('[data-conta-row]'));
  const edits = linhas.map(linha => {
    /** @param {string} campo @returns {any} */
    const val = campo => /** @type {HTMLInputElement} */ (linha.querySelector(`[data-conta-field="${campo}"]`));
    const chequeEspecial = M.fromField({ type: 'money' }, val('chequeEspecial').value);
    const limiteCartao = M.fromField({ type: 'money' }, val('limiteCartao').value);
    const contrapartida = M.fromField({ type: 'percent' }, val('contrapartida').value);
    const contrapartidaTeto = M.fromField({ type: 'money' }, val('contrapartidaTeto').value);
    const papel = val('papel').value;
    const conta = {
      id:     val('id').value.trim(),
      rotulo: val('rotulo').value.trim(),
      papel,
    };
    // Todo campo opcional é OMITIDO quando bate com o default, e não gravado
    // como `false`/`null`. Duas razões: o arquivo também se lê à mão, e um
    // `pluggy: false` escrito onde o original não tinha nada faria o diff
    // acusar alteração numa página em que ninguém tocou em nada.
    if (val('pluggy').checked) conta.pluggy = true;
    if (val('extratoDiaUtil').checked) conta.extratoDiaUtil = true;
    if (chequeEspecial !== null) conta.chequeEspecial = chequeEspecial;
    if (val('chequeEspecialModo').value === 'manual') conta.chequeEspecialModo = 'manual';
    if (limiteCartao !== null) conta.limiteCartao = limiteCartao;
    if (typeof contrapartida === 'number' && contrapartida > 0) conta.contrapartida = contrapartida;
    if (contrapartidaTeto !== null && contrapartidaTeto !== undefined) conta.contrapartidaTeto = contrapartidaTeto;
    return {
      originId: linha.getAttribute('data-conta-origin-id') || '',
      value: conta,
    };
  }).filter(edit => edit.value.id || edit.value.rotulo);
  const working = M.getPath(_payload.values, 'contas') || [];
  return M.mergeAccountEdits(working, edits);
}

// ─── Render ──────────────────────────────────────────────────────────────────

/** @param {any} spec @param {string} [texto] @returns {string} */
function _fieldControl(spec, texto) {
  const bruto = M.getPath(_payload.values, spec.path);
  // Instalação antiga não tem `localization.locale`. O default compatível é
  // pt-BR; sem marcá-lo, o browser escolheria o primeiro item da lista (English)
  // e o primeiro save trocaria o idioma. Vale para enum: outros tipos têm
  // semântica própria de vazio.
  const valor = texto ?? M.toField(spec, spec.type === 'enum' && (bruto === undefined || bruto === null || bruto === '')
    ? spec.default : bruto);
  const id = `cfg-f-${spec.path.replace(/\./g, '-')}`;
  const comum = `id="${id}" data-path="${esc(spec.path)}"`;

  if (spec.secret) {
    const preenchido = _payload.secrets[spec.path];
    const draft = bruto !== _payload.keepSentinel && bruto != null ? M.toField(spec, bruto) : '';
    return `<input type="password" class="cfg-input" ${comum} value="${esc(draft)}" autocomplete="new-password"
      placeholder="${preenchido ? h('field.secretSet') : h('field.secretUnset')}">`;
  }

  if (spec.type === 'boolean' || spec.control === 'switch') {
    const ligado = M.switchOn(spec, M.getPath(_payload.values, spec.path));
    return `<label class="cfg-switch"><input type="checkbox" ${comum} ${ligado ? 'checked' : ''}>
      <span class="cfg-switch-track"></span></label>`;
  }

  if (spec.control === 'slider') return _sliderHtml(spec, comum);
  // Sem o catálogo do orçamento não há o que listar: os dois voltam a ser o
  // campo de texto, que é o que funciona com a conexão quebrada.
  if (spec.categoryKind) return _chipSelectHtml(spec, comum, texto ?? _categorySavedValue(spec));
  if (spec.control === 'chip' && _sources.available) return _chipSelectHtml(spec, comum, String(valor));
  if (spec.control === 'chipList' && _sources.available) return _chipListHtml(spec, comum, String(valor));

  if (spec.dataSource === 'llmModels') return _llmModelControl(spec, String(valor));

  if (spec.type === 'enum') {
    const opcoes = (spec.choices || []).map(c =>
      `<option value="${esc(c)}"${String(valor) === String(c) ? ' selected' : ''}>${esc(spec.choiceLabels?.[c] || c || t('value.none'))}</option>`
    ).join('');
    return `<select class="cfg-input sel" ${comum}>${opcoes}</select>`;
  }

  if (spec.type === 'list' || spec.type === 'pairs' || spec.type === 'refList') {
    // Lista com default não-vazio ANUNCIA o default, como o campo escalar já
    // fazia. Sem isso o usuário não tinha como saber que `categorias.
    // transferencia` em branco assume `xfer` — e a versão anterior nem assumia:
    // gravava `[]` e desligava a exclusão do grupo Xfers no app inteiro.
    const temDefault = spec.type !== 'pairs' && Array.isArray(spec.default) && spec.default.length > 0;
    const dica = spec.type === 'pairs' ? t('field.pairPlaceholder')
      : temDefault ? t('field.listDefault', { items: spec.default.join(', ') })
        : t('field.onePerLine');
    return `<textarea class="cfg-input cfg-textarea" rows="3" ${comum}
      placeholder="${esc(dica)}">${esc(String(valor))}</textarea>${_datalistFor(spec)}${_notaDeReferencia(spec)}`;
  }

  if (spec.type === 'categoryPairs') {
    const current = Array.isArray(M.getPath(_payload.values, spec.path))
      ? M.getPath(_payload.values, spec.path) : [];
    const { options, size, disabled } = _categoryPairOptions(current);
    return `<select class="cfg-input sel cfg-category-pairs" ${comum} multiple size="${size}"${disabled ? ' disabled' : ''}>${options}</select>`
      + `<p class="cfg-note">${h('field.categorySelection')}</p>`;
  }

  const tipo = spec.type === 'password' ? 'password'
    : (spec.type === 'number' || spec.type === 'money' || spec.type === 'percent') ? 'text'
      : 'text';
  const ehNum = spec.type === 'number' || spec.type === 'money' || spec.type === 'percent';
  // Percentual mostra a unidade DEPOIS do número ("70 %"): o campo edita
  // percentual, não a razão do arquivo (revisão de design de 09/2026).
  const sufixo = spec.unit === 'BRL' ? '<span class="cfg-unit">R$</span>'
    : spec.type === 'percent' ? '<span class="cfg-unit cfg-unit--after">%</span>' : '';
  const lista = _datalistFor(spec);
  const listaAttr = lista ? ` list="${esc(spec.path)}-opts"` : '';
  // F6.5 (revisão 18/08/2026, P12): sem placeholder, campo vazio por default e
  // campo de segredo "não preenchido" tinham a MESMA aparência para dois
  // significados diferentes. O default do schema, quando existe, documenta o
  // que o campo assume se deixado em branco; sem default, "opcional" ainda
  // distingue de um required (que carrega .cfg-req e valida separado).
  const dica = spec.default != null && spec.default !== ''
    ? M.toField(spec, spec.default) : t('field.optional');
  return `<div class="cfg-input-wrap">${sufixo}<input type="${tipo}" class="cfg-input${ehNum ? ' num' : ''}" ${comum}${listaAttr}
    placeholder="${esc(dica)}" value="${esc(String(valor))}"></div>${lista}${_notaDeReferencia(spec)}`;
}

/** @param {{id: string, rotulo: string}[]} current */
function _categoryPairOptions(current) {
  const selected = new Map(current.map(pair => [pair?.id, pair]));
  const source = Array.isArray(_sources.categories) ? _sources.categories : [];
  const live = new Map(source.map(category => [category.id, category]));
  const entries = [...source];
  for (const pair of current) {
    if (pair?.id && !live.has(pair.id)) entries.push({
      id: pair.id, name: pair.rotulo || pair.id, removed: true, group: t('field.unavailable'),
    });
  }
  const options = entries.map(category => `<option value="${esc(category.id)}" data-label="${esc(category.name)}"${selected.has(category.id) ? ' selected' : ''}>${category.removed ? h('field.removedCategory', { name: category.name }) : esc(category.name)}${category.group ? ` · ${esc(category.group)}` : ''}</option>`).join('');
  return { options, size: Math.max(4, Math.min(8, entries.length)), disabled: !_sources.available && entries.length === 0 };
}

/**
 * Slider nativo com o valor impresso ao lado. O cursor anda de 1 em 1, mas o
 * texto é o do arquivo (65,5% continua 65,5%) até alguém mexer.
 * @param {any} spec @param {string} comum @returns {string}
 */
function _sliderHtml(spec, comum) {
  const gravado = M.getPath(_payload.values, spec.path);
  const faixa = M.sliderRange(spec);
  const posicao = M.toField(spec, gravado === undefined ? spec.default : gravado).replace(',', '.');
  const texto = M.sliderText(spec, gravado);
  // O trilho é desenhado (fundo escuro, preenchimento na cor da entidade até o
  // cursor): o nativo pintava a parte vazia de branco no Chromium.
  return `<div class="cfg-slider${spec.entity ? ` cfg-slider--${esc(spec.entity)}` : ''}">
    <input type="range" class="cfg-range" ${comum} min="${faixa.min}" max="${faixa.max}" step="${faixa.step}"
      value="${esc(posicao)}" aria-valuetext="${esc(texto)}" aria-label="${esc(spec.label || spec.path)}"
      style="--fill: ${M.sliderFill(spec, posicao)}%">
    <output class="cfg-slider-val num" for="cfg-f-${esc(spec.path.replace(/\./g, '-'))}">${esc(texto)}</output>
  </div>`;
}

/**
 * As categorias do orçamento em `<optgroup>` por grupo. `soReceita` fica com os
 * grupos de receita (e com todos, se o orçamento não marcar nenhum).
 * @param {{soReceita?: boolean, fora?: Set<string>}} [opts]
 * @returns {{grupo: string, cats: {id: string, name: string}[]}[]}
 */
function _categoriasPorGrupo(opts = {}) {
  const receita = new Set(_sources.groups.filter(g => g.isIncome).map(g => g.name));
  const filtra = opts.soReceita && receita.size > 0;
  const grupos = new Map();
  for (const c of _sources.categories) {
    if (filtra ? !receita.has(c.group) : false) continue;
    if (opts.fora?.has(c.name)) continue;
    if (!grupos.has(c.group)) grupos.set(c.group, []);
    grupos.get(c.group).push(c);
  }
  return [...grupos].map(([grupo, cats]) => ({ grupo, cats }));
}

/** @param {{grupo: string, cats: {id: string, name: string}[]}[]} grupos @param {(c: any) => string} opcao */
function _optgroups(grupos, opcao) {
  return grupos.map(g => `<optgroup label="${esc(g.grupo || t('field.noGroup'))}">${g.cats.map(opcao).join('')}</optgroup>`).join('');
}

/** Valor atual do seletor de categoria: o ID da referência ou o nome literal
 * gravado, para o nome aparecer como opção atual mesmo sem catálogo.
 * @param {import('../config/config-schema.js').SchemaVar} spec @returns {string} */
function _categorySavedValue(spec) {
  const valor = M.getPath(_payload.values, spec.path);
  if (typeof valor === 'string') return valor;
  if (valor && typeof valor === 'object') return valor.id || valor.rotulo || '';
  return '';
}

/** @param {import('../config/config-schema.js').SchemaVar} spec
 * @param {string} id @param {string|null} [label] */
function _categoryIdOptions(spec, id, label) {
  const transferPath = 'categorias.transferencia';
  const configured = M.getPath(_payload.values, transferPath)
    ?? _allVars().find(v => v.path === transferPath)?.default ?? [];
  const patterns = Array.isArray(configured) ? configured : [];
  const income = spec.categoryKind === 'income';
  const groupsByNature = /** @type {{name: string, isIncome: boolean}[]} */ (_sources.groups);
  const names = new Set(groupsByNature
    .filter(group => Boolean(group.isIncome) === income
      && !patterns.some(pattern => pattern && group.name.toLowerCase().includes(String(pattern).toLowerCase())))
    .map(group => group.name));
  const groups = _categoriasPorGrupo().filter(group => names.has(group.grupo));
  const saved = M.getPath(_payload.values, spec.path);
  const savedText = typeof saved === 'string' ? saved
    : saved && typeof saved === 'object' ? (saved.id || saved.rotulo || '') : '';
  const match = M.categoryKindMatch(spec, _sources, saved);
  const value = match && id === savedText ? match.id : id;
  const exists = groups.some(group => group.cats.some(category => category.id === value));
  const fallbackLabel = label || (match && match.id === value && match.name)
    || (saved?.id === value && saved.rotulo) || savedText || value;
  const missing = value && !exists
    ? `<option value="${esc(value)}" selected>${esc(fallbackLabel)}</option>`
    : '';
  const options = _optgroups(groups, category =>
    `<option value="${esc(category.id)}"${category.id === value ? ' selected' : ''}>${esc(category.name)}</option>`);
  return { options: `<option value=""${value ? '' : ' selected'}>${h('field.chooseCategory')}</option>` + missing + options, empty: !value };
}

/**
 * Categoria única (o aporte de um pilar) num seletor vestido de chip. A opção
 * da categoria GRAVADA leva como valor o texto gravado, não o nome vivo: é o
 * que `upgradeRefs` reusa verbatim, então abrir a página não altera nada. Vazio
 * é o chip tracejado "Escolher categoria"; referência que sumiu do orçamento
 * aparece dizendo isso.
 * @param {any} spec @param {string} texto
 */
function _chipOptions(spec, texto) {
  if (spec.categoryKind) return _categoryIdOptions(spec, texto);
  const gravado = M.getPath(_payload.values, spec.path);
  const idGravado = gravado && typeof gravado === 'object' && texto === M.toField(spec, gravado) ? gravado.id : null;
  const viva = _sources.categories.find(c => (idGravado ? c.id === idGravado : c.name === texto));
  const opcao = c => {
    const essa = viva && c.id === viva.id;
    return `<option value="${esc(essa ? texto : c.name)}"${essa ? ' selected' : ''}>${esc(c.name)}</option>`;
  };
  const orfa = texto && !viva ? `<option value="${esc(texto)}" selected>${esc(texto)} ${h('field.noLongerExists')}</option>` : '';
  const vazia = texto ? '' : `<option value="" selected>${h('field.chooseCategory')}</option>`;
  return { options: vazia + orfa + _optgroups(_categoriasPorGrupo(), opcao), empty: !texto || !viva };
}

/** @param {any} spec @param {string} comum @param {string} texto */
function _chipSelectHtml(spec, comum, texto) {
  const { options, empty } = _chipOptions(spec, texto);
  return `<select class="sel cfg-chipsel${empty ? ' cfg-chipsel--empty' : ''}" ${comum}>${options}</select>`;
}

/**
 * Lista de categorias em chips (a receita recorrente). O valor mora num campo
 * oculto com o MESMO texto que a textarea tinha — leitura e gravação não
 * mudam. Ausente mostra o default em chips tracejados; "off" mostra "Nenhuma".
 * @param {any} spec @param {string} comum @param {string} texto @returns {string}
 */
function _chipListHtml(spec, comum, texto) {
  return `<div class="cfg-chiplist" data-chiplist="${esc(spec.path)}" data-focus-for="${esc(spec.path)}" tabindex="-1">
    <input type="hidden" ${comum} value="${esc(texto)}">
    <div class="cfg-chiplist-in">${_chipListInner(spec, texto)}</div>
  </div>`;
}

/** Os chips e o "+ categoria" da lista, a partir do texto. @param {any} spec @param {string} texto */
function _chipListInner(spec, texto) {
  const estado = M.chipListState(spec, texto);
  const chips = estado.items.map(nome => `<span class="chip${estado.isDefault ? ' chip--dash' : ''}"${estado.isDefault ? ` data-tooltip="${h('field.defaultTooltip')}"` : ''}>
      ${esc(nome)}<button type="button" class="cfg-chip-x" data-chip-del="${esc(nome)}" aria-label="${esc(t('field.removeItem', { name: nome }))}">×</button></span>`).join('');
  const nenhuma = estado.off ? `<span class="cfg-note">${h('field.noRecurring')}</span>` : '';
  const options = _chipAddOptions(estado.items);
  return `${chips}${nenhuma}${options ? _chipAddHtml(spec, options) : ''}`;
}

/** @param {string[]} items */
function _chipAddOptions(items) {
  const grupos = _categoriasPorGrupo({ soReceita: true, fora: new Set(items) });
  return grupos.length ? `<option value="" selected>${h('field.addCategory')}</option>`
    + _optgroups(grupos, c => `<option value="${esc(c.name)}">${esc(c.name)}</option>`) : '';
}

/** @param {any} spec @param {string} options */
function _chipAddHtml(spec, options) {
  return `<select class="sel cfg-chipsel cfg-chipsel--add" data-chip-add aria-label="${esc(t('field.addTo', { label: spec.label }))}">${options}</select>`;
}

/**
 * Um chip saiu ou entrou: o texto oculto muda e só a lista é redesenhada.
 * @param {HTMLElement} lista @param {(spec: any, texto: string) => string} muda
 */
function _mudaChipList(lista, muda) {
  const path = lista.getAttribute('data-chiplist') || '';
  const spec = _allVars().find(v => v.path === path);
  const campo = /** @type {HTMLInputElement} */ (lista.querySelector(`[data-path="${path}"]`));
  campo.value = muda(spec, campo.value);
  const dentro = lista.querySelector('.cfg-chiplist-in');
  if (dentro) dentro.innerHTML = _chipListInner(spec, campo.value);
  /** @type {HTMLElement|null} */ (lista.querySelector('[data-chip-add]'))?.focus();
  _syncActions();
}

const PILAR_LABEL = { fixos: t('pillars.fixed'), gastoLivre: t('pillars.guiltFree') };
/** @param {'fixos'|'gastoLivre'|null} p */
const _pilarNome = p => (p ? PILAR_LABEL[p] : t('pillars.other'));

/** @param {string} path @returns {any} */
function _valorOuDefault(path) {
  const valor = M.getPath(_payload.values, path);
  if (valor !== undefined) return valor;
  return _allVars().find(v => v.path === path)?.default;
}

/** O quadro de pilares como está na cópia de trabalho. */
function _pillarBoard() {
  return M.buildPillarBoard(_sources, {
    fixos: _valorOuDefault('categorias.fixos'),
    gastoLivre: _valorOuDefault('categorias.gastoLivre'),
    transferencia: _valorOuDefault('categorias.transferencia'),
  });
}

/**
 * Quadro de pilares, por PILAR: um bloco para Fixos, um para Gasto livre e um
 * para Outros, cada um com as categorias em chips. Dentro do bloco, os chips
 * vêm agrupados pelo grupo do orçamento, com o nome do grupo antes — clicar no
 * nome leva o grupo inteiro. A cor é a da entidade (`--seg-fixos`,
 * `--seg-guilt`), sempre com o nome do pilar no título, no tooltip e no nome
 * acessível: cor nunca fala sozinha.
 * @returns {string}
 */
function _pillarBoardHtml() {
  const board = _pillarBoard();
  const blocos = M.pillarSections(board).map(secao => {
    const nomePilar = _pilarNome(secao.pillar);
    const grupos = secao.groups.map(g => {
      const inteiro = board.groups.find(x => x.id === g.id);
      const comum = inteiro ? M.groupPillar(inteiro) : undefined;
      const dicaGrupo = comum === undefined
        ? t('pillars.splitGroup', { group: g.name })
        : t(comum ? 'pillars.wholeAssignedGroup' : 'pillars.wholeGroup', { pillar: _pilarNome(comum) });
      const chips = g.cats.map(c => `<button type="button" class="chip chip--btn cfg-pchip cfg-pchip--${c.pillar || 'outros'}"
          data-pcat="${esc(c.id)}" aria-label="${esc(t('pillars.categoryAction', { name: c.name, pillar: nomePilar }))}"
          data-tooltip="${esc(t('pillars.categoryTooltip', { pillar: nomePilar }))}">${esc(c.name)}</button>`).join('');
      return `<span class="cfg-pcluster">
        <button type="button" class="cfg-pgroup-name trunc" data-pgroup="${esc(g.id)}"
          data-tooltip="${esc(dicaGrupo)}" aria-label="${esc(t('pillars.groupAction', { group: g.name, instruction: dicaGrupo }))}">${esc(g.name)}${g.whole ? '' : h('pillars.partial')}</button>
        ${chips}</span>`;
    }).join('');
    const ponto = secao.pillar
      ? `<span class="cfg-pdot cfg-pdot--${secao.pillar}" aria-hidden="true"></span>` : '';
    return `<div class="cfg-psec cfg-psec--${secao.pillar || 'outros'}">
      <p class="cfg-psec-hd">${ponto}${esc(nomePilar)}<span class="cfg-psec-n">${secao.count}</span></p>
      <div class="cfg-pchips">${grupos || `<span class="cfg-note">${h('field.noCategories')}</span>`}</div>
    </div>`;
  }).join('');
  const fora = [...board.outside.fixos.map(r => [r, t('pillars.fixed')]), ...board.outside.gastoLivre.map(r => [r, t('pillars.guiltFree')])];
  const notaFora = fora.length
    ? `<p class="cfg-note">${h('pillars.outside', { count: fora.length, items: fora
      .map(([r, p]) => `"${typeof r === 'string' ? r : (r.rotulo || r.id)}" (${p})`).join(', ') })}</p>` : '';
  const vazio = board.groups.length ? '' : emptyState(t('pillars.empty'));
  return `<div class="cfg-board" data-focus-for="categorias.fixos categorias.gastoLivre" tabindex="-1">
    <p class="cfg-note">${h('pillars.instructions')}</p>
    ${vazio || blocos}
    ${notaFora}${_notaDeReferencia({ path: 'categorias.fixos' })}${_notaDeReferencia({ path: 'categorias.gastoLivre' })}
  </div>`;
}

/**
 * Um clique no quadro: grava as duas listas na cópia de trabalho e redesenha
 * só o quadro, devolvendo o foco ao chip clicado.
 * @param {HTMLElement} alvo
 */
function _onBoardClick(alvo) {
  const catId = alvo.getAttribute('data-pcat') || undefined;
  const groupId = alvo.getAttribute('data-pgroup') || undefined;
  const anterior = { fixos: _valorOuDefault('categorias.fixos'), gastoLivre: _valorOuDefault('categorias.gastoLivre') };
  const refs = M.pillarBoardToRefs(M.clickPillar(_pillarBoard(), { catId, groupId }), anterior);
  M.setPath(_payload.values, 'categorias.fixos', refs.fixos);
  M.setPath(_payload.values, 'categorias.gastoLivre', refs.gastoLivre);
  const quadro = _form.querySelector('.cfg-board');
  if (quadro) quadro.outerHTML = _pillarBoardHtml();
  const seletor = catId ? `[data-pcat="${catId}"]` : `[data-pgroup="${groupId}"]`;
  /** @type {HTMLElement|null} */ (_form.querySelector(seletor))?.focus();
  _syncActions();
}

/** @param {string} id @param {string} label @returns {string} */
function _channelHeaderHtml(id, label) {
  return `<span class="cfg-mx-c cfg-mx-head" data-channel-column="${id}">${esc(label)}
    <button type="button" class="cfg-channel-help" data-channel-help="${id}" data-svc="${id}"
      aria-label="${h('channels.configureBelow')}" data-tooltip="${h('channels.configureBelow')}">${h('channels.notConfigured')}</button></span>`;
}

/**
 * Matriz de canais: uma linha por relatório, E-mail × Pushover. As duas
 * marcadas valem `both`; nenhuma, `off`. Relatório não sai por Pushover: a
 * célula dele é um traço, não uma caixa que desligaria o relatório calada.
 * @param {any[]} vars @returns {string}
 */
function _channelMatrixHtml(vars) {
  const semPushover = `<span class="cfg-mx-c cfg-mx-na" data-channel-column="pushover" data-tooltip="${h('channels.emailOnly')}">
      <span aria-hidden="true">—</span><span class="sr-only">${h('channels.noPushover')}</span></span>`;
  const linhas = vars.map(spec => {
    const caixas = M.channelChecks(spec, M.getPath(_payload.values, spec.path));
    /** @param {'email'|'pushover'} canal @param {string} nome */
    const caixa = (canal, nome) => `<span class="cfg-mx-c" data-channel-column="${canal}"><label class="cfg-check">
        <input type="checkbox" data-channel-path="${esc(spec.path)}" data-channel="${canal}"${canal === 'email' ? ` data-focus-for="${esc(spec.path)}"` : ''}
          aria-label="${h('channels.deliveryLabel', { report: spec.label, channel: nome })}"${caixas[canal] ? ' checked' : ''}></label></span>`;
    return `<div class="dtable-row">
      <span class="cfg-mx-lbl"><span class="trunc">${esc(spec.label)}</span>${spec.hint ? infoIcon(spec.hint, t('field.about', { label: spec.label })) : ''}</span>
      <span class="cell-drop cfg-mx-when trunc">${esc(spec.when || '')}</span>
      ${caixa('email', t('channels.emailName'))}${M.offersPushover(spec) ? caixa('pushover', 'Pushover') : semPushover}
    </div>`;
  }).join('');
  return `<p class="cfg-note cfg-mx-note" data-channel-missing-note hidden></p>
    <div class="dtable cfg-mx" style="--cols: minmax(0, 1fr) minmax(0, 9.5rem) 4.5rem 4.5rem; --cols-sm: minmax(0, 1fr) 4.5rem 4.5rem">
    <div class="dtable-hd"><span>${h('channels.report')}</span><span class="cell-drop">${h('channels.when')}</span>${_channelHeaderHtml('email', t('channels.email'))}${_channelHeaderHtml('pushover', 'Pushover')}</div>
    ${linhas}
  </div>${vars.some(spec => spec.path === 'notify.annual')
    ? `<button type="button" class="btn btn--ghost" data-send-annual>${h('channels.sendAnnual')}</button>` : ''}`;
}

/**
 * Seletor de modelo de LLM: só a lista viva da conta, sem campo de digitação.
 * O invólucro `data-llm-field` é o que `_refreshLlmModels` troca quando a lista
 * chega.
 * @param {any} spec @param {string} current @returns {string}
 */
function _llmModelControl(spec, current) {
  const id = `cfg-f-${spec.path.replace(/\./g, '-')}`;
  const lista = _llmModels[spec.llmProvider];
  const view = M.llmModelOptions(lista, current, { defaultModel: spec.default || '' });
  const nota = view.note
    ? `<p class="cfg-note${view.warn ? ' cfg-note--warn' : ''}">${esc(view.note)}</p>` : '';
  // Servidor local: a lista é sugestão, nunca uma jaula — o modelo pode não
  // estar em `GET /models` (ou o endpoint nem existir). Texto com datalist.
  if (spec.llmProvider === 'custom') {
    const sugestoes = (lista?.available ? lista.models : [])
      .map(m => `<option value="${esc(m.id)}"></option>`).join('');
    return `<div class="cfg-llm" data-llm-field="${esc(spec.path)}">`
      + `<input class="cfg-input" id="${id}" data-path="${esc(spec.path)}" value="${esc(current)}"
          list="${id}-opts" placeholder="llama3" autocomplete="off">`
      + `<datalist id="${id}-opts">${sugestoes}</datalist>${nota}</div>`;
  }
  const opcoes = view.options.map(o =>
    `<option value="${esc(o.value)}"${o.selected ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
  return `<div class="cfg-llm" data-llm-field="${esc(spec.path)}">`
    + `<select class="cfg-input sel" id="${id}" data-path="${esc(spec.path)}">${opcoes}</select>${nota}</div>`;
}

/**
 * Busca as listas dos dois provedores e troca só os quatro seletores, mantendo
 * o que estiver escolhido na tela — um re-render inteiro apagaria edições não
 * salvas. Manda o rascunho do formulário (inclusive a chave digitada), para o
 * daemon listar antes do primeiro save; nada é persistido e a chave não volta.
 * Falha de rede vira a nota do campo, nunca erro da página.
 */
async function _refreshLlmModels() {
  if (!_form) return;
  const gen = ++_llmGen;
  const doc = _readForm();
  const buscar = provider => apiFetch('/api/config/llm-models', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, llm: doc.llm }),
  }).then(r => r ? r.json() : { available: false, models: [], error: t('models.unavailable') })
    .catch(() => ({ available: false, models: [], error: t('models.unavailable') }));
  const ids = _llmProvidersInUse(doc);
  const listas = await Promise.all(ids.map(buscar));
  // Resposta de uma consulta que já foi superada (chave nova digitada) ou da
  // página que já foi desmontada: não toca em modelos, estado nem DOM.
  if (gen !== _llmGen || !_form) return;
  ids.forEach((id, i) => { _llmModels[id] = listas[i]; });
  // A prova da IA é a lista: a faixa de estado estava em "verificando".
  if (_state) { _renderState(); _renderConnStatuses(); }
  for (const spec of _allVars().filter(v => v.dataSource === 'llmModels' && ids.includes(v.llmProvider))) {
    const caixa = document.querySelector(`[data-llm-field="${spec.path}"]`);
    const campo = caixa
      && /** @type {HTMLInputElement|HTMLSelectElement|null} */ (caixa.querySelector('select, input'));
    if (!caixa || !campo) continue;
    caixa.outerHTML = _llmModelControl(spec, campo.value);
  }
}

/** Provedores cujos campos a tela mostra agora: o principal e a reserva. */
function _llmProvidersInUse(doc = _payload?.values || {}) {
  const ids = [M.getPath(doc, 'llm.provider') || 'anthropic', M.getPath(doc, 'llm.backupProvider') || ''];
  return [...new Set(ids)].filter(id => ['anthropic', 'openai', 'deepseek', 'custom'].includes(id));
}

/** Chave/URL digitada: a lista de modelos daquele provedor precisa ser refeita.
 * @param {HTMLElement} alvo @returns {boolean} */
function _isLlmCredentialField(alvo) {
  return /^llm\.(anthropic|openai|deepseek|custom)\.(apiKey|baseUrl)$/.test(alvo.getAttribute?.('data-path') || '');
}

/** Digitar a chave não dispara uma consulta por tecla: espera a pausa.
 * @type {ReturnType<typeof setTimeout>|undefined} */
let _llmModelsTimer;

/** Geração da consulta de modelos: só a última aplica a resposta; o teardown a invalida. */
let _llmGen = 0;

/**
 * Aviso de referência órfã: a categoria/grupo foi apagada no app do Actual e a
 * configuração ainda aponta para o ID dela.
 *
 * Vale uma nota e NÃO um erro de configuração: erro põe o daemon em
 * `setupNeeded` e pausa os ticks, o que seria desproporcional — o resto do
 * orçamento continua utilizável, só aquele item saiu do balde. É a mesma
 * separação de `accounts-check.js`, que denuncia sem derrubar o tick.
 * @param {any} spec @returns {string}
 */
function _notaDeReferencia(spec) {
  const problemas = (_payload.categoryIssues || []).filter(item => item.path === spec.path);
  if (problemas.length === 0) return '';
  const nomes = problemas.map(item => `"${item.rotulo || item.id}"`).join(', ');
  return `<p class="cfg-note cfg-note--warn" data-orphan-reference>${h('field.orphanReference', { names: nomes })}</p>`;
}

/**
 * `<datalist>` com o que existe no orçamento, para o campo virar escolha em vez
 * de digitação. Digitar era a origem de metade dos problemas desta migração:
 * emoji, espaço a mais, acento trocado — e a lista não casava, em silêncio.
 * @param {any} spec @returns {string}
 */
function _datalistFor(spec) {
  const options = _datalistOptions(spec);
  return options ? `<datalist id="${esc(spec.path)}-opts">${options}</datalist>` : '';
}

/** @param {any} spec */
function _datalistOptions(spec) {
  // `dataSource` vem do orçamento vivo.
  const itens = !spec.dataSource || !_sources.available ? []
      : spec.dataSource === 'categoryList' ? _sources.categories.map(c => c.name)
        : spec.dataSource === 'groupList' ? _sources.groups.map(g => g.name)
          : spec.dataSource === 'accountList' || spec.dataSource === 'accountPairs' ? _sources.accounts.map(a => a.name)
            : [];
  return [...new Set(itens)].map(i => `<option value="${esc(i)}"></option>`).join('');
}

/** Rótulos localizados dos provedores, para o cabeçalho de cada grupo. */
function _providerLabels() {
  const spec = _allVars().find(v => v.path === 'llm.provider');
  return Object.fromEntries((spec?.choices || []).filter(Boolean)
    .map(id => [id, spec?.choiceLabels?.[id] || id]));
}

/**
 * Linhas de campos, com os provedores de LLM agrupados sob o nome deles. Só os
 * grupos visíveis entram: escolher o principal esconde os campos dos demais, e
 * as chaves salvas continuam no arquivo.
 * @param {any[]} vars @returns {string}
 */
function _varsHtml(vars, advanced = false) {
  const soltos = vars.filter(v => !v.group);
  const grupos = M.fieldGroups(vars, _providerLabels());
  return `<div class="cfg-rows">${soltos.map(_fieldHtml).join('')}</div>`
    + grupos.map(g => `<div class="cfg-llm-group"${advanced ? ' data-llm-group-advanced' : ` data-llm-group="${esc(g.id)}"`}>
        <h3 class="cfg-llm-group-title">${esc(g.label)}</h3>
        <div class="cfg-rows">${g.vars.map(_fieldHtml).join('')}</div></div>`).join('');
}

/**
 * Uma linha do resultado. Com principal e reserva, cada um leva o seu rótulo —
 * provedor, modelo, motivo e latência já vêm no texto do servidor.
 * @param {any} item @param {boolean} comRotulo @returns {string}
 */
function _llmProbeLine(item, comRotulo) {
  const texto = item.message || item.error || t('errors.update');
  const rotulo = item.role === 'backup' ? 'llmProbe.backup' : 'llmProbe.primary';
  return `${comRotulo ? `<strong>${esc(t(rotulo))}</strong>: ` : ''}${esc(texto)}`;
}

/**
 * Identidade do que foi testado para um provedor: os campos dele (chave, URL,
 * modelo) e a escolha de principal/reserva. A prova só vale enquanto a
 * assinatura não mudar — reset e reload trocam a configuração por baixo.
 * @param {any} doc @param {string} id @returns {string}
 */
function _llmProbeSignature(doc, id) {
  const llm = doc?.llm || {};
  return JSON.stringify([llm.provider || '', llm.backupProvider || '', llm[id] || null]);
}

/** Provedor dono de um campo `llm.<id>...`, ou '' para a escolha de
 * principal/reserva (que invalida todos).
 * @param {string} path @returns {string} */
function _llmFieldProvider(path) {
  const m = /^llm\.([a-z]+)\./.exec(path);
  return m && m[1] in _llmProbeRev ? m[1] : '';
}

/**
 * Descarta a prova de um provedor (ou de todos) e invalida respostas ainda no
 * ar: o resultado pertence à configuração que foi enviada, não à de agora.
 * @param {string} [id]
 */
function _invalidateLlmProbe(id) {
  if (id && id in _llmProbeRev) {
    delete _llmProbe[id];
    _llmProbeRev[id] += 1;
    return;
  }
  _llmProbe = {};
  for (const chave of Object.keys(_llmProbeRev)) _llmProbeRev[chave] += 1;
}

/**
 * Teste de conexão com o que está na tela (inclusive valores ainda não salvos).
 * O servidor mescla com o que está gravado e responde um resultado por provedor
 * — principal e, quando escolhida, reserva —; a chave nunca volta.
 * @param {HTMLButtonElement} botao
 */
async function _testLlmConnection(botao) {
  const caixa = botao.closest('[data-q="llm"]');
  const resultado = /** @type {HTMLElement|null} */ (caixa?.querySelector('[data-llm-test-result]'));
  const doc = _readForm();
  const provas = Object.fromEntries(Object.keys(_llmProbeRev).map(id =>
    [id, { rev: _llmProbeRev[id], config: _llmProbeSignature(doc, id) }]));
  botao.disabled = true;
  if (resultado) {
    resultado.textContent = t('llmProbe.testing');
    resultado.classList.remove('cfg-note--warn', 'cfg-note--ok');
  }
  try {
    const r = await apiFetch('/api/config/llm-test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: M.getPath(doc, 'llm.provider'), llm: doc.llm }),
    });
    if (!r) return;
    const data = await r.json();
    // A rota recusa o rascunho antes de falar com o provedor (URL inválida, por
    // exemplo): não há `provider` nem `results`, e o motivo — já localizado —
    // é o que a faixa mostra. Sem isto o filtro descartaria o item e voltaria à dica.
    if (!r.ok) {
      if (resultado) {
        resultado.textContent = data?.error || t('errors.updateDetail', { detail: data?.code || r.status });
        resultado.classList.remove('cfg-note--ok');
        resultado.classList.add('cfg-note--warn');
      }
      return;
    }
    const results = Array.isArray(data.results) && data.results.length ? data.results : [data];
    // A resposta só vale para a configuração que ainda está na tela; cada
    // provedor é conferido sozinho (editar a reserva não apaga o principal).
    const atual = _readForm();
    const aceitos = results.filter(item => {
      const prova = item.provider && provas[item.provider];
      if (!prova || prova.rev !== _llmProbeRev[item.provider]) return false;
      return prova.config === _llmProbeSignature(atual, item.provider);
    });
    for (const item of aceitos) {
      _llmProbe[item.provider] = { ok: Boolean(item.ok), model: item.model, error: item.message || item.error };
    }
    if (resultado) {
      if (!aceitos.length) {
        resultado.textContent = t('llmProbe.hint');
        resultado.classList.remove('cfg-note--warn', 'cfg-note--ok');
      } else {
        resultado.innerHTML = aceitos
          .map(item => `<span class="cfg-llm-test-line" data-llm-test-item="${esc(item.role || 'primary')}">`
            + `${_llmProbeLine(item, results.length > 1)}</span>`).join('');
        resultado.classList.toggle('cfg-note--warn', aceitos.some(item => !item.ok));
        resultado.classList.toggle('cfg-note--ok', aceitos.every(item => item.ok));
      }
    }
    // O status "IA" mostra o principal e a reserva, cada um com o seu estado.
    _renderState();
    _renderConnStatuses();
  } catch (e) {
    if (resultado) {
      resultado.textContent = t('errors.updateDetail', { detail: e && e.message ? e.message : String(e) });
      resultado.classList.add('cfg-note--warn');
    }
  } finally {
    botao.disabled = false;
  }
}

/** @param {any} spec @returns {string} */
function _fieldHtml(spec) {
  if (spec.type === 'accounts') return _contasHtml(spec);
  const erros = _erros.get(spec.path) || [];
  const id = `cfg-f-${spec.path.replace(/\./g, '-')}`;
  const { tooltip, inline } = M.hintDestinos(spec, { secretSet: !!_payload.secrets[spec.path] });
  // Arranjo não cabe na coluna de controle: textarea de lista e o editor de
  // contas rompem a grade e ocupam a largura inteira, abaixo do rótulo.
  const larga = spec.type === 'list' || spec.type === 'pairs' || spec.type === 'categoryPairs';
  // Interruptor fica na mesma linha do rótulo em qualquer largura: empilhado,
  // um controle de 38px sozinho numa linha parece solto do que ele liga.
  const interruptor = spec.type === 'boolean' || spec.control === 'switch';
  // Slider é uma linha só: rótulo curto | trilho | valor. O rótulo inteiro fica
  // no nome acessível do próprio controle.
  const slider = spec.control === 'slider';
  const chip = spec.control === 'chip' && _sources.available;
  // A lista em chips não repete o rótulo: o título do cartão já é a pergunta.
  const chipList = spec.control === 'chipList' && _sources.available;
  const modo = chipList ? ' cfg-row--wide cfg-row--bare' : larga ? ' cfg-row--wide' : interruptor ? ' cfg-row--switch' : slider ? ' cfg-row--slider'
    : chip ? ' cfg-row--chip' : '';

  return `<div class="cfg-row${modo}${erros.length ? ' cfg-row--bad' : ''}">
    <div class="cfg-row-lbl"${chipList ? ' hidden' : ''}>
      <label class="cfg-label" for="${id}">${esc(((slider || chip) && spec.controlLabel) || spec.label || spec.path)}${spec.required ? `<span class="cfg-req" aria-label="${h('field.required')}">*</span>` : ''}</label>
      ${tooltip ? infoIcon(tooltip, t('field.about', { label: spec.label || spec.path })) : ''}
      ${spec.caption ? `<span class="cfg-caption">${esc(spec.caption)}</span>` : ''}
    </div>
    <div class="cfg-row-ctl">
      ${_fieldControl(spec)}
      ${spec.path === 'plano.safetyMargin' ? `<p class="cfg-note" data-margin-hint hidden>${h('manualMarginHint')}</p>` : ''}
      ${inline.map(n => `<p class="cfg-note${n.warn ? ' cfg-note--warn' : ''}"${spec.control === 'chipList' ? ` data-chip-list-note${chipList ? ' hidden' : ''}` : ''}>${esc(n.texto)}</p>`).join('')}
      ${erros.map(m => `<p class="cfg-err">${esc(m)}</p>`).join('')}
    </div>
  </div>`;
}

/**
 * Rodapé da lista: as contas do orçamento que ainda não estão configuradas. A
 * linha fechada diz quantas são; "Adicionar" abre a lista, e cada conta entra
 * sozinha, com o papel sugerido — "todas de uma vez" incluiria à força a conta
 * que você decidiu deixar de fora, e ela voltaria aqui a cada abertura.
 * @param {any[]} pending @param {any[]} [contas] @returns {string}
 */
function _pendingAccountsHtml(pending, contas = []) {
  const naCopia = new Set((contas || []).map(c => c && c.id).filter(Boolean));
  const restantes = (pending || []).filter(a => !naCopia.has(a.id));
  if (!restantes.length) return '';
  const linhas = restantes.map(a => {
    const papel = PAPEL_CHIP[a.papelSugerido] || PAPEL_CHIP.corrente;
    return `<div class="cfg-pending-row">
      <span class="trunc">${esc(a.name)}</span>
      <span class="chip chip--dash">${esc(papel)}</span>
      <button type="button" class="btn btn--ghost cfg-pending-add" data-pending-add="${esc(a.id)}"
        data-pending-name="${esc(a.name)}" data-pending-papel="${esc(a.papelSugerido)}"
        data-pending-pluggy="${a.pluggySugerido ? '1' : ''}">${h('actions.add')}</button>
    </div>`;
  }).join('');
  const n = restantes.length;
  return `<details class="cfg-pending" id="cfg-pending" data-dobra="configuracao.contas-pendentes" data-dobra-padrao="fechado">
    <summary class="cfg-pending-sum"><span class="cfg-pending-n">${h('accounts.pending', { count: n })}</span>
      <span class="btn btn--ghost cfg-pending-open" aria-hidden="true">${h('actions.add')}</span></summary>
    <div class="cfg-pending-list">${linhas}</div>
  </details>`;
}

const RECONNECT_STATES = new Set(M.RECONNECT_STATES);
const AUTHORIZE_STATES = new Set(M.AUTHORIZE_STATES);

/**
 * Ação de uma linha de consentimento (decidida pelo modelo). Autorização a renovar
 * e "aguardando você" abrem o widget em modo de atualização, com o link antigo como
 * alternativa; os demais estados seguem para o Passport ou o dashboard, porque
 * reconectar no Passport não cria a autorização da APLICAÇÃO.
 * @param {any} c @returns {{buttons: string, note: string}}
 */
function _consentActionHtml(c) {
  const acao = M.consentAction(c);
  if (!acao) return { buttons: '', note: '' };
  const nota = c.state === 'waiting-user-input'
    ? h('consent.waitingNote', { institution: c.institutionName })
    : c.state === 'error' ? h('consent.authorizeNote', { institution: c.institutionName })
      : AUTHORIZE_STATES.has(c.state)
        ? h('consent.renewNote', { institution: c.institutionName, date: _consentDay(c.authorizationExpiresAt) }) : '';
  const note = nota ? `<p class="cfg-note cfg-consent-note">${nota}</p>` : '';
  if (acao.kind === 'link') {
    return { buttons: `<a class="btn" href="${esc(acao.href)}" target="_blank" rel="noopener">${esc(acao.label)}</a>`, note };
  }
  return {
    buttons: `<button type="button" class="btn" data-pluggy-update="${esc(acao.itemId)}"${_pluggyBusy ? ' disabled' : ''}>${esc(acao.label)}</button>`
      + `<a class="cfg-consent-alt" href="${esc(acao.alt.href)}" target="_blank" rel="noopener">${esc(acao.alt.label)}</a>`,
    note,
  };
}

/** @param {string|null|undefined} iso @returns {string} */
function _consentDay(iso) {
  return iso ? fmtDateFull(iso.slice(0, 10)) : '—';
}

/** Produtos que a última atualização não trouxe, com a data do dado que ficou. @param {any} c @returns {string} */
function _consentStaleHtml(c) {
  return (c.staleProducts || []).map(entry => {
    const product = M.CONSENT_PRODUCT_LABEL[entry.product] || entry.product;
    return `<p class="cfg-note cfg-consent-note">${entry.lastUpdatedAt
      ? h('consent.staleNote', { product, date: fmtDateTime(entry.lastUpdatedAt) })
      : h('consent.staleNoteUnknown', { product })}</p>`;
  }).join('');
}

/** Rótulo do tipo da conta Pluggy; tipo desconhecido aparece como veio. @param {string} type @returns {string} */
function _accountTypeLabel(type) {
  const chave = `connect.accountType.${type}`;
  const texto = t(chave);
  return texto === chave ? type : texto;
}

/** @param {any} linha @returns {string} */
function _connectionSummaryHtml(linha) {
  const contas = linha.accountCount === null ? h('connect.accountsUnknown') : h('connect.accountsCount', { count: linha.accountCount });
  const instituicoes = linha.institutions.length > 1 ? `${esc(linha.institutions.join(', '))} · ` : '';
  return `<span class="cfg-note">${instituicoes}${contas}</span>`;
}

/** @param {any} linha @returns {string} */
function _connectionRowHtml(linha) {
  const c = linha.consent;
  const tom = !c ? 'mute' : c.state === 'connected' ? 'ok'
    : RECONNECT_STATES.has(c.state) ? 'bad' : AUTHORIZE_STATES.has(c.state) ? 'warn' : 'mute';
  const estado = c ? esc(M.CONSENT_STATE_LABEL[c.state] || c.state) : h('connect.stateUnknown');
  const id = esc(linha.itemId);
  const desligado = _pluggyBusy ? ' disabled' : '';
  const acao = c ? _consentActionHtml(c) : { buttons: '', note: '' };
  return `
    <div class="cfg-consent-row" data-pluggy-item="${id}">
      <span class="trunc"><strong>${esc(linha.name)}</strong> ${_connectionSummaryHtml(linha)}</span>
      <span class="pill pill--${tom}">${estado}</span>
      <span class="cfg-consent-actions">
        <button type="button" class="btn btn--ghost" data-pluggy-alias="${id}"${desligado}>${h(linha.alias ? 'connect.editAlias' : 'connect.alias')}</button>
        <button type="button" class="btn" data-pluggy-link="${id}"${desligado}>${h('connect.link')}</button>
        ${acao.buttons}
        ${linha.removable ? `<button type="button" class="btn btn--ghost" data-pluggy-remove="${id}"${desligado}>${h('connect.remove')}</button>` : ''}
      </span>
      ${acao.note}${c ? _consentStaleHtml(c) : ''}
    </div>`;
}

/** Lista própria do Actual+: todos os itens, com ou sem leitura de consentimento. @returns {string} */
function _consentRowsHtml() {
  const linhas = M.connectionRows(_payload.pluggyConexoes, _payload.consentHealth);
  if (!linhas.length) return '';
  return `<h3 class="cfg-subtitle">${h('connect.listTitle')}</h3>${linhas.map(_connectionRowHtml).join('')}`;
}

// ─── Conexões Pluggy do Actual+ (widget Pluggy Connect, lista própria, vínculo de contas) ─────────

/** SDK fixo na versão testada, com SRI: a CSP da página libera só este CDN. */
const PLUGGY_SDK_URL = 'https://cdn.pluggy.ai/pluggy-connect/v2.11.0/pluggy-connect.js';
const PLUGGY_SDK_SRI = 'sha384-rDtJqPxBmZdyFCZ0p2es0NV3LAJtP1T7bhxJEKTYrz1QNNQVeOjf1AJX46jG6GDh';
/** O widget do plano pessoal só oferece o conector MeuPluggy; um item dele pode trazer vários bancos. */
const MEUPLUGGY_CONNECTOR_ID = 200;
let _pluggyBusy = false;
/** Mensagem do último pedido ao widget. @type {{text: string, tone: 'error'|'ok'}|null} */
let _pluggyMessage = null;

/** @returns {boolean} */
function _pluggyHasCredentials() {
  return Boolean(_payload?.values?.pluggy?.clientId && _payload?.secrets?.['pluggy.clientSecret']);
}

/** @returns {string} */
function _pluggyConnectHtml() {
  const semItens = !_payload.pluggyConexoes?.length;
  const pronto = _pluggyHasCredentials();
  const classe = semItens && pronto ? 'btn btn--primary' : 'btn btn--ghost';
  const nota = !pronto ? h('connect.needsCredentials') : semItens ? h('connect.emptyNote') : h('connect.note');
  const msg = _pluggyMessage
    ? `<p class="cfg-note cfg-connect-msg cfg-connect-msg--${_pluggyMessage.tone}" role="${_pluggyMessage.tone === 'error' ? 'alert' : 'status'}" data-pluggy-message>${esc(_pluggyMessage.text)}</p>`
    : '<p class="cfg-note" role="status" data-pluggy-message></p>';
  return `<div class="cfg-connect">
    <button type="button" class="${classe}" data-pluggy-connect${pronto && !_pluggyBusy ? '' : ' disabled'}>${h(_pluggyBusy ? 'connect.opening' : 'connect.button')}</button>
    <p class="cfg-note" data-pluggy-connect-note>${nota}</p>${msg}
  </div>`;
}

/** @returns {string} */
function _consentHealthHtml() {
  return `<div class="cfg-consent" id="cfg-pluggy-panel">${_pluggyConnectHtml()}${_consentRowsHtml()}</div>`;
}

function _renderPluggyPanel() {
  const painel = document.getElementById('cfg-pluggy-panel');
  if (painel) painel.outerHTML = _consentHealthHtml();
}

/** @param {string} text @param {'error'|'ok'} [tone] */
function _pluggyNotify(text, tone = 'error') {
  _pluggyMessage = { text, tone };
  _pluggyBusy = false;
  _renderPluggyPanel();
}

/** @returns {Promise<void>} */
function _loadPluggySdk() {
  if (/** @type {any} */ (window).PluggyConnect) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = PLUGGY_SDK_URL;
    script.integrity = PLUGGY_SDK_SRI;
    script.crossOrigin = 'anonymous';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(t('connect.sdkFailed')));
    document.head.append(script);
  });
}

/** Relê a lista de conexões e o consentimento no servidor. */
async function _pluggyReloadLists() {
  const cfg = await (await apiFetch('/api/config'))?.json();
  if (cfg?.consentHealth) _payload.consentHealth = cfg.consentHealth;
  if (cfg?.pluggyConexoes) _payload.pluggyConexoes = cfg.pluggyConexoes;
  return cfg;
}

/**
 * Leva à linha de base e à cópia de trabalho o que o servidor gravou fora do formulário: sem
 * isso o próximo "Salvar" reenviaria o documento antigo e desfaria a gravação. Em `itemIds`
 * entra só a diferença, para não apagar o que foi digitado na lista e não salvo.
 * @param {{adicionado?: string, removido?: string, vinculos?: Record<string, string>}} gravado
 */
function _pluggyAdopt({ adicionado, removido, vinculos }) {
  if (vinculos) {
    for (const doc of [_original, _payload.values]) M.setPath(doc, 'pluggy.vinculos', { ...vinculos });
  }
  if (removido) _pluggyUnlinkInvestments(removido);
  const id = adicionado || removido;
  if (!id) return;
  const spec = _allVars().find(v => v.path === 'pluggy.itemIds');
  const campo = /** @type {HTMLTextAreaElement|null} */ (_form.querySelector('[data-path="pluggy.itemIds"]'));
  const base = M.getPath(_original, 'pluggy.itemIds') || [];
  // Já estava na base: o servidor não acrescentou nada, e uma retirada não salva continua.
  if (adicionado && base.includes(id)) return;
  const aplicar = (/** @type {string[]} */ lista) => (removido
    ? lista.filter(x => x !== id) : [...lista.filter(x => x !== id), id]);
  const rascunho = campo ? M.fromField(spec, campo.value) : M.getPath(_payload.values, 'pluggy.itemIds');
  const novo = aplicar(rascunho || []);
  M.setPath(_original, 'pluggy.itemIds', aplicar(base));
  M.setPath(_payload.values, 'pluggy.itemIds', novo);
  if (campo) campo.value = M.toField(spec, novo);
}

/**
 * O servidor tira o item removido de `contas[].investimentoItemIds`; a tela faz o mesmo, só
 * nesse campo, para não perder edição de conta não salva.
 * @param {string} itemId
 */
function _pluggyUnlinkInvestments(itemId) {
  for (const doc of [_original, _payload.values]) {
    for (const conta of M.getPath(doc, 'contas') || []) {
      if (!conta.investimentoItemIds?.includes(itemId)) continue;
      conta.investimentoItemIds = conta.investimentoItemIds.filter((/** @type {string} */ id) => id !== itemId);
    }
  }
}

/**
 * Envia o item do widget ao daemon (valida na Pluggy e grava na lista do Actual+) e
 * atualiza a lista. Conexão nova abre a janela de vínculo; renovação, não.
 * @param {string} itemId @param {boolean} atualizacao
 */
async function _pluggyRegister(itemId, atualizacao) {
  try {
    const r = await apiFetch('/api/pluggy/itens', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemId }),
    });
    if (!r) return;
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || t('connect.errorGeneric'));
    _pluggyAdopt({ adicionado: itemId });
    await _pluggyReloadLists();
    _renderState();
    _syncActions();
    if (atualizacao) { _pluggyNotify(t('connect.updated'), 'ok'); return; }
    _pluggyMessage = null; _pluggyBusy = false; _renderPluggyPanel();
    await _pluggyOpenLinkWindow(itemId);
  } catch (e) {
    _pluggyNotify(e instanceof Error ? e.message : t('connect.errorGeneric'));
  }
}

/**
 * Pede o connect token e abre o widget. `itemId` ausente: nova conexão restrita ao
 * MeuPluggy; presente: atualização daquele item.
 * @param {string|null} itemId
 */
async function _pluggyOpenWidget(itemId) {
  if (_pluggyBusy) return;
  _pluggyBusy = true;
  _pluggyMessage = null;
  _renderPluggyPanel();
  try {
    const r = await apiFetch('/api/pluggy/connect-token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(itemId ? { itemId } : {}),
    });
    if (!r) { _pluggyBusy = false; return; }
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || t('connect.errorGeneric'));
    await _loadPluggySdk();
    let encerrado = false;
    const encerra = () => { if (encerrado) return false; encerrado = true; return true; };
    const widget = new /** @type {any} */ (window).PluggyConnect({
      connectToken: data.accessToken,
      includeSandbox: false,
      ...(itemId ? { updateItem: itemId } : { connectorIds: [MEUPLUGGY_CONNECTOR_ID] }),
      onSuccess: (/** @type {any} */ dados) => {
        if (!encerra()) return;
        const id = dados?.item?.id;
        if (typeof id === 'string' && id) void _pluggyRegister(id, Boolean(itemId));
        else _pluggyNotify(t('connect.errorGeneric'));
      },
      onError: (/** @type {any} */ erro) => { if (encerra()) _pluggyNotify(t(M.connectErrorKey(erro))); },
      onClose: () => { if (encerra()) _pluggyNotify(t('connect.cancelled')); },
    });
    widget.init();
  } catch (e) {
    _pluggyNotify(e instanceof Error ? e.message : t('connect.errorGeneric'));
  }
}

/** Tira o item da lista do Actual+ depois de confirmar; a conexão na Pluggy fica como está. @param {string} itemId */
async function _pluggyRemove(itemId) {
  const linha = (_payload.pluggyConexoes || []).find((/** @type {any} */ c) => c.itemId === itemId);
  const ok = await _confirmOnce(`pluggy-remove-${itemId}`, {
    title: t('connect.removeTitle'),
    body: t(linha?.grouped ? 'connect.removeGroupedBody' : 'connect.removeBody',
      { institution: M.connectionName(linha) || itemId }),
    confirmLabel: t('connect.remove'), cancelLabel: Locale.t('actions.cancel'), danger: true,
  });
  if (!ok) return;
  try {
    const r = await apiFetch('/api/pluggy/itens/remover', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemId }),
    });
    if (!r) return;
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || t('connect.errorGeneric'));
    for (const removido of data.itemIds || [itemId]) _pluggyAdopt({ removido });
    const cfg = await _pluggyReloadLists();
    // Os vínculos das contas do item saem junto, no servidor.
    if (cfg?.values) _pluggyAdopt({ vinculos: cfg.values.pluggy?.vinculos || {} });
    _renderState();
    _syncActions();
    _pluggyNotify(t('connect.removed'), 'ok');
  } catch (e) {
    _pluggyNotify(e instanceof Error ? e.message : t('connect.errorGeneric'));
  }
}

// ─── Janela de vínculo: conta Pluggy → conta do orçamento (só no Actual+) ─────────

/** Janela sem contas: investimentos só (com contagem e link para Contas) ou instituição sem dados. */
function _linkEmptyHtml(janela) {
  if (janela.investmentsOnly || Number(janela.investmentCount) > 0) {
    const count = Number(janela.investmentCount) || 0;
    const posicoes = `<span class="cfg-link-positions" data-pluggy-link-positions tabindex="0"`
      + ` data-tooltip="${h('link.positionsTooltip')}">${h('link.positions', { count })}</span>`;
    return `<div class="cfg-link-empty" data-pluggy-link-investments>
      <p class="cfg-note">${t('link.investmentsOnly', { positions: posicoes })}</p>
      <a class="btn btn--primary" href="/contas">${h('link.goToAccounts')}</a>
    </div>`;
  }
  return `<p class="cfg-note" data-pluggy-link-nodata>${h('link.noData')}</p>`;
}

/** @param {any} conta @param {Array<{id:string,name:string}>} orcamento @param {string} escolhida @returns {string} */
function _linkRowHtml(conta, orcamento, escolhida) {
  const opcoes = [`<option value=""${escolhida === '' ? ' selected' : ''}>${h('link.none')}</option>`,
    ...orcamento.map(b => `<option value="${esc(b.id)}"${escolhida === b.id ? ' selected' : ''}>${esc(b.name)}</option>`)].join('');
  const dica = { saved: 'link.saved', actual: 'link.suggestedActual', heuristic: 'link.suggestedName' }[conta.suggestion?.origin];
  const detalhes = [esc(conta.name), conta.last4 ? h('link.last4', { last4: conta.last4 }) : '',
    conta.balance === null ? '' : h('link.balance', { amount: fmtBRL(Math.round(conta.balance * 100)) })].filter(Boolean).join(' · ');
  return `<div class="cfg-link-row" data-pluggy-link-row data-account="${esc(conta.id)}">
    <div class="cfg-link-account"><strong>${esc(conta.institution)} · ${esc(_accountTypeLabel(conta.type))}</strong>
      <span class="cfg-note">${detalhes}</span></div>
    <select class="sel cfg-link-select" data-link-select="${esc(conta.id)}" aria-label="${h('link.select', { account: conta.name })}">${opcoes}</select>
    ${dica ? `<p class="cfg-note">${h(dica)}</p>` : ''}
  </div>`;
}

/** @param {any} janela @param {string} nome @returns {string} */
function _linkWindowHtml(janela, nome) {
  const contas = Array.isArray(janela.accounts) ? janela.accounts : [];
  const vazia = contas.length === 0;
  let corpo;
  if (vazia) corpo = _linkEmptyHtml(janela);
  else {
    const selecao = M.linkInitialSelection(contas);
    const linhas = contas.map((/** @type {any} */ c) => _linkRowHtml(c, janela.budgetAccounts, selecao[c.id] || '')).join('');
    corpo = `<p class="cfg-note">${h('link.intro')}</p>${linhas}
      <p class="cfg-note cfg-connect-msg--error" role="alert" data-pluggy-link-error hidden></p>`;
  }
  const rodape = vazia ? '' : `<footer class="cfg-link-footer"><button type="button" class="btn btn--primary" data-pluggy-link-save>${h('link.save')}</button></footer>`;
  return `<div class="side-panel-body"><div class="side-panel-grab" aria-hidden="true"></div>
    <header class="side-panel-header"><h2 id="cfg-link-title">${h('link.title', { institution: nome })}</h2>
      <button type="button" class="side-panel-close" data-pluggy-link-close aria-label="${h('link.close')}">×</button></header>
    <div class="cfg-link-body">${corpo}</div>${rodape}
  </div>`;
}

// ─── Apelido da conexão ─────────────────────────────────────────────────────

/** @param {any} linha @param {string} itemId @returns {string} */
function _aliasWindowHtml(linha, itemId) {
  const nome = M.connectionName(linha) || itemId;
  const alias = linha?.alias || '';
  return `<div class="side-panel-body"><div class="side-panel-grab" aria-hidden="true"></div>
    <header class="side-panel-header"><h2 id="cfg-alias-title">${h('connect.aliasTitle')}</h2>
      <button type="button" class="side-panel-close" data-pluggy-alias-close aria-label="${h('link.close')}">×</button></header>
    <div class="cfg-link-body">
      <p class="cfg-note">${h('connect.aliasIntro', { name: nome })}</p>
      <label class="cfg-alias-field"><span>${h('connect.aliasLabel')}</span>
        <input class="cfg-input" type="text" maxlength="60" data-pluggy-alias-input
          value="${esc(alias)}" placeholder="${h('connect.aliasPlaceholder')}" autocomplete="off"></label>
      <p class="cfg-note cfg-connect-msg--error" role="alert" data-pluggy-alias-error hidden></p>
    </div>
    <footer class="cfg-link-footer"><button type="button" class="btn btn--primary" data-pluggy-alias-save>${h('connect.aliasSave')}</button></footer>
  </div>`;
}

/** @param {HTMLDialogElement} dialogo @param {string} itemId */
async function _aliasSave(dialogo, itemId) {
  const salvar = /** @type {HTMLButtonElement} */ (dialogo.querySelector('[data-pluggy-alias-save]'));
  const erro = /** @type {HTMLElement} */ (dialogo.querySelector('[data-pluggy-alias-error]'));
  const input = /** @type {HTMLInputElement} */ (dialogo.querySelector('[data-pluggy-alias-input]'));
  if (salvar.disabled) return;
  erro.hidden = true;
  salvar.disabled = true;
  salvar.textContent = t('connect.aliasSaving');
  try {
    const alias = input.value.trim();
    const r = await apiFetch('/api/pluggy/itens/apelido', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId, alias: alias || null }),
    });
    if (!r) {
      salvar.disabled = false;
      salvar.textContent = t('connect.aliasSave');
      return;
    }
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || t('connect.aliasFailed'));
    await _pluggyReloadLists();
    _renderPluggyPanel();
    dialogo.close();
    showToast(t('connect.aliasSaved'), 'ok', 4000);
  } catch (e) {
    erro.textContent = e instanceof Error ? e.message : t('connect.aliasFailed');
    erro.hidden = false;
    salvar.disabled = false;
    salvar.textContent = t('connect.aliasSave');
  }
}

/** @param {string} itemId */
function _pluggyOpenAliasWindow(itemId) {
  if (document.querySelector('[data-pluggy-alias-window]')) return;
  const linha = (_payload.pluggyConexoes || []).find((/** @type {any} */ c) => c.itemId === itemId);
  const dialogo = document.createElement('dialog');
  dialogo.className = 'side-panel cfg-link-window';
  dialogo.setAttribute('data-pluggy-alias-window', '');
  dialogo.setAttribute('aria-labelledby', 'cfg-alias-title');
  dialogo.innerHTML = _aliasWindowHtml(linha, itemId);
  dialogo.addEventListener('click', ev => {
    const alvo = /** @type {HTMLElement} */ (ev.target);
    if (alvo.closest('[data-pluggy-alias-close]')) dialogo.close();
    else if (alvo.closest('[data-pluggy-alias-save]')) void _aliasSave(dialogo, itemId);
  });
  dialogo.addEventListener('keydown', ev => {
    const alvo = /** @type {HTMLElement} */ (ev.target);
    if (ev.key === 'Enter' && alvo.matches('[data-pluggy-alias-input]')) {
      ev.preventDefault();
      void _aliasSave(dialogo, itemId);
    }
  });
  dialogo.addEventListener('close', () => dialogo.remove());
  document.body.append(dialogo);
  dialogo.showModal();
  const input = /** @type {HTMLInputElement} */ (dialogo.querySelector('[data-pluggy-alias-input]'));
  input.focus();
  input.select();
}

/** Escolha atual de cada select da janela. @param {HTMLElement} janela @returns {Record<string, string>} */
function _linkSelection(janela) {
  return Object.fromEntries([...janela.querySelectorAll('select[data-link-select]')]
    .map(el => [el.getAttribute('data-link-select') || '', /** @type {HTMLSelectElement} */ (el).value]));
}

/** Marca as linhas em conflito e liga ou desliga "Confirmar". @param {HTMLElement} janela */
function _linkSyncConflicts(janela) {
  const conflitos = M.linkConflicts(_linkSelection(janela));
  for (const linha of janela.querySelectorAll('[data-pluggy-link-row]')) {
    const emConflito = conflitos.has(linha.getAttribute('data-account') || '');
    const aviso = linha.querySelector('[data-pluggy-link-conflict]');
    if (emConflito && !aviso) linha.insertAdjacentHTML('beforeend', `<p class="cfg-note cfg-connect-msg--error" role="alert" data-pluggy-link-conflict>${h('link.conflict')}</p>`);
    if (!emConflito && aviso) aviso.remove();
  }
  const salvar = /** @type {HTMLButtonElement|null} */ (janela.querySelector('[data-pluggy-link-save]'));
  if (salvar) salvar.disabled = conflitos.size > 0;
}

/** @param {HTMLDialogElement} janela @param {string} itemId */
async function _linkSave(janela, itemId) {
  const salvar = /** @type {HTMLButtonElement} */ (janela.querySelector('[data-pluggy-link-save]'));
  const erro = /** @type {HTMLElement} */ (janela.querySelector('[data-pluggy-link-error]'));
  erro.hidden = true;
  salvar.disabled = true;
  salvar.textContent = t('link.saving');
  try {
    const r = await apiFetch('/api/pluggy/vinculos', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(M.linkPayload(itemId, _linkSelection(janela))),
    });
    if (!r) return;
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || t('link.saveFailed'));
    _pluggyAdopt({ vinculos: data.vinculos });
    janela.close();
    showToast(t('link.savedToast'), 'ok', 4000);
  } catch (e) {
    erro.textContent = e instanceof Error ? e.message : t('link.saveFailed');
    erro.hidden = false;
    salvar.textContent = t('link.save');
    _linkSyncConflicts(janela);
  }
}

/**
 * Abre a janela de vínculo do item: contas Pluggy com a sugestão já escolhida e o
 * seletor das contas do orçamento. Nada é gravado até confirmar.
 * @param {string} itemId
 */
async function _pluggyOpenLinkWindow(itemId) {
  if (document.querySelector('[data-pluggy-link-window]')) return;
  try {
    const r = await apiFetch('/api/pluggy/vinculos/janela', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemId }),
    });
    if (!r) return;
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || t('connect.errorGeneric'));
    const linha = (_payload.pluggyConexoes || []).find((/** @type {any} */ c) => c.itemId === itemId);
    const janela = document.createElement('dialog');
    janela.className = 'side-panel cfg-link-window';
    janela.setAttribute('data-pluggy-link-window', '');
    janela.setAttribute('aria-labelledby', 'cfg-link-title');
    janela.innerHTML = _linkWindowHtml(data, M.connectionName(linha) || itemId);
    janela.addEventListener('change', () => _linkSyncConflicts(janela));
    janela.addEventListener('click', ev => {
      const alvo = /** @type {HTMLElement} */ (ev.target);
      if (alvo.closest('[data-pluggy-link-close]')) janela.close();
      else if (alvo.closest('[data-pluggy-link-save]')) void _linkSave(janela, itemId);
    });
    janela.addEventListener('close', () => janela.remove());
    document.body.append(janela);
    janela.showModal();
    _linkSyncConflicts(janela);
  } catch (e) {
    _pluggyNotify(e instanceof Error ? e.message : t('connect.errorGeneric'));
  }
}

/** Vencimento do secret ao lado das credenciais; tooltip explica a regra dos 180 dias.
 * @param {any} info situação do secret (`pluggy/secret.js`) @returns {string} */
function _pluggySecretHtml(info) {
  const linha = M.pluggySecretLine(info);
  if (!linha) return '';
  return `<p class="cfg-secret-expiry cfg-secret-expiry--${linha.tone}">
    <span class="cfg-secret-label">${h('pluggySecret.label')}</span>
    <span class="cfg-secret-when" data-tooltip="${esc(linha.tooltip)}" tabindex="0">${esc(linha.text)}</span></p>`;
}

/** @param {any[]} candidates @returns {string} */
function _identityCandidatesHtml(candidates) {
  if (!candidates?.length) return '';
  const linhas = candidates.map(c => `
    <div class="cfg-identity-row">
      <span class="cfg-identity-doc">${esc(c.documentType)} ${esc(c.masked)}</span>
      <span class="trunc cfg-identity-inst">${esc(c.institutionNames.join(', '))}</span>
      <div class="cfg-identity-actions">
        <button type="button" class="btn" data-identity-confirm="${esc(c.id)}">${h('actions.confirm')}</button>
        <button type="button" class="btn btn--ghost" data-identity-dismiss="${esc(c.id)}">${h('actions.discard')}</button>
      </div>
    </div>`).join('');
  return `<div class="cfg-identity" id="cfg-identity">
    <h3 class="cfg-subtitle">${h('identity.title')}</h3>
    <p class="cfg-group-desc">${h('identity.description')}</p>
    ${linhas}
  </div>`;
}

/**
 * "Quais contas entram?": uma linha por conta, com o nome e o papel à vista; o
 * resto (papel, cheque especial, Pluggy, vínculos, ID) abre na própria linha.
 * Sem o catálogo do orçamento não há contas novas para sugerir, e só então
 * aparece o "+ Conta" de digitar o ID à mão.
 * @param {any} spec @returns {string}
 */
function _contasHtml(spec) {
  const contas = M.getPath(_payload.values, spec.path) || [];
  const gravadas = new Set((M.getPath(_original, spec.path) || []).map(c => c.id));
  const papeis = _papeis();
  const linhas = contas.map((c, i) => _contaRowHtml(c, papeis, c.id || '', {
    erros: _errosContas.rows.get(i) || [],
    nova: !gravadas.has(c.id),
  })).join('');

  return `${_errosContas.rest.map(m => `<p class="cfg-err">${esc(m)}</p>`).join('')}
    <div class="cfg-contas" id="cfg-contas" data-focus-for="contas" tabindex="-1">${linhas}</div>
    ${_pendingAccountsHtml(_payload.pendingAccounts, contas)}
    ${_sources.available ? '' : _manualAccountButton()}`;
}

function _manualAccountButton() {
  return `<button type="button" class="btn btn--ghost cfg-add" id="cfg-conta-add">${h('accounts.addManual')}</button>`;
}

/** Os papéis de conta do schema, na ordem declarada. @returns {string[]} */
function _papeis() {
  return _colunaConta('papel')?.choices || [];
}

/** A declaração de uma coluna da conta no schema. @param {string} path @returns {any} */
function _colunaConta(path) {
  return _allVars().find(v => v.type === 'accounts')?.rowVars?.find(r => r.path === path);
}

/** @param {any} conta @param {'auto'|'manual'} modo @returns {string} */
function _contaProfileNoteHtml(conta, modo) {
  const profile = _payload?.financialProfiles?.[conta?.id];
  const overdraft = profile?.overdraft;
  const chequeConfigurado = typeof conta?.chequeEspecial === 'number'
    && Number.isFinite(conta.chequeEspecial);
  // A nota descreve cheque especial. Sem `overdraft` resolvido e sem limite na
  // configuração, a conta não tem esse produto — cartão, investimento e
  // financiamento cabem aqui — e a linha viraria "Banco · Sem percentual" sob um
  // campo que nunca vai valer nada.
  if (!overdraft && !chequeConfigurado) return '';
  const bankContracted = overdraft?.bankContracted;
  const temLimiteBanco = typeof bankContracted === 'number' && Number.isFinite(bankContracted) && bankContracted >= 0;
  const state = profile?.sourceState === 'current' || profile?.sourceState === 'stale'
    ? profile.sourceState : 'unavailable';
  const tier = overdraft?.tier === 'ok' ? t('overdraft.normal')
    : overdraft?.tier === 'atencao' ? t('overdraft.attention')
      : overdraft?.tier === 'critico' ? t('overdraft.critical')
        : overdraft?.tier === 'estouro' ? t('overdraft.exceeded') : t('overdraft.noPercentage');
  const sourceLabel = state === 'stale' ? t('overdraft.bankStale')
    : state === 'unavailable' ? t('overdraft.bankUnavailable') : t('overdraft.bank');
  const sourceState = state === 'current' ? t('overdraft.current') : '';
  // A página não formata: `fmtDateTime` é a mesma regra pt-BR para todo mundo,
  // e ela já devolve '' para timestamp inválido.
  const quando = fmtDateTime(profile?.sourceUpdatedAt);
  const updatedAt = quando
    ? ` · <time datetime="${esc(profile.sourceUpdatedAt)}">${h('overdraft.updatedAt', { when: quando })}</time>` : '';
  const banco = temLimiteBanco
    ? `${sourceLabel}: ${esc(fmtBRL(bankContracted))}${sourceState} · ${tier}${updatedAt}`
    : `${sourceLabel} · ${tier}`;
  if (modo === 'manual') {
    const manual = chequeConfigurado
      ? h('overdraft.manual', { amount: fmtBRL(conta.chequeEspecial) }) : t('overdraft.manualNoLimit');
    return `${manual} · ${banco}`;
  }
  if (temLimiteBanco) return banco;
  const fallback = chequeConfigurado
    ? h('overdraft.fallback', { amount: fmtBRL(conta.chequeEspecial) }) : t('overdraft.noFallback');
  return `${fallback} · ${banco}`;
}

/**
 * Uma conta. Fechada, é o nome e o papel; aberta, os campos. Os campos ficam no
 * DOM com a linha fechada (`<details>` só esconde), então a leitura do
 * formulário não depende de a linha estar aberta. Conta viva tem ID e rótulo
 * fixos (o nome acompanha o orçamento); conta digitada à mão, sem catálogo,
 * abre com os dois campos.
 * @param {any} c @param {string[]} papeis @param {string} [originId]
 * @param {{erros?: string[], aberta?: boolean, nova?: boolean}} [opts] @returns {string}
 */
function _contaRowHtml(c, papeis, originId = '', opts = {}) {
  const conta = c || {};
  const papel = conta.papel || 'corrente';
  const erros = opts.erros || [];
  // `M.toField` e não uma divisão à mão: a página não formata. A conversão
  // centavos→reais tem um formato só (pt-BR, duas casas), e a volta depende
  // dele — uma segunda cópia aqui faria R$ 150,50 virar R$ 1.505,00 no save.
  const cheque = M.toField({ type: 'money' }, conta.chequeEspecial ?? null);
  const limiteCartao = M.toField({ type: 'money' }, conta.limiteCartao ?? null);
  const modo = conta.chequeEspecialModo === 'manual' ? 'manual' : 'auto';
  const contrapartida = M.toField({ type: 'percent' }, conta.contrapartida ?? null);
  const teto = M.toField({ type: 'money' }, conta.contrapartidaTeto ?? null);
  const isLive = _sources.accounts.some(acc => acc.id === conta.id);
  const aberta = opts.aberta || opts.nova || erros.length > 0 || !isLive && !conta.rotulo;
  // A dobra persistida só vale para contas já gravadas e sem erro.
  const dobra = originId && !opts.nova && !erros.length
    ? ` data-dobra="configuracao.conta.${esc(originId)}" data-dobra-padrao="${aberta ? 'aberto' : 'fechado'}"`
    : '';
  const nome = conta.rotulo || t('accounts.new');
  // Cheque especial é de conta corrente. Outro papel com limite gravado continua
  // mostrando o campo: esconder valor que o arquivo tem seria mentir sobre ele.
  // A contrapartida segue a mesma regra, mas para a conta de previdência.
  const mostraCheque = papel === 'corrente' || cheque !== '';
  const mostraCartao = papel === 'cartao' || limiteCartao !== '';
  const cartaoMoeda = /\bUSD\b|\(USD\)/i.test(conta.rotulo || '') ? 'US$' : 'R$';
  const mostraContrapartida = papel === 'previdencia' || contrapartida !== '' || teto !== '';
  return `<details class="cfg-conta${erros.length ? ' cfg-conta--bad' : ''}" data-conta-row data-conta-origin-id="${esc(originId)}"${dobra}${aberta ? ' open' : ''}>
    <summary class="cfg-conta-sum">
      <span class="cfg-conta-nome trunc" data-conta-nome>${esc(nome)}</span>
      ${erros.length ? `<span class="sdot sdot--warn" role="img" aria-label="${h('field.hasError')}"></span>` : ''}
      <span class="chip" data-conta-chip>${esc(PAPEL_CHIP[papel] || papel)}</span>
    </summary>
    <div class="cfg-conta-body">
      ${erros.map(m => `<p class="cfg-err">${esc(m)}</p>`).join('')}
      <label class="cfg-conta-kv"><span class="cfg-conta-k">${h('accounts.role')}</span>
        <select class="cfg-input sel cfg-conta-papel" data-conta-field="papel">
          ${papeis.map(p => `<option value="${esc(p)}"${p === papel ? ' selected' : ''}>${esc(_colunaConta('papel')?.choiceLabels?.[p] || p)}</option>`).join('')}
        </select></label>
      <div class="cfg-conta-cheque" data-conta-cheque${mostraCheque ? '' : ' hidden'}>
        <label class="cfg-conta-kv"><span class="cfg-conta-k">${h('accounts.overdraft')}</span>
          <span class="cfg-input-wrap"><span class="cfg-unit">R$</span><input class="cfg-input cfg-conta-cheque-in num" data-conta-field="chequeEspecial" value="${esc(cheque)}" placeholder="${h('accounts.noOverdraft')}"></span></label>
        <label class="cfg-conta-kv"><span class="cfg-conta-k">${h('accounts.limitSource')}</span>
          <select class="cfg-input sel cfg-conta-modo" data-conta-field="chequeEspecialModo">
            ${(_colunaConta('chequeEspecialModo')?.choices || []).map(m => `<option value="${esc(m)}"${m === modo ? ' selected' : ''}>${esc(_colunaConta('chequeEspecialModo')?.choiceLabels?.[m] || m)}</option>`).join('')}
          </select></label>
        <p class="cfg-conta-note" data-conta-note>${_contaProfileNoteHtml(conta, modo)}</p>
      </div>
      <div class="cfg-conta-cartao" data-conta-cartao${mostraCartao ? '' : ' hidden'}>
        <label class="cfg-conta-kv" data-tooltip="${esc(_colunaConta('limiteCartao')?.hint || '')}"><span class="cfg-conta-k">${h('accounts.manualCardLimit')}</span>
          <span class="cfg-input-wrap"><span class="cfg-unit">${esc(cartaoMoeda)}</span><input class="cfg-input cfg-conta-cartao-in num" data-conta-field="limiteCartao" value="${esc(limiteCartao)}" placeholder="${h('accounts.noCardLimit')}"></span></label>
      </div>
      <div class="cfg-conta-contrapartida" data-conta-contrapartida${mostraContrapartida ? '' : ' hidden'}>
        <label class="cfg-conta-kv" data-tooltip="${esc(_colunaConta('contrapartida')?.hint || '')}"><span class="cfg-conta-k">${h('accounts.employerMatch')}</span>
          <span class="cfg-input-wrap"><input class="cfg-input cfg-conta-contrapartida-in num" data-conta-field="contrapartida" value="${esc(contrapartida)}" placeholder="0"><span class="cfg-unit cfg-unit--after">%</span></span></label>
        <label class="cfg-conta-kv" data-tooltip="${esc(_colunaConta('contrapartidaTeto')?.hint || '')}"><span class="cfg-conta-k">${h('accounts.employerCap')}</span>
          <span class="cfg-input-wrap"><span class="cfg-unit">R$</span><input class="cfg-input cfg-conta-contrapartida-in num" data-conta-field="contrapartidaTeto" value="${esc(teto)}" placeholder="${h('accounts.noCap')}"></span></label>
      </div>
      <label class="cfg-check cfg-conta-pluggy"><input type="checkbox" data-conta-field="pluggy" ${conta.pluggy ? 'checked' : ''}${isLive ? ' disabled' : ''}><span>${h('accounts.syncPluggy')}</span></label>
      <label class="cfg-check cfg-conta-pluggy" data-tooltip="${esc(_colunaConta('extratoDiaUtil')?.hint || '')}"><input type="checkbox" data-conta-field="extratoDiaUtil" ${conta.extratoDiaUtil ? 'checked' : ''}><span>${h('accounts.businessDayStatement')}</span></label>
      ${_contaVinculosHtml(conta)}
      ${_accountIdentityHtml(conta, isLive)}
      <button type="button" class="btn btn--danger cfg-conta-del" data-conta-del>${h('accounts.remove')}</button>
    </div>
  </details>`;
}

/** @param {any} conta @param {boolean} live */
function _accountIdentityHtml(conta, live) {
  return live
    ? `<input data-conta-identidade type="hidden" data-conta-field="id" value="${esc(conta.id)}">
       <input data-conta-identidade type="hidden" data-conta-field="rotulo" value="${esc(conta.rotulo || '')}">
       <div data-conta-identidade class="cfg-conta-kv"><span class="cfg-conta-k">ID</span><span class="cfg-conta-idtxt trunc">${esc(conta.id)}</span></div>`
    : `<label data-conta-identidade class="cfg-conta-kv"><span class="cfg-conta-k">${h('accounts.id')}</span>
         <input class="cfg-input cfg-conta-id" data-conta-field="id" value="${esc(conta.id || '')}" placeholder="${h('accounts.idPlaceholder')}"></label>
       <label data-conta-identidade class="cfg-conta-kv"><span class="cfg-conta-k">${h('accounts.label')}</span>
         <input class="cfg-input cfg-conta-rotulo" data-conta-field="rotulo" value="${esc(conta.rotulo || '')}" placeholder="${h('accounts.namePlaceholder')}"></label>`;
}

/**
 * Vínculos com a Pluggy (`dividaId`, `investimentoItemIds`): somente leitura
 * aqui. Quem os cria e desfaz é a página Contas, que confere o contrato e o
 * item antes; editar o ID à mão pularia essa conferência. O ID não aparece —
 * a frase diz o que está ligado, o link diz onde mudar.
 * @param {any} conta @returns {string}
 */
function _contaVinculosHtml(conta) {
  const count = Array.isArray(conta.investimentoItemIds) ? conta.investimentoItemIds.length : 0;
  if (!conta.dividaId && !count) return '';
  const key = conta.dividaId ? (count ? 'accounts.linkBoth' : 'accounts.linkDebt') : 'accounts.linkInvestment';
  return `<p class="cfg-conta-note" data-conta-vinculo>${h(key, { count })} · <a href="/contas">${h('accounts.changeLinks')}</a></p>`;
}

// ─── Próximos passos ─────────────────────────────────────────────────────────

/** @param {any} item @returns {string} */
function _nextStepPendingHtml(item) {
  const actionHtml = item.action.kind === 'field'
    ? `<button type="button" class="btn" data-step-goto="${esc(item.action.path)}">${h('steps.goto')}</button>`
    : _payload.nextSteps.actualUrl
      ? `<a class="btn" href="${esc(_payload.nextSteps.actualUrl)}" target="_blank" rel="noopener">${h('steps.openActual')}</a>`
      : '<a class="btn" href="/configuracao?aba=conexoes">' + h('steps.goto') + '</a>';
  return `<div class="cfg-step" data-step-id="${esc(item.id)}">
    <div class="cfg-step-body">
      <p class="cfg-step-title">${esc(item.title)}</p>
      <p class="cfg-step-consequence">${esc(item.consequence)}</p>
    </div>
    <div class="cfg-step-actions">
      ${actionHtml}
      <button type="button" class="btn btn--ghost" data-step-dismiss="${esc(item.id)}">${h('steps.dismiss')}</button>
    </div>
  </div>`;
}

/** @param {any} item @returns {string} */
function _nextStepDismissedHtml(item) {
  return `<div class="cfg-step cfg-step--dismissed" data-step-id="${esc(item.id)}">
    <p class="cfg-step-title trunc">${esc(item.title)}</p>
    <button type="button" class="btn btn--ghost" data-step-reactivate="${esc(item.id)}">${h('steps.reactivate')}</button>
  </div>`;
}

/** @param {{pending: any[], dismissed: any[]}} view @returns {string} */
function _nextStepsHtml(view) {
  const pendingHtml = view.pending.map(_nextStepPendingHtml).join('');
  const n = view.dismissed.length;
  const dismissedHtml = n
    ? `<details class="cfg-steps-dismissed" data-dobra="configuracao.passos-dispensados">
        <summary>${h('steps.dismissed', { count: n })}</summary>
        ${view.dismissed.map(_nextStepDismissedHtml).join('')}
      </details>` : '';
  return `<h2 class="cfg-steps-title">${h('steps.title')}</h2>${pendingHtml}${dismissedHtml}`;
}

/** Rerenderiza SÓ a seção — não é config do schema, não entra na barra de ação. */
function _renderNextSteps() {
  const view = M.nextStepsView(_payload.nextSteps, _payload.schema, _payload.setupNeeded);
  const temItens = view && (view.pending.length || view.dismissed.length);
  _steps.hidden = !temItens;
  _steps.innerHTML = temItens ? _nextStepsHtml(view) : '';
}

/**
 * @param {string} id @param {boolean} dismissed
 */
async function _postNextStepDismiss(id, dismissed) {
  try {
    const r = await apiFetch('/api/next-step-dismiss', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, dismissed }),
    });
    if (!r) return;
    const data = await r.json();
    if (!r.ok || !data.ok) { showToast(data.error || t('errors.update'), 'warning'); return; }
    _payload.nextSteps.dismissed = data.dismissed;
    _renderNextSteps();
  } catch (e) {
    showToast(t('errors.updateDetail', { detail: e && e.message ? e.message : String(e) }), 'error');
  }
}

/** @param {Event} ev */
function _onStepsClick(ev) {
  const alvo = /** @type {HTMLElement} */ (ev.target);
  const gotoBtn = alvo.closest('[data-step-goto]');
  if (gotoBtn) {
    _goToField(gotoBtn.getAttribute('data-step-goto') || '');
    return;
  }
  const dismissBtn = alvo.closest('[data-step-dismiss]');
  if (dismissBtn) { _postNextStepDismiss(dismissBtn.getAttribute('data-step-dismiss') || '', true); return; }
  const reactivateBtn = alvo.closest('[data-step-reactivate]');
  if (reactivateBtn) _postNextStepDismiss(reactivateBtn.getAttribute('data-step-reactivate') || '', false);
}

/** @param {any} cartao @returns {string} */
function _moreOptionsHtml(cartao) {
  const group = cartao.advanced;
  if (!group.count) return '';
  return `<details class="cfg-more-options" data-options="${esc(cartao.secao.id)}"
      data-dobra="configuracao.avancado.${esc(cartao.secao.id)}" data-dobra-padrao="fechado"${group.open ? ' data-dobra-forcada open' : ''}>
    <summary>${h('moreOptions.label')} · ${group.count}</summary>
    ${_varsHtml(group.vars, true)}</details>`;
}

/** @returns {string} */
function _aiDependencyHtml() {
  const ai = _servicos().get('llm');
  return `<p class="cfg-note"><button type="button" class="btn btn--ghost" data-svc="llm">${h('aiDependency')}</button>
    ${h(ai?.configured ? 'connections.configured' : 'connections.notConfigured')}</p>`;
}

/** @param {any} cartao @returns {string} */
function _cardHtml(cartao) {
  const { secao, vars } = cartao;
  if (vars.some(v => v.tier === 'connection')) return _connectionCardHtml(cartao);
  const showDescription = secao.id === 'viagens-trabalho';
  const extra = secao.id === 'plano' ? _pillarSumHtml()
    : secao.id === 'automacao' ? _aiDependencyHtml() + _identityCandidatesHtml(_payload.identityCandidates) : '';
  const corpo = secao.control === 'pillarBoard' ? `<div data-pillar-content>${_sources.available ? _pillarBoardHtml() : _varsHtml(vars)}</div>`
    : secao.control === 'channelMatrix' ? _channelMatrixHtml(vars)
      : secao.control === 'capturaPanel' ? _capturaCardHtml(vars)
        : secao.control === 'mcpPanel' ? `${_varsHtml(vars)}<div class="cfg-mcp-panel" id="cfg-mcp-panel"></div>`
          : _varsHtml(vars);
  return `<section class="card cfg-q" data-q="${esc(secao.id)}">
    <div class="cfg-q-hd"><h2 class="cfg-q-title rpt-title">${esc(secao.question)}</h2>
      ${showDescription ? '' : infoIcon(secao.description, t('field.about', { label: secao.section }))}</div>
    ${showDescription ? `<p class="cfg-note">${esc(secao.description)}</p>` : ''}
    ${corpo}${extra}${_moreOptionsHtml(cartao)}</section>`;
}

/** URL que o passo a passo do Atalho mostra: a pública, quando configurada,
 * senão a origem que o browser está usando. */
function _capturaEndpoint() {
  const publica = String(_payload?.values?.frontend?.publicUrl || '').replace(/\/$/, '');
  const origem = location.origin && location.origin !== 'null' ? location.origin : 'https://actualplus';
  return `${publica || origem}/api/captura`;
}

/** Campos do schema (teto e prazo) + o painel dinâmico que o CapturaConfig
 * preenche com tokens, cartões e a fila "a classificar".
 * @param {any[]} vars @returns {string} */
function _capturaCardHtml(vars) {
  return `${_varsHtml(vars)}<div class="cfg-captura-panel" id="cfg-captura-panel" data-captura-panel></div>`;
}

/** @returns {string} */
function _maintenanceHtml() {
  return `<section class="card cfg-q" data-q="maintenance"><h2 class="cfg-q-title rpt-title">${h('maintenance.title')}</h2>
    <p class="cfg-note">${h('maintenance.hint')}</p>
    <button type="button" class="btn" data-restart>${h('restart.menu')}</button></section>`;
}

/**
 * O estado de cada serviço, por id do cartão (`actual`, `pluggy`, `llm`,
 * `email`, `pushover`). Sem `values`, lê `_original`: o estado é o que o daemon
 * usa; a IA pode receber os valores da tela para acompanhar a escolha.
 * @param {any} [values]
 * @returns {Map<string, {id: string, state: string, text: string, label: string, configured: boolean}>}
 */
function _servicos(values = _original) {
  const lista = M.serviceStatuses({
    values, secrets: _payload.secrets, sourcesAvailable: _sources.available,
    consentHealth: _payload.consentHealth, llmModels: _llmModels, llmProbe: _llmProbe,
    notifySpecs: M.notifySpecs(_payload.schema),
  });
  return new Map(lista.map(sv => [sv.id, sv]));
}

/**
 * O estado de cada cartão de conexão: os serviços da faixa do topo e a fonte
 * das criptomoedas, que tem cartão mas não entra na faixa.
 * @param {any} [values]
 * @returns {Map<string, {id: string, state: string, text: string, label: string, configured: boolean}>}
 */
function _cartoes(values) {
  const cripto = M.cryptoSourceStatus(_payload.secrets);
  return _servicos(values).set(cripto.id, cripto);
}

/** Botão de teste de conexão do LLM: vale para qualquer provedor. */
function _llmTestHtml() {
  return `<div class="cfg-llm-test">
    <button type="button" class="btn btn--ghost" data-llm-test>${h('llmProbe.button')}</button>
    <p class="cfg-note" data-llm-test-result role="status" aria-live="polite">${h('llmProbe.hint')}</p>
  </div>`;
}

/** @param {{state: string, text: string}|undefined} sv @returns {string} */
function _connStatusInner(sv) {
  if (!sv) return '';
  return `<span class="sdot sdot--${esc(sv.state)}" aria-hidden="true"></span><span class="trunc">${esc(sv.text)}</span>`;
}

/**
 * Cartão de conexão: o ponto de status e o resumo à vista; as credenciais só
 * aparecem no "Editar". Campo com erro abre o cartão sozinho — a correção não
 * pode depender de achar o botão. A saúde dos consentimentos Pluggy fica
 * sempre à vista: é estado, não credencial.
 * @param {{secao: any, vars: any[]}} cartao @returns {string}
 */
function _connectionCardHtml(cartao) {
  const { secao, vars } = cartao;
  // A IA acompanha a escolha na tela, mesmo antes de salvar: o estado mostrado é
  // o do provedor selecionado agora. Os demais serviços leem o que está gravado.
  const sv = _cardStatus(secao.id);
  const aberto = _editando.has(secao.id) || vars.some(v => _erros.has(v.path));
  const rotulo = aberto ? t('actions.close') : sv && !sv.configured ? t('actions.configure') : t('actions.edit');
  const painelId = `cfg-conn-${esc(secao.id)}`;
  const campos = aberto
    ? `<div id="${painelId}">${_varsHtml(vars)}</div>` : '';
  const extra = secao.id === 'pluggy' ? _pluggySecretHtml(_payload.pluggySecret) + _consentHealthHtml()
    : secao.id === 'llm' ? _llmTestHtml()
      : ['email', 'pushover'].includes(secao.id) ? `<p class="cfg-note" data-dependents="${secao.id}"></p>` : '';
  return `<section class="card cfg-q cfg-conn" data-q="${esc(secao.id)}">
    <div class="cfg-q-hd">
      <h2 class="cfg-q-title rpt-title">${esc(secao.question)}</h2>
      ${infoIcon(secao.description, t('field.about', { label: secao.section }))}
    </div>
    <div class="cfg-conn-bar">
      <p class="cfg-conn-status"><span class="cfg-conn-name">${esc(secao.section)}</span>
        <span class="cfg-conn-state" data-conn-status="${esc(secao.id)}">${_connStatusInner(sv)}</span></p>
      <button type="button" class="btn btn--ghost cfg-conn-edit" data-editar="${esc(secao.id)}"
        aria-expanded="${aberto}"${aberto ? ` aria-controls="${painelId}"` : ''}>${rotulo}</button>
    </div>
    ${campos}
    ${extra}
    ${_moreOptionsHtml(cartao)}
  </section>`;
}

/** A lista de modelos chegou (ou o save mudou o gravado): só os textos de status mudam. */
function _renderConnStatuses() {
  for (const el of _form.querySelectorAll('[data-conn-status]')) {
    el.innerHTML = _connStatusInner(_cardStatus(el.getAttribute('data-conn-status') || ''));
  }
  _syncChannels();
}

/** O estado de um cartão: a IA acompanha a escolha na tela; os demais, o gravado.
 * @param {string} id */
function _cardStatus(id) {
  return _cartoes(id === 'llm' ? _payload.values : undefined).get(id);
}

/**
 * Preferência de apresentação, fora do schema: mora em preferences.json, não
 * em parameters.json. Por isso não entra na barra de ação nem no Salvar, e
 * ocupa um cartão da grade como os demais — só que na aba Preferências.
 * @returns {string}
 */
function _sarcasmCardHtml() {
  const ligado = _payload.sarcasmo === 'tars';
  return `<section class="card cfg-q" data-q="sarcasmo">
    <div class="cfg-q-hd">
      <h2 class="cfg-q-title rpt-title">${h('sarcasm.question')}</h2>
      ${infoIcon(t('sarcasm.hint'), t('sarcasm.label'))}
    </div>
    <div class="cfg-rows">
      <div class="cfg-row cfg-row--switch">
        <div class="cfg-row-lbl"><label class="cfg-label" for="cfg-sarcasm">${h('sarcasm.label')}</label></div>
        <div class="cfg-row-ctl">
          <label class="cfg-switch"><input type="checkbox" id="cfg-sarcasm" data-sarcasm${ligado ? ' checked' : ''}>
            <span class="cfg-switch-track"></span></label>
        </div>
      </div>
    </div>
  </section>`;
}

/** Também mora em preferences.json: grava na hora, fora do Salvar. */
function _updateNoticeCardHtml() {
  const ligado = _payload.avisarVersaoNova !== false;
  return `<section class="card cfg-q" data-q="versao-nova">
    <div class="cfg-q-hd">
      <h2 class="cfg-q-title rpt-title">${h('updateNotice.title')}</h2>
    </div>
    <div class="cfg-rows">
      <div class="cfg-row cfg-row--switch">
        <div class="cfg-row-lbl"><label class="cfg-label" for="cfg-update-notice">${h('updateNotice.label')}</label></div>
        <div class="cfg-row-ctl">
          <label class="cfg-switch"><input type="checkbox" id="cfg-update-notice" data-update-notice${ligado ? ' checked' : ''}>
            <span class="cfg-switch-track"></span></label>
        </div>
      </div>
    </div>
    <p class="cfg-note">${h('updateNotice.note')}</p>
  </section>`;
}

/** Rascunho ou segredo em claro que ainda exige atenção. */
function _integrationsDirty() {
  return Boolean(window.ComprasConfig?.dirty() || window.CapturaConfig?.dirty());
}

function _render() {
  const abas = M.buildForm(_payload.schema, _payload.tabs);
  if (!abas.some(a => a.id === _abaAtiva)) {
    _abaAtiva = abas.length ? abas[0].id : '';
  }

  _tabs.innerHTML = abas.map(a => {
    const comErro = a.secoes.some(s => s.vars.some(v => _erros.has(v.path)));
    return `<button type="button" class="viewtab${a.id === _abaAtiva ? ' viewtab--on' : ''}"
      data-aba="${esc(a.id)}" aria-pressed="${a.id === _abaAtiva}">
      ${esc(a.label)}${comErro ? `<span class="cfg-tab-bad" role="img" aria-label="${h('field.hasError')}"></span>` : ''}</button>`;
  }).join('');
  _renderForm();
  _keepActiveTabInView();
}

function _renderForm() {
  if (_abaAtiva !== 'conexoes') window.ComprasConfig?.release();
  window.CapturaConfig?.unmount();
  window.McpConfig?.unmount();

  const preferencias = _abaAtiva === 'sistema' 
    ? _sarcasmCardHtml() + _updateNoticeCardHtml() + _maintenanceHtml() : '';
  const cartoes = M.cardsFor(_payload.schema, _abaAtiva, _mostrar, _payload.values).map(_cardHtml).join('');
  const foco = /** @type {HTMLElement|null} */ (document.activeElement);
  _form.innerHTML = `<div class="cfg-cards" data-view="${esc(_abaAtiva)}">${cartoes}${preferencias}</div>`;
  if (_abaAtiva === 'conexoes') _montarConexoes();
  // O cartão de compras é o mesmo elemento: o foco que estava nele volta com ele.
  if (foco?.isConnected && _form.contains(foco)) foco.focus();
  if (_abaAtiva === 'sistema') window.McpConfig?.mount(_e('cfg-mcp-panel'));
  if (_abaAtiva === 'automacao') window.CapturaConfig?.mount(_e('cfg-captura-panel'), { url: _capturaEndpoint() });

  _syncActions();
  _renderState();
}

/** Cartões da coluna direita no computador; os demais ficam na esquerda. */
const _COLUNA_DIREITA = new Set(['pluggy', 'coingecko']);
/** Mesmo corte das duas colunas em `.cfg-cards`. */
const _TELA_LARGA = '(min-width: 1024px)';
/** @type {MediaQueryList|null} */ let _telaLarga = null;

/** Põe o cartão de compras depois da Pluggy e anota a ordem de uma coluna. */
function _montarConexoes() {
  const grade = /** @type {HTMLElement} */ (_form.querySelector('.cfg-cards'));
  const compras = window.ComprasConfig?.element({ canNavigate: canLeaveConfiguracao });
  if (compras) {
    const pluggy = grade.querySelector('[data-q="pluggy"]');
    if (pluggy) pluggy.after(compras); else grade.append(compras);
  }
  [...grade.children].forEach((el, i) => { /** @type {HTMLElement} */ (el).dataset.ordem = String(i); });
  _layoutConexoes();
}

/**
 * Duas colunas de verdade no computador: cada cartão com a própria altura, e a
 * ordem do DOM (teclado e leitor de tela) igual à que se vê. Só move os
 * elementos, sem redesenhar, para não perder o que foi digitado.
 */
function _layoutConexoes() {
  const grade = _form?.querySelector('.cfg-cards[data-view="conexoes"]');
  if (!grade) return;
  const cartoes = /** @type {HTMLElement[]} */ ([...grade.querySelectorAll('[data-ordem]')])
    .sort((a, b) => Number(a.dataset.ordem) - Number(b.dataset.ordem));
  const foco = /** @type {HTMLElement|null} */ (document.activeElement);
  if (_telaLarga?.matches) {
    const colunas = [false, true].map(direita => {
      const coluna = document.createElement('div');
      coluna.className = 'cfg-coluna';
      coluna.append(...cartoes.filter(el => _COLUNA_DIREITA.has(el.dataset.q || '') === direita));
      return coluna;
    });
    grade.replaceChildren(...colunas);
  } else {
    grade.replaceChildren(...cartoes);
  }
  if (foco && grade.contains(foco)) foco.focus({ preventScroll: true });
}

/**
 * Mantém a aba ativa inteira dentro da faixa, sem rolar a página. O
 * `scrollIntoView` do elemento rolava o documento em vez do contêiner em
 * algumas larguras e deixava o rótulo cortado à esquerda ("ontas e
 * categorias"). A aba também pode estar no fim: aí o fim da faixa aparece.
 */
function _keepActiveTabInView() {
  if (!_tabs) return;
  const ativa = /** @type {HTMLElement|null} */ (_tabs.querySelector('[aria-pressed="true"]'));
  if (ativa) {
    // Faixas esmaecidas (máscara do CSS): a aba ativa deve ficar fora delas.
    const css = getComputedStyle(_tabs);
    const fadeEsq = parseFloat(css.scrollPaddingLeft) || 0;
    const fadeDir = parseFloat(css.scrollPaddingRight) || 0;
    const inicio = ativa.offsetLeft;
    const fim = inicio + ativa.offsetWidth;
    const rolagem = _tabs.scrollLeft;
    if (inicio - fadeEsq < rolagem) _tabs.scrollLeft = Math.max(0, inicio - fadeEsq);
    else if (fim + fadeDir > rolagem + _tabs.clientWidth) _tabs.scrollLeft = fim + fadeDir - _tabs.clientWidth;
  }
  _syncTabFades();
}

/** O esmaecimento da esquerda só existe quando há conteúdo para trás. */
function _syncTabFades() {
  if (!_tabs) return;
  _tabs.classList.toggle('cfg-tabs--scrolled', _tabs.scrollLeft > 2);
  _tabs.classList.toggle('cfg-tabs--overflow', _tabs.scrollWidth > _tabs.clientWidth + 2);
}

/**
 * Faixa de estado: um ponto por serviço, e a frase do que pede atenção. Lê o
 * que está GRAVADO (`_original`), não o que está sendo digitado — o estado é
 * do que o daemon usa agora.
 *
 * A faixa completa (frase + chip por serviço) mora só na aba Conexões, onde a
 * saúde de cada conexão é o assunto. Nas demais ela ocupava um quarto da tela
 * do iPhone para repetir o que não estava em jogo; ali sobra uma linha, e só
 * quando algum serviço pede atenção.
 */
function _renderState() {
  const servicos = [..._servicos().values()];
  // A IA é a única cujo estado segue a escolha na tela: o resto mostra o gravado.
  const ia = _cardStatus('llm');
  const posIa = servicos.findIndex(sv => sv.id === 'llm');
  if (posIa >= 0 && ia) servicos[posIa] = { ...servicos[posIa], ...ia };
  const atencao = servicos.filter(sv => sv.state === 'warn');
  const completa = _abaAtiva === 'conexoes';
  if (!completa && !atencao.length) {
    _state.hidden = true;
    _state.innerHTML = '';
    return;
  }
  const frase = atencao.length
    ? `<strong>${h('connections.attention', { count: atencao.length })}</strong> `
      + `<span class="state-strip-why">${esc(atencao.map(sv => `${sv.label}: ${sv.text}`).join(' · '))}</span>`
    : `<strong>${h('connections.healthy')}</strong>`;
  if (!completa) {
    const acao = M.stateAction(servicos, _payload.consentHealth);
    const botao = !acao ? ''
      : acao.kind === 'link'
        ? `<a class="btn btn--ghost state-strip-act" href="${esc(acao.href)}" target="_blank" rel="noopener">${esc(acao.label)}</a>`
        : `<button type="button" class="btn btn--ghost state-strip-act" data-service-action="${esc(acao.svc)}">${esc(acao.label)}</button>`;
    _state.className = 'state-strip state-strip--compact';
    _state.innerHTML = `<span class="sdot sdot--warn state-strip-dot" aria-hidden="true"></span>`
      + `<p class="state-strip-msg">${frase}</p>${botao}`;
    _state.hidden = false;
    return;
  }
  servicos.push({ id: 'webpush', label: t('channels.iphone'), state: _original.webpush?.enable ? 'ok' : 'off',
    text: t(_original.webpush?.enable ? 'connections.configured' : 'connections.notConfigured'), configured: Boolean(_original.webpush?.enable) });
  const chips = servicos.map(sv => `<button type="button" class="chip chip--btn svc-chip" data-svc="${esc(sv.id)}"
      data-tooltip="${esc(sv.text)}" aria-label="${esc(`${sv.label}: ${sv.text}`)}">
      <span class="sdot sdot--${sv.state}" aria-hidden="true"></span>${esc(sv.label)}</button>`).join('');
  // A ação resolve o primeiro problema sem sair da faixa.
  const acao = M.stateAction(servicos, _payload.consentHealth);
  const botao = !acao ? ''
    : acao.kind === 'link'
      ? `<a class="btn btn--ghost state-strip-act" href="${esc(acao.href)}" target="_blank" rel="noopener">${esc(acao.label)}</a>`
      : `<button type="button" class="btn btn--ghost state-strip-act" data-service-action="${esc(acao.svc)}">${esc(acao.label)}</button>`;
  _state.className = 'state-strip';
  _state.innerHTML = `<span class="sdot sdot--${atencao.length ? 'warn' : 'ok'} state-strip-dot" aria-hidden="true"></span>`
    + `<p class="state-strip-msg">${frase}</p><div class="svc-chips">${chips}</div>${botao}`;
  _state.hidden = false;
}

// ─── Estado da barra de ação ────────────────────────────────────────────────

function _pendingChanges(doc) {
  const values = doc || (_validateNumbers() ? _readForm() : null);
  if (!values) return [{ label: Locale.t('number.invalid') }];
  return M.collectChanges(_payload.schema, _original, values, _payload.keepSentinel, _mostrar);
}

/** A preferência de tom mudou, mas o shell ainda carrega o asset do modo antigo.
 * `Locale.sarcasmo` é congelado junto com o contexto: só um reload o recria. */
function _presentationPending() {
  if (!_payload) return false;
  const atual = _payload.sarcasmo === 'tars' ? 'tars' : 'desativado';
  return atual !== Locale.sarcasmo;
}

/** O shell em cache pode carregar o asset TARS errado; contorna-o uma vez. */
function _freshShellReload() {
  const fresh = new URL(location.href);
  fresh.searchParams.set('__actualplus_fresh_shell', '1');
  location.replace(fresh.href);
}

/** Entradas parciais/ambíguas ficam no DOM; nunca viram ausência no documento. */
function _validateNumbers(focus = false) {
  let first = null;
  for (const input of _form.querySelectorAll('input[data-path], input[data-conta-field="chequeEspecial"], input[data-conta-field="limiteCartao"], input[data-conta-field="contrapartida"], input[data-conta-field="contrapartidaTeto"]')) {
    const field = /** @type {HTMLInputElement} */ (input);
    const spec = field.dataset.contaField === 'contrapartida' ? { type: 'percent' }
      : field.dataset.contaField ? { type: 'money' }
        : _allVars().find(v => v.path === field.dataset.path);
    if (!spec || !['money', 'percent', 'number'].includes(spec.type)) continue;
    // Desabilitado, o valor não é usado nem enviado (ex.: margem manual com
    // origem automática). Limpa o erro antigo para ele não continuar travando
    // o Salvar, nem aparecendo ao lado de um campo que ninguém pode corrigir.
    if (field.disabled) {
      field.setCustomValidity('');
      field.setAttribute('aria-invalid', 'false');
      const nota = field.id ? document.getElementById(field.id + '-number-error') : null;
      if (nota) { nota.textContent = ''; nota.hidden = true; }
      continue;
    }
    let message = '';
    try {
      if (field.type === 'range' || field.type === 'number') M.fromControl(spec, field.value);
      else M.fromField(spec, field.value);
    } catch (error) { message = error.message; }
    field.setCustomValidity(message);
    field.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (!field.id) field.id = 'cfg-numeric-' + Array.from(_form.querySelectorAll('input')).indexOf(field);
    const id = field.id + '-number-error';
    let note = document.getElementById(id);
    if (!note && message) {
      note = document.createElement('p');
      note.id = id;
      note.className = 'cfg-err';
      field.closest('.cfg-input-wrap')?.insertAdjacentElement('afterend', note);
      if (!note.isConnected) field.insertAdjacentElement('afterend', note);
      field.setAttribute('aria-describedby', [field.getAttribute('aria-describedby'), id].filter(Boolean).join(' '));
    }
    if (note) { note.textContent = message; note.hidden = !message; }
    if (message && !first) first = field;
  }
  if (first && focus) first.focus();
  return !first;
}

function _syncSafetyMargin() {
  const mode = /** @type {HTMLSelectElement|null} */ (_form.querySelector('[data-path="plano.safetyMarginModo"]'));
  const value = /** @type {HTMLInputElement|null} */ (_form.querySelector('[data-path="plano.safetyMargin"]'));
  if (value) {
    value.disabled = (mode?.value || M.getPath(_payload.values, 'plano.safetyMarginModo') || 'manual') !== 'manual';
    value.closest('.cfg-row')?.classList.toggle('cfg-row--disabled', value.disabled);
    const note = /** @type {HTMLElement|null} */ (value.closest('.cfg-row')?.querySelector('[data-margin-hint]'));
    if (note) note.hidden = !value.disabled;
  }
}

/** Atualiza avisos sem reconstruir campos ou perder o foco. */
function _syncChannels(doc) {
  const values = doc || _readForm();
  const channels = M.notificationChannels(M.notifySpecs(_payload.schema), values,
    _payload.secrets, _payload.keepSentinel);
  const servicos = new Map(M.serviceStatuses({
    values, secrets: _payload.secrets, sourcesAvailable: _sources.available,
    consentHealth: _payload.consentHealth, llmModels: _llmModels, llmProbe: _llmProbe,
    notifySpecs: M.notifySpecs(_payload.schema),
    keepSentinel: _payload.keepSentinel,
  }).map(sv => [sv.id, sv]));
  let ausentes = 0;
  for (const [id, channel] of Object.entries(channels)) {
    const note = _form.querySelector(`[data-dependents="${id}"]`);
    if (note) note.textContent = t(channel.count ? 'channels.dependents' : 'channels.noDependents', { count: channel.count });
    if (!channel.configured) ausentes++;
    for (const cell of _form.querySelectorAll(`[data-channel-column="${id}"]`)) {
      cell.classList.toggle('cfg-mx-missing', !channel.configured);
    }
    const help = _form.querySelector(`[data-channel-help="${id}"]`);
    if (help) help.hidden = channel.configured;
    // O estado rico (resumo host → destinatário, aviso de canal ausente) vem do
    // modelo, calculado sobre a cópia de trabalho para reagir antes de salvar.
    const status = _form.querySelector(`[data-conn-status="${id}"]`);
    if (status) status.innerHTML = _connStatusInner(servicos.get(id));
  }
  const missingNote = _form.querySelector('[data-channel-missing-note]');
  if (missingNote) {
    missingNote.hidden = ausentes === 0;
    missingNote.textContent = ausentes
      ? t(ausentes === 1 ? 'channels.configureBelow_one' : 'channels.configureBelow_other', { count: ausentes })
      : '';
  }
}

function _syncActions(numerosValidos) {
  _syncSafetyMargin();
  const valid = numerosValidos === undefined ? _validateNumbers() : numerosValidos;
  if (!valid) {
    // A barra continua dizendo que há alteração (o número inválido não vira
    // ausência no documento), mas o Salvar fica bloqueado.
    _btnSave.disabled = true;
    _actions.hidden = false;
    _actionsInfo.textContent = t('save.unsaved', { count: 1 });
    return;
  }
  const doc = _readForm();
  _syncChannels(doc);
  const n = _pendingChanges(doc).length;
  _btnSave.disabled = _saving;
  _actions.hidden = n === 0;
  _actionsInfo.textContent = n === 0 ? ''
    : t('save.unsaved', { count: n });
}

// ─── Eventos ─────────────────────────────────────────────────────────────────

/** @param {Event} ev */
/**
 * Grava a preferência e recarrega a página para os textos novos valerem. Com
 * alteração não salva o reload espera: perder o formulário por causa de um
 * seletor de tom seria pior que adiar o tom.
 * @param {HTMLInputElement} input
 */
async function _onSarcasmChange(input) {
  const anterior = _payload.sarcasmo === 'tars' ? 'tars' : 'desativado';
  const value = input.checked ? 'tars' : 'desativado';
  if (value === anterior) return;
  input.disabled = true;
  try {
    const r = await apiFetch('/api/sarcasm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value }),
    });
    if (!r) return;
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || t('errors.update'));
    _payload.sarcasmo = data.sarcasmo;
    if (_pendingChanges().length) {
      showToast(t('sarcasm.saved'), 'ok', 7000);
      return;
    }
    // Contorna o shell em cache uma vez: o tom novo precisa valer já, e o SW
    // entrega HTML antigo antes de revalidar (mesmo mecanismo do idioma).
    _freshShellReload();
  } catch (e) {
    input.checked = anterior === 'tars';
    showToast(t('errors.updateDetail', { detail: e && e.message ? e.message : String(e) }), 'error');
  } finally {
    input.disabled = false;
  }
}

/** @param {HTMLInputElement} input */
async function _onUpdateNoticeChange(input) {
  const value = input.checked;
  input.disabled = true;
  try {
    const r = await apiFetch('/api/update-notice', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value }),
    });
    if (!r) return;
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || t('errors.update'));
    _payload.avisarVersaoNova = data.avisarVersaoNova;
    showToast(t('updateNotice.saved'), 'ok');
  } catch (e) {
    input.checked = !value;
    showToast(t('errors.updateDetail', { detail: e && e.message ? e.message : String(e) }), 'error');
  } finally {
    input.disabled = false;
  }
}

function _onFormInput(ev) {
  const alvo = /** @type {HTMLElement} */ (ev.target);
  // Credencial ou provedor mudou: a prova anterior deixou de valer. Só o
  // provedor afetado perde a prova; a escolha de principal/reserva, todos.
  const caminhoLlm = alvo.getAttribute?.('data-path') || '';
  if (caminhoLlm === 'llm.provider' || caminhoLlm === 'llm.backupProvider') _invalidateLlmProbe();
  else if (caminhoLlm.startsWith('llm.')) {
    const provedor = _llmFieldProvider(caminhoLlm);
    if (provedor) _invalidateLlmProbe(provedor);
  }
  if (alvo.matches?.('[data-sarcasm]') && ev.type === 'change') {
    _onSarcasmChange(/** @type {HTMLInputElement} */ (alvo));
    return;
  }
  if (alvo.matches?.('[data-update-notice]')) {
    if (ev.type === 'change') _onUpdateNoticeChange(/** @type {HTMLInputElement} */ (alvo));
    return;
  }
  if (alvo.matches?.('.cfg-range')) _onSliderInput(/** @type {HTMLInputElement} */ (alvo));
  if (alvo.matches?.('[data-chip-add]') && ev.type === 'change') {
    const nome = /** @type {HTMLSelectElement} */ (alvo).value;
    const lista = /** @type {HTMLElement|null} */ (alvo.closest('[data-chiplist]'));
    if (nome && lista) _mudaChipList(lista, (spec, texto) => M.chipListAdd(spec, texto, nome));
    return;
  }
  if (alvo.matches?.('.cfg-chipsel:not([data-chip-add])')) {
    alvo.classList.toggle('cfg-chipsel--empty', !(/** @type {HTMLSelectElement} */ (alvo).value));
  }
  const campo = alvo.getAttribute?.('data-conta-field') || '';
  if (campo === 'papel') _onPapelChange(/** @type {HTMLSelectElement} */ (alvo));
  if (campo === 'rotulo') {
    const nome = alvo.closest('[data-conta-row]')?.querySelector('[data-conta-nome]');
    if (nome) nome.textContent = /** @type {HTMLInputElement} */ (alvo).value.trim() || t('accounts.new');
  }
  let numerosValidos;
  if (['chequeEspecialModo', 'id', 'chequeEspecial', 'limiteCartao'].includes(campo)) {
    numerosValidos = _validateNumbers();
    if (!numerosValidos) { _syncActions(false); return; }
    const linha = alvo.closest('[data-conta-row]');
    const id = /** @type {HTMLInputElement|null} */ (linha?.querySelector('[data-conta-field="id"]'))?.value.trim();
    const cheque = M.fromField({ type: 'money' }, /** @type {HTMLInputElement|null} */ (linha?.querySelector('[data-conta-field="chequeEspecial"]'))?.value || '');
    const nota = linha?.querySelector('[data-conta-note]');
    const modo = /** @type {HTMLSelectElement|null} */ (linha?.querySelector('[data-conta-field="chequeEspecialModo"]'))?.value;
    if (nota) nota.innerHTML = _contaProfileNoteHtml({ id, chequeEspecial: cheque }, modo === 'manual' ? 'manual' : 'auto');
  }
  if (ev.type === 'change' && _allVars().some(spec => [spec.showWhen].flat().some(c => c?.path === alvo.getAttribute('data-path')))) {
    _revealed.clear();
    const open = [..._form.querySelectorAll('details[open][data-options]')].map(el => el.getAttribute('data-options'));
    _payload.values = _readForm();
    _render();
    if (['llm.provider', 'llm.backupProvider'].includes(alvo.getAttribute('data-path') || '')) void _refreshLlmModels();
    for (const id of open) {
      const details = /** @type {HTMLDetailsElement|null} */ (_form.querySelector(`[data-options="${id}"]`));
      Dobras.forceOpen(details);
    }
  }
  if (_isLlmCredentialField(alvo)) {
    if (_llmModelsTimer) clearTimeout(_llmModelsTimer);
    _llmModelsTimer = setTimeout(() => { void _refreshLlmModels(); }, 400);
  }
  _syncActions(numerosValidos);
}

/**
 * Papel trocado: o chip da linha fechada acompanha, e o cheque especial aparece
 * em conta corrente (ou quando já tem valor).
 * @param {HTMLSelectElement} select
 */
function _onPapelChange(select) {
  const linha = select.closest('[data-conta-row]');
  const chip = linha?.querySelector('[data-conta-chip]');
  if (chip) chip.textContent = PAPEL_CHIP[select.value] || select.value;
  const bloco = /** @type {HTMLElement|null} */ (linha?.querySelector('[data-conta-cheque]'));
  const valor = /** @type {HTMLInputElement|null} */ (linha?.querySelector('[data-conta-field="chequeEspecial"]'))?.value.trim();
  if (bloco) bloco.hidden = select.value !== 'corrente' && !valor;
  const blocoCartao = /** @type {HTMLElement|null} */ (linha?.querySelector('[data-conta-cartao]'));
  const valorCartao = /** @type {HTMLInputElement|null} */ (linha?.querySelector('[data-conta-field="limiteCartao"]'))?.value.trim();
  if (blocoCartao) blocoCartao.hidden = select.value !== 'cartao' && !valorCartao;
  const contrapartida = /** @type {HTMLElement|null} */ (linha?.querySelector('[data-conta-contrapartida]'));
  if (contrapartida) {
    const preenchido = ['contrapartida', 'contrapartidaTeto']
      .some(campo => /** @type {HTMLInputElement|null} */ (linha?.querySelector(`[data-conta-field="${campo}"]`))?.value.trim());
    contrapartida.hidden = select.value !== 'previdencia' && !preenchido;
  }
}

/**
 * Razão de um teto/piso de pilar como está NA TELA: o cursor, se alguém mexeu;
 * senão o valor gravado (65,5% continua 65,5% até alguém mexer).
 * @param {string} path @returns {number|undefined}
 */
function _pillarRatioOnScreen(path) {
  const range = /** @type {HTMLInputElement|null} */ (
    _form?.querySelector(`.cfg-range[data-path="${path}"]`));
  if (range && range.dataset.touched === '1') {
    return M.fromControl(_allVars().find(v => v.path === path), range.value);
  }
  return M.getPath(_payload.values, path);
}

/** Total dos quatro pilares, ao pé do cartão "Quanto cabe em cada pilar?". */
function _pillarSumHtml() {
  const soma = M.pillarRatioSum(_payload.schema, _pillarRatioOnScreen);
  return `<p class="cfg-pillar-sum num${soma.over ? ' cfg-pillar-sum--over' : ''}" data-pillar-sum
    role="status" aria-live="polite">${esc(soma.text)}</p>`;
}

/** @param {HTMLInputElement} range */
function _onSliderInput(range) {
  range.dataset.touched = '1';
  const spec = _allVars().find(v => v.path === range.getAttribute('data-path'));
  range.style.setProperty('--fill', `${M.sliderFill(spec, range.value)}%`);
  const texto = M.sliderText(spec, M.fromControl(spec, range.value));
  range.setAttribute('aria-valuetext', texto);
  const saida = range.parentElement?.querySelector('.cfg-slider-val');
  if (saida) saida.textContent = texto;
  if (M.PILLAR_RATIO_PATHS.includes(spec.path)) {
    const total = _form?.querySelector('[data-pillar-sum]');
    if (total) total.outerHTML = _pillarSumHtml();
  }
}

/** Depois de adicionar uma conta nova: a contagem do rodapé acompanha, e ele some vazio. */
function _atualizarPendentes() {
  const rodape = _e('cfg-pending');
  if (!rodape) return;
  const n = rodape.querySelectorAll('.cfg-pending-row').length;
  if (n === 0) { rodape.remove(); return; }
  const rotulo = rodape.querySelector('.cfg-pending-n');
  if (rotulo) rotulo.textContent = t('accounts.pending', { count: n });
}

/** @param {HTMLElement} target */
function _sendAnnualReview(target) {
  const button = /** @type {HTMLElement|null} */ (target.closest('[data-send-annual]'));
  void window.AppActions.emailResend('annual', t('schema.fields.notify.annual.label'), button);
}

/** @param {Event} ev */
async function _onFormClick(ev) {
  const alvo = /** @type {HTMLElement} */ (ev.target);
  if (alvo.closest('[data-llm-test]')) {
    void _testLlmConnection(/** @type {HTMLButtonElement} */ (alvo.closest('[data-llm-test]')));
    return;
  }
  if (alvo.closest('[data-send-annual]')) { _sendAnnualReview(alvo); return; }
  if (alvo.closest('[data-restart]')) { _restart(); return; }
  if (alvo.closest('[data-svc], [data-service-action]')) { _onStateClick(ev); return; }
  const conectar = /** @type {HTMLElement|null} */ (alvo.closest('[data-pluggy-connect], [data-pluggy-update]'));
  if (conectar) { void _pluggyOpenWidget(conectar.getAttribute('data-pluggy-update')); return; }
  const apelido = /** @type {HTMLElement|null} */ (alvo.closest('[data-pluggy-alias]'));
  if (apelido) { _pluggyOpenAliasWindow(apelido.getAttribute('data-pluggy-alias') || ''); return; }
  const vincular = /** @type {HTMLElement|null} */ (alvo.closest('[data-pluggy-link]'));
  if (vincular) { void _pluggyOpenLinkWindow(vincular.getAttribute('data-pluggy-link') || ''); return; }
  const remover = /** @type {HTMLElement|null} */ (alvo.closest('[data-pluggy-remove]'));
  if (remover) { void _pluggyRemove(remover.getAttribute('data-pluggy-remove') || ''); return; }
  const editar = alvo.closest('[data-editar]');
  if (editar) { _toggleConnection(editar.getAttribute('data-editar') || ''); return; }
  const tirar = /** @type {HTMLElement|null} */ (alvo.closest('[data-chip-del]'));
  if (tirar) {
    const nome = tirar.getAttribute('data-chip-del') || '';
    const lista = /** @type {HTMLElement|null} */ (tirar.closest('[data-chiplist]'));
    if (lista) _mudaChipList(lista, (spec, texto) => M.chipListRemove(spec, texto, nome));
    return;
  }
  const noQuadro = /** @type {HTMLElement|null} */ (alvo.closest('[data-pcat], [data-pgroup]'));
  if (noQuadro) { _onBoardClick(noQuadro); return; }
  if (alvo.closest('[data-conta-del]')) {
    alvo.closest('[data-conta-row]')?.remove();
    _syncActions();
    return;
  }
  if (alvo.closest('#cfg-conta-add')) {
    _e('cfg-contas').insertAdjacentHTML('beforeend', _contaRowHtml({ papel: 'corrente' }, _papeis(), '', { aberta: true }));
    /** @type {HTMLElement|null} */ (_e('cfg-contas').lastElementChild?.querySelector('.cfg-conta-id'))?.focus();
    _syncActions();
    return;
  }
  const pendingBtn = /** @type {HTMLElement|null} */ (alvo.closest('[data-pending-add]'));
  if (pendingBtn) {
    const conta = {
      id: pendingBtn.dataset.pendingAdd,
      rotulo: pendingBtn.dataset.pendingName,
      papel: pendingBtn.dataset.pendingPapel,
      pluggy: pendingBtn.dataset.pendingPluggy === '1',
    };
    // Entra aberta: o papel é sugestão, e é aqui que se confere.
    _e('cfg-contas').insertAdjacentHTML('beforeend', _contaRowHtml(conta, _papeis(), '', { aberta: true }));
    pendingBtn.closest('.cfg-pending-row')?.remove();
    _atualizarPendentes();
    _syncActions();
    return;
  }
  const confirmBtn = /** @type {HTMLButtonElement|null} */ (alvo.closest('[data-identity-confirm]'));
  if (confirmBtn) {
    const id = confirmBtn.dataset.identityConfirm;
    confirmBtn.disabled = true;
    apiFetch('/api/identity-confirm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
    }).then(async r => {
      if (!r) return;
      const data = await r.json();
      if (!r.ok || !data.ok) { confirmBtn.disabled = false; showToast(data.error || t('errors.confirm'), 'warning'); return; }
      confirmBtn.closest('.cfg-identity-row')?.remove();
      if (!_e('cfg-identity')?.querySelector('.cfg-identity-row')) _e('cfg-identity')?.remove();
    }).catch(e => {
      confirmBtn.disabled = false;
      showToast(t('identity.networkError', { detail: e.message || String(e) }), 'error');
    });
    return;
  }
  const dismissBtn = /** @type {HTMLButtonElement|null} */ (alvo.closest('[data-identity-dismiss]'));
  if (dismissBtn) {
    const id = dismissBtn.dataset.identityDismiss;
    // O servidor marca o candidato como descartado em definitivo: mergeBatch
    // não o traz de volta. Perguntar antes é a única chance de desfazer.
    const ok = await _confirmOnce('identity-dismiss', {
      title: t('identity.discardTitle'),
      body: t('identity.discardBody'),
      confirmLabel: t('actions.discard'),
      cancelLabel: Locale.t('actions.cancel'),
      danger: true,
    });
    if (!ok) return;
    dismissBtn.disabled = true;
    apiFetch('/api/identity-dismiss', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
    }).then(async r => {
      if (!r) return;
      const data = await r.json();
      if (!r.ok || !data.ok) { dismissBtn.disabled = false; showToast(data.error || t('errors.discard'), 'warning'); return; }
      dismissBtn.closest('.cfg-identity-row')?.remove();
      if (!_e('cfg-identity')?.querySelector('.cfg-identity-row')) _e('cfg-identity')?.remove();
    }).catch(e => {
      dismissBtn.disabled = false;
      showToast(t('identity.networkError', { detail: e.message || String(e) }), 'error');
    });
  }
}

/**
 * Troca a aba ativa. Lê o formulário antes: a aba que sai é desmontada do DOM,
 * e sem isto o que o usuário digitou nela iria embora sem aviso. Usado pela aba
 * em si e por "Ir para o campo" de Próximos passos.
 * @param {string} aba
 * @returns {boolean} se a aba realmente trocou; `false` quando a validação
 * barrou a saída (o foco fica no campo a corrigir, não na aba antiga).
 */
function _goToTab(aba) {
  if (_saving) return false;
  aba = M.normalizeTab(aba);
  if (!_validateNumbers(true)) return false;
  _payload.values = _readForm();
  _abaAtiva = aba;
  _render();
  return true;
}

/** Âncora `#cfg-captura-panel` na URL: a aba já foi escolhida pela query; falta
 * rolar até o painel depois que a Configuração terminar de carregar. */
function _scrollToCapturaFromUrl() {
  if (location.hash !== '#cfg-captura-panel') return;
  _form?.querySelector('#cfg-captura-panel')?.scrollIntoView({ block: 'start' });
}

/**
 * Abre ou fecha as credenciais de um cartão de conexão. Relê o formulário
 * antes, como a troca de aba: o cartão que fecha sai do DOM.
 * @param {string} id
 */
function _toggleConnection(id) {
  if (!_validateNumbers(true)) return;
  _payload.values = _readForm();
  if (_editando.has(id)) _editando.delete(id); else _editando.add(id);
  _render();
  const botao = /** @type {HTMLElement|null} */ (_form.querySelector(`[data-editar="${id}"]`));
  botao?.focus();
  if (_editando.has(id)) /** @type {HTMLElement|null} */ (_form.querySelector(`#cfg-conn-${id} .cfg-input`))?.focus();
}

/**
 * Abre a aba, o cartão e Mais opções antes de focar o campo.
 * @param {string} path
 */
function _goToField(path) {
  const onde = M.fieldLocation(_payload.schema, path);
  if (!onde) return;
  _revealed.add(path);
  if (onde.tier === 'connection') _editando.add(onde.section);
  _goToTab(onde.tab);
  const options = /** @type {HTMLDetailsElement|null} */ (_form.querySelector(`[data-options="${onde.section}"]`));
  if (onde.tier === 'advanced') Dobras.forceOpen(options);
  // Campo que é parte de um controle de cartão (o quadro de pilares) não tem
  // `data-path` próprio: o controle declara por quais caminhos responde.
  const campo = /** @type {HTMLElement|null} */ (_form.querySelector(`[data-path="${path}"]:not([type="hidden"])`)
    || _form.querySelector(`[data-focus-for~="${path}"]`));
  campo?.scrollIntoView({ block: 'center' });
  campo?.focus();
}

/** Abre a aba do cartão que o chip da faixa de estado nomeia. @param {Event} ev */
function _onStateClick(ev) {
  const chip = /** @type {HTMLElement} */ (ev.target).closest('[data-svc], [data-service-action]');
  if (!chip) return;
  const id = chip.getAttribute('data-svc') || chip.getAttribute('data-service-action') || '';
  _goToTab(_payload.schema.find(s => s.id === id)?.tab || 'conexoes');
  const card = _form.querySelector(`[data-q="${id}"]`);
  if (card && id === 'webpush') { card.setAttribute('tabindex', '-1'); card.focus(); }
  card?.scrollIntoView({ block: 'start' });
  /** @type {HTMLElement|null} */ (_form.querySelector(`[data-editar="${id}"]`))?.focus();
}

/** @param {boolean} aberto */
function _setMenu(aberto) {
  _menu.hidden = !aberto;
  _more.setAttribute('aria-expanded', String(aberto));
  if (aberto) /** @type {HTMLElement|null} */ (_menu.querySelector('[role="menuitem"]'))?.focus();
}

/** @param {Event} ev */
function _onMoreClick(ev) {
  ev.stopPropagation();
  _setMenu(_menu.hidden);
}

/** Clique fora ou Esc fecham o menu ⋯. @param {Event} ev */
function _onDocClick(ev) {
  if (_menu && !_menu.hidden && !_menu.contains(/** @type {Node} */ (ev.target))) _setMenu(false);
}

/** @param {KeyboardEvent} ev */
function _onDocKey(ev) {
  // Esc é do diálogo inteiro, não só do campo da busca: mesmo que o foco tenha
  // saído do input, a paleta fecha.
  if (ev.key === 'Escape' && _pal && !_pal.hidden) { ev.preventDefault(); _closePalette(); return; }
  if (ev.key === 'Escape' && _menu && !_menu.hidden) { _setMenu(false); _more.focus(); return; }
  if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && ev.key.toLowerCase() === 'k' && _pal) {
    ev.preventDefault();
    _setMenu(false);
    _openPalette();
  }
}

/** @param {Event} ev */
async function _onMenuClick(ev) {
  const item = /** @type {HTMLElement} */ (ev.target).closest('[data-menu]');
  if (!item) return;
  _setMenu(false);
  await _restart();
}

/** Confirmações em andamento por ação. @type {Set<string>} */
const _asking = new Set();

/**
 * Pergunta uma vez por ação: enquanto a confirmação está aberta, repetir o gesto
 * (Enter, duplo clique) não abre outra nem repete o envio.
 * @param {string} acao
 * @param {Parameters<typeof confirmDialog>[0]} opts
 * @returns {Promise<boolean>} false se recusada ou se já havia uma pergunta aberta
 */
async function _confirmOnce(acao, opts) {
  if (_asking.has(acao)) return false;
  _asking.add(acao);
  try {
    return await confirmDialog(opts);
  } finally {
    _asking.delete(acao);
  }
}

/**
 * Reinicia o daemon. O `RestartSec=60` do unit deixa o serviço ~1min fora do
 * ar, por isso pergunta antes: o reload em memória é o caminho normal.
 */
async function _restart() {
  const ok = await _confirmOnce('restart', {
    title: t('restart.title'),
    body: t('restart.body'),
    confirmLabel: t('restart.confirm'),
    cancelLabel: Locale.t('actions.cancel'),
  });
  if (!ok) return;
  try {
    const r = await apiFetch('/api/restart', { method: 'POST' });
    if (!r) return;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    showToast(t('restart.success'), 'ok', 6000);
  } catch (e) {
    showToast(t('errors.restartDetail', { detail: e && e.message ? e.message : String(e) }), 'error');
  }
}

// ─── Busca ⌘K ───────────────────────────────────────────────────────────────

function _openPalette() {
  if (_saving || !_pal.hidden) return;
  _palDe = /** @type {HTMLElement|null} */ (document.activeElement);
  _pal.hidden = false;
  _palTrapBackground(true);
  _palQ.value = '';
  _renderPalette();
  _palQ.focus();
}

/**
 * `aria-modal` só descreve o comportamento: aqui o fundo fica `inert` de fato,
 * para o Tab (e o leitor de tela) não alcançarem controles atrás da paleta. A
 * marcação sobe a árvore, porque o diálogo está aninhado no conteúdo da página.
 * @param {boolean} ativo
 */
function _palTrapBackground(ativo) {
  if (!_pal) return;
  if (!ativo) {
    for (const el of _palInertes) el.removeAttribute('inert');
    _palInertes = [];
    return;
  }
  _palInertes = [];
  for (let no = /** @type {HTMLElement|null} */ (_pal); no && no !== document.body; no = no.parentElement) {
    const pai = no.parentElement;
    if (!pai) break;
    for (const irmao of pai.children) {
      if (irmao === no || irmao.hasAttribute('inert')) continue;
      irmao.setAttribute('inert', '');
      _palInertes.push(/** @type {HTMLElement} */ (irmao));
    }
  }
}

/** @param {boolean} [devolverFoco] */
function _closePalette(devolverFoco = true) {
  if (!_pal || _pal.hidden) return;
  _pal.hidden = true;
  _palTrapBackground(false);
  if (devolverFoco) _palDe?.focus();
}

function _renderPalette() {
  const indice = M.buildSearchIndex(_payload.schema, _payload.tabs);
  const consulta = _palQ.value.trim();
  const ajustes = consulta ? M.searchSettings(indice, consulta, 8).filter(r => r.kind === 'field') : [];
  // O atalho para reiniciar aparece no fim da busca.
  const menu = indice.filter(e => e.kind === 'menu').map(e => ({ ...e, marca: null }));
  _palResults = [...ajustes, ...menu];
  _palAtivo = 0;
  const vazio = !consulta
    ? `<li class="cfg-pal-empty">${h('search.prompt')}</li>`
    : !ajustes.length ? `<li class="cfg-pal-empty">${h('search.empty')}</li>` : '';
  const atual = _validateNumbers() ? _readForm() : _payload.values;
  const linha = (r, i) => {
    const rotulo = r.marca
      ? `${esc(r.marca.antes)}<mark>${esc(r.marca.trecho)}</mark>${esc(r.marca.depois)}` : esc(r.label);
    const onde = r.kind === 'field' ? `${esc(r.where)} · <code>${esc(r.path)}</code>` : esc(r.hint || '');
    return `<li class="cfg-pal-opt" role="option" id="cfg-pal-opt-${i}" data-pal-i="${i}" aria-selected="${i === 0}">
      <span class="cfg-pal-lbl">${rotulo}</span>
      <span class="cfg-pal-where trunc">${onde}</span>
      <span class="cfg-pal-val trunc">${esc(_valorResumo(r, atual))}</span>
    </li>`;
  };
  const secaoAjustes = ajustes.length
    ? `<li class="cfg-pal-sec" role="presentation">${h('search.settings')}</li>${ajustes.map(linha).join('')}` : vazio;
  const secaoMenu = `<li class="cfg-pal-sec" role="presentation">${h('search.menu')}</li>${menu.map((r, j) => linha(r, ajustes.length + j)).join('')}`;
  _palList.innerHTML = secaoAjustes + secaoMenu;
  _palQ.setAttribute('aria-activedescendant', 'cfg-pal-opt-0');
}

/**
 * O valor atual de um resultado, para a busca responder "como está?" sem
 * abrir o campo. Segredo diz só se está preenchido.
 * @param {any} r @param {any} doc @returns {string}
 */
function _valorResumo(r, doc) {
  if (r.kind !== 'field' || r.path !== r.target) return '';
  const spec = _allVars().find(v => v.path === r.path);
  if (!spec) return '';
  if (spec.secret) return _payload.secrets[spec.path] ? t('value.set') : t('value.empty');
  const valor = M.getPath(doc, spec.path);
  if (spec.type === 'accounts') return t('accounts.count', { count: Array.isArray(valor) ? valor.length : 0 });
  return M.describeValue(spec, valor === undefined ? spec.default : valor);
}

/** @param {number} i */
function _destacar(i) {
  if (!_palResults.length) return;
  _palAtivo = (i + _palResults.length) % _palResults.length;
  for (const el of _palList.querySelectorAll('[data-pal-i]')) {
    el.setAttribute('aria-selected', String(Number(el.getAttribute('data-pal-i')) === _palAtivo));
  }
  _palQ.setAttribute('aria-activedescendant', `cfg-pal-opt-${_palAtivo}`);
  _palList.querySelector(`#cfg-pal-opt-${_palAtivo}`)?.scrollIntoView({ block: 'nearest' });
}

/** @param {number} i */
async function _escolher(i) {
  const r = _palResults[i];
  if (!r) return;
  _closePalette(false);
  if (r.kind === 'menu') {
    await _restart();
    return;
  }
  _goToField(r.target);
}

/** @param {KeyboardEvent} ev */
function _onPalKey(ev) {
  if (ev.key === 'ArrowDown') { ev.preventDefault(); _destacar(_palAtivo + 1); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); _destacar(_palAtivo - 1); }
  else if (ev.key === 'Enter') { ev.preventDefault(); void _escolher(_palAtivo); }
  else if (ev.key === 'Escape') { ev.preventDefault(); _closePalette(); }
  else if (ev.key === 'Tab') {
    // O campo é o único controle focável do diálogo; com o fundo inerte, o Tab
    // não pode ir para o navegador nem escapar para trás da sobreposição.
    ev.preventDefault();
    _palQ.focus();
  }
}

/** @param {Event} ev */
function _onPalClick(ev) {
  const alvo = /** @type {HTMLElement} */ (ev.target);
  const opcao = alvo.closest('[data-pal-i]');
  if (opcao) { void _escolher(Number(opcao.getAttribute('data-pal-i'))); return; }
  // Clique no fundo escurecido fecha; dentro da caixa, não.
  if (alvo === _pal) _closePalette();
}

/** @param {Event} ev */
function _onTabsClick(ev) {
  const botao = /** @type {HTMLElement} */ (ev.target).closest('[data-aba]');
  if (!botao) return;
  if (!_goToTab(botao.getAttribute('data-aba') || '')) return;
  // `_goToTab` reconstrói a navegação; sem devolver o foco, ativar a aba com
  // Enter/Espaço deixaria o teclado no body. Só quando a troca aconteceu: com
  // número inválido, o foco é do campo que precisa ser corrigido.
  /** @type {HTMLElement|null} */ (_tabs?.querySelector('[data-aba][aria-pressed="true"]'))?.focus();
}

async function _onSave() {
  if (_saving) return;
  if (!_validateNumbers(true)) return;
  const doc = _readForm();
  for (const spec of _allVars()) {
    if (!M.fieldVisible(spec, doc, _mostrar)) M.setPath(doc, spec.path, M.getPath(_original, spec.path));
  }
  const llmErros = M.llmIssues(doc, _allVars());
  if (llmErros.length) {
    _payload.values = doc;
    _erros = M.errorsByPath(llmErros);
    _render();
    showToast(t('save.fieldErrors', { count: _erros.size }), 'error');
    return;
  }
  const mudancas = M.collectChanges(_payload.schema, _original, doc, _payload.keepSentinel, _mostrar);
  if (!mudancas.length) {
    // A troca de tom já foi gravada e o formulário não tem mais nada pendente:
    // é o momento seguro para aplicar o modo novo.
    if (_presentationPending()) _freshShellReload();
    return;
  }

  let token = loader.token();
  let putPending = false;
  _setSaving(true);
  try {
    const ok = await _confirmOnce('save', {
      title: t('save.title'),
      body: _changesNode(mudancas),
      confirmLabel: t('actions.save'),
      cancelLabel: Locale.t('actions.cancel'),
    });
    if (!ok || !loader.isCurrent(token)) return;

    putPending = true;
    const r = await apiFetch('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(doc),
    });
    if (!r) return;
    if (r.status === 409) { showToast(t('save.syncBusy'), 'warning'); return; }
    const data = await r.json();
    putPending = false;

    if (!r.ok || !data.ok) {
      const lista = data.errors || [{ path: '', message: data.error || t('errors.save') }];
      const erros = M.errorsByPath(lista);
      // O render parte da cópia de trabalho: sem gravar nela o que foi enviado,
      // o que estava digitado na aba aberta sumiria junto com o erro — e o
      // índice de `contas[i]` apontaria para a lista antiga.
      if (loader.isCurrent(token)) {
        _payload.values = doc;
        _erros = erros;
        _errosContas = M.rowErrors(lista, 'contas');
        _render();
      }
      showToast(t('save.fieldErrors', { count: erros.size }), 'error');
      return;
    }
    if (data.restartNeeded?.length) {
      showToast(t('save.restart', { fields: data.restartNeeded.join(', ') }), 'warning', 6000);
    } else {
      showToast(t('save.success'), 'ok');
    }
    if (!loader.isCurrent(token)) return;

    _erros = new Map();
    _errosContas = M.rowErrors([], 'contas');
    const locale = data.locale || doc.localization?.locale || Locale.locale;
    Locale.remember(locale);
    if (locale !== Locale.locale) { location.reload(); return; }
    // Sarcasmo adiado enquanto havia edição não salva: agora que o formulário
    // está seguro, recarregar recria o contexto Locale e troca o asset TARS.
    if (_presentationPending()) { _freshShellReload(); return; }
    loader.invalidate();
    token = loader.token();
    await _load(token, { afterSave: true });
  } catch (e) {
    if (putPending || loader.isCurrent(token)) showToast(t('errors.saveDetail', { detail: e && e.message ? e.message : String(e) }), 'error');
  } finally {
    if (loader.isCurrent(token)) {
      _setSaving(false);
      _syncActions();
    }
  }
}

/** @param {boolean} saving */
function _setSaving(saving) {
  _saving = saving;
  const content = _e('cfg-content');
  if (content) content.inert = saving;
  _btnSave.disabled = saving;
  _btnReset.disabled = saving;
}

/** @param {{label: string, de: string, para: string}[]} changes @returns {HTMLUListElement} */
function _changesNode(changes) {
  const list = document.createElement('ul');
  list.className = 'cfg-diff';
  for (const change of changes) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'cfg-diff-lbl';
    label.textContent = change.label;
    const before = document.createElement('span');
    before.className = 'cfg-diff-de';
    before.textContent = change.de;
    const arrow = document.createTextNode(' → ');
    const after = document.createElement('span');
    after.className = 'cfg-diff-para';
    after.textContent = change.para;
    item.append(label, before, arrow, after);
    list.appendChild(item);
  }
  return list;
}

function _onReset() {
  if (_saving) return;
  _invalidateLlmProbe();
  _payload.values = JSON.parse(JSON.stringify(_original));
  _erros = new Map();
  _errosContas = M.rowErrors([], 'contas');
  _render();
  // Descartar as edições também libera o reload que ficou adiado por causa delas.
  if (_presentationPending()) _freshShellReload();
}

// ─── Carga ───────────────────────────────────────────────────────────────────

/** Sugestões do orçamento: sem elas a página segue, com o aviso e a nova tentativa. */
function _fetchSources() {
  return apiFetch('/api/config/sources')
    .then(r => r ? r.json() : EMPTY_SOURCES)
    .catch(() => EMPTY_SOURCES);
}

function _retrySources() {
  const token = loader.token();
  void _fetchSources().then(src => { if (loader.isCurrent(token)) _applySources(src); });
}

/** @param {number} token @param {{afterSave?: boolean}} [options] */
async function _load(token, { afterSave = false } = {}) {
  // Reler o arquivo substitui a configuração: prova pendente ou aceita deixa
  // de corresponder ao que está na tela, mesmo que os valores sejam iguais.
  _invalidateLlmProbe();
  const configRequest = apiFetch('/api/config');
  const sourcesRequest = _fetchSources();
  const r = await configRequest;
  const cfg = r ? await r.json() : { ok: false, error: t('errors.load') };
  if (!loader.isCurrent(token)) return false;
  const preserveDraft = !afterSave && _refreshBlocked();
  if (!preserveDraft && !cfg.ok) throw new Error(cfg.error || t('errors.load'));
  void sourcesRequest.then(src => {
    if (loader.isCurrent(token)) _applySources(src);
  });
  if (preserveDraft) return false;

  if (cfg.localization && !cfg.localization.firstAccess) Locale.remember(cfg.localization.locale);
  // Reler o arquivo relê também as integrações; depois de salvar, o cartão fica como está.
  if (!afterSave) window.ComprasConfig?.release();
  _payload = cfg;
  _original = JSON.parse(JSON.stringify(cfg.values));
  _erros = M.errorsByPath(cfg.errors || []);
  _errosContas = M.rowErrors(cfg.errors, 'contas');

  const setup = _e('cfg-setup');
  setup.hidden = !cfg.setupNeeded;
  if (cfg.setupNeeded) {
    setup.innerHTML = `<strong>${h('page.paused')}</strong> ${h('page.blockingProblems', { count: cfg.errors.length })}`;
  }

  _renderBackupWarning(cfg);
  _renderNextSteps();
  _renderState();

  _render();
  // Depois do render, sem await: a página não espera a API do provedor. Roda de
  // novo a cada save — uma chave recém-salva passa a listar os modelos.
  void _refreshLlmModels();
  return true;
}

/**
 * Um aviso só para o que o backup deixou de levar ou de trazer.
 * @param {{removedSecrets?: {label: string, section: string, tab: string}[],
 *   backupWithoutConfig?: {reason: string}|null}} cfg
 */
function _renderBackupWarning({ removedSecrets = [], backupWithoutConfig }) {
  const linhas = [];
  if (backupWithoutConfig) {
    const motivos = /** @type {Record<string, string>} */ ({
      leitura: t('page.backupReasonRead'),
      json: t('page.backupReasonJson'),
      estrutura: t('page.backupReasonShape'),
      gravacao: t('page.backupReasonWrite'),
      verificacao: t('page.backupReasonUnchecked'),
    });
    linhas.push(t('page.backupWithoutConfig', { reason: motivos[backupWithoutConfig.reason] }));
  }
  if (removedSecrets.length) {
    const campos = removedSecrets.map(i => `${i.label} (${i.tab} › ${i.section})`).join('; ');
    linhas.push(t('page.removedSecrets', { fields: campos }));
  }
  const aviso = _e('cfg-backup');
  aviso.hidden = !linhas.length;
  aviso.textContent = linhas.join(' ');
}

/** @param {any} src */
function _applySources(src) {
  const previous = _sources;
  _sources = src?.available ? src : EMPTY_SOURCES;
  const aviso = _e('cfg-sources-warn');
  aviso.hidden = _sources.available;
  if (!_sources.available) mountErrorState(aviso, t('page.sourcesWarning'), _retrySources);
  if (!previous.available && !_sources.available) return;

  // A faixa pode ter sido desenhada antes desta resposta, com o orçamento ainda não lido.
  _renderState();
  _renderConnStatuses();

  for (const card of M.cardsFor(_payload.schema, _abaAtiva, _mostrar, _payload.values)) {
    if (card.secao.control === 'pillarBoard') _refreshSourceBoard(card);
  }
  for (const spec of _allVars()) {
    if (!spec.dataSource || spec.dataSource === 'llmModels') continue;
    if (spec.type === 'accounts') _refreshSourceAccounts();
    else _refreshSourceField(spec);
  }
}

/** @param {any} spec */
function _refreshSourceField(spec) {
  const selector = `[data-path="${spec.path}"]`;
  const campo = /** @type {HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|null} */ (_form.querySelector(selector));
  if (!campo) return;
  const lista = /** @type {HTMLElement|null} */ (campo.closest('[data-chiplist]'));
  if (spec.type === 'categoryPairs') {
    _refreshCategoryPairs(/** @type {HTMLSelectElement} */ (campo));
  } else if (spec.control === 'chip' || spec.control === 'chipList') {
    const chip = campo.tagName === 'SELECT';
    if (!spec.categoryKind && Boolean(chip || lista) !== _sources.available) {
      _replaceSourceControl(spec, campo, lista);
    } else if (chip) {
      const { options, empty } = spec.categoryKind
        ? _categoryIdOptions(spec, campo.value, /** @type {HTMLSelectElement} */ (campo).selectedOptions[0]?.textContent)
        : _chipOptions(spec, campo.value);
      campo.innerHTML = options;
      campo.classList.toggle('cfg-chipsel--empty', empty);
    } else if (lista) {
      _refreshChipAdd(spec, lista, campo.value);
    }
  } else {
    _refreshSourceDatalist(spec, campo);
  }
}

/** @param {HTMLSelectElement} campo */
function _refreshCategoryPairs(campo) {
  const selected = [...campo.selectedOptions].map(option => ({
    id: option.value, rotulo: option.dataset.label || option.textContent.trim(),
  }));
  const { options, size, disabled } = _categoryPairOptions(selected);
  campo.innerHTML = options;
  campo.size = size;
  campo.disabled = disabled;
}

/** @param {any} spec @param {HTMLElement} campo */
function _refreshSourceDatalist(spec, campo) {
  const anchor = campo.closest('.cfg-input-wrap') || campo;
  const datalist = anchor.parentElement?.querySelector('datalist');
  const options = _datalistOptions(spec);
  if (datalist) {
    // Deixar uma lista vazia mantém o vínculo para a próxima recarga.
    datalist.innerHTML = options;
  } else if (options) {
    anchor.insertAdjacentHTML('afterend', `<datalist id="${esc(spec.path)}-opts">${options}</datalist>`);
    if (campo.tagName === 'INPUT') campo.setAttribute('list', `${spec.path}-opts`);
  }
}

/** @param {any} spec @param {HTMLElement} lista @param {string} texto */
function _refreshChipAdd(spec, lista, texto) {
  const add = /** @type {HTMLSelectElement|null} */ (lista.querySelector('[data-chip-add]'));
  const options = _chipAddOptions(M.chipListState(spec, texto).items);
  if (add && options) {
    const value = add.value;
    add.innerHTML = options;
    if ([...add.options].some(option => option.value === value)) add.value = value;
  } else if (add) {
    if (document.activeElement === add) lista.focus({ preventScroll: true });
    add.remove();
  } else if (options) {
    lista.querySelector('.cfg-chiplist-in')?.insertAdjacentHTML('beforeend', _chipAddHtml(spec, options));
  }
}

const _pendingSourceControls = new WeakSet();

/** Adia a troca até o foco sair do controle inteiro.
 * @param {Element} root @param {() => void} replace */
function _replaceAfterSourceFocus(root, replace) {
  if (!root.contains(document.activeElement)) {
    replace();
    return;
  }
  if (_pendingSourceControls.has(root)) return;
  _pendingSourceControls.add(root);
  root.addEventListener('focusout', function onFocusOut(ev) {
    if (root.contains(/** @type {Node|null} */ (/** @type {FocusEvent} */ (ev).relatedTarget))) return;
    root.removeEventListener('focusout', onFocusOut);
    _pendingSourceControls.delete(root);
    if (_form?.contains(root)) replace();
  });
}

/** @param {any} spec @param {HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement} campo
 * @param {HTMLElement|null} lista */
function _replaceSourceControl(spec, campo, lista) {
  const root = lista || campo.closest('.cfg-input-wrap') || campo;
  const hadCatalogControl = Boolean(lista || campo.tagName === 'SELECT');
  _replaceAfterSourceFocus(root, () => {
    if (_sources.available !== hadCatalogControl) _renderSourceControl(spec, campo, root);
  });
}

/** @param {any} spec @param {HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement} campo @param {Element} root */
function _renderSourceControl(spec, campo, root) {
  const row = campo.closest('.cfg-row');
  const ctl = root.parentElement;
  ctl?.querySelector('datalist')?.remove();
  ctl?.querySelector('[data-orphan-reference]')?.remove();
  root.outerHTML = _fieldControl(spec, campo.value);

  if (spec.control === 'chipList') {
    row?.classList.toggle('cfg-row--bare', _sources.available);
    row?.classList.toggle('cfg-row--wide', _sources.available || spec.type === 'list');
    for (const node of row?.querySelectorAll('.cfg-row-lbl, [data-chip-list-note]') || []) {
      /** @type {HTMLElement} */ (node).hidden = _sources.available;
    }
  } else {
    row?.classList.toggle('cfg-row--chip', _sources.available);
    const label = row?.querySelector('.cfg-label');
    if (label?.firstChild) label.firstChild.textContent = (_sources.available && spec.controlLabel) || spec.label || spec.path;
  }
}

/** Prazo para toques que não geram clique (ms). */
const SOURCE_BOARD_TOUCH_GRACE_MS = 600;
/** @type {number|null} */ let _sourceBoardPointerId = null;
/** @type {ReturnType<typeof setTimeout>|undefined} */ let _sourceBoardPointerTimer;
/** @type {(() => void)|null} */ let _pendingSourceBoard = null;
let _sourceBoardAwaitingClick = false;

/** @param {PointerEvent} ev */
function _onSourceBoardPointerDown(ev) {
  if (!ev.isPrimary) return;
  clearTimeout(_sourceBoardPointerTimer);
  _sourceBoardAwaitingClick = false;
  _sourceBoardPointerId = ev.pointerId;
}

/** @param {PointerEvent} ev */
function _onSourceBoardPointerUp(ev) {
  if (ev.pointerId !== _sourceBoardPointerId) return;
  // No mouse o click vem logo após o pointerup. No toque, pointerup precede mousedown/focusout
  // e o click só chega depois da mudança de foco: espera o click, com prazo de reserva.
  _sourceBoardAwaitingClick = ev.pointerType !== 'mouse';
  const delay = _sourceBoardAwaitingClick ? SOURCE_BOARD_TOUCH_GRACE_MS : 0;
  _sourceBoardPointerTimer = setTimeout(_finishSourceBoardPointer, delay);
}

/** @param {PointerEvent} ev */
function _onSourceBoardPointerCancel(ev) {
  if (ev.pointerId !== _sourceBoardPointerId) return;
  _sourceBoardPointerTimer = setTimeout(_finishSourceBoardPointer, 0);
}

function _onSourceBoardClick() {
  if (!_sourceBoardAwaitingClick) return;
  _sourceBoardAwaitingClick = false;
  clearTimeout(_sourceBoardPointerTimer);
  // Deixa os manipuladores do próprio click terminarem antes de trocar o quadro.
  _sourceBoardPointerTimer = setTimeout(_finishSourceBoardPointer, 0);
}

function _finishSourceBoardPointer() {
  clearTimeout(_sourceBoardPointerTimer);
  _sourceBoardAwaitingClick = false;
  _sourceBoardPointerId = null;
  const refresh = _pendingSourceBoard;
  _pendingSourceBoard = null;
  refresh?.();
}

/** @param {any} card */
function _refreshSourceBoard(card) {
  const content = _form.querySelector(`[data-q="${card.secao.id}"] [data-pillar-content]`);
  if (!content) return;
  _replaceAfterSourceFocus(content, function replaceBoard() {
    if (_sourceBoardPointerId === null) {
      _renderSourceBoard(card, content);
    } else {
      _pendingSourceBoard = () => {
        if (_form?.contains(content)) _replaceAfterSourceFocus(content, replaceBoard);
      };
    }
  });
}

/** @param {any} card @param {Element} content */
function _renderSourceBoard(card, content) {
  if (!_sources.available && !content.querySelector('.cfg-board')) return;
  // As listas livres deixam o DOM quando o quadro assume a edição.
  for (const spec of card.vars) {
    const campo = /** @type {HTMLTextAreaElement|null} */ (content.querySelector(`[data-path="${spec.path}"]`));
    if (!campo) continue;
    const anterior = M.getPath(_payload.values, spec.path);
    M.setPath(_payload.values, spec.path, M.upgradeRefs(M.fromField(spec, campo.value), EMPTY_SOURCES, anterior));
  }
  content.innerHTML = _sources.available ? _pillarBoardHtml() : _varsHtml(card.vars);
}

function _refreshSourceAccounts() {
  const contas = /** @type {HTMLElement|null} */ (_form.querySelector('#cfg-contas'));
  if (!contas) return;
  const manual = _form.querySelector('#cfg-conta-add');
  if (_sources.available && manual) {
    if (document.activeElement === manual) contas.focus({ preventScroll: true });
    manual.remove();
  } else if (!_sources.available && !manual) {
    const anchor = contas.parentElement?.querySelector('.cfg-pending') || contas;
    anchor.insertAdjacentHTML('afterend', _manualAccountButton());
  }
  const liveIds = new Set(_sources.accounts.map(acc => acc.id));
  for (const row of contas.querySelectorAll('[data-conta-row]')) _refreshSourceAccount(row, liveIds);
}

/** @param {Element} row @param {Set<string>} liveIds */
function _refreshSourceAccount(row, liveIds) {
  const id = /** @type {HTMLInputElement} */ (row.querySelector('[data-conta-field="id"]'));
  const label = /** @type {HTMLInputElement} */ (row.querySelector('[data-conta-field="rotulo"]'));
  const pluggy = /** @type {HTMLInputElement} */ (row.querySelector('[data-conta-field="pluggy"]'));
  const live = liveIds.has(id.value.trim());
  if (live === (id.type === 'hidden')) return;
  // Mantém o editor da conta manual aberta. A troca para campos ocultos
  // tiraria o foco ou deslocaria o botão da conta pendente sob o ponteiro.
  if (live && (row.hasAttribute('open') || id.value !== id.defaultValue || label.value !== label.defaultValue)) return;
  const [first, ...rest] = row.querySelectorAll('[data-conta-identidade]');
  first.outerHTML = _accountIdentityHtml({ id: id.value, rotulo: label.value }, live);
  rest.forEach(node => node.remove());
  pluggy.disabled = live;
}

/** @param {any} err */
function _showLoadError(err) {
  const detail = String(err && err.message ? err.message : err);
  loader.fail(t('errors.loadDetail', { detail }), () => {
    _e('cfg-loading').hidden = !_e('cfg-content').hidden;
    void _loadAndReveal();
  });
}

/** @param {() => void} [onReveal] */
function _loadAndReveal(onReveal) {
  loader.invalidate();
  const token = loader.token();
  _e('cfg-error').hidden = true;
  return _load(token)
    .then(applied => {
      if (applied && loader.isCurrent(token)) {
        revealContent({ loading: _e('cfg-loading'), content: _e('cfg-content'), head: _e('cfg-head') });
        // O render aconteceu com o conteúdo escondido, sem medidas: a faixa só rola agora.
        _keepActiveTabInView();
        onReveal?.();
      }
    })
    .catch(err => { if (loader.isCurrent(token) && !_saving) _showLoadError(err); });
}

/**
 * Puxar para atualizar relê o arquivo — exceto com alteração não salva: recarregar
 * a apagaria, e a barra de ação já diz quantas há.
 */
function _refreshBlocked() {
  return _saving || Boolean(_payload && (_pendingChanges().length || _integrationsDirty()));
}

function _refresh() {
  if (_refreshBlocked()) return Promise.resolve();
  return _loadAndReveal();
}

/** O que a URL pede, antes de normalizar; vazio quando ela não nomeia nada. */
function _rawTabFromUrl() {
  const url = new URL(location.href);
  const hash = url.hash.slice(1).replace(/^\/?configuracao[/:]?/, '');
  return url.searchParams.get('aba') || url.searchParams.get('tab') || hash;
}

function _tabFromUrl() {
  return M.normalizeTab(_rawTabFromUrl());
}

function _onTabHashChange() {
  if (!_payload) return;
  // Âncora `#id` ou hash limpo pelo botão voltar não nomeia aba: não mexe na tela.
  const aba = _rawTabFromUrl() && _tabFromUrl();
  if (aba && aba !== _abaAtiva && _payload.schema.some(secao => secao.tab === aba)) _goToTab(aba);
}

function initConfiguracao() {
  _abaAtiva = _tabFromUrl();
  const retorno = new URL(location.href).searchParams;
  if (retorno.has('meli') || retorno.has('meli_error')) window.ComprasConfig?.expand('meli');
  _telaLarga = window.matchMedia?.(_TELA_LARGA) ?? null;
  _telaLarga?.addEventListener('change', _layoutConexoes);
  window.addEventListener('hashchange', _onTabHashChange);
  _form        = _e('cfg-form');
  _tabs        = _e('cfg-tabs');
  _actions     = _e('cfg-actions');
  _actionsInfo = _e('cfg-actions-info');
  _btnSave     = /** @type {HTMLButtonElement} */ (_e('cfg-save'));
  _btnReset    = /** @type {HTMLButtonElement} */ (_e('cfg-reset'));
  _steps       = _e('cfg-steps');
  _state       = _e('cfg-state');
  _more        = _e('cfg-more');
  _menu        = _e('cfg-menu');
  _pal         = _e('cfg-pal');
  _palQ        = /** @type {HTMLInputElement} */ (_e('cfg-pal-q'));
  _palList     = _e('cfg-pal-list');
  _searchBtn   = _e('cfg-search-btn');
  _searchBtn.setAttribute('aria-label', Locale.t('config:search.label'));
  // A tecla mostrada segue a plataforma: ⌘K no Mac, Ctrl K no resto.
  const kbd = _searchBtn.querySelector('.cfg-kbd');
  if (kbd && !/Mac|iPhone|iPad/.test(navigator.platform || '')) kbd.textContent = 'Ctrl K';

  // Delegação na raiz, montada UMA vez: o conteúdo é reconstruído a cada
  // render (troca de aba, erro do servidor) e um listener por elemento morreria
  // junto.
  _form.addEventListener('input',  _onFormInput);
  _form.addEventListener('change', _onFormInput);
  _form.addEventListener('click',  _onFormClick);
  _tabs.addEventListener('click',  _onTabsClick);
  _tabs.addEventListener('scroll', _syncTabFades, { passive: true });
  _btnSave.addEventListener('click',  _onSave);
  _btnReset.addEventListener('click', _onReset);
  _steps.addEventListener('click', _onStepsClick);
  _state.addEventListener('click', _onStateClick);
  _more.addEventListener('click', _onMoreClick);
  _menu.addEventListener('click', _onMenuClick);
  _searchBtn.addEventListener('click', _openPalette);
  _palQ.addEventListener('input', _renderPalette);
  _palQ.addEventListener('keydown', _onPalKey);
  _pal.addEventListener('click', _onPalClick);
  document.addEventListener('click', _onDocClick);
  document.addEventListener('keydown', _onDocKey);
  window.addEventListener('pointerdown', _onSourceBoardPointerDown, true);
  window.addEventListener('pointerup', _onSourceBoardPointerUp, true);
  window.addEventListener('pointercancel', _onSourceBoardPointerCancel, true);
  window.addEventListener('click', _onSourceBoardClick, true);
  window.addEventListener('blur', _finishSourceBoardPointer);
  window.addEventListener('beforeunload', _onBeforeUnload);

  initPullToRefresh(_e('db-scroll'), _refresh);
  return _loadAndReveal(_scrollToCapturaFromUrl);
}

/**
 * Gancho do router: há alterações não salvas? Então pergunta antes de sair.
 * Cliques repetidos enquanto a pergunta está aberta compartilham a mesma resposta.
 * @returns {boolean|Promise<boolean>} true se pode sair
 */
function canLeaveConfiguracao() {
  if (!_form || !_payload || !_original || _pendingChanges().length === 0 && !_integrationsDirty()) return true;
  if (_leaveAsk) return _leaveAsk;
  _leaveAsk = confirmDialog({
    title: t('leave.title'), body: t('leave.confirm'), confirmLabel: t('leave.action'),
    cancelLabel: Locale.t('actions.cancel'), danger: true,
  }).finally(() => { _leaveAsk = null; });
  return _leaveAsk;
}

/** Pergunta de saída em andamento. @type {Promise<boolean>|null} */
let _leaveAsk = null;

/** Recarregar/fechar a aba com alterações pendentes: o navegador pergunta.
 * @param {BeforeUnloadEvent} ev */
function _onBeforeUnload(ev) {
  if (!_form || !_payload || !_original || _pendingChanges().length === 0 && !_integrationsDirty()) return;
  ev.preventDefault();
  ev.returnValue = '';
}

function teardownConfiguracao() {
  loader.invalidate();
  if (_saving) _setSaving(false);
  window.ComprasConfig?.reset();
  _telaLarga?.removeEventListener('change', _layoutConexoes);
  window.CapturaConfig?.reset();
  clearTimeout(_llmModelsTimer);
  _llmModelsTimer = undefined;
  _llmGen++;
  _pendingSourceBoard = null;
  _finishSourceBoardPointer();
  window.removeEventListener('pointerdown', _onSourceBoardPointerDown, true);
  window.removeEventListener('pointerup', _onSourceBoardPointerUp, true);
  window.removeEventListener('pointercancel', _onSourceBoardPointerCancel, true);
  window.removeEventListener('click', _onSourceBoardClick, true);
  window.removeEventListener('blur', _finishSourceBoardPointer);
  window.removeEventListener('beforeunload', _onBeforeUnload);
  _revealed.clear();
  window.removeEventListener('hashchange', _onTabHashChange);
  _form?.removeEventListener('input',  _onFormInput);
  _form?.removeEventListener('change', _onFormInput);
  _form?.removeEventListener('click',  _onFormClick);
  _tabs?.removeEventListener('click',  _onTabsClick);
  _tabs?.removeEventListener('scroll', _syncTabFades);
  _btnSave?.removeEventListener('click',  _onSave);
  _btnReset?.removeEventListener('click', _onReset);
  _steps?.removeEventListener('click', _onStepsClick);
  _state?.removeEventListener('click', _onStateClick);
  _more?.removeEventListener('click', _onMoreClick);
  _menu?.removeEventListener('click', _onMenuClick);
  _searchBtn?.removeEventListener('click', _openPalette);
  _palQ?.removeEventListener('input', _renderPalette);
  _palQ?.removeEventListener('keydown', _onPalKey);
  _pal?.removeEventListener('click', _onPalClick);
  if (_pal) _pal.hidden = true;
  _palTrapBackground(false);
  document.removeEventListener('click', _onDocClick);
  document.removeEventListener('keydown', _onDocKey);
  _form = _tabs = _actions = _actionsInfo = _btnSave = _btnReset = _steps = null;
  _state = _more = _menu = null;
  _pal = _palQ = _palList = _searchBtn = _palDe = null;
  _palResults = [];
  _abaAtiva = '';
  _editando = new Set();
  _payload = _original = null;
  _sources = EMPTY_SOURCES;
  _erros = new Map();
  _errosContas = M.rowErrors([], 'contas');
}

})();
