#!/usr/bin/env node
'use strict';
/**
 * Harness de QA visual — serve o chrome + web/ reais (daemon/http.js) contra um
 * snapshot db.sqlite de produção (AB_DIRECT_DB_PATH), sem conexão real ao
 * servidor Actual Budget. Roda em-processo (sem child_process, sem pkill) —
 * server.close() no final encerra tudo de forma limpa.
 *
 * Bootstrap: gera um parameters.json de scratch (o formato de config desde a
 * v2.127.0) a partir do snapshot + perfil. `contas[]` vem do próprio banco
 * (id + nome + papel); as listas de categoria, o plano e o forecast vêm do
 * perfil — `tools/qa-profile.json` se existir, senão o default embutido
 * (valores sintéticos).
 *
 * Uso:
 *   node tools/qa-visual.js
 *   QA_ENGINE=webkit QA_DEVICE="iPhone 14" node tools/qa-visual.js
 *
 * Variáveis:
 *   QA_DB_PATH    snapshot db.sqlite (default .qa-scratch/db.sqlite)
 *   QA_OUT_DIR    saída (default .qa-scratch/screenshots)
 *   QA_CACHE_DIR  scratch do parameters.json (default .qa-scratch/cache)
 *   QA_PORT       porta HTTP (default 8799)
 *   QA_ENGINE     chromium | firefox | webkit (default chromium)
 *   QA_DEVICE     nome de PW.devices (default "iPhone 14")
 *
 * Saída: screenshots das 8 páginas em 1920px, 1280px e no aparelho, tema
 * dark, mais `qa-report.json` com as medidas:
 *   - folga por coluna de tabela (dinheiro transbordando / corte com sobra);
 *   - quebra de valor monetário em mais de uma linha (Range API);
 *   - truncamento por ellipsis com dinheiro, filho clipado ou folga na linha;
 *   - cor default do UA (botão preto, link azul) com contraste;
 *   - aderência aos tokens de tipo/peso/cor lidos do :root + gap entre cards;
 *   - selects: appearance computado + cor PINTADA (amostra de pixel do PNG);
 *   - popover fora da viewport (P2), checkbox nativo <24px (P6),
 *     corpo do cartão de revisão vs --fs-base e valor negativo (P11),
 *     vão rótulo↔controle na Configuração (P12) e erros de console (P7).
 */

const path = require('path');
const fs   = require('fs');
const zlib = require('zlib');

const DB_PATH      = process.env.QA_DB_PATH || path.join(__dirname, '..', '.qa-scratch', 'db.sqlite');
const OUT_DIR      = process.env.QA_OUT_DIR || path.join(__dirname, '..', '.qa-scratch', 'screenshots');
const CACHE_DIR    = process.env.QA_CACHE_DIR || path.join(__dirname, '..', '.qa-scratch', 'cache');
const PORT         = Number(process.env.QA_PORT || 8799);
const ENGINE       = process.env.QA_ENGINE || 'chromium';
const DEVICE       = process.env.QA_DEVICE || 'iPhone 14';
const PROFILE_PATH = path.join(__dirname, 'qa-profile.json');
const PASSWORD     = 'qa-visual-harness';
// Teto do screenshot full-page: esticar o viewport para o scrollHeight real de
// uma página de 20k+ px derruba o GPU process do headless shell
// (SharedImageManager::ProduceMemory, swiftshader). A medida DOM não depende
// da altura — só a fotografia perde a cauda, e o corte fica registrado.
const MAX_SHOT_HEIGHT = 16000;

const PAGES = ['dashboard', 'contas', 'transacoes', 'plano', 'relatorios', 'insights', 'forecast', 'configuracao', 'sobre'];

// ─── Perfil ──────────────────────────────────────────────────────────────────
// O default é inteiramente sintético. tools/qa-profile.json, quando existe,
// sobrescreve por deep merge e permite testar outro orçamento ou configuração.

const DEFAULT_PROFILE = {
  contas: {
    'Conta Corrente Exemplo': { papel: 'corrente', pluggy: true },
    'Cartão Exemplo':         { papel: 'cartao' },
    'Reserva Exemplo':        { papel: 'reserva' },
  },
  categorias: {
    investimento: 'Investimentos',
    reserva: 'Reserva',
    fixos: ['Moradia', 'Saúde', 'Transporte'],
    gastoLivre: ['Alimentação', 'Lazer'],
    receitaRecorrente: ['Salário'],
    transferencia: ['transferência'],
  },
  plano: {
    fixedRatioMax: 0.6,
    guiltFreeRatioMax: 0.2,
    reserveTargetMonths: 6,
    investmentTarget: 10000000,
    savingsTarget: 3000000,
  },
  forecast: {
    cadenceFollows: [{ category: 'Viagem', schedule: 'Férias' }],
  },
};

