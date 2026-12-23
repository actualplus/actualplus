'use strict';
// Compras fora do padrão sintéticas, passadas pelo detector REAL, com:
// presentes de família, remessa de câmbio, mercado
// grande — seis no mês, então o card mostra cinco e recolhe uma. A farmácia
// (3,2× a mediana) e a compra abaixo do piso ficam de fora, como em produção.
const dates = require('../../lib/dates.js');
const { detectOutliers } = require('../../actual/fora-do-padrao.js');

function buildOutliersFixture(now = new Date('2026-06-12T14:00:00')) {
  const window = dates.rollingWindow(now, 30);
  const history = new Map([
    ['gift', Array(12).fill(14500)], ['fx', Array(8).fill(62500)], ['market', Array(40).fill(5300)],
    ['pharma', Array(15).fill(14800)], ['family', Array(10).fill(15000)], ['clothes', Array(9).fill(10600)],
  ]);
  let seq = 0;
  const row = (daysAgo, amount, categoryId, category, description, account = 'Conta C') => ({
    id: `o${++seq}`, date: dates.addDays(window.asOf, -daysAgo), amount, categoryId, category,
    group: 'g', description, account,
  });
  const items = detectOutliers([
    row(3, 800000, 'gift', '🎁 Aniversário / Presentes', 'Pix · Presente de aniversário', 'Conta Corrente A'),
    row(9, 300000, 'fx', '💱 Remessa USD', 'CAMBIO HORIZONTE LTDA.'),
    row(12, 142800, 'family', '🫂 Apoio Familiar', 'Pix · Ajuda mensal extra'),
    row(20, 98400, 'clothes', '👚 Vestuário e Acessórios', 'LOJA AVENIDA PAGAMENTOS'),
    row(5, 46800, 'pharma', '💊 Farmácia', 'RAIA DROGASIL SA'),
    row(14, 35500, 'market', '🛒 Mercado', 'Mercado Central'),
    row(22, 33900, 'market', '🛒 Mercado', 'MERCADO ESTACAO LTDA'),
    row(1, 20000, 'market', '🛒 Mercado', 'Abaixo do piso'),
  ], history);
  return { ok: true, asOf: window.asOf, windowStart: window.start, nextRefreshAt: window.nextRefreshAt,
    fixedConfigured: true, items };
}

module.exports = { buildOutliersFixture };
