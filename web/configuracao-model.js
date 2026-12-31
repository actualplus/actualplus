/* configuracao-model.js — regras puras da página de Configuração.
 *
 * Módulo UMD (require no Node, `globalThis.ConfiguracaoModel` no browser), como
 * lib/format-shared.js e components.js. Sem DOM: tudo aqui é função pura, e por
 * isso testável em `node:test` sem browser.
 *
 * Duas responsabilidades, e a segunda é a que morde:
 *
 *   1. Transformar o schema em uma árvore de abas → seções → campos que a
 *      página só precisa desenhar.
 *   2. Converter entre o que o ARQUIVO guarda e o que o CAMPO mostra. As duas
 *      representações divergem de propósito em três lugares, e cada um já foi
 *      bug em algum ponto deste projeto:
 *        • dinheiro: centavos no arquivo, reais no campo;
 *        • horas: lista expandida no arquivo, forma compacta ("8-18") no campo;
 *        • listas: array no arquivo, uma linha por item no campo;
 *        • categoryPairs: seleção por ID com rótulo vindo do catálogo vivo.
 */
(function (factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory(isNode ? undefined : globalThis.Locale,
    isNode ? require('../lib/i18n.js').createLocaleContext('pt-BR') : globalThis.Locale);
  if (isNode) module.exports = api;
  else /** @type {any} */ (globalThis).ConfiguracaoModel = api;
}(function createModel(localeContext, messages) {
  'use strict';
  const TextFold = typeof module === 'object' && module.exports
    ? require('../lib/text.js') : /** @type {any} */ (globalThis).TextFold;

  messages = messages || localeContext;
  const t = (key, values) => messages.t('config:' + key, values);

  // ─── Caminhos ──────────────────────────────────────────────────────────────

  /** @param {any} obj @param {string} path */
  function getPath(obj, path) {
    let cur = obj;
    for (const key of path.split('.')) {
      if (cur === null || typeof cur !== 'object') return undefined;
      cur = cur[key];
    }
    return cur;
  }

  /** @param {any} obj @param {string} path @param {any} valor */
  function setPath(obj, path, valor) {
    const partes = path.split('.');
    let cur = obj;
    for (const key of partes.slice(0, -1)) {
      if (cur[key] === null || typeof cur[key] !== 'object') cur[key] = {};
      cur = cur[key];
    }
    cur[partes[partes.length - 1]] = valor;
  }

  // ─── Horas: compacto ↔ expandido ───────────────────────────────────────────

  /**
   * `"8-18"` / `"7,13"` / `"off"` → `[8,…,18]`.
   *
   * Mesma gramática que `parseSyncWindows` (scripts/migrate-env-to-parameters.js)
   * e que o validador do schema aceitam. Os três precisam concordar: um mais
   * estrito faria a página recusar um valor que o daemon aceita, e o usuário não
   * teria como saber quem está certo.
   * @param {string} texto @returns {number[]}
   */
  function expandHoras(texto) {
    const cru = String(texto == null ? '' : texto).trim();
    if (!cru || cru.toLowerCase() === 'off') return [];
    const horas = [];
    for (const parte of cru.split(',')) {
      const faixa = parte.trim().match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
      if (faixa) {
        const ini = Number(faixa[1]), fim = Number(faixa[2]);
        if (ini < 0 || fim > 23) continue;
        for (let h = ini; h <= fim; h++) horas.push(h);
        continue;
      }
      const n = parseInt(parte.trim(), 10);
      if (!isNaN(n) && n >= 0 && n <= 23) horas.push(n);
    }
    return [...new Set(horas)].sort((a, b) => a - b);
  }

  /**
   * `[8,9,…,18]` → `"8-18"`. Sequências viram faixa, o resto vira lista.
   *
   * Sem isso, a faixa de 11 horas voltaria ao campo como "8,9,10,11,12,13,14,
   * 15,16,17,18" — legível para a máquina e ilegível para quem edita.
   * Lista vazia vira `"off"`, que é a palavra de desligar; string vazia NÃO
   * serve, porque vazio cai no default.
   * @param {number[]} horas @returns {string}
   */
  function compactarHoras(horas) {
    const lista = (Array.isArray(horas) ? horas : [])
      .filter(h => Number.isInteger(h) && h >= 0 && h <= 23)
      .sort((a, b) => a - b)
      .filter((h, i, a) => a.indexOf(h) === i);
    if (lista.length === 0) return 'off';

    const partes = [];
    let ini = lista[0], anterior = lista[0];
    for (let i = 1; i <= lista.length; i++) {
      const atual = lista[i];
      if (atual === anterior + 1) { anterior = atual; continue; }
      // Faixa só a partir de TRÊS: "8-9" não é mais curto que "8,9" e lê pior.
      partes.push(anterior - ini >= 2 ? `${ini}-${anterior}` : lista.slice(lista.indexOf(ini), lista.indexOf(anterior) + 1).join(','));
      ini = atual; anterior = atual;
    }
    return partes.join(',');
  }

  /**
   * O schema declara um default que vale a pena anunciar? Lista com default
   * vazio não tem o que desligar, então não ganha a palavra `off`.
   * @param {any} spec @returns {boolean}
   */
  function _temDefaultNaoVazio(spec) {
    return Array.isArray(spec && spec.default) && spec.default.length > 0;
  }

  // ─── Arquivo ↔ campo ───────────────────────────────────────────────────────

  /**
   * Razão do arquivo (0.7) → percentual em pt-BR ("70", "0,5"). O ARQUIVO segue
   * em razão — é o que o validador e todo consumidor leem; muda só o que a
   * pessoa vê e digita. Duas casas no máximo, sem ruído de ponto flutuante
   * (0.07 × 100 = 7.000000000000001).
   * @param {number} razao @returns {string}
   */
  function _percentText(razao) {
    const value = Math.round(razao * 10000) / 100;
    return localeContext ? localeContext.number(value, { useGrouping: false, maximumFractionDigits: 2 })
      : String(value).replace('.', ',');
  }

  /** @param {any} spec @param {any} value @returns {string} */
  function _numericText(spec, value) {
    if (value === null || value === undefined) return '';
    const display = spec.type === 'money' ? value / 100
      : spec.type === 'percent' ? Math.round(value * 10000) / 100 : value;
    const decimals = spec.type === 'money' || spec.type === 'percent' ? 2 : 20;
    return localeContext.number(display, {
      useGrouping: spec.type === 'money', minimumFractionDigits: spec.type === 'money' ? 2 : 0,
      maximumFractionDigits: decimals,
    });
  }

  /** A entrada inválida nunca vira vazio: isso apagaria um limite ao salvar.
   * @param {any} spec @param {unknown} input @returns {number|null|undefined} */
  function _numericValue(spec, input) {
    const text = String(input ?? '').trim().replace(spec.type === 'percent' ? /%$/ : /$^/, '').trim();
    const parsed = localeContext.parseNumber(text, {
      grouping: spec.type === 'money', maxDecimals: spec.type === 'money' ? 2 : undefined,
    });
    if (!parsed.ok) throw new RangeError(localeContext.t('number.invalid'));
    return _storedNumber(spec, parsed.value);
  }

  /** @param {any} spec @param {number|null} value @returns {number|null|undefined} */
  function _storedNumber(spec, value) {
    if (value === null) return spec.type === 'money' ? null : undefined;
    if (spec.type === 'percent') return Number((value / 100).toFixed(8));
    if (spec.type !== 'money') return value;
    const cents = Math.round(value * 100);
    if (!Number.isSafeInteger(cents)) throw new RangeError(localeContext.t('number.invalid'));
    return cents;
  }

  /** range/number nativos têm valor decimal de máquina, independente de idioma.
   * @param {any} spec @param {unknown} input @returns {any} */
  function fromControl(spec, input) {
    if (!localeContext) return fromField(spec, String(input ?? '').replace('.', ','));
    const text = String(input ?? '').trim();
    if (!text) return _storedNumber(spec, null);
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text))) {
      throw new RangeError(localeContext.t('number.invalid'));
    }
    return _numericValue(spec, localeContext.locale === 'pt-BR' ? text.replace('.', ',') : text);
  }

  /**
   * Valor do arquivo → texto/estado do campo.
   * @param {any} spec @param {any} valor @returns {any}
   */
  function toField(spec, valor) {
    if (localeContext && ['money', 'percent', 'number'].includes(spec.type)) return _numericText(spec, valor);
    switch (spec.type) {
      case 'money':
        // Centavos → reais em pt-BR, SEMPRE com duas casas e vírgula decimal.
        // `String(valor / 100)` daria "150.5", e `fromField` lê ponto como
        // separador de milhar — R$ 150,50 voltaria como R$ 1.505,00 no primeiro
        // save de um campo que o usuário nem tocou. As duas direções têm de
        // falar a mesma língua.
        //
        // `null` é "não preenchido" e precisa continuar distinguível de 0: em
        // `chequeEspecial`, 0 significa "tem cheque especial sem limite" e
        // vazio significa "não tem cheque especial".
        return valor === null || valor === undefined
          ? '' : (valor / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      case 'percent':
        return valor === null || valor === undefined ? '' : _percentText(valor);
      case 'number':
        return valor === null || valor === undefined ? '' : String(valor);
      case 'hours':
        // Nunca gravado mostra o padrão que está valendo: em branco, a lista parecia desligada.
        if (valor === undefined) return spec.default ? compactarHoras(spec.default) : '';
        return compactarHoras(valor);
      case 'ref':
        // A referência vira o RÓTULO guardado. O campo continua sendo texto: é o
        // que degrada bem quando o orçamento não está baixado — e esta é a
        // página que conserta a conexão, então ela não pode depender dele.
        return valor == null ? '' : (typeof valor === 'string' ? valor : (valor.rotulo || ''));
      case 'refList': {
        // Mesma regra do `list` abaixo, e a ORDEM das duas checagens importa:
        // AUSENTE (`undefined`, chave nunca gravada) é "usa o default" e volta
        // em BRANCO; só `[]` GRAVADO — desligado de propósito — volta como
        // "off". Colapsar os dois no mesmo `rotulos.length === 0` (bug de
        // 23/09/2026, achado ao vivo contra um orçamento novo real) fazia o
        // campo abrir com "off" já escrito mesmo sem `categorias.
        // receitaRecorrente` existir no arquivo — desligando o default na tela
        // sem o usuário ter tocado em nada, e reacendendo o diff fantasma de
        // "1 alteração não salva" que este mesmo arquivo já corrigiu uma vez.
        if (!Array.isArray(valor)) return '';
        const rotulos = valor
          .map(ref => (typeof ref === 'string' ? ref : (ref && ref.rotulo) || ''))
          .filter(Boolean);
        if (rotulos.length === 0) return _temDefaultNaoVazio(spec) ? 'off' : '';
        return rotulos.join('\n');
      }
      case 'list':
        // `[]` GRAVADO é "desligado de propósito" e precisa voltar ao campo como
        // a palavra que o produz — senão ele reaparece em branco, o próximo save
        // o trata como ausente e o default silenciosamente volta a valer. A
        // palavra só existe onde há default a desligar; com default vazio,
        // branco e `[]` significam a mesma coisa.
        if (!Array.isArray(valor)) return '';
        if (valor.length === 0) return _temDefaultNaoVazio(spec) ? 'off' : '';
        return valor.join('\n');
      case 'pairs':
        return Array.isArray(valor) ? valor.map(p => `${p.category}: ${p.schedule}`).join('\n') : '';
      case 'categoryPairs':
        return Array.isArray(valor) ? valor.map(p => p.id).join('\n') : '';
      case 'boolean':
        return valor === true;
      default:
        return valor === null || valor === undefined ? '' : String(valor);
    }
  }

  /**
   * Texto/estado do campo → valor do arquivo.
   * @param {any} spec @param {any} entrada @returns {any}
   */
  function fromField(spec, entrada) {
    if (localeContext && ['money', 'percent', 'number'].includes(spec.type)) return _numericValue(spec, entrada);
    switch (spec.type) {
      case 'money': {
        const texto = String(entrada).trim().replace(/\./g, '').replace(',', '.');
        if (!texto) return null;
        const n = Number(texto);
        // `Math.round` e não truncamento: 18000 reais digitados como "18000.00"
        // dão 1800000 exatos, mas "0.07" em ponto flutuante daria 6.999…
        return Number.isFinite(n) ? Math.round(n * 100) : null;
      }
      case 'percent': {
        // Percentual digitado ("70", "0,5", "70%") → razão do arquivo. O
        // `toFixed` tira o ruído da divisão sem arredondar nada que alguém digite.
        const texto = String(entrada).trim().replace('%', '').trim().replace(',', '.');
        if (!texto) return undefined;
        const n = Number(texto);
        return Number.isFinite(n) ? Number((n / 100).toFixed(8)) : undefined;
      }
      case 'number': {
        const texto = String(entrada).trim().replace(',', '.');
        if (!texto) return undefined;
        const n = Number(texto);
        return Number.isFinite(n) ? n : undefined;
      }
      case 'hours':
        return expandHoras(entrada);
      case 'ref':
        return String(entrada).trim();
      case 'refList': {
        // Nomes. A promoção a `{id, rotulo, tipo}` é de `upgradeRefs`, que tem o
        // catálogo vivo em mãos; aqui não há como saber qual ID é qual.
        const linhas = String(entrada).split('\n').map(s => s.trim()).filter(Boolean);
        // Sem esta regra, deixar `categorias.receitaRecorrente` em branco sem
        // tocar gravava `[]` explícito — desligando de fato o default (💼
        // Salário Líquido) enquanto o diálogo de confirmação mostrava
        // "(vazio) → (vazio)", sem revelar a mudança real (achado no teste de
        // integração Docker, 2026-09-23). Mesma lógica do `list` abaixo.
        if (!_temDefaultNaoVazio(spec)) return linhas;
        if (linhas.length === 0) return undefined;
        if (linhas.length === 1 && linhas[0].toLowerCase() === 'off') return [];
        return linhas;
      }
      case 'list': {
        const linhas = String(entrada).split('\n').map(s => s.trim()).filter(Boolean);
        // A regra vale só onde há default a respeitar. Com default vazio, branco
        // e `[]` são a mesma coisa, e converter um no outro produziria
        // "alteração fantasma": a página abriria anunciando 1 mudança em cada
        // lista vazia do arquivo, sem ninguém ter tocado em nada.
        if (!_temDefaultNaoVazio(spec)) return linhas;
        // Com default não-vazio, branco = ausente = default, como já acontecia
        // com os numéricos. Antes, branco gravava `[]` explícito, e em
        // `categorias.transferencia` isso desligava a exclusão do grupo Xfers no
        // app inteiro — sem nada na tela dizendo que um default existia.
        if (linhas.length === 0) return undefined;
        if (linhas.length === 1 && linhas[0].toLowerCase() === 'off') return [];
        return linhas;
      }
      case 'pairs':
        return String(entrada).split('\n').map(s => s.trim()).filter(Boolean).map(linha => {
          // `lastIndexOf` e não `indexOf`: o nome da categoria pode conter ':'.
          const i = linha.lastIndexOf(':');
          if (i <= 0) return null;
          return { category: linha.slice(0, i).trim(), schedule: linha.slice(i + 1).trim() };
        }).filter(p => p && p.category && p.schedule);
      case 'categoryPairs':
        return String(entrada).split('\n').map(s => s.trim()).filter(Boolean)
          .map(id => ({ id, rotulo: id }));
      case 'boolean':
        return entrada === true || entrada === 'true';
      default:
        return String(entrada);
    }
  }

  /**
   * Nome digitado → referência `{id, rotulo, tipo}`, quando o catálogo do
   * orçamento permite decidir sem ambiguidade.
   *
   * É a migração: nada de script separado, nada de formato novo obrigatório. O
   * arquivo continua aceitando o nome literal para sempre (`actual/categories.js`
   * resolve os dois), e o primeiro save de quem tem o orçamento baixado promove
   * o que dá para promover.
   *
   * Três regras que a implementação não pode perder:
   *
   *   1. **Referência já gravada é reusada VERBATIM** quando a linha bate com o
   *      rótulo dela. Reconstruí-la mudaria bytes sem mudar sentido, e a página
   *      abriria anunciando alteração em campo que ninguém tocou.
   *   2. **Nome AMBÍGUO fica string.** Duas categorias com o mesmo nome em
   *      grupos diferentes não têm ID decidível; inventar um escolheria a errada
   *      em silêncio, que é o defeito que a referência existe para fechar.
   *   3. **Nome desconhecido fica string.** Pode ser categoria que ainda não
   *      existe, ou orçamento não baixado. String continua funcionando.
   *
   * @param {any} valor            nome, lista de nomes, ou já-referências
   * @param {{groups?: any[], categories?: any[]}} sources
   * @param {any} anterior         o que está gravado hoje, para o reuso verbatim
   * @returns {any}
   */
  function upgradeRefs(valor, sources, anterior) {
    const porNome = new Map();
    const registrar = (nome, ref) => {
      if (!nome) return;
      // Colisão: marca como ambíguo em vez de deixar o último ganhar.
      porNome.set(nome, porNome.has(nome) ? null : ref);
    };
    for (const g of (sources && sources.groups) || []) registrar(g.name, { id: g.id, rotulo: g.name, tipo: 'grupo' });
    for (const c of (sources && sources.categories) || []) registrar(c.name, { id: c.id, rotulo: c.name, tipo: 'categoria' });

    const guardadas = new Map(
      (Array.isArray(anterior) ? anterior : [anterior])
        .filter(ref => ref && typeof ref === 'object' && ref.rotulo)
        .map(ref => [ref.rotulo, ref]),
    );

    const promover = nome => {
      if (typeof nome !== 'string' || !nome) return nome;
      if (guardadas.has(nome)) return guardadas.get(nome);
      const achado = porNome.get(nome);
      return achado || nome;
    };

    return Array.isArray(valor) ? valor.map(promover) : promover(valor);
  }

  /**
   * Categoria do catálogo que um nome gravado em campo `categoryKind`
   * identifica sem ambiguidade, e que tem a natureza do campo (receita ou
   * despesa). Nome desconhecido, ambíguo ou de natureza trocada devolve null e
   * continua literal — só a opção vazia apaga o valor.
   * @param {{categoryKind?: string}} spec
   * @param {{available?: boolean, groups?: {name: string, isIncome?: boolean}[],
   *          categories?: {id: string, name: string, group?: string}[]}} sources
   * @param {string|{id?: string, rotulo?: string}|null|undefined} salvo
   * @returns {{id: string, name: string}|null}
   */
  function categoryKindMatch(spec, sources, salvo) {
    if (!spec || !spec.categoryKind || !sources || sources.available === false) return null;
    const nome = typeof salvo === 'string'
      ? salvo.trim()
      : (salvo && typeof salvo === 'object' && !salvo.id && typeof salvo.rotulo === 'string'
        ? salvo.rotulo.trim() : '');
    if (!nome) return null;
    const categorias = (Array.isArray(sources.categories) ? sources.categories : [])
      .filter(c => c && typeof c.name === 'string' && c.name.trim() === nome);
    if (categorias.length !== 1) return null;
    const categoria = categorias[0];
    const alvo = categoria.group;
    const grupo = (Array.isArray(sources.groups) ? sources.groups : [])
      .find(g => {
        if (!g) return false;
        const nomeDoGrupo = g.name;
        return nomeDoGrupo === alvo;
      });
    if (!grupo || Boolean(grupo.isIncome) !== (spec.categoryKind === 'income')) return null;
    return { id: categoria.id, name: categoria.name };
  }

  // ─── Formulário ────────────────────────────────────────────────────────────

  /** @param {string} tab @returns {string} */
  function normalizeTab(tab) {
    return ({ avancado: 'plano', dinheiro: 'plano', notificacoes: 'avisos', preferencias: 'sistema', integracoes: 'conexoes' })[tab] || tab || 'plano';
  }

  /**
   * Schema → abas na ordem declarada, cada uma com as suas seções.
   * @param {any[]} schema @param {{id: string, label: string}[]} tabs
   * @returns {{id: string, label: string, secoes: any[]}[]}
   */
  function buildForm(schema, tabs) {
    return (tabs || []).map(tab => ({
      id: tab.id,
      label: tab.label,
      secoes: (schema || []).filter(secao => secao.tab === tab.id),
    }));
  }

  /**
   * Onde um caminho do schema mora na página: a aba, o cartão e o nível.
   * "Ir para o campo" e a busca usam isto para saber o que abrir antes de
   * focar — o campo só existe no DOM quando a vista dele está montada.
   * @param {any[]} schema @param {string} path
   * @returns {{tab: string, section: string, tier: string}|null}
   */
  function fieldLocation(schema, path) {
    for (const secao of (schema || [])) {
      const spec = (secao.vars || []).find(v => v.path === path);
      if (spec) return { tab: secao.tab, section: secao.id, tier: spec.tier };
    }
    return null;
  }

  /** Condições são avaliadas contra o documento de trabalho, antes de salvar.
   * @param {any} spec @param {any} values @param {{has: (path: string) => boolean}} [errors] */
  function fieldVisible(spec, values, errors) {
    if (errors?.has(spec.path) || !spec.showWhen) return true;
    const conditions = Array.isArray(spec.showWhen) ? spec.showWhen : [spec.showWhen];
    return conditions.some(condition => {
      const raw = getPath(values, condition.path);
      const value = (raw === undefined || raw === null || raw === '') && 'default' in condition ? condition.default : raw;
      return 'equals' in condition ? value === condition.equals : value !== condition.notEquals;
    });
  }

  /** @param {any[]} schema @param {string} view
   * @param {{has: (path: string) => boolean}} [erros] @param {any} [values]
   * @returns {{secao: any, vars: any[], advanced: {vars: any[], count: number, open: boolean}}[]} */
  function cardsFor(schema, view, erros, values) {
    const cartoes = [];
    for (const secao of (schema || [])) {
      if (secao.tab !== normalizeTab(view)) continue;
      const visible = (secao.vars || []).filter(spec => fieldVisible(spec, values, erros));
      const vars = visible.filter(spec => spec.tier !== 'advanced');
      const advanced = visible.filter(spec => spec.tier === 'advanced');
      if (vars.length || advanced.length) cartoes.push({ secao, vars,
        advanced: { vars: advanced, count: advanced.length, open: advanced.some(spec => Boolean(erros?.has(spec.path))) } });
    }
    return cartoes;
  }

  /**
   * Campos de LLM agrupados sob o provedor dono (`spec.group`). A tela mostra só
   * os grupos visíveis — a escolha de principal/reserva já filtrou os campos — e
   * usa os rótulos localizados do enum de provedor.
   * @param {any[]} vars @param {Record<string, string>} [labels]
   * @returns {Array<{id: string, label: string, vars: any[]}>}
   */
  function fieldGroups(vars, labels = {}) {
    /** @type {Array<{id: string, label: string, vars: any[]}>} */
    const grupos = [];
    /** @type {Map<string, {id: string, label: string, vars: any[]}>} */
    const porId = new Map();
    for (const spec of (vars || [])) {
      if (!spec.group) continue;
      let grupo = porId.get(spec.group);
      if (!grupo) {
        grupo = { id: spec.group, label: labels[spec.group] || spec.group, vars: [] };
        porId.set(spec.group, grupo);
        grupos.push(grupo);
      }
      grupo.vars.push(spec);
    }
    return grupos;
  }

  /**
   * As specs de `notify.*`, para `serviceStatuses` saber o canal de cada uma.
   * @param {any[]} schema @returns {any[]}
   */
  function notifySpecs(schema) {
    return (schema || []).flatMap(secao => (secao.vars || []).filter(spec => spec.path.startsWith('notify.')));
  }

  /**
   * Há credencial para o segredo? Valor digitado vale; vazio ou igual ao
   * sentinela (campo intocado) vale o que já está salvo.
   * @param {any} values @param {Record<string, boolean>} secrets @param {string|undefined} keepSentinel
   * @param {string} path @returns {boolean}
   */
  function secretConfigured(values, secrets, keepSentinel, path) {
    const value = getPath(values, path);
    return value && value !== keepSentinel ? String(value).trim() !== '' : Boolean((secrets || {})[path]);
  }

  /** Estado dos canais na cópia de trabalho, incluindo segredos ainda não salvos.
   * @param {any[]} specs @param {any} values @param {Record<string, boolean>} secrets
   * @param {string} [keepSentinel]
   */
  function notificationChannels(specs, values, secrets, keepSentinel) {
    const present = path => String(getPath(values, path) || '').trim() !== '';
    const secret = path => secretConfigured(values, secrets, keepSentinel, path);
    const count = channel => specs.filter(spec => channelChecks(spec, getPath(values, spec.path))[channel]).length;
    return {
      email: { count: count('email'), configured: Boolean(present('email.smtpHost') && present('email.smtpUser')
        && secret('email.smtpPass') && present('email.to')) },
      pushover: { count: count('pushover'), configured: Boolean(secret('pushover.user') && secret('pushover.token')) },
    };
  }

  // ─── Estado das conexões ───────────────────────────────────────────────────

  /** Rótulo de cada estado de consentimento Pluggy (`actual/consent-health.js`). */
  const CONSENT_STATE_LABEL = {
    connected: t('consent.connected'), 'login-error': t('consent.login-error'), outdated: t('consent.outdated'),
    'consent-expiring': t('consent.consent-expiring'), 'consent-expired': t('consent.consent-expired'), revoked: t('consent.revoked'),
    // `error` só nasce de `GET /items/{id}` → 404: a aplicação não enxerga o item.
    'no-consent': t('consent.no-consent'), error: t('consent.error'),
    updating: t('consent.updating'), 'waiting-user-input': t('consent.waiting-user-input'),
    'authorization-expiring': t('consent.authorization-expiring'), 'authorization-expired': t('consent.authorization-expired'),
    // Só das pendências: conexão saudável com produto sem atualizar.
    'products-stale': t('consent.products-stale'),
  };
  /** Produtos de `statusDetail` (`pluggy/consents.js`). */
  const CONSENT_PRODUCT_LABEL = {
    accounts: t('consent.product.accounts'), creditCards: t('consent.product.creditCards'),
    transactions: t('consent.product.transactions'), investments: t('consent.product.investments'), loans: t('consent.product.loans'),
  };
  /** Estados que se resolvem autorizando a aplicação no painel da Pluggy. */
  const AUTHORIZE_STATES = ['error', 'authorization-expired', 'authorization-expiring'];
  /** Estados que só se resolvem reconectando no Passport (passport.pluggy.ai). */
  const RECONNECT_STATES = ['login-error', 'outdated', 'waiting-user-input', 'revoked', 'consent-expired'];
  /** Estados que o widget Pluggy Connect resolve em modo de atualização (connect token com `itemId`). */
  const WIDGET_UPDATE_STATES = ['authorization-expiring', 'authorization-expired', 'waiting-user-input'];
  /** Estados em que a renovação abre o item do MeuPluggy, dono da autorização anual. */
  const MIRROR_RENEW_STATES = ['authorization-expiring', 'authorization-expired'];
  const PASSPORT_URL = 'https://passport.pluggy.ai';
  const DASHBOARD_URL = 'https://dashboard.pluggy.ai';

  /**
   * Ação de uma linha de consentimento. Os estados do widget abrem o modo de
   * atualização e mantêm o link antigo como alternativa; os demais seguem para
   * o Passport (reconectar) ou o dashboard (sem acesso da aplicação).
   * @param {{itemId: string, state: string}} c
   * @returns {{kind: 'update-widget', itemId: string, label: string, alt: {label: string, href: string}}
   *   |{kind: 'link', label: string, href: string}|null}
   */
  function consentAction(c) {
    if (WIDGET_UPDATE_STATES.includes(c.state)) {
      const passport = c.state === 'waiting-user-input';
      return {
        kind: 'update-widget', itemId: c.itemId, label: t('actions.renew'),
        alt: passport ? { label: t('actions.reconnect'), href: PASSPORT_URL } : { label: t('actions.authorize'), href: DASHBOARD_URL },
      };
    }
    if (RECONNECT_STATES.includes(c.state)) return { kind: 'link', label: t('actions.reconnect'), href: PASSPORT_URL };
    if (c.state === 'error') return { kind: 'link', label: t('actions.authorize'), href: DASHBOARD_URL };
    return null;
  }

  /**
   * Nome exibido da conexão: o apelido do usuário, quando houver; senão o nome da
   * instituição. MeuPluggy sem contas vira "só investimentos" (i18n) em vez de só o conector.
   * @param {{institutionName?:string, alias?:string|null, accounts?:any[]|null}|null|undefined} c
   * @returns {string}
   */
  function connectionName(c) {
    if (!c) return '';
    const alias = typeof c.alias === 'string' ? c.alias.trim() : '';
    if (alias) return alias;
    const nome = String(c.institutionName || '');
    const semContas = Array.isArray(c.accounts) && c.accounts.length === 0;
    if (semContas && /^meupluggy$/i.test(nome.replace(/\s+/g, ''))) {
      return t('connect.investmentsOnlyName', { name: nome });
    }
    return nome;
  }

  /**
   * Linhas da lista de conexões do Actual+: cada item da lista com o seu consentimento
   * (quando já lido) e a contagem de contas (`null` enquanto as contas não foram lidas).
   * @param {Array<{itemId:string, institutionName:string, alias?:string|null, institutions?:string[],
   *   accounts:any[]|null, renewItemId?:string, grouped?:boolean, removable?:boolean}>|undefined} conexoes
   * @param {any[]|undefined} consentHealth
   * @returns {Array<{itemId:string, name:string, alias:string|null, institutions:string[], accountCount:number|null,
   *   consent:any|null, grouped:boolean, removable:boolean}>}
   */
  function connectionRows(conexoes, consentHealth) {
    const consents = new Map((consentHealth || []).map(c => [c.itemId, c]));
    return (conexoes || []).map(c => {
      const consent = consents.get(c.itemId);
      const name = connectionName(c);
      const alias = typeof c.alias === 'string' && c.alias.trim() ? c.alias.trim() : null;
      return {
        itemId: c.itemId,
        name,
        alias,
        institutions: c.institutions || [],
        accountCount: Array.isArray(c.accounts) ? c.accounts.length : null,
        // Só a renovação da autorização anual aponta para o item do MeuPluggy;
        // nos demais estados, a ação fica com o item que reportou o estado.
        consent: consent
          ? { ...consent, itemId: MIRROR_RENEW_STATES.includes(consent.state) ? c.renewItemId || c.itemId : c.itemId,
            institutionName: name }
          : null,
        grouped: c.grouped === true,
        removable: c.removable !== false,
      };
    });
  }

  /**
   * Escolha inicial da janela de vínculo: a sugestão de cada conta, ou `''` ("Não vincular").
   * @param {Array<{id:string, suggestion?:{budgetAccountId:string}|null}>} accounts
   * @returns {Record<string, string>}
   */
  function linkInitialSelection(accounts) {
    return Object.fromEntries(accounts.map(a => [a.id, a.suggestion?.budgetAccountId || '']));
  }

  /**
   * Contas Pluggy cuja escolha repete a conta do orçamento de outra: uma conta do orçamento
   * aceita no máximo uma conta Pluggy.
   * @param {Record<string, string>} selection
   * @returns {Set<string>}
   */
  function linkConflicts(selection) {
    /** @type {Map<string, string[]>} */
    const porOrcamento = new Map();
    for (const [pluggyId, budgetId] of Object.entries(selection)) {
      if (budgetId) porOrcamento.set(budgetId, [...(porOrcamento.get(budgetId) || []), pluggyId]);
    }
    return new Set([...porOrcamento.values()].filter(ids => ids.length > 1).flat());
  }

  /** Corpo do PUT de vínculos: `''` vira `null` ("Não vincular").
   * @param {string} itemId @param {Record<string, string>} selection */
  function linkPayload(itemId, selection) {
    return { itemId, vinculos: Object.fromEntries(Object.entries(selection).map(([id, budget]) => [id, budget || null])) };
  }

  /**
   * Chave da mensagem para um erro do widget: o limite de 5 conexões do Meu Pluggy
   * tem texto próprio; o resto é genérico (o detalhe do SDK não é mostrado).
   * @param {{message?: string, code?: string}|null|undefined} error
   * @returns {'connect.errorLimit'|'connect.errorGeneric'}
   */
  function connectErrorKey(error) {
    return /\b5\b|limit/i.test(String(error?.message ?? '')) ? 'connect.errorLimit' : 'connect.errorGeneric';
  }

  const PROVIDER_LABEL = { anthropic: 'Anthropic', openai: 'OpenAI', deepseek: 'DeepSeek', custom: 'Customizado' };
  /** Nome do provedor na tela: o Customizado aceita o nome de exibição. @param {string} id @param {any} values */
  function providerLabel(id, values) {
    if (id === 'custom') {
      const nome = String(getPath(values, 'llm.custom.displayName') || '').trim();
      if (nome) return nome;
    }
    return PROVIDER_LABEL[id] || id;
  }

  /**
   * @param {'ok'|'warn'|'off'|'wait'} state @param {string} text
   * @returns {{state: 'ok'|'warn'|'off'|'wait', text: string}}
   */
  function _st(state, text) { return { state, text }; }

  /** @param {string} url @returns {string} */
  function _host(url) {
    const m = String(url || '').match(/^[a-z]+:\/\/([^/:?#]+)/i);
    return m ? m[1] : String(url || '');
  }

  /**
   * Estado de UM provedor de LLM. Nuvem precisa da chave; o Customizado, de URL e
   * modelo (a chave é opcional). A prova é o teste de conexão mais recente ou,
   * sem ele, a lista viva de modelos.
   * @param {{values?: any, secrets?: Record<string, boolean>, llmModels?: any,
   *   llmProbe?: Record<string, any>, keepSentinel?: string}} ctx
   * @param {string} id
   * @returns {{state: 'ok'|'warn'|'off'|'wait', detail: string, configured: boolean}}
   */
  function llmProviderStatus(ctx, id) {
    const v = ctx.values || {};
    const secrets = ctx.secrets || {};
    const digitada = getPath(v, `llm.${id}.apiKey`);
    const temChave = Boolean(secrets[`llm.${id}.apiKey`])
      || (typeof digitada === 'string' && digitada !== '' && digitada !== ctx.keepSentinel);
    const modelo = String(getPath(v, `llm.${id}.model`) || '');
    const pronto = id === 'custom'
      ? Boolean(String(getPath(v, 'llm.custom.baseUrl') || '').trim() && modelo.trim())
      : temChave;
    // O teste de conexão é prova mais recente que a lista de modelos: enquanto
    // ninguém mexe na credencial, o estado é o que ele respondeu.
    const prova = (ctx.llmProbe || {})[id];
    if (prova) {
      const rotulo = (ctx.llmModels?.[id]?.models || [])
        .find((/** @type {any} */ m) => m.id === prova.model)?.label || prova.model;
      return {
        state: prova.ok ? 'ok' : 'warn',
        detail: prova.ok ? (rotulo || t('connections.configured')) : prova.error,
        configured: pronto,
      };
    }
    if (!pronto) return { state: 'off', detail: t('connections.notConfigured'), configured: false };
    const lista = (ctx.llmModels || {})[id];
    if (lista == null) return { state: 'wait', detail: t('models.checkingKey'), configured: true };
    if (!lista.available) return { state: 'warn', detail: lista.error || t('models.unavailable'), configured: true };
    const nome = (lista.models || []).find((/** @type {any} */ m) => m.id === modelo)?.label || modelo;
    return { state: 'ok', detail: nome || t('connections.configured'), configured: true };
  }

  /**
   * O serviço "IA" na faixa de estado: o principal e, quando escolhida, a reserva,
   * cada um com o seu estado. Reserva escolhida e fora do ar pede atenção, mesmo
   * com o principal respondendo — é a hora de consertar antes de precisar dela.
   * @param {{values?: any, secrets?: Record<string, boolean>, llmModels?: any,
   *   llmProbe?: Record<string, any>, keepSentinel?: string}} ctx
   * @returns {{state: 'ok'|'warn'|'off'|'wait', text: string, configured: boolean}}
   */
  function llmStatus(ctx) {
    const v = ctx.values || {};
    const principalId = getPath(v, 'llm.provider') || 'anthropic';
    const principal = llmProviderStatus(ctx, principalId);
    const backupId = getPath(v, 'llm.backupProvider') || '';
    const reserva = backupId && backupId !== principalId ? llmProviderStatus(ctx, backupId) : null;
    const texto = `${providerLabel(principalId, v)} · ${principal.detail}`
      + (reserva ? ` · ${t('connections.llmBackup', { provider: providerLabel(backupId, v), state: reserva.detail })}` : '');
    const state = principal.state !== 'ok' ? principal.state
      : reserva && reserva.state !== 'ok' ? 'warn' : 'ok';
    return { state, text: texto, configured: principal.configured };
  }

  /**
   * O estado de cada serviço, para a faixa do topo e o cartão de conexão.
   *
   * `ok` quer dizer CONFIGURADO, e só vira "funcionando" onde há prova: o
   * Actual (o catálogo do orçamento foi lido), a Pluggy (saúde dos
   * consentimentos) e a IA (a lista de modelos veio com a chave salva).
   * E-mail e Pushover não têm prova nenhuma aqui, então dizem só "configurado"
   * — o ponto verde não inventa que o SMTP aceita a senha.
   *
   * `wait` é a IA enquanto a lista de modelos não chegou: afirmar ok ou erro
   * antes dela seria chutar.
   *
   * `notifySpecs` são as specs de `notify.*`, do schema: relatório ausente no
   * arquivo sai pelo padrão, e o canal que ele não tem não conta.
   *
   * @param {{values: any, secrets: Record<string, boolean>, sourcesAvailable: boolean,
   *   consentHealth: any[], llmModels: Record<string, any>, llmProbe?: Record<string, any>,
   *   notifySpecs?: any[], keepSentinel?: string}} ctx
   * @returns {{id: string, label: string, configured: boolean, state: 'ok'|'warn'|'off'|'wait', text: string}[]}
   */
  function serviceStatuses(ctx) {
    const v = ctx.values || {};
    const secrets = ctx.secrets || {};
    /** @param {string} path */
    const tem = path => {
      const valor = getPath(v, path);
      return typeof valor === 'string' ? valor.trim() !== '' : valor != null;
    };

    const actualPronto = tem('actual.serverUrl') && (secrets['actual.password'] || secrets['actual.apiKey'])
      && (tem('actual.budgetName') || secrets['actual.budgetId']);
    const actual = !actualPronto
      ? _st('warn', t('connections.serverMissing'))
      : ctx.sourcesAvailable
        ? _st('ok', [_host(getPath(v, 'actual.serverUrl')), getPath(v, 'actual.budgetName')].filter(Boolean).join(' · '))
        : _st('warn', t('connections.budgetUnreadable'));

    const pluggyPronto = tem('pluggy.clientId') && secrets['pluggy.clientSecret'];
    const consent = Array.isArray(ctx.consentHealth) ? ctx.consentHealth : [];
    const reconectar = consent.filter(c => RECONNECT_STATES.includes(c.state)).length;
    const semAcesso = consent.filter(c => c.state === 'error' || c.state === 'authorization-expired').length;
    const problemas = [
      reconectar ? t('connections.reconnectCount', { count: reconectar }) : '',
      semAcesso ? t('connections.noAccessCount', { count: semAcesso }) : '',
    ].filter(Boolean);
    const pluggy = !pluggyPronto ? _st('off', t('connections.notConfigured'))
      : problemas.length ? _st('warn', problemas.join(' · '))
        : _st('ok', consent.length ? t('connections.healthyCount', { count: consent.length }) : t('connections.configured'));

    const ia = llmStatus({ values: v, secrets, llmModels: ctx.llmModels,
      llmProbe: ctx.llmProbe, keepSentinel: ctx.keepSentinel });

    // Serviço desligado só é problema se algum relatório sai por ele: é aí que
    // a notificação some calada. O canal é o que o daemon usa, não o valor cru.
    /** @param {'email'|'pushover'} canal */
    const usado = canal => (ctx.notifySpecs || [])
      .some(spec => channelChecks(spec, getPath(v, spec.path))[canal]);
    /** @param {'email'|'pushover'} canal */
    const desligado = canal => (usado(canal)
      ? _st('warn', t('connections.channelMissing')) : _st('off', t('connections.notConfigured')));

    const channels = notificationChannels(ctx.notifySpecs || [], v, secrets, ctx.keepSentinel);
    const email = channels.email.configured
      ? _st('ok', `${getPath(v, 'email.smtpHost')} → ${getPath(v, 'email.to')}`)
      : desligado('email');

    const pushover = channels.pushover.configured
      ? _st('ok', t('connections.configured')) : desligado('pushover');

    const emailPronto = channels.email.configured;
    const pushoverPronto = channels.pushover.configured;
    return [
      { id: 'actual', label: 'Actual', configured: Boolean(actualPronto), ...actual },
      { id: 'pluggy', label: 'Pluggy', configured: Boolean(pluggyPronto), ...pluggy },
      { id: 'llm', label: t('connections.ai'), configured: ia.configured, state: ia.state, text: ia.text },
      { id: 'email', label: t('connections.email'), configured: Boolean(emailPronto), ...email },
      { id: 'pushover', label: 'Pushover', configured: Boolean(pushoverPronto), ...pushover },
    ];
  }

  /**
   * O estado do cartão das criptomoedas. Fica fora de `serviceStatuses`, e por
   * isso da faixa do topo: a fonte funciona sem chave, então "sem chave" não é
   * conexão pedindo atenção — a chave só muda quanto histórico cada
   * sincronização lê.
   * @param {Record<string, boolean>} [secrets]
   * @returns {{id: string, label: string, configured: boolean, state: 'ok'|'off', text: string}}
   */
  function cryptoSourceStatus(secrets) {
    const comChave = Boolean((secrets || {})['coingecko.apiKey']);
    return {
      id: 'coingecko', label: 'CoinGecko', configured: comChave,
      state: comChave ? 'ok' : 'off',
      text: comChave ? t('connections.keySaved') : t('connections.keyMissing'),
    };
  }

  /**
   * A ação da faixa de estado: resolve o PRIMEIRO serviço que pede atenção.
   * Pluggy com conexão a reconectar vai ao Passport; sem acesso da
   * aplicação vai ao dashboard da Pluggy (reconectar não resolve esse); o resto
   * abre o cartão do serviço em Conexões. Nada pedindo atenção = sem ação.
   * @param {{id: string, state: string, configured: boolean}[]} servicos
   * @param {{state: string}[]} [consentHealth]
   * @returns {{kind: 'link', label: string, href: string}|{kind: 'open', label: string, svc: string}|null}
   */
  function stateAction(servicos, consentHealth) {
    const primeiro = (servicos || []).find(sv => sv.state === 'warn');
    if (!primeiro) return null;
    const consent = Array.isArray(consentHealth) ? consentHealth : [];
    const aguardandoWidget = consent.some(c => WIDGET_UPDATE_STATES.includes(c.state));
    if (primeiro.id === 'pluggy' && consent.some(c => RECONNECT_STATES.includes(c.state) && c.state !== 'waiting-user-input')) {
      return { kind: 'link', label: t('actions.reconnect'), href: PASSPORT_URL };
    }
    if (primeiro.id === 'pluggy' && aguardandoWidget) {
      return { kind: 'open', label: t('actions.renew'), svc: 'pluggy' };
    }
    if (primeiro.id === 'pluggy' && consent.some(c => c.state === 'error')) {
      return { kind: 'link', label: t('actions.authorize'), href: DASHBOARD_URL };
    }
    return { kind: 'open', label: primeiro.configured ? t('actions.open') : t('actions.configure'), svc: primeiro.id };
  }

  // ─── Controles de mexer direto ─────────────────────────────────────────────

  /**
   * Matriz de canais: o valor de `notify.*` → as duas caixas (E-mail, Pushover).
   * Mesma regra da projeção (`config/config.js`), para a tela mostrar o canal
   * que o daemon de fato usa: relatório sem Pushover fica só com o e-mail que o
   * valor pedia; valor fora do domínio cai no default.
   * @param {any} spec @param {any} valor @returns {{email: boolean, pushover: boolean}}
   */
  function channelChecks(spec, valor) {
    const escolhas = spec.choices || [];
    const semPushover = valor === 'both' ? 'email' : valor === 'pushover' ? 'off' : null;
    const canal = escolhas.includes(valor) ? valor
      : semPushover && escolhas.includes(semPushover) ? semPushover : spec.default;
    return { email: canal === 'email' || canal === 'both', pushover: canal === 'pushover' || canal === 'both' };
  }

  /** A linha oferece a caixa do Pushover? Relatório não sai por ele. @param {any} spec */
  function offersPushover(spec) {
    return (spec.choices || []).includes('pushover');
  }

  /** As duas caixas → o valor do arquivo. @param {{email: boolean, pushover: boolean}} c @returns {string} */
  function channelFromChecks(c) {
    if (c.email && c.pushover) return 'both';
    if (c.email) return 'email';
    if (c.pushover) return 'pushover';
    return 'off';
  }

  /** O valor que liga um interruptor: `true`, ou a escolha do enum que não é `off`. @param {any} spec */
  function _switchOnValue(spec) {
    return spec.type === 'boolean' ? true : (spec.choices || []).find(c => c !== 'off');
  }

  /** Interruptor ligado? Ausente vale o default. @param {any} spec @param {any} valor @returns {boolean} */
  function switchOn(spec, valor) {
    return (valor === undefined ? spec.default : valor) === _switchOnValue(spec);
  }

  /** Interruptor → valor do arquivo. @param {any} spec @param {boolean} ligado @returns {any} */
  function switchValue(spec, ligado) {
    if (spec.type === 'boolean') return ligado;
    return ligado ? _switchOnValue(spec) : 'off';
  }

  /**
   * Faixa do slider na unidade da TELA: percentual vai de 0 a 100 (o arquivo
   * guarda razão), número vai de `min` a `sliderMax`. Passo de 1.
   * @param {any} spec @returns {{min: number, max: number, step: number}}
   */
  function sliderRange(spec) {
    if (spec.type === 'percent') return { min: Math.round((spec.min ?? 0) * 100), max: Math.round((spec.max ?? 1) * 100), step: 1 };
    return { min: spec.min ?? 0, max: spec.sliderMax ?? spec.max ?? 100, step: 1 };
  }

  /**
   * Quanto do trilho o slider preenche, em % (0–100), para a posição do cursor
   * na unidade da tela. Fora da faixa, encosta na ponta.
   * @param {any} spec @param {number|string} posicao @returns {number}
   */
  function sliderFill(spec, posicao) {
    const { min, max } = sliderRange(spec);
    const n = Number(posicao);
    if (!Number.isFinite(n) || max <= min) return 0;
    return Math.round(Math.min(1, Math.max(0, (n - min) / (max - min))) * 1000) / 10;
  }

  /**
   * O que o slider imprime ao lado. Imprime o valor do ARQUIVO, com as casas
   * que ele tiver: 0,655 aparece como 65,5%, mesmo com o cursor parado em 66.
   * @param {any} spec @param {any} valor @returns {string}
   */
  function sliderText(spec, valor) {
    const v = valor === undefined || valor === null ? spec.default : valor;
    if (spec.type === 'percent') return `${_percentText(v)}%`;
    return messages.t('months', { count: v, value: String(v) });
  }

  // ─── Total dos pilares ─────────────────────────────────────────────────────

  /** Tetos e pisos dos quatro pilares, na ordem canônica. */
  const PILLAR_RATIO_PATHS = [
    'plano.fixedRatioMax', 'plano.guiltFreeRatioMax',
    'plano.savingsRatioMin', 'plano.investmentRatioMin',
  ];

  /**
   * Total dos quatro pilares, para o cartão "Quanto cabe em cada pilar?". Mesma
   * conta do validador do servidor (`validateCrossField`): pontos-base inteiros,
   * porque em float 50 + 32 + 7 + 11 dá 100,0000001% e a tela acusaria um plano
   * que fecha; ausente soma o default do schema.
   * @param {any[]} schema
   * @param {(path: string) => number|undefined} valorDe  razão de cada caminho, como está na tela
   * @returns {{pct: string, over: boolean, text: string}}
   */
  function pillarRatioSum(schema, valorDe) {
    let bp = 0;
    for (const path of PILLAR_RATIO_PATHS) {
      const valor = valorDe(path);
      const spec = (schema || []).flatMap(secao => secao.vars || []).find(v => v.path === path);
      const razao = typeof valor === 'number' && Number.isFinite(valor)
        ? valor : Number(spec?.default) || 0;
      bp += Math.round(razao * 10000);
    }
    const pct = _percentText(bp / 10000);
    const over = bp > 10000;
    return { pct, over, text: t(over ? 'pillars.totalOver' : 'pillars.total', { pct }) };
  }

  // ─── Lista em chips (receita recorrente) ───────────────────────────────────
  //
  // O texto é o MESMO que a textarea tinha (`toField`/`fromField` de `refList`):
  // um nome por linha, '' = ausente (vale o default) e 'off' = desligado de
  // propósito. Os chips só mudam como ele é editado.

  /** @param {string} texto @returns {string[]} */
  function _linhas(texto) {
    return String(texto || '').split('\n').map(x => x.trim()).filter(Boolean);
  }

  /**
   * O que a lista mostra. Ausente com default mostra o default (`isDefault`);
   * 'off' não mostra nada (`off`).
   * @param {any} spec @param {string} texto
   * @returns {{items: string[], isDefault: boolean, off: boolean}}
   */
  function chipListState(spec, texto) {
    const linhas = _linhas(texto);
    if (linhas.length === 1 && linhas[0].toLowerCase() === 'off') return { items: [], isDefault: false, off: true };
    if (!linhas.length && _temDefaultNaoVazio(spec)) return { items: [...spec.default], isDefault: true, off: false };
    return { items: linhas, isDefault: false, off: false };
  }

  /**
   * Texto que grava `itens`. Lista vazia onde há default é 'off' — sem isto,
   * tirar o último chip voltaria em branco e o default reapareceria sozinho.
   * @param {any} spec @param {string[]} itens @returns {string}
   */
  function _chipListText(spec, itens) {
    if (!itens.length) return _temDefaultNaoVazio(spec) ? 'off' : '';
    return itens.join('\n');
  }

  /**
   * Acrescenta um nome. Partindo do default, o default fica e o nome entra junto.
   * @param {any} spec @param {string} texto @param {string} nome @returns {string}
   */
  function chipListAdd(spec, texto, nome) {
    const { items } = chipListState(spec, texto);
    return _chipListText(spec, items.includes(nome) ? items : [...items, nome]);
  }

  /**
   * Tira um nome. Tirar o último onde há default grava 'off'.
   * @param {any} spec @param {string} texto @param {string} nome @returns {string}
   */
  function chipListRemove(spec, texto, nome) {
    const { items } = chipListState(spec, texto);
    return _chipListText(spec, items.filter(x => x !== nome));
  }

  // ─── Quadro de pilares ─────────────────────────────────────────────────────

  const PILLAR_CYCLE = { fixos: 'gastoLivre', gastoLivre: null };

  /** Fixos → Gasto livre → Outros → Fixos. @param {'fixos'|'gastoLivre'|null} p */
  function cyclePillar(p) {
    return p ? PILLAR_CYCLE[p] : 'fixos';
  }

  /**
   * As categorias do quadro que uma referência cobre. É a MESMA regra de
   * `resolveClassification` (`actual/plano.js`): nome casa com o nome do grupo
   * OU da categoria; referência por ID casa pelo tipo que declara.
   * @param {any} ref @param {any[]} grupos @returns {string[]}
   */
  function _covers(ref, grupos) {
    const ids = [];
    for (const g of grupos) {
      for (const c of g.cats) {
        const casa = typeof ref === 'string'
          ? ref === g.name || ref === c.name
          : ref && ((ref.tipo !== 'categoria' && ref.id === g.id) || (ref.tipo !== 'grupo' && ref.id === c.id));
        if (casa) ids.push(c.id);
      }
    }
    return ids;
  }

  /**
   * O quadro de pilares: um grupo do orçamento por linha, as categorias dele
   * com o pilar de cada uma. Ficam fora os grupos de receita e os de
   * transferência (`categorias.transferencia`, substring em minúsculas).
   *
   * Categoria nas duas listas é Fixos: é o que o Plano faz
   * (`resolveClassification`), e o quadro mostra o que vale.
   *
   * `outside` são as referências que não caem em categoria nenhuma do quadro
   * (categoria apagada, grupo de receita, nome digitado à mão): elas não somem
   * no save, e a tela as nomeia.
   *
   * @param {{groups?: any[], categories?: any[]}} sources
   * @param {{fixos?: any[], gastoLivre?: any[], transferencia?: string[]}} refs
   */
  function buildPillarBoard(sources, refs) {
    const transf = (refs.transferencia || []).map(t => String(t).toLowerCase()).filter(Boolean);
    const grupos = [];
    for (const g of (sources.groups || [])) {
      if (g.isIncome || transf.some(t => String(g.name).toLowerCase().includes(t))) continue;
      const cats = (sources.categories || []).filter(c => c.group === g.name)
        .map(c => ({ id: c.id, name: c.name, pillar: /** @type {'fixos'|'gastoLivre'|null} */ (null) }));
      if (cats.length) grupos.push({ id: g.id, name: g.name, cats });
    }
    const outside = { fixos: /** @type {any[]} */ ([]), gastoLivre: /** @type {any[]} */ ([]) };
    for (const pilar of /** @type {const} */ (['gastoLivre', 'fixos'])) {
      for (const ref of (refs[pilar] || [])) {
        const ids = _covers(ref, grupos);
        if (!ids.length) { outside[pilar].push(ref); continue; }
        for (const g of grupos) for (const c of g.cats) if (ids.includes(c.id)) c.pillar = pilar;
      }
    }
    return { groups: grupos, outside };
  }

  /**
   * O pilar comum de um grupo, ou `undefined` quando as categorias divergem.
   * @param {{cats: {pillar: any}[]}} grupo @returns {'fixos'|'gastoLivre'|null|undefined}
   */
  function groupPillar(grupo) {
    const primeiro = grupo.cats[0].pillar;
    return grupo.cats.every(c => c.pillar === primeiro) ? primeiro : undefined;
  }

  /**
   * Um clique no quadro. `catId` troca uma categoria; `groupId` troca o grupo
   * inteiro para o próximo pilar do ciclo (grupo dividido vai para Fixos).
   * Devolve um quadro NOVO.
   * @param {any} board @param {{catId?: string, groupId?: string}} alvo
   */
  function clickPillar(board, alvo) {
    const groups = board.groups.map(g => {
      if (alvo.groupId === g.id) {
        const atual = groupPillar(g);
        const proximo = atual === undefined ? 'fixos' : cyclePillar(atual);
        return { ...g, cats: g.cats.map(c => ({ ...c, pillar: proximo })) };
      }
      return { ...g, cats: g.cats.map(c => (c.id === alvo.catId ? { ...c, pillar: cyclePillar(c.pillar) } : c)) };
    });
    return { ...board, groups };
  }

  /**
   * O quadro visto por PILAR: Fixos, Gasto livre e Outros, nessa ordem, cada um
   * com os grupos do orçamento que têm categoria nele (só a parte do grupo que
   * está ali). `whole` diz que o grupo inteiro está neste pilar. Pilar sem
   * categoria continua na lista, com zero — é o destino de um clique.
   * @param {{groups: {id: string, name: string, cats: {id: string, name: string, pillar: any}[]}[]}} board
   * @returns {{pillar: 'fixos'|'gastoLivre'|null, count: number,
   *   groups: {id: string, name: string, whole: boolean, cats: any[]}[]}[]}
   */
  function pillarSections(board) {
    return /** @type {const} */ (['fixos', 'gastoLivre', null]).map(pillar => {
      const groups = [];
      for (const g of board.groups) {
        const cats = g.cats.filter(c => c.pillar === pillar);
        if (cats.length) groups.push({ id: g.id, name: g.name, whole: cats.length === g.cats.length, cats });
      }
      return { pillar, count: groups.reduce((n, g) => n + g.cats.length, 0), groups };
    });
  }

  /**
   * Quadro → as duas listas do arquivo.
   *
   * Grupo com TODAS as categorias no mesmo pilar grava o GRUPO — categoria nova
   * criada nele depois entra sozinha, como já acontecia com quem digitava o nome
   * do grupo. Grupo dividido grava as categorias uma a uma.
   *
   * Referência já gravada que cobre exatamente o mesmo conjunto é reusada
   * VERBATIM (string ou objeto): reconstruí-la mudaria bytes sem mudar sentido.
   * Referência fora do quadro (`outside`) volta para a lista de onde veio.
   *
   * @param {any} board @param {{fixos?: any[], gastoLivre?: any[]}} anterior
   * @returns {{fixos: any[], gastoLivre: any[]}}
   */
  function pillarBoardToRefs(board, anterior) {
    const velhas = [...(anterior.fixos || []), ...(anterior.gastoLivre || [])];
    const chave = ids => ids.slice().sort().join('|');
    const porCobertura = new Map();
    for (const ref of velhas) {
      const k = chave(_covers(ref, board.groups));
      if (k && !porCobertura.has(k)) porCobertura.set(k, ref);
    }
    const out = { fixos: [...board.outside.fixos], gastoLivre: [...board.outside.gastoLivre] };
    /** @param {'fixos'|'gastoLivre'} pilar @param {string[]} ids @param {any} nova */
    const emitir = (pilar, ids, nova) => out[pilar].push(porCobertura.get(chave(ids)) || nova);
    for (const g of board.groups) {
      const comum = groupPillar(g);
      if (comum) {
        emitir(comum, g.cats.map(c => c.id), { id: g.id, rotulo: g.name, tipo: 'grupo' });
        continue;
      }
      if (comum === null) continue;
      for (const c of g.cats) {
        if (c.pillar) emitir(c.pillar, [c.id], { id: c.id, rotulo: c.name, tipo: 'categoria' });
      }
    }
    return out;
  }

  // ─── Busca ⌘K ──────────────────────────────────────────────────────────────

  /**
   * Um caractere sem acento e em minúsculas. Por caractere, e não pela string
   * inteira, para que a posição achada no texto normalizado seja a mesma no
   * original — é ela que marca o trecho no resultado.
   * @param {string} ch @returns {string}
   */
  function _normChar(ch) {
    return TextFold.foldKeepSpaces(ch).charAt(0) || ch;
  }
  /** @param {string} s @returns {string} */
  function _norm(s) {
    return Array.from(String(s || '')).map(_normChar).join('');
  }

  /** @type {{kind: 'menu', id: string, label: string, where: string}[]} */
  const MENU_ENTRIES = [
    { kind: 'menu', id: 'restart', label: t('restart.menu'), where: t('search.menu') },
  ];

  /**
   * O índice da busca: cada campo do schema, com rótulo, explicação e o caminho
   * no `parameters.json` — o mesmo nome que um agente usa para editar o
   * arquivo. `where` diz onde o campo mora na página. `target` é o campo que
   * a página abre (a coluna de conta abre a tabela `contas`).
   *
   * @typedef {{kind: 'field'|'menu', label: string, hint: string, where: string,
   *   path?: string, target?: string, section?: string, id?: string}} SearchEntry
   * @param {any[]} schema @param {{id: string, label: string}[]} tabs
   * @returns {SearchEntry[]}
   */
  function buildSearchIndex(schema, tabs) {
    const rotuloAba = new Map((tabs || []).map(t => [t.id, t.label]));
    /** @type {SearchEntry[]} */
    const campos = [];
    for (const secao of (schema || [])) {
      for (const spec of (secao.vars || [])) {
        const where = spec.tier === 'advanced'
          ? `${rotuloAba.get(secao.tab) || secao.tab} · ${secao.section} · ${t('moreOptions.label')}` : `${rotuloAba.get(secao.tab) || secao.tab} · ${secao.section}`;
        campos.push({ kind: 'field', path: spec.path, target: spec.path, label: spec.label || spec.path, hint: spec.hint || '', section: secao.section, where });
        // As colunas da tabela de contas também se procuram ("cheque especial"),
        // e abrem a tabela.
        for (const row of (spec.rowVars || [])) {
          campos.push({
            kind: 'field', path: `${spec.path}[].${row.path}`, target: spec.path,
            label: row.label || row.path, hint: row.hint || '', section: secao.section, where,
          });
        }
      }
    }
    return [...campos, ...MENU_ENTRIES.map(m => ({ ...m, hint: '' }))];
  }

  /**
   * Busca no índice. Todas as palavras precisam aparecer (no rótulo, no
   * caminho, no assunto ou na explicação); rótulo pesa mais que caminho, que
   * pesa mais que explicação. Sem acento e sem caixa: "janela" acha "Janelas".
   * `marca` é o trecho do rótulo que casou, para a tela destacar.
   * @param {SearchEntry[]} index @param {string} consulta @param {number} [limite]
   * @returns {(SearchEntry & {marca: {antes: string, trecho: string, depois: string}|null})[]}
   */
  function searchSettings(index, consulta, limite = 8) {
    const termos = _norm(consulta).split(/\s+/).filter(Boolean);
    if (!termos.length) return [];
    const achados = [];
    index.forEach((entrada, ordem) => {
      const label = _norm(entrada.label);
      const path = _norm(entrada.path || '');
      const resto = _norm(`${entrada.section || ''} ${entrada.hint || ''}`);
      if (!termos.every(t => label.includes(t) || path.includes(t) || resto.includes(t))) return;
      const t0 = termos[0];
      const peso = label.startsWith(t0) ? 0 : label.includes(t0) ? 1 : path.includes(t0) ? 2 : 3;
      const i = label.indexOf(t0);
      const chars = Array.from(entrada.label);
      const marca = i < 0 ? null : {
        antes: chars.slice(0, i).join(''), trecho: chars.slice(i, i + Array.from(t0).length).join(''),
        depois: chars.slice(i + Array.from(t0).length).join(''),
      };
      achados.push({ entrada, peso, ordem, marca });
    });
    // Achado só pela explicação é plano B: com algum rótulo ou caminho casando,
    // ele sai — "janela" não precisa trazer a duração da sessão, cuja explicação
    // fala em janela de tempo.
    const temDireto = achados.some(a => a.peso < 3);
    const validos = temDireto ? achados.filter(a => a.peso < 3) : achados;
    validos.sort((a, b) => a.peso - b.peso || a.ordem - b.ordem);
    return validos.slice(0, limite).map(({ entrada, marca }) => ({ ...entrada, marca }));
  }

  /**
   * Serialização estável: chaves em ordem, recursivamente.
   *
   * `JSON.stringify` é sensível à ORDEM das chaves, e o formulário monta os
   * objetos de conta numa ordem diferente da que está gravada (`chequeEspecial`
   * depois de `pluggy`, porque é assim que a leitura das células acontece).
   * Comparar com o stringify cru acusava alteração numa página em que ninguém
   * tocou em nada — e a barra "1 alteração não salva" nascia acesa.
   *
   * A pergunta é "o valor mudou?", e a resposta não pode depender de ordem de
   * inserção.
   * @param {any} v @returns {string}
   */
  function stableStringify(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
    if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
    const chaves = Object.keys(v).sort();
    return '{' + chaves.map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  }

  // Campo de texto vazio no arquivo (ausente/nulo) e em branco no formulário
  // (`''`) são o mesmo vazio; comparar cru acusava alteração fantasma.
  const TEXT_FIELD_TYPES = new Set(['text', 'url', 'email', 'password']);

  const EDITABLE_ACCOUNT_OPTIONALS = [
    'pluggy', 'extratoDiaUtil', 'chequeEspecial', 'chequeEspecialModo', 'limiteCartao',
    // Apagar o teto ou zerar a contrapartida omite a chave no formulário; sem
    // esta lista o merge preservaria o valor antigo e o save não removia nada.
    'contrapartida', 'contrapartidaTeto',
  ];

  /**
   * Merges visible account-row edits back onto their original accounts while
   * preserving metadata that is not part of the editable projection.
   * @param {any[]} originalAccounts
   * @param {{originId: string, value: any}[]} edits
   * @returns {any[]}
   */
  function mergeAccountEdits(originalAccounts, edits) {
    const originals = new Map((originalAccounts || []).map(account => [account.id, account]));
    return (edits || []).map(edit => {
      const original = edit.originId ? originals.get(edit.originId) : null;
      const merged = { ...original, ...edit.value };
      for (const key of EDITABLE_ACCOUNT_OPTIONALS) {
        if (!(key in (edit.value || {}))) delete merged[key];
      }
      return merged;
    });
  }

  /**
   * Rótulo legível de um valor, para o resumo do que mudou.
   * @param {any} spec @param {any} valor @returns {string}
   */
  function describeValue(spec, valor) {
    if (valor === undefined || valor === null || valor === '') return t('value.empty');
    // Enum com rótulo no schema fala a língua da tela, não a do arquivo.
    if (spec.choiceLabels && Object.hasOwn(spec.choiceLabels, valor)) return spec.choiceLabels[valor];
    if (spec.type === 'boolean') return valor ? t('value.yes') : t('value.no');
    if (spec.type === 'money') return localeContext ? localeContext.fmt.fmtBRL(valor)
      : `R$ ${(valor / 100).toFixed(2).replace('.', ',')}`;
    if (spec.type === 'percent') return `${_percentText(valor)}%`;
    if (spec.type === 'hours') return compactarHoras(valor);
    if (spec.type === 'categoryPairs') {
      return Array.isArray(valor) && valor.length
        ? valor.map(pair => pair.rotulo || pair.id).join(', ') : t('value.empty');
    }
    // Referência de categoria/grupo: string ou já promovida a `{id, rotulo,
    // tipo}` por `upgradeRefs`. Sem esta extração, o objeto cai no `String()`
    // genérico do fim da função e o diálogo de confirmação mostra
    // "[object Object]" no primeiro save que promove uma referência — achado
    // no teste de integração Docker, 2026-09-23. Mesma extração que `toField`
    // já faz para desenhar o campo.
    const refRotulo = ref => (typeof ref === 'string' ? ref : (ref && ref.rotulo) || '');
    if (spec.type === 'ref') return refRotulo(valor) || t('value.empty');
    if (spec.type === 'refList') {
      const rotulos = (Array.isArray(valor) ? valor : []).map(refRotulo).filter(Boolean);
      return rotulos.length ? rotulos.join(', ') : t('value.empty');
    }
    if (Array.isArray(valor)) return valor.length ? valor.join(', ') : t('value.empty');
    return String(valor);
  }

  const ACCOUNT_FIELD_LABELS = {
    id: t('accounts.delta.id'), rotulo: t('accounts.delta.rotulo'), papel: t('accounts.delta.papel'), pluggy: t('accounts.delta.pluggy'),
    extratoDiaUtil: t('accounts.delta.extratoDiaUtil'),
    chequeEspecial: t('accounts.delta.chequeEspecial'), chequeEspecialModo: t('accounts.delta.chequeEspecialModo'),
    limiteCartao: t('accounts.delta.limiteCartao'),
  };

  /**
   * Resume a alteração estrutural de contas sem expor os identificadores nem
   * os rótulos que o usuário escolheu.
   * @param {any} before @param {any} after @returns {string}
   */
  function describeAccountDelta(before, after) {
    const previous = Array.isArray(before) ? before : [];
    const current = Array.isArray(after) ? after : [];
    const previousById = new Map(previous.map(account => [account.id, account]));
    const currentById = new Map(current.map(account => [account.id, account]));
    const added = current.filter(account => !previousById.has(account.id)).length;
    const removed = previous.filter(account => !currentById.has(account.id)).length;
    const fields = new Set();
    for (const account of current) {
      const old = previousById.get(account.id);
      if (!old) continue;
      for (const [key, label] of Object.entries(ACCOUNT_FIELD_LABELS)) {
        if (stableStringify(old[key]) !== stableStringify(account[key])) fields.add(label);
      }
    }
    const parts = [];
    if (added) parts.push(t('accounts.added', { count: added }));
    if (removed) parts.push(t('accounts.removed', { count: removed }));
    if (fields.size) parts.push(t('accounts.fieldsChanged', { count: fields.size, fields: [...fields].join(', ') }));
    return parts.join(' · ') || t('accounts.orderChanged');
  }

  /** @param {any} contas @returns {string} */
  function describeAccountCount(contas) {
    const count = Array.isArray(contas) ? contas.length : 0;
    return t('accounts.count', { count });
  }

  /**
   * O que mudou entre dois documentos, para confirmar antes de gravar.
   *
   * Salvar é explícito e mostra o diff porque um formulário de ~70 campos
   * esconde o efeito de um clique errado — e um deles decide se o sistema
   * ESCREVE no orçamento (`llm.autoCategorize`, `autotransferencia.modo`).
   *
   * Segredo entra pelo rótulo, nunca pelo valor: este resumo vai para a tela.
   *
   * `keepSentinel` é o valor que o formulário manda para um segredo que o
   * usuário NÃO tocou. Sem ele aqui, todo campo de segredo apareceria como
   * alteração já na carga — o GET não traz o valor, então "nada" contra
   * "sentinela" seria sempre diferente — e a barra de ação nasceria acesa numa
   * página em que ninguém digitou nada.
   *
   * @param {any[]} schema @param {any} antes @param {any} depois
   * @param {string} [keepSentinel]
   * @param {{has: (path: string) => boolean}} [errors]
   * @returns {{path: string, label: string, de: string, para: string}[]}
   */
  function collectChanges(schema, antes, depois, keepSentinel, errors) {
    const mudancas = [];
    for (const secao of (schema || [])) {
      for (const spec of secao.vars) {
        if (!fieldVisible(spec, depois, errors)) continue;
        const a = getPath(antes, spec.path);
        const b = getPath(depois, spec.path);
        // Ausente vale o default do schema: chave nova chega ausente no arquivo
        // de quem já configurou, e o campo em branco lê o default (`[]`, `6`).
        // Sem isto a página abria com "1 alteração" que ninguém fez.
        /** @param {any} v */
        const semDefault = v => (v === undefined && 'default' in spec ? spec.default : v);
        /** @param {any} v */
        const normalizarVazio = v => {
          if (TEXT_FIELD_TYPES.has(spec.type) && v == null) return '';
          if (spec.type === 'money' && (v == null || v === '')) return spec.default ?? null;
          return v;
        };
        if (stableStringify(normalizarVazio(semDefault(a))) === stableStringify(normalizarVazio(semDefault(b)))) continue;
        const secreto = spec.secret;
        if (secreto && keepSentinel !== undefined && b === keepSentinel) continue;
        const accountChange = spec.type === 'accounts';
        mudancas.push({
          path:  spec.path,
          label: spec.label || spec.path,
          de:    secreto ? '•••' : accountChange ? describeAccountCount(a)
            : describeValue(spec, spec.type === 'hours' ? semDefault(a) : a),
          para:  secreto ? '•••' : accountChange
            ? `${describeAccountCount(b)} · ${describeAccountDelta(a, b)}`
            : describeValue(spec, b),
        });
      }
    }
    return mudancas;
  }

  /**
   * Agrupa os erros do servidor por caminho, para o campo mostrar o seu.
   * @param {{path: string, message: string}[]} errors
   * @returns {Map<string, string[]>}
   */
  function errorsByPath(errors) {
    const mapa = new Map();
    for (const erro of (errors || [])) {
      // Erro de linha de tabela (`contas[2].id`) é anexado ao campo pai, que é
      // quem tem caixa na tela para exibi-lo.
      const chave = erro.path.replace(/\[\d+\].*$/, '');
      if (!mapa.has(chave)) mapa.set(chave, []);
      mapa.get(chave).push(erro.message);
    }
    return mapa;
  }

  /**
   * Validação no CLIENTE dos campos do LLM que o servidor também recusa: URL,
   * modelo obrigatório, faixa do tempo limite e reserva igual ao principal. É o
   * mesmo conjunto de regras, para o erro aparecer antes do Salvar; o servidor
   * continua sendo a palavra final.
   *
   * O tempo limite em branco vale o default do schema, como no servidor e no
   * teste de conexão: o campo vazio não pode impedir um salvamento que o
   * servidor aceitaria. A faixa vem da própria declaração, para as duas pontas
   * não divergirem.
   * @param {any} values @param {any[]} [schema] @returns {Array<{path: string, message: string}>}
   */
  function llmIssues(values, schema) {
    /** @type {Array<{path: string, message: string}>} */
    const erros = [];
    const provider = getPath(values, 'llm.provider');
    const backup = getPath(values, 'llm.backupProvider');
    if (backup && backup === provider) {
      erros.push({ path: 'llm.backupProvider', message: t('validation.llmBackupSame') });
    }
    // O modelo só é exigido do provedor que a configuração VAI USAR (principal
    // ou reserva): salvar só a chave de um provedor fora de uso é válido, e é o
    // que permite configurar DeepSeek/OpenAI antes de escolher o modelo. A
    // Anthropic fica de fora porque o schema tem modelo padrão.
    for (const id of ['openai', 'deepseek', 'custom']) {
      if (id !== provider && id !== backup) continue;
      if (String(getPath(values, `llm.${id}.model`) || '').trim()) continue;
      erros.push({ path: `llm.${id}.model`, message: id === 'custom'
        ? t('validation.llmModelRequired')
        : t('validation.llmChooseModel', { provider: providerLabel(id, values) }) });
    }
    if (provider !== 'custom' && backup !== 'custom') return erros;

    const baseUrl = String(getPath(values, 'llm.custom.baseUrl') || '').trim();
    if (!baseUrl) {
      erros.push({ path: 'llm.custom.baseUrl', message: t('validation.required') });
    } else {
      let url = null;
      try { url = new URL(baseUrl); } catch { /* malformada */ }
      if (!url) erros.push({ path: 'llm.custom.baseUrl', message: t('validation.url', { value: baseUrl }) });
      else if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        erros.push({ path: 'llm.custom.baseUrl', message: t('validation.llmUrlScheme') });
      }
    }
    const timeoutSpec = (schema || []).flatMap(secao => secao.vars || [])
      .find(spec => spec.path === 'llm.custom.timeoutSec');
    const bruto = getPath(values, 'llm.custom.timeoutSec');
    const vazio = bruto === undefined || bruto === null
      || (typeof bruto === 'string' && bruto.trim() === '');
    // Vazio = ausente = default do schema; sem a declaração, o servidor decide.
    const timeoutSec = vazio ? timeoutSpec?.default : Number(bruto);
    if (timeoutSec !== undefined) {
      const min = timeoutSpec?.min ?? 5; const max = timeoutSpec?.max ?? 1800;
      if (!Number.isFinite(timeoutSec) || timeoutSec < min || timeoutSec > max) {
        erros.push({ path: 'llm.custom.timeoutSec', message: t('validation.llmTimeout', { min, max }) });
      }
    }
    return erros;
  }

  /**
   * Os erros de uma tabela (`contas`) separados por linha: `contas[2].id` vai
   * para a linha 2, que é onde a correção acontece; `contas` sem índice é da
   * tabela inteira. O índice é o da lista gravada, que é a ordem da tela.
   * @param {{path: string, message: string}[]|undefined} errors @param {string} path
   * @returns {{rows: Map<number, string[]>, rest: string[]}}
   */
  function rowErrors(errors, path) {
    const rows = new Map();
    const rest = [];
    const prefixo = `${path}[`;
    for (const erro of (errors || [])) {
      if (erro.path === path) { rest.push(erro.message); continue; }
      if (!erro.path.startsWith(prefixo)) continue;
      const i = Number.parseInt(erro.path.slice(prefixo.length), 10);
      if (!Number.isInteger(i)) continue;
      if (!rows.has(i)) rows.set(i, []);
      rows.get(i).push(erro.message);
    }
    return { rows, rest };
  }

  // ─── Texto auxiliar: três destinos ─────────────────────────────────────────

  const NOTA_MANTER  = t('field.keepSecret');
  const NOTA_RESTART = t('field.restartRequired');

  // ─── Próximos passos ───────────────────────────────────────────────────────

  /**
   * Copy fixa dos quatro itens que sempre apontam para um campo. Os dois de
   * aporte (`aporte-reserva`/`aporte-investimentos`) ramificam por
   * `facts.categoryResolved` e ganham a própria função, porque o texto e a
   * ação mudam com o fato.
   */
  const NEXT_STEP_COPY = {
    'receita-recorrente': {
      title: t('steps.receita-recorrente.title'),
      consequence: t('steps.receita-recorrente.consequence'),
      path: 'categorias.receitaRecorrente',
    },
    fixos: {
      title: t('steps.fixos.title'),
      consequence: t('steps.fixos.consequence'),
      path: 'categorias.fixos',
    },
    'gasto-livre': {
      title: t('steps.gasto-livre.title'),
      consequence: t('steps.gasto-livre.consequence'),
      path: 'categorias.gastoLivre',
    },
    'folga-envelope': {
      title: t('steps.folga-envelope.title'),
      consequence: t('steps.folga-envelope.consequence'),
      path: 'categorias.envelopeDiario',
    },
  };

  const APORTE_LABEL = { 'aporte-reserva': t('pillars.savings'), 'aporte-investimentos': t('pillars.investment') };
  const APORTE_PATH  = { 'aporte-reserva': 'categorias.reserva', 'aporte-investimentos': 'categorias.investimento' };

  /** @param {string} path @param {any[]} schema @returns {{kind: 'field', path: string}} */
  function _fieldAction(path, schema) {
    return { kind: 'field', path, ...fieldLocation(schema, path) };
  }

  /**
   * Aporte (Reserva/Investimentos): categoria que não resolve aponta para o
   * campo; categoria resolvida sem agendamento aponta para o Actual Budget —
   * é lá que o agendamento se cria, não na Configuração.
   * @param {string} id @param {any} facts @param {any[]} schema
   */
  function _aporteStep(id, facts, schema) {
    const label = APORTE_LABEL[id];
    const path = APORTE_PATH[id];
    if (!facts.categoryResolved) {
      return {
        id,
        title: t('steps.contribution.categoryTitle', { pillar: label }),
        consequence: t('steps.contribution.categoryConsequence', { pillar: label }),
        action: _fieldAction(path, schema),
      };
    }
    return {
      id,
      title: t('steps.contribution.scheduleTitle', { pillar: label }),
      consequence: t('steps.contribution.scheduleConsequence', { pillar: label }),
      action: { kind: 'actual' },
    };
  }

  /** @param {{id: string, facts: any}} item @param {any[]} schema */
  function _describeNextStep(item, schema) {
    if (item.id === 'aporte-reserva' || item.id === 'aporte-investimentos') {
      return _aporteStep(item.id, item.facts, schema);
    }
    const copy = NEXT_STEP_COPY[item.id];
    if (!copy) return null;
    return {
      id: item.id, title: copy.title, consequence: copy.consequence,
      action: _fieldAction(copy.path, schema),
    };
  }

  /**
   * Lista consultiva do que falta configurar, avaliada contra o orçamento
   * vivo (`nextSteps` do payload de `/api/config`). Nunca duplica o bloqueio
   * de `setupNeeded`: com ele, o erro obrigatório já domina a página.
   * @param {{items: {id: string, facts: any}[], dismissed: string[], actualUrl?: string}|null} nextSteps
   * @param {any[]} schema
   * @param {boolean} setupNeeded
   * @returns {{pending: any[], dismissed: any[]}|null}
   */
  function nextStepsView(nextSteps, schema, setupNeeded) {
    if (setupNeeded || !nextSteps) return null;
    const dismissedIds = new Set(nextSteps.dismissed || []);
    const pending = [];
    const dismissed = [];
    for (const item of (nextSteps.items || [])) {
      const view = _describeNextStep(item, schema);
      if (!view) continue;
      (dismissedIds.has(item.id) ? dismissed : pending).push(view);
    }
    return { pending, dismissed };
  }

  /**
   * Reparte o texto auxiliar de um campo entre tooltip e inline.
   *
   * Os `hint` do schema são todos EXPLICAÇÃO — inclusive nos segredos, cujo hint
   * diz o que a credencial é ("Senha do Actual Budget."), não o que fazer com o
   * campo. Explicação é consulta: vai para o tooltip.
   *
   * Inline fica só o que é status ou instrução da interação corrente. A nota de
   * "manter" não existia como texto: que deixar o campo em branco preserva a
   * credencial era dito apenas pelo `placeholder`, que some justamente ao focar
   * — quando a dúvida aparece. O campo vazio sobe como a sentinela, e mandar ''
   * apagaria a credencial e quebraria o bank sync do tick seguinte.
   *
   * `inline` carrega `warn` por item (F6.3): NOTA_MANTER é neutra (nada de
   * errado em deixar em branco), NOTA_RESTART é consequência real (o valor
   * não vale até reiniciar) — as duas usavam a mesma cor âmbar, que deveria
   * significar só a segunda.
   *
   * @param {any} spec
   * @param {{secretSet?: boolean}} [opts]
   * @returns {{tooltip: string, inline: {texto: string, warn: boolean}[]}}
   */
  function hintDestinos(spec, opts) {
    const inline = [];
    if (spec.secret && opts && opts.secretSet) inline.push({ texto: NOTA_MANTER, warn: false });
    if (spec.requiresRestart) inline.push({ texto: NOTA_RESTART, warn: true });
    return { tooltip: spec.hint || '', inline };
  }

  /**
   * Opções do seletor de modelo de LLM: a lista viva da conta, com o valor
   * salvo sempre presente. Salvo fora da lista aparece marcado e avisa — nunca
   * some nem é trocado sozinho. Vazio vale o default do schema (ou desliga, no
   * fallback). Sem lista (carregando, sem chave, API fora) não dá para afirmar
   * que o salvo não existe: ele aparece puro, com a nota do motivo.
   * @param {{available: boolean, models: Array<{id: string, label: string}>, error?: string}|null} list
   *   null = ainda carregando
   * @param {string} current
   * @param {{defaultModel: string}} opts
   * @returns {{options: Array<{value: string, label: string, selected: boolean}>, note: string|null, warn: boolean}}
   */
  function llmModelOptions(list, current, opts) {
    const models = list && list.available ? list.models : [];
    const known = models.some(m => m.id === current);
    const missing = Boolean(current) && !known && Boolean(list && list.available);
    const options = [{
      value: '', label: opts.defaultModel ? t('models.default', { model: opts.defaultModel }) : t('value.none'), selected: !current,
    }];
    if (current && !known) {
      options.push({ value: current, label: missing ? t('models.missingOption', { model: current }) : current, selected: true });
    }
    for (const m of models) {
      options.push({ value: m.id, label: m.label === m.id ? m.id : m.label + ' · ' + m.id, selected: m.id === current });
    }
    const note = list === null ? t('models.loading')
      : !list.available ? (list.error || t('models.unavailable'))
        : missing ? t('models.missingNote')
          : null;
    return { options, note, warn: missing };
  }

  /**
   * Linha "vence em" do cartão da Pluggy, a partir da situação do secret que o
   * servidor calcula (`pluggy/secret.js`). Sem credenciais não há vencimento.
   * @param {{state: string, daysLeft: number, expiresOn: string, presumido: boolean}|null|undefined} info
   * @returns {{text: string, tone: 'ok'|'warn'|'bad', tooltip: string}|null}
   */
  function pluggySecretLine(info) {
    if (!info) return null;
    const fmt = (typeof module === 'object' && module.exports ? require('../lib/format-shared.js') : /** @type {any} */ (globalThis).Fmt);
    const date = fmt.fmtDateFull(info.expiresOn);
    const presumed = info.presumido ? t('pluggySecret.presumed') : '';
    const tooltip = t('pluggySecret.tooltip') + (info.presumido ? ' ' + t('pluggySecret.presumedTooltip') : '');
    if (info.state === 'ok') return { text: t('pluggySecret.expires', { date, presumed }), tone: 'ok', tooltip };
    if (info.state === 'expiring') return { text: t('pluggySecret.expires', { date, presumed }), tone: 'warn', tooltip };
    if (info.state === 'expired') return { text: t('pluggySecret.expired', { date, presumed }), tone: 'bad', tooltip };
    return { text: t('pluggySecret.' + info.state), tone: 'bad', tooltip };
  }

  return {
    createForLocale: createModel,
    upgradeRefs, categoryKindMatch, llmModelOptions,
    getPath, setPath, stableStringify, mergeAccountEdits,
    expandHoras, compactarHoras,
    toField, fromField, fromControl,
    fieldVisible, normalizeTab, buildForm, fieldLocation, cardsFor, fieldGroups, collectChanges, errorsByPath, rowErrors,
    notificationChannels, serviceStatuses, llmStatus, llmIssues, cryptoSourceStatus, stateAction, pluggySecretLine, consentAction, connectErrorKey, connectionName, connectionRows, linkInitialSelection, linkConflicts, linkPayload, notifySpecs, CONSENT_STATE_LABEL, CONSENT_PRODUCT_LABEL, AUTHORIZE_STATES, RECONNECT_STATES, WIDGET_UPDATE_STATES,
    channelChecks, channelFromChecks, offersPushover, switchOn, switchValue, sliderRange, sliderText, sliderFill,
    PILLAR_RATIO_PATHS, pillarRatioSum,
    chipListState, chipListAdd, chipListRemove,
    cyclePillar, buildPillarBoard, groupPillar, clickPillar, pillarBoardToRefs, pillarSections,
    buildSearchIndex, searchSettings, describeValue,
    hintDestinos, nextStepsView,
  };
}));