/** @param {any} base @param {any} over @returns {any} */
function _deepMerge(base, over) {
  if (over === undefined) return base;
  if (typeof base !== 'object' || base === null || Array.isArray(base)
      || typeof over !== 'object' || over === null || Array.isArray(over)) {
    return over;
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = _deepMerge(base[k], v);
  return out;
}

/** @returns {{profile: object, source: string}} */
function _loadProfile() {
  if (!fs.existsSync(PROFILE_PATH)) return { profile: DEFAULT_PROFILE, source: 'default sintético' };
  const raw = JSON.parse(fs.readFileSync(PROFILE_PATH, 'utf8'));
  return { profile: _deepMerge(DEFAULT_PROFILE, raw), source: PROFILE_PATH };
}

// ─── Bootstrap ───────────────────────────────────────────────────────────────

// scrypt hash inline — precisa existir em process.env ANTES de config.js ser
// requerido pela primeira vez (config.js lê env vars uma única vez, no load
// do módulo; requerer daemon/session.js primeiro para hashear travaria o
// valor de FRONTEND_PASSWORD_HASH como '' para sempre, via cache do require).
function _hashPassword(password) {
  const crypto = require('crypto');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt}$${derived.toString('hex')}`;
}

/** Contas abertas do snapshot: id, nome e fonte de sync (pluggyai/simpleFin).
 * O id e o nome já estão no banco; o papel vem do perfil ou de heurística. */
function _snapshotAccounts() {
  const Database = require('better-sqlite3');
  const db = new Database(DB_PATH, { readonly: true });
  try {
    const rows = db.prepare(
      'SELECT id, name, account_sync_source FROM accounts WHERE tombstone = 0 AND closed = 0 ORDER BY name'
    ).all();
    if (!rows.length) throw new Error(`nenhuma conta aberta em ${DB_PATH} — snapshot vazio?`);
    return rows.map(r => ({ id: r.id, name: r.name, syncSource: r.account_sync_source || '' }));
  } finally {
    db.close();
  }
}

/** Papel por nome, para snapshot que o perfil não cobre. O validador do schema
 * exige exatamente um investimento e um reserva — erro de heurística vira
 * falha clara na subida, não tela em branco. */
function _inferPapel(nome) {
  const n = nome.toLowerCase();
  if (n.includes('investimento')) return 'investimento';
  if (n.includes('reserva') || n.includes('economia')) return 'reserva';
  if (n.includes('empréstimo') || n.includes('emprestimo') || n.includes('financiamento')) return 'emprestimo';
  if (/^cc |amex|visa|mastercard|diners|elo /.test(n)) return 'cartao';
  return 'corrente';
}

/** @param {object} profile @returns {Record<string, any>} */
function _buildParameters(profile) {
  const contas = _snapshotAccounts().map(a => {
    const ov = (profile.contas || {})[a.name] || {};
    /** @type {Record<string, any>} */
    const conta = {
      id: a.id,
      rotulo: a.name,
      papel: ov.papel || _inferPapel(a.name),
      pluggy: ov.pluggy !== undefined ? ov.pluggy : a.syncSource === 'pluggyai',
    };
    if (ov.chequeEspecial !== undefined) conta.chequeEspecial = ov.chequeEspecial;
    return conta;
  });
  return {
    actual: {
      // Quase nunca contatado: AB_DIRECT_DB_PATH manda e as rotas leem o SQLite
      // direto.
      serverUrl: 'http://127.0.0.1:1',
      password: 'qa-dummy',
      budgetName: 'QA Snapshot',
    },
    contas,
    categorias: profile.categorias || {},
    plano: profile.plano || {},
    forecast: profile.forecast || {},
  };
}

function _setEnv() {
  if (!fs.existsSync(DB_PATH)) {
    throw new Error(`db.sqlite não encontrado em ${DB_PATH} — defina QA_DB_PATH (scp de produção primeiro)`);
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // TUDO isto precede o primeiro require de config.js: CACHE_DIR é capturado
  // no load em lib/state.js, lib/locks.js, daemon/session.js e
  // lib/preferences.js (constante de módulo, não relida).
  process.env.TZ = 'America/Sao_Paulo';
  process.env.ACTUALPLUS_CACHE_DIR = CACHE_DIR;
  process.env.AB_DIRECT_DB_PATH = DB_PATH;
  process.env.FRONTEND_ENABLE = '1';
  process.env.FRONTEND_PORT = String(PORT);
  process.env.FRONTEND_HOST = '127.0.0.1';
  process.env.FRONTEND_PASSWORD_HASH = _hashPassword(PASSWORD);

  const { profile } = _loadProfile();
  const params = _buildParameters(profile);
  const { validateParameters } = require('../config/config-schema.js');
  const errors = validateParameters(params);
  if (errors.length) {
    throw new Error(
      `parameters.json gerado com ${errors.length} problema(s) — confira o perfil:\n`
      + errors.map(e => `  • ${e.path || '(raiz)'}: ${e.message}`).join('\n')
    );
  }
  const { saveParameters } = require('../lib/parameters.js');
  saveParameters(params);
}

async function _startServer() {
  const { startHttpServer } = require('../daemon/http.js');
  return startHttpServer({ port: PORT, host: '127.0.0.1' });
}

async function _login(page, base) {
  await page.goto(`${base}/login`);
  await page.fill('input[name="password"]', PASSWORD);
  await Promise.all([
    page.waitForURL(url => !url.pathname.includes('login'), { timeout: 10000 }),
    page.click('button[type="submit"]'),
  ]);
}

// ─── Medidas in-browser ──────────────────────────────────────────────────────
// Cada uma é serializada pelo page.evaluate: helpers duplicam de propósito
// (função passada como argumento quebra em engine diferente do Node).

/** Roda NO BROWSER: para cada linha de grid (.dtable-row, .txn-row, .sched-row)
 * compara a largura do track que a célula recebeu com a largura que ela pediria
 * solta (`max-content`, medida clonando a célula num probe off-screen).
 *
 * É o que separa "parece apertado" de "−102px na Categoria com 202px mortos na
 * mesma linha". Duas leituras importam:
 *   folga < 0 numa célula `.num`  → dinheiro transbordando sobre a vizinha
 *                                   (`.num` não tem overflow:hidden);
 *   folga < 0 numa `.trunc` com sobra na linha → texto cortado à toa. */
const _MEASURE_SLACK = () => {
  // `getClientRects().length` só prova que o elemento TEM geometria — um
  // descendente `visibility:hidden` ou `clip:rect(0,0,0,0)` de um ancestral
  // visível ainda tem rects não-zero (clip/visibility não mudam layout, só
  // pintura), e mediria "corta com espaço sobrando" em algo que ninguém vê.
  // `elementFromPoint` no centro do elemento prova que ele é o que está
  // REALMENTE pintado ali — `el.contains(hit)` (não `hit.contains(el)`,
  // que aceitaria qualquer descendente invisível de um ancestral visível e
  // foi o falso positivo original do .dtable-hd do Plano).
  const reallyVisible = (el) => {
    if (!el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    // elementFromPoint só enxerga o viewport ATUAL — um elemento abaixo da
    // dobra (comum em listas/tabelas longas) teria a coordenada grampeada
    // para a borda do viewport, testando um ponto que não é o dele e
    // derrubando geometria correta como falso negativo. Só refina com
    // hit-test quando o elemento está de fato dentro do viewport corrente;
    // fora dele, getClientRects() (geometria) já é o melhor sinal disponível.
    if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) {
      return true;
    }
    const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
    const hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit));
  };
  const naturalWidth = (el) => {
    const clone = el.cloneNode(true);
    clone.style.cssText += ';position:absolute;left:-99999px;top:0;visibility:hidden;'
      + 'width:max-content;max-width:none;overflow:visible;text-overflow:clip;white-space:nowrap;';
    el.parentElement.appendChild(clone);
    // Mesmo arredondamento do track dos dois lados: com `ceil` aqui e `round`
    // lá, uma coluna `auto` de 86,4px vira 86 no track e 87 no natural — um
    // déficit de 1px que só existe no arredondamento.
    const w = Math.round(clone.getBoundingClientRect().width);
    clone.remove();
    return w;
  };

  const out = [];
  for (const rowSel of ['.dtable-row', '.txn-row', '.sched-row']) {
    const byTable = new Map();
    for (const row of document.querySelectorAll(rowSel)) {
      if (!reallyVisible(row)) continue;   // painel colapsado, ou clip/visibility invisível
      const table = row.closest('.dtable, .txn-list, .card') || row.parentElement;
      if (!byTable.has(table)) byTable.set(table, []);
      byTable.get(table).push(row);
    }
    for (const [table, rows] of byTable) {
      // Cada linha é seu PRÓPRIO grid container (não há subgrid aqui), então
      // tracks `auto` são dimensionados por linha e não se alinham entre si.
      // Comparar a largura de track da 1ª linha com o conteúdo mais largo de
      // outra linha acusa aperto que não existe — a folga tem que ser medida
      // dentro da mesma linha.
      const cols = [];
      let worstRowWidth = 0;
      let worstDead = 0;
      for (const row of rows.slice(0, 80)) {
        const tracks = getComputedStyle(row).gridTemplateColumns
          .split(' ').map(t => Math.round(parseFloat(t)));
        const rowWidth = Math.round(row.getBoundingClientRect().width);
        const dead = rowWidth - tracks.reduce((sum, t) => sum + Math.max(t, 0), 0);
        if (dead > worstDead) { worstDead = dead; worstRowWidth = rowWidth; }
        [...row.children].forEach((cell, i) => {
          const width = tracks[i];
          if (width === undefined || Number.isNaN(width)) return;
          const cellStyle = getComputedStyle(cell);
          // Células textuais que podem quebrar não estão cortando conteúdo:
          // naturalWidth é uma prova de max-content e, por definição, será
          // maior que o track mesmo quando o navegador renderiza várias
          // linhas. Só medimos folga como alerta para nowrap/num, onde esse
          // déficit realmente vira sobreposição ou truncamento.
          const isNum = cell.classList.contains('num') || cell.classList.contains('txn-val');
          if (cellStyle.whiteSpace !== 'nowrap') return;
          const slack = width - naturalWidth(cell);
          const col = cols[i];
          if (col && slack >= col.slack) return;
          cols[i] = {
            index: i,
            width,
            natural: width - slack,
            slack,
            sample: (cell.textContent || '').trim().slice(0, 40),
            isNum,
            isTrunc: cell.classList.contains('trunc'),
            rowSlack: tracks.reduce((sum, t, j) => {
              const child = row.children[j];
              return sum + (child ? Math.max(t - naturalWidth(child), 0) : Math.max(t, 0));
            }, 0) + Math.max(dead, 0),
          };
        });
      }
      out.push({
        rowSel,
        rows: rows.length,
        rowWidth: worstRowWidth || Math.round(rows[0].getBoundingClientRect().width),
        deadTrack: worstDead,
        section: (table.closest('section, .card')
          ?.querySelector('h2, h3, .sec-title, .rpt-hd')?.textContent || '').trim().slice(0, 60),
        cols: cols.filter(Boolean),
      });
    }
  }
  return out;
};

/** Roda NO BROWSER: percorre text nodes e, para cada valor monetário, usa um
 * Range para ver se ele ocupa mais de uma linha (P4: "R$" separado dos
 * dígitos por quebra). `getClientRects()` devolve um retângulo por fragmento
 * de linha — tops distintos = quebra. Só o Range pega isso: `scrollWidth`
 * não muda quando o texto quebra, e a quebra é exatamente o defeito. */
const _MEASURE_MONEY_BREAKS = () => {
  const MONEY_RE = /(?:R\$|US\$)\s?[\d.,]+(?:\s?(?:mil|mi|k))?/g;
  const selOf = (el) => {
    if (!el) return '?';
    let s = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return cls ? `${s}.${cls}` : s;
  };
  const out = [];
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const text = node.nodeValue;
    if (!text || (!text.includes('R$') && !text.includes('US$'))) continue;
    let m;
    MONEY_RE.lastIndex = 0;
    while ((m = MONEY_RE.exec(text))) {
      const range = document.createRange();
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      const tops = new Set();
      let left = Infinity;
      let right = -Infinity;
      for (const r of range.getClientRects()) {
        if (r.width === 0 && r.height === 0) continue;
        tops.add(Math.round(r.top));
        left = Math.min(left, r.left);
        right = Math.max(right, r.right);
      }
      if (tops.size > 1) {
        const el = node.parentElement;
        const key = selOf(el) + '|' + m[0] + '|' + Math.round(left);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ text: m[0], el: selOf(el), lines: tops.size, left: Math.round(left), right: Math.round(right) });
      }
    }
  }
  return out;
};

/** Roda NO BROWSER: elementos que ESTÃO truncando (nowrap + ellipsis +
 * scrollWidth > clientWidth), com três sinais:
 *   money     — o texto cortado é valor monetário (P3: "orç. R$ 24,4 …");
 *   childClip — um filho element é clipado (P5: selo dentro do .acct-n);
 *   free      — folga na linha (ancestro grid/flex mais próximo). Cortar com
 *               espaço sobrando é escolha de layout, não necessidade.
 * A folga é medida na LINHA, não no elemento: .acct-n preenche o track 1fr do
 * .acct-row, então a folga de 80px mora nos tracks vizinhos, não nela. */
const _MEASURE_ELLIPSIS = () => {
  const MONEY_RE = /(?:R\$|US\$)\s?[\d.,]+/;
  // Mesma guarda de _MEASURE_SLACK: getClientRects() só prova geometria, não
  // pintura. `el.contains(hit)`, nunca `hit.contains(el)` — a forma invertida
  // aceitaria qualquer descendente invisível (clip/visibility) de um
  // ancestral visível, o falso positivo original do .dtable-hd do Plano.
  const reallyVisible = (el) => {
    if (!el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    // elementFromPoint só enxerga o viewport ATUAL — um elemento abaixo da
    // dobra (comum em listas/tabelas longas) teria a coordenada grampeada
    // para a borda do viewport, testando um ponto que não é o dele e
    // derrubando geometria correta como falso negativo. Só refina com
    // hit-test quando o elemento está de fato dentro do viewport corrente;
    // fora dele, getClientRects() (geometria) já é o melhor sinal disponível.
    if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) {
      return true;
    }
    const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
    const hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit));
  };
  const selOf = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return cls ? `${s}.${cls}` : s;
  };
  const naturalWidth = (el, host) => {
    const clone = el.cloneNode(true);
    clone.style.cssText += ';position:absolute;left:-99999px;top:0;visibility:hidden;'
      + 'width:max-content;max-width:none;overflow:visible;text-overflow:clip;white-space:nowrap;';
    host.appendChild(clone);
    const w = Math.round(clone.getBoundingClientRect().width);
    clone.remove();
    return w;
  };
  const freeCache = new Map();
  const lineFreeSpace = (el) => {
    let line = el.parentElement;
    while (line && line !== document.body) {
      const cs = getComputedStyle(line);
      if (cs.display === 'grid' || (cs.display === 'flex' && cs.flexDirection.startsWith('row'))) break;
      line = line.parentElement;
    }
    if (!line || line === document.body) return 0;
    if (freeCache.has(line)) return freeCache.get(line);
    const cs = getComputedStyle(line);
    let free;
    if (cs.display === 'grid') {
      const tracks = cs.gridTemplateColumns.split(' ').map(parseFloat);
      const rowW = line.getBoundingClientRect().width;
      free = Math.max(0, rowW - tracks.reduce((s, t) => s + (Number.isFinite(t) ? t : 0), 0));
      [...line.children].forEach((child, i) => {
        const t = tracks[i];
        if (t === undefined || !Number.isFinite(t)) return;
        free += Math.max(0, t - naturalWidth(child, line));
      });
    } else {
      const used = [...line.children].reduce((s, c) => s + c.getBoundingClientRect().width, 0);
      free = Math.max(0, line.clientWidth - used);
    }
    freeCache.set(line, Math.round(free));
    return Math.round(free);
  };
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.textOverflow !== 'ellipsis' || cs.whiteSpace !== 'nowrap') continue;
    if (!reallyVisible(el)) continue;
    const sw = el.scrollWidth;
    const cw = el.clientWidth;
    if (sw <= cw + 1) continue;
    const text = (el.textContent || '').trim();
    const item = {
      sel: selOf(el),
      text: text.slice(0, 40),
      width: cw,
      natural: sw,
      clipped: sw - cw,
      money: MONEY_RE.test(text),
      free: lineFreeSpace(el),
      childClip: null,
    };
    for (const child of el.children) {
      const cr = child.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      if (cr.width > 0 && cr.right > er.right + 1) {
        item.childClip = { sel: selOf(child), text: (child.textContent || '').trim().slice(0, 30) };
        break;
      }
    }
    out.push(item);
  }
  return out;
};

/** Roda NO BROWSER: elementos com texto próprio cuja cor computada é default
 * do UA — P8 (".btn" sem color herda o buttontext preto: "+ Conta" a 1,14:1)
 * e P9 (link sem regra `a` sai em #0000EE a 1,79:1). O contraste é medido
 * contra o fundo efetivo, compondo alphas até a camada opaca. */
const _MEASURE_UA_COLORS = () => {
  const UA_COLORS = new Set([
    'rgb(0, 0, 0)',        // buttontext (Firefox)
    'rgba(0, 0, 0, 0.8)',  // buttontext (WebKit)
    'rgb(0, 0, 238)',      // link
    'rgb(85, 26, 139)',    // visited
  ]);
  const parseColor = (s) => {
    const m = String(s).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(',').map(v => parseFloat(v.trim()));
    if (p.length < 3 || p.some(Number.isNaN)) return null;
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const selOf = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return cls ? `${s}.${cls}` : s;
  };
  // getClientRects() só prova geometria, não pintura — mesma guarda de
  // _MEASURE_SLACK/_MEASURE_ELLIPSIS.
  const reallyVisible = (el) => {
    if (!el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    // elementFromPoint só enxerga o viewport ATUAL — um elemento abaixo da
    // dobra (comum em listas/tabelas longas) teria a coordenada grampeada
    // para a borda do viewport, testando um ponto que não é o dele e
    // derrubando geometria correta como falso negativo. Só refina com
    // hit-test quando o elemento está de fato dentro do viewport corrente;
    // fora dele, getClientRects() (geometria) já é o melhor sinal disponível.
    if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) {
      return true;
    }
    const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
    const hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit));
  };
  const effectiveBg = (el) => {
    let acc = null;
    let node = el;
    while (node) {
      const c = parseColor(getComputedStyle(node).backgroundColor);
      if (c && c[3] > 0) {
        if (!acc) acc = c;
        else {
          const na = c[3] + acc[3] * (1 - c[3]);
          acc = [
            (c[0] * c[3] + acc[0] * acc[3] * (1 - c[3])) / na,
            (c[1] * c[3] + acc[1] * acc[3] * (1 - c[3])) / na,
            (c[2] * c[3] + acc[2] * acc[3] * (1 - c[3])) / na,
            na,
          ];
        }
        if (acc[3] >= 0.999) return [Math.round(acc[0]), Math.round(acc[1]), Math.round(acc[2])];
      }
      if (node === document.documentElement) break;
      node = node.parentElement;
    }
    const base = [15, 20, 32]; // --bg
    if (acc && acc[3] > 0) {
      return [0, 1, 2].map(i => Math.round(acc[i] * acc[3] + base[i] * (1 - acc[3])));
    }
    return base;
  };
  const lum = (rgb) => {
    const [r, g, b] = rgb.map(v => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    let own = '';
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) own += child.nodeValue;
    }
    if (!own.trim()) continue;
    const color = getComputedStyle(el).color;
    if (!UA_COLORS.has(color)) continue;
    if (!reallyVisible(el)) continue;
    const bg = effectiveBg(el);
    const fgRaw = parseColor(color);
    const fg = fgRaw[3] >= 1
      ? fgRaw.slice(0, 3)
      : [0, 1, 2].map(i => Math.round(fgRaw[i] * fgRaw[3] + bg[i] * (1 - fgRaw[3])));
    const [hi, lo] = [Math.max(lum(fg), lum(bg)), Math.min(lum(fg), lum(bg))];
    out.push({
      sel: selOf(el),
      text: own.trim().slice(0, 40),
      color,
      bg: `rgb(${bg.join(', ')})`,
      contrast: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
    });
  }
  return out;
};

/** Roda NO BROWSER: cruza o computado com os tokens do próprio app, lidos do
 * :root (a ferramenta não diverge do CSS quando a escala mudar):
 *   fontSize   — todo elemento com texto cai na escala --fs-* e --type-*;
 *   fontWeight — cai na escala --fw-*;
 *   color      — é cor da paleta :root (pega cor fora de token, P10);
 *   cardGaps   — gap vertical entre .card irmãos (P10: 8/12/31/42 para a
 *                mesma relação "card seguido de card"). */
const _MEASURE_TOKENS = () => {
  const parseColor = (s) => {
    s = String(s).trim();
    if (s.startsWith('#')) {
      let h = s.slice(1);
      if (h.length === 3 || h.length === 4) h = h.split('').map(c => c + c).join('');
      if (h.length !== 6 && h.length !== 8) return null;
      const r = parseInt(h.slice(0, 2), 16);
      const g = parseInt(h.slice(2, 4), 16);
      const b = parseInt(h.slice(4, 6), 16);
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, a];
    }
    const m = s.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(',').map(v => parseFloat(v.trim()));
    if (p.length < 3 || p.some(Number.isNaN)) return null;
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const selOf = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    return cls ? `${s}.${cls}` : s;
  };
  // getClientRects() só prova geometria, não pintura — mesma guarda de
  // _MEASURE_SLACK/_MEASURE_ELLIPSIS/_MEASURE_UA_COLORS.
  const visible = (el) => {
    let hasRect = false;
    for (const r of el.getClientRects()) if (r.width >= 1 && r.height >= 1) { hasRect = true; break; }
    if (!hasRect) return false;
    const r = el.getBoundingClientRect();
    // Mesma ressalva de reallyVisible acima: fora do viewport corrente, o
    // hit-test testaria um ponto grampeado que não é o do elemento.
    if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) {
      return true;
    }
    const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
    const hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit));
  };
  const rootStyle = getComputedStyle(document.documentElement);
  const rootPx = parseFloat(rootStyle.fontSize) || 16;
  const fsScale = new Set();
  const fwScale = new Set();
  const palette = [];
  for (let i = 0; i < rootStyle.length; i++) {
    const name = rootStyle[i];
    if (!name.startsWith('--')) continue;
    const val = rootStyle.getPropertyValue(name).trim();
    // A escala semântica (--type-*) é o contrato atual das páginas migradas.
    // Mantemos --fs-* para componentes legados, mas não podemos auditar só os
    // aliases: eles podem apontar para var(...) e, nesse caso, não expõem um
    // valor rem diretamente nesta leitura do :root.
    if (name.startsWith('--fs-') || name.startsWith('--type-')) {
      const rem = parseFloat(val);
      if (Number.isFinite(rem) && val.endsWith('rem')) fsScale.add(rem * rootPx);
    } else if (name.startsWith('--fw-')) {
      if (/^\d+$/.test(val)) fwScale.add(Number(val));
    } else {
      const c = parseColor(val);
      if (c) palette.push(c);
    }
  }
  const inPalette = (c) => palette.some(p =>
    Math.abs(p[0] - c[0]) <= 1 && Math.abs(p[1] - c[1]) <= 1
    && Math.abs(p[2] - c[2]) <= 1 && Math.abs(p[3] - c[3]) <= 0.01);
  const out = { fontSize: [], fontWeight: [], color: [], cardGaps: {} };
  for (const el of document.querySelectorAll('body *')) {
    let own = '';
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) own += child.nodeValue;
    }
    if (!own.trim() || !visible(el)) continue;
    const cs = getComputedStyle(el);
    const fs = parseFloat(cs.fontSize);
    if (![...fsScale].some(v => Math.abs(v - fs) <= 0.25)) {
      out.fontSize.push({ sel: selOf(el), px: fs, text: own.trim().slice(0, 30) });
    }
    const fw = parseInt(cs.fontWeight, 10);
    if (!fwScale.has(fw)) {
      out.fontWeight.push({ sel: selOf(el), weight: fw, text: own.trim().slice(0, 30) });
    }
    const c = parseColor(cs.color);
    if (c && !inPalette(c)) {
      out.color.push({ sel: selOf(el), color: cs.color, text: own.trim().slice(0, 30) });
    }
  }
  for (const parent of document.querySelectorAll('body *')) {
    const cards = [...parent.children]
      .filter(c => c.classList && c.classList.contains('card') && visible(c));
    if (cards.length < 2) continue;
    const gaps = [];
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i - 1].getBoundingClientRect();
      const b = cards[i].getBoundingClientRect();
      if (b.top >= a.bottom - 1) gaps.push(Math.round(b.top - a.bottom));
    }
    if (gaps.length) out.cardGaps[selOf(parent)] = [...new Set(gaps)];
  }
  return out;
};

/** Roda NO BROWSER: appearance computado de cada <select> (P1: sem
 * `appearance: none` o Safari iOS pinta o controle branco — e a cor
 * computada MENTE, dizendo o que o CSS pede. A prova é a amostra de pixel,
 * feita em Node sobre o screenshot do elemento). */
const _MEASURE_SELECTS = () => {
  const out = [];
  for (const el of document.querySelectorAll('select')) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).join('.') : '';
    out.push({
      sel: cls ? `select.${cls}` : 'select',
      appearance: cs.appearance,
      cssBackground: cs.backgroundColor,
      visible: r.width >= 1 && r.height >= 1,
    });
  }
  return out;
};

/** Roda NO BROWSER: tooltip `.popover` (P2: o de "Fluxo do mês" sai da tela no
 * mobile). Ele está SEMPRE no DOM — escondido só por opacity — então o rect se
 * mede sem hover; o que passa da viewport é inalcançável (.db-scroll tem
 * overflow-x:hidden). */
const _MEASURE_POPOVERS = () => {
  const out = [];
  const vw = document.documentElement.clientWidth;
  for (const el of document.querySelectorAll('.popover')) {
    const r = el.getBoundingClientRect();
    if (r.width < 1) continue;
    const overRight = Math.round(r.right - vw);
    const overLeft = Math.round(-r.left);
    if (overRight > 1 || overLeft > 1) {
      out.push({
        left: Math.round(r.left),
        right: Math.round(r.right),
        viewport: vw,
        overRight: Math.max(0, overRight),
        overLeft: Math.max(0, overLeft),
      });
    }
  }
  return out;
};

/** Roda NO BROWSER: checkboxes nativos (P6: 12–13px de alvo de toque na
 * Configuração, contra 24×24 mínimo da WCAG 2.5.8 e o .cfg-switch do app). */
const _MEASURE_CHECKBOXES = () => {
  const out = [];
  for (const el of document.querySelectorAll('input[type="checkbox"]')) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    out.push({
      w: Math.round(r.width),
      h: Math.round(r.height),
      appearance: getComputedStyle(el).appearance,
    });
  }
  return out;
};

/** Roda NO BROWSER: cartão "Revisar sem categoria" (P11: lista interativa usa
 * corpo --fs-base, e valor negativo é --red-h peso 600 em todo o app). O corpo
 * canônico sai do token, não de número cravado. `null` = cartão ausente. */
const _MEASURE_UNCAT = () => {
  const rows = document.querySelectorAll('.uncat-row');
  if (!rows.length) return null;
  const rootStyle = getComputedStyle(document.documentElement);
  const rootPx = parseFloat(rootStyle.fontSize) || 16;
  const fsBaseRem = parseFloat(rootStyle.getPropertyValue('--fs-base'));
  const base = Number.isFinite(fsBaseRem) ? fsBaseRem * rootPx : 13;
  const parseColor = (s) => {
    const m = String(s).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(',').map(v => parseFloat(v.trim()));
    return p.length >= 3 && !p.some(Number.isNaN) ? [p[0], p[1], p[2]] : null;
  };
  const items = [];
  for (const row of rows) {
    const item = {};
    const desc = row.querySelector('.uncat-desc');
    const val = row.querySelector('.uncat-val');
    if (desc) {
      const fs = parseFloat(getComputedStyle(desc).fontSize);
      if (Math.abs(fs - base) > 0.25) item.descFont = Math.round(fs * 100) / 100;
    }
    if (val) {
      const cs = getComputedStyle(val);
      const fs = parseFloat(cs.fontSize);
      if (Math.abs(fs - base) > 0.25) item.valFont = Math.round(fs * 100) / 100;
      const text = val.textContent.trim();
      if (text.startsWith('\u2212') || text.startsWith('-')) {
        const c = parseColor(cs.color) || [0, 0, 0];
        const red = c[0] > 180 && c[1] < 140 && c[2] < 140;
        const weight = parseInt(cs.fontWeight, 10);
        if (!red || weight < 600) {
          item.valNegative = { color: cs.color, weight, text: text.slice(0, 20) };
        }
      }
    }
    if (Object.keys(item).length) items.push(item);
  }
  return { fsBase: base, items };
};

/** Roda NO BROWSER: linhas da Configuração (P12: a coluna do rótulo é 1fr, o
 * controle tem teto de 360px, e o vão entre o TEXTO do rótulo e o controle
 * CRESCER com a janela). Mede do fim do texto (.cfg-label) ao início do
 * controle — a célula .cfg-row-lbl estica até o fim da coluna 1fr, então
 * medir dela daria só o gap de 16px do grid. Linhas empilhadas (mobile) não
 * têm vão horizontal e são ignoradas. */
const _MEASURE_CFG_GAPS = () => {
  const out = [];
  for (const row of document.querySelectorAll('.cfg-row:not(.cfg-row--wide)')) {
    const lbl = row.querySelector('.cfg-label');
    const ctl = row.querySelector('.cfg-row-ctl');
    if (!lbl || !ctl) continue;
    const a = lbl.getBoundingClientRect();
    const b = ctl.getBoundingClientRect();
    if (a.width < 1 || b.width < 1) continue;
    if (b.top >= a.bottom - 1) continue;
    const gap = Math.round(b.left - a.right);
    if (gap > 120) out.push({ gap, label: lbl.textContent.trim().slice(0, 30) });
  }
  return out;
};

// ─── PNG mínimo (amostra da cor PINTADA) ─────────────────────────────────────

/** Decodificador PNG mínimo (8-bit, colorType 2/6, não-interlaçado) — o
 * formato exato do screenshot de elemento do Playwright. Só existe para
 * responder "de que cor o motor pintou o fundo do select": o computed style
 * diz o que o CSS pediu, o pixel diz o que o usuário viu. */
function _decodePng(buf) {
  const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) throw new Error('não é um PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  /** @type {Buffer[]} */
  const idat = [];
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + len;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`PNG não suportado (bitDepth=${bitDepth}, colorType=${colorType})`);
  }
  if (interlace !== 0) throw new Error('PNG interlaçado não suportado');
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const lineStart = y * (stride + 1) + 1;
    const cur = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      let v = raw[lineStart + x];
      switch (filter) {
        case 0: break;
        case 1: v = (v + a) & 0xff; break;
        case 2: v = (v + b) & 0xff; break;
        case 3: v = (v + ((a + b) >> 1)) & 0xff; break;
        case 4: {
          const pp = a + b - c;
          const pa = Math.abs(pp - a);
          const pb = Math.abs(pp - b);
          const pc = Math.abs(pp - c);
          v = (v + (pa <= pb && pa <= pc ? a : (pb <= pc ? b : c))) & 0xff;
          break;
        }
        default: throw new Error(`filtro PNG inválido ${filter}`);
      }
      cur[x] = v;
    }
  }
  return { width, height, channels, data: out };
}

/** Cor dominante de uma região (amostra em grade, com inset para não pegar a
 * borda). Fundo do select é a moda: texto e seta são minoria dos pixels. */
function _dominantColor(img) {
  const { width, height, channels, data } = img;
  const inset = Math.max(4, Math.floor(Math.min(width, height) / 8));
  const step = Math.max(2, Math.floor(Math.min(width, height) / 20));
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (let y = inset; y < height - inset; y += step) {
    for (let x = inset; x < width - inset; x += step) {
      const i = (y * width + x) * channels;
      const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  let best = null;
  let bestN = -1;
  for (const [key, n] of counts) {
    if (n > bestN) { bestN = n; best = key; }
  }
  return best ? `rgb(${best})` : null;
}

// ─── Auditoria estática ──────────────────────────────────────────────────────

/** web/app.css: literais px de margin/padding/gap fora da escala de 2px
 * (P10). É a entrada do ratchet da F7 (T42 em
 * tests/frontend-design-system.test.js) — a ferramenta só mede, o teste é
 * que trava. Mesma escala e mesmo escopo de propriedade que T42: a F7
 * (revisão 18/08/2026) trocou a base de 4px por 2px até 16px (2,4,6,8,10,
 * 12,14,16), base 4px dali pra cima (20,24,28,32), e escopou o ratchet a
 * margin/padding/gap — medir TODO px do arquivo (radius, width, font-size…)
 * contra a escala antiga produzia um número que não batia com o que o
 * guardião de fato trava, e ficava cada vez mais desatualizado a cada
 * conversão. */
function _auditSpacing() {
  const css = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.css'), 'utf8');
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const SCALE = new Set([2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 28, 32]);
  const propRe = /(?<![\w-])(margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left|inline|block))?|gap|row-gap|column-gap)\s*:\s*([^;{}]+);/g;
  /** @type {Record<string, number>} */
  const offScale = {};
  let total = 0;
  let off = 0;
  for (const m of noComments.matchAll(propRe)) {
    for (const numMatch of m[2].matchAll(/(-?\d+(?:\.\d+)?)px/g)) {
      total += 1;
      const v = Number(numMatch[1]);
      if (!SCALE.has(Math.abs(v))) {
        off += 1;
        offScale[numMatch[0]] = (offScale[numMatch[0]] || 0) + 1;
      }
    }
  }
  const top = Object.entries(offScale).sort((a, b) => b[1] - a[1]).slice(0, 8);
  return { total, off, offPct: total ? Math.round(100 * off / total) : 0, top };
}

// ─── Disparo ─────────────────────────────────────────────────────────────────

/** 2 desktop + 1 aparelho. 1920×1080 é a resolução de desktop padrão e é onde
 * os defeitos de distribuição aparecem (larguras nasceram para 390px). O
 * aparelho vem de PW.devices — DPR, touch e user agent reais do iOS. */
function _viewportOptions() {
  const playwright = require('playwright');
  const device = playwright.devices[DEVICE];
  if (!device) {
    throw new Error(`dispositivo desconhecido "${DEVICE}" — disponíveis: ${Object.keys(playwright.devices).join(', ')}`);
  }
  return [
    { name: 'fullhd', width: 1920, height: 1080, device: null },
    { name: 'desktop', width: 1280, height: 900, device: null },
    { name: DEVICE, width: device.viewport.width, height: device.viewport.height, device },
  ];
}

/** Amostra o fundo PINTADO de cada select visível (P1). O screenshot de
 * elemento sai em DPR do contexto, mas a cor dominante não depende de escala. */
async function _sampleSelects(page, selects) {
  const handles = await page.$$('select');
  for (let i = 0; i < handles.length && i < selects.length; i++) {
    const info = selects[i];
    if (!info || !info.visible) continue;
    try {
      const buf = await handles[i].screenshot();
      info.painted = _dominantColor(_decodePng(buf));
    } catch (e) {
      info.paintError = /** @type {Error} */ (e).message;
    }
  }
}

/** Um browser POR viewport. O GPU process do headless shell (swiftshader)
 * acumula estado entre contextos e morre no meio da rodada
 * (SharedImageManager::ProduceMemory, medido duas vezes no mesmo ponto:
 * contexto ~27). Isolado, uma morte perde só um viewport; o resto segue. */
async function _shootViewport(engine, base, key, vp, injectLongName, report, pageErrors) {
  const label = `${key} @ ${vp.name}${injectLongName ? ' (long name)' : ''}`;
  // Uma tentativa extra: o browser morre de forma TRANSITÓRIA entre launch e
  // newPage (medido: relatorios @ iPhone 15 falhou num browser e o MESMO
  // viewport passou no browser seguinte, 20s depois).
  for (let attempt = 1; attempt <= 2; attempt++) {
    const startedAt = report.length;
    const browser = await engine.launch({ headless: true });
    let failed = false;
    try {
      await _shootViewportIn(browser, base, key, vp, injectLongName, report);
    } catch (e) {
      failed = true;
      report.length = startedAt;
      if (attempt === 2) {
        pageErrors.push({ page: label, error: /** @type {Error} */ (e).message });
        console.error(`  ❌ ${label}: ${/** @type {Error} */ (e).message}`);
      } else {
        console.log(`    ↻ ${label}: falha transitória (${/** @type {Error} */ (e).message.split('\n')[0]}), nova tentativa`);
      }
    } finally {
      await browser.close().catch(() => {});
    }
    if (!failed) return;
    await new Promise(r => setTimeout(r, 500));
  }
}

async function _shootPage(engine, base, key, viewports, injectLongName, report, pageErrors) {
  for (const vp of viewports) {
    await _shootViewport(engine, base, key, vp, injectLongName, report, pageErrors);
  }
}

async function _shootViewportIn(browser, base, key, vp, injectLongName, report) {
  {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      colorScheme: 'dark',
      ...(vp.device
        ? {
            deviceScaleFactor: vp.device.deviceScaleFactor,
            isMobile: vp.device.isMobile,
            hasTouch: vp.device.hasTouch,
            userAgent: vp.device.userAgent,
          }
        : {}),
    });
    const page = await ctx.newPage();
    /** @type {string[]} */
    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200));
    });
    await _login(page, base);
    await page.goto(`${base}/${key}`, { waitUntil: 'networkidle', timeout: 20000 });
    await page.waitForTimeout(2500);
    // Grupo colapsado não se fotografa nem se mede — em Contas a página inteira
    // fica vazia sem isto (mesmo motivo do `prepare` em tools/screenshots).
    await page.evaluate(() => {
      document.querySelectorAll('.sec-expand-all').forEach(btn => {
        /** @type {HTMLElement} */ (btn).click();
      });
    });
    await page.waitForTimeout(600);
    if (injectLongName) {
      await page.evaluate(() => {
        const LONG = 'Um Nome de Categoria ou Favorecido Extremamente Longo Para Teste de Truncamento';
        // Só o PRIMEIRO text node vira LONG: os filhos (badge "maior despesa"
        // no .txn-desc, badge de cheque especial no .acct-n) sobrevivem — é a
        // coexistência nome longo + badge que os casos P5/P6 testam.
        document.querySelectorAll('.trunc, .c-name, .txn-desc, .txn-cat, .acct-n').forEach((el, i) => {
          if (i >= 3) return;
          const node = Array.from(el.childNodes).find(n => n.nodeType === 3 && n.textContent.trim());
          if (node) node.textContent = LONG;
        });
      });
      await page.waitForTimeout(200);
    }
    // O conteúdo scrolla dentro de .db-scroll (não em body/html — ver
    // CLAUDE.md "PWA iOS fullscreen"), então ajustamos a altura do viewport
    // para caber o scrollHeight real antes do screenshot (fullPage:true não vê
    // nada além da viewport nesse layout).
    //
    // O overflow horizontal NÃO pode ser medido em documentElement: `.db-scroll`
    // tem `overflow-x:hidden`, então conteúdo largo demais é CORTADO ali e nunca
    // chega ao documento. A medida certa é comparar a largura de cada bloco com
    // a área útil do próprio scroller.
    const metrics = await page.evaluate(() => {
      const scroller = document.querySelector('.db-scroll');
      const inner = document.querySelector('.db-inner');
      const util = inner ? inner.clientWidth : 0;
      // O critério é a caixa RENDERIZADA passar da borda do scroller, não o
      // `scrollWidth` do card: este último conta o resumo `.sr-only` (fora de
      // fluxo) e o canvas do Chart.js, que são clipados sem prejuízo nenhum.
      const cortados = [];
      const limite = scroller ? scroller.getBoundingClientRect().right : 0;
      if (inner && scroller) {
        for (const el of inner.querySelectorAll('.card, .rel-charts-grid, .dtable, .grade')) {
          if (el.closest('.tscroll')) continue;   // scroll horizontal ali é de propósito
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.right > limite + 1) {
            cortados.push({
              sel: (el.className || el.tagName).toString().slice(0, 48),
              largura: Math.round(r.width),
              util,
              excesso: Math.round(r.right - limite),
            });
          }
        }
      }
      return {
        overflowX: cortados.length > 0,
        cortados,
        scrollHeight: scroller ? scroller.scrollHeight : document.documentElement.scrollHeight,
      };
    });
    // Medir ANTES de esticar o viewport: a altura muda, a largura não, mas o
    // screenshot alto é o único uso do resize e medir depois só adia o trabalho.
    // A variante longname não mede: ela existe para FOTOGRAFAR o truncamento.
    if (!injectLongName) {
      const entry = {
        page: key,
        viewport: vp.name,
        width: vp.width,
        engine: ENGINE,
        height: metrics.scrollHeight,
        shotClipped: metrics.scrollHeight > MAX_SHOT_HEIGHT,
        slack: await page.evaluate(_MEASURE_SLACK),
        moneyBreaks: await page.evaluate(_MEASURE_MONEY_BREAKS),
        ellipsis: await page.evaluate(_MEASURE_ELLIPSIS),
        uaColors: await page.evaluate(_MEASURE_UA_COLORS),
        tokens: await page.evaluate(_MEASURE_TOKENS),
        selects: await page.evaluate(_MEASURE_SELECTS),
        popovers: await page.evaluate(_MEASURE_POPOVERS),
        checkboxes: await page.evaluate(_MEASURE_CHECKBOXES),
        uncat: await page.evaluate(_MEASURE_UNCAT),
        cfgGaps: await page.evaluate(_MEASURE_CFG_GAPS),
        consoleErrors: [...new Set(consoleErrors)].slice(0, 10),
      };
      await _sampleSelects(page, entry.selects);
      report.push(entry);
    }
    const shotHeight = Math.min(metrics.scrollHeight, MAX_SHOT_HEIGHT);
    if (shotHeight > vp.height) {
      await page.setViewportSize({ width: vp.width, height: shotHeight });
    }
    if (metrics.scrollHeight > MAX_SHOT_HEIGHT) {
      console.log(`    ⚠️  screenshot cortado em ${MAX_SHOT_HEIGHT}px — a página tem ${metrics.scrollHeight}px`);
    }
    const file = path.join(OUT_DIR, `${key}-${vp.name}${injectLongName ? '-longname' : ''}.png`);
    await page.screenshot({ path: file });
    console.log(`  ${key} @ ${vp.width}px${injectLongName ? ' (long name)' : ''}: ${file}`);
    for (const c of metrics.cortados) {
      console.log(`    ⚠️  CONTEÚDO CORTADO: ${c.largura}px numa área útil de ${c.util}px`
        + ` (+${c.excesso}px inalcançáveis, .db-scroll tem overflow-x:hidden) — ${c.sel}`);
    }
    await ctx.close();
  }
}

// ─── Relatório ────────────────────────────────────────────────────────────────

/** Imprime só o que está errado. Silêncio é o estado bom; as seções de
 * informação (gaps, espaçamento) não contam como problema — são a base de
 * comparação das fases F6/F7. */
function _reportFindings(report, spacing, pageErrors) {
  const SOBRA_RELEVANTE = 40;   // px de folga na linha a partir dos quais cortar é escolha, não necessidade
  let problemas = 0;
  const say = (msg) => { problemas += 1; console.log(`  ⚠️  ${msg}`); };
  const section = (title) => console.log(`\n── ${title} ──`);

  section('Folga por coluna (dinheiro transbordando / corte com sobra)');
  for (const e of report) {
    for (const t of e.slack) {
      for (const c of t.cols) {
        if (c.slack >= -1) continue;   // 1px de tolerância para subpixel
        const sobra = c.rowSlack;
        const tipo = c.isNum ? 'DINHEIRO TRANSBORDA' : (sobra >= SOBRA_RELEVANTE ? 'CORTA COM ESPAÇO SOBRANDO' : null);
        if (!tipo) continue;
        say(`${e.page} @${e.width}px (${e.engine}) · ${t.section || t.rowSel} · col${c.index} — ${tipo}: `
          + `${c.width}px para ${c.natural}px (${c.slack}px), sobra na linha ${Math.round(sobra)}px  « ${c.sample} »`);
      }
    }
  }

  section('Valor monetário quebrado em mais de uma linha (P4)');
  for (const e of report) {
    for (const b of e.moneyBreaks) {
      say(`${e.page} @${e.width}px (${e.engine}) · ${b.el} — « ${b.text} » quebrou em ${b.lines} linhas (x=${b.left}..${b.right})`);
    }
  }

  section('Truncamento (P3, P5)');
  for (const e of report) {
    for (const t of e.ellipsis) {
      if (t.money) {
        say(`${e.page} @${e.width}px (${e.engine}) · ${t.sel} — DINHEIRO TRUNCADO: ${t.width}px para ${t.natural}px `
          + `(${t.clipped}px) « ${t.text} »`);
      }
      if (t.childClip) {
        say(`${e.page} @${e.width}px (${e.engine}) · ${t.sel} — FILHO CLIPADO: ${t.childClip.sel} `
          + `« ${t.childClip.text} » (linha tem ${t.free}px livres)`);
      }
      if (!t.money && !t.childClip && t.free >= SOBRA_RELEVANTE) {
        say(`${e.page} @${e.width}px (${e.engine}) · ${t.sel} — CORTA COM ESPAÇO SOBRANDO: ${t.width}px para `
          + `${t.natural}px, linha tem ${t.free}px livres  « ${t.text} »`);
      }
    }
  }

  section('Cor default do UA (P8, P9)');
  for (const e of report) {
    for (const u of e.uaColors) {
      say(`${e.page} @${e.width}px (${e.engine}) · ${u.sel} — cor do UA ${u.color} sobre ${u.bg}: `
          + `${u.contrast}:1  « ${u.text} »`);
    }
  }

  section('Tokens de tipo/peso/cor');
  for (const e of report) {
    for (const f of e.tokens.fontSize) {
      say(`${e.page} @${e.width}px (${e.engine}) · ${f.sel} — font-size ${f.px}px fora da escala  « ${f.text} »`);
    }
    for (const f of e.tokens.fontWeight) {
      say(`${e.page} @${e.width}px (${e.engine}) · ${f.sel} — font-weight ${f.weight} fora da escala  « ${f.text} »`);
    }
    for (const f of e.tokens.color) {
      say(`${e.page} @${e.width}px (${e.engine}) · ${f.sel} — cor ${f.color} fora da paleta  « ${f.text} »`);
    }
  }

  section('Selects (P1)');
  for (const e of report) {
    for (const s of e.selects) {
      if (!s.visible) continue;
      if (s.paintError) {
        say(`${e.page} @${e.width}px (${e.engine}) · ${s.sel} — falha na amostra de pixel: ${s.paintError}`);
        continue;
      }
      const appearanceOk = s.appearance === 'none';
      const painted = s.painted || '';
      const isWhite = /rgb\((2[3-5]\d|19[2-9]), (2[3-5]\d|19[2-9]), (2[3-5]\d|19[2-9])\)/.test(painted);
      if (!appearanceOk && isWhite) {
        say(`${e.page} @${e.width}px (${e.engine}) · ${s.sel} — PINTADO BRANCO ${painted} `
          + `(CSS pede ${s.cssBackground}, sem appearance:none)`);
      } else if (!appearanceOk) {
        say(`${e.page} @${e.width}px (${e.engine}) · ${s.sel} — sem appearance:none; pintado ${painted} `
          + `(CSS pede ${s.cssBackground}) — risco de pintura nativa no iOS`);
      }
    }
  }

  section('Popover fora da viewport (P2)');
  for (const e of report) {
    for (const p of e.popovers) {
      say(`${e.page} @${e.width}px (${e.engine}) · .popover — x=${p.left}..${p.right} numa viewport de ${p.viewport}px`
        + ` (+${p.overRight + p.overLeft}px inalcançáveis, .db-scroll tem overflow-x:hidden)`);
    }
  }

  section('Alvos de toque pequenos (P6)');
  for (const e of report) {
    for (const cb of e.checkboxes) {
      if (cb.w >= 24 && cb.h >= 24) continue;
      say(`${e.page} @${e.width}px (${e.engine}) · checkbox nativo ${cb.w}×${cb.h}px (mínimo WCAG 24×24)`);
    }
  }

  section('Cartão de revisão sem categoria (P11)');
  for (const e of report) {
    if (!e.uncat) continue;
    for (const it of e.uncat.items) {
      if (it.descFont !== undefined || it.valFont !== undefined) {
        say(`${e.page} @${e.width}px (${e.engine}) · corpo ${it.descFont ?? it.valFont}px, canônico é ${e.uncat.fsBase}px (--fs-base)`);
      }
      if (it.valNegative) {
        say(`${e.page} @${e.width}px (${e.engine}) · valor negativo « ${it.valNegative.text} » em ${it.valNegative.color} `
          + `peso ${it.valNegative.weight} (esperado --red-h peso 600)`);
      }
    }
  }

  section('Vão rótulo↔controle na Configuração (P12)');
  for (const e of report) {
    if (!e.cfgGaps.length) continue;
    const worst = e.cfgGaps.reduce((m, g) => Math.max(m, g.gap), 0);
    say(`${e.page} @${e.width}px (${e.engine}) · ${e.cfgGaps.length} linha(s) com vão >120px (máx ${worst}px)`
      + ` — ex.: « ${e.cfgGaps[0].label} » ${e.cfgGaps[0].gap}px`);
  }

  section('Erros de console (P7 — informação)');
  const consoleSeen = new Set();
  for (const e of report) {
    for (const msg of e.consoleErrors) {
      if (consoleSeen.has(msg)) continue;
      consoleSeen.add(msg);
      console.log(`  ${e.page} @${e.width}px (${e.engine}): ${msg}`);
    }
  }
  if (!consoleSeen.size) console.log('  (nenhum)');

  section('Erros de página');
  for (const p of pageErrors) {
    say(`${p.page} — ${p.error}`);
  }

  section('Gap entre cards irmãos (P10 — informação)');
  const gaps = new Map();
  for (const e of report) {
    for (const [parent, list] of Object.entries(e.tokens.cardGaps)) {
      const key = `${e.page} · ${parent}`;
      const prev = gaps.get(key) || [];
      gaps.set(key, [...new Set([...prev, ...list])]);
    }
  }
  if (gaps.size === 0) console.log('  (nenhum)');
  for (const [key, list] of [...gaps.entries()].sort()) {
    console.log(`  ${key}: ${list.join(' · ')}px`);
  }

  section('Espaçamento estático (P10 — informação)');
  console.log(`  web/app.css: ${spacing.total} literais px de margin/padding/gap, ${spacing.off} (${spacing.offPct}%) fora da escala de 2px`);
  if (spacing.top.length) {
    console.log(`  mais frequentes: ${spacing.top.map(([v, n]) => `${v} ×${n}`).join(', ')}`);
  }

  console.log(problemas === 0
    ? '\n✅ Nenhum problema encontrado nas medidas.'
    : `\n${problemas} problema(s) nas medidas — ver acima.`);
  return problemas;
}

async function main() {
  const { source } = _loadProfile();
  _setEnv();
  console.log(`QA visual — engine=${ENGINE} device=${DEVICE}`);
  console.log(`  db: ${DB_PATH}`);
  console.log(`  perfil: ${source}`);
  console.log(`  saída: ${OUT_DIR}\n`);

  const stop = await _startServer();
  const base = `http://127.0.0.1:${PORT}`;
  const budgetHealth = await fetch(`${base}/api/health`).then(response => response.json());
  const playwright = require('playwright');
  if (!playwright[ENGINE]) {
    throw new Error(`engine desconhecida "${ENGINE}" — use chromium, firefox ou webkit`);
  }
  const viewports = _viewportOptions();
  const report = [];
  /** @type {{page: string, error: string}[]} */
  const pageErrors = [];
  try {
    for (const key of PAGES) {
      await _shootPage(playwright[ENGINE], base, key, viewports, false, report, pageErrors);
      await _shootPage(playwright[ENGINE], base, key, viewports, true, report, pageErrors);
    }
  } finally {
    await stop();
  }
  const spacing = _auditSpacing();
  const file = path.join(OUT_DIR, 'qa-report.json');
  fs.writeFileSync(file, JSON.stringify({
    engine: ENGINE,
    device: DEVICE,
    db: DB_PATH,
    budget: {
      mode: budgetHealth.budgetMode ?? null,
      ready: budgetHealth.budgetReady === true,
      source: 'api/health — somente modo e prontidão, sem valores financeiros',
    },
    version: require('../package.json').version,
    at: new Date().toISOString(),
    spacing,
    pageErrors,
    degraded: budgetHealth.budgetReady === true
      ? []
      : [`orçamento: snapshot Envelope/Tracking indisponível (modo=${budgetHealth.budgetMode ?? 'desconhecido'})`],
    report,
  }, null, 2));
  console.log(`\nScreenshots em ${OUT_DIR}`);
  console.log(`Medidas em ${file}`);
  _reportFindings(report, spacing, pageErrors);
}

if (require.main === module) {
  main().catch(e => { console.error(e); process.exitCode = 1; });
}

module.exports = {
  _hashPassword,
  _setEnv,
  _startServer,
  _login,
  PASSWORD,
  DB_PATH,
  CACHE_DIR,
  PORT,
};
