'use strict';
const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

test('deltaOf devolve direção e percentual', () => {
  const { deltaOf } = require('../web/mercado-model.js');
  assert.deepEqual(deltaOf({ value: 5.16, prevValue: 5.0 }), { pct: 3.2, dir: 'up' });
  assert.deepEqual(deltaOf({ value: 4.0, prevValue: 5.0 }), { pct: -20, dir: 'down' });
  assert.deepEqual(deltaOf({ value: 5, prevValue: null }), { pct: null, dir: 'flat' });
});

test('sparkMarks: linha e pontos saem das mesmas coordenadas', () => {
  const { sparkMarks } = require('../web/mercado-model.js');
  const out = sparkMarks([
    { refDate: '2026-07-31', value: 14.25 },
    { refDate: '2026-08-31', value: 14 },
    { refDate: '2026-09-28', value: 13.75 },
  ], { unit: 'a.a.' });
  assert.equal(out.line, '0,0 50,10 100,20');
  // Faixa de toque vai do meio do caminho até cada vizinha e cobre o gráfico inteiro.
  assert.deepEqual(out.marks.map(m => [m.left, m.width, m.dotX, m.dotY]),
    [[0, 25, 0, 0], [25, 50, 50, 50], [75, 25, 100, 100]]);
  assert.equal(out.marks.reduce((sum, m) => sum + m.width, 0), 100);
  // Histórico usa sempre a mesma data completa e as mesmas casas percentuais.
  assert.deepEqual(out.marks.map(m => m.text),
    ['31/07/2026 · 14,25% a.a.', '31/08/2026 · 14,00% a.a.', '28/09/2026 · 13,75% a.a.']);
});

test('sparkMarks: série mensal diz a competência; dinheiro sai em reais', () => {
  const { sparkMarks } = require('../web/mercado-model.js');
  const ipca = sparkMarks([{ refDate: '2026-07-01', value: 0.26 }, { refDate: '2026-08-01', value: 0.24 }],
    { unit: 'no mês', cadencia: 'mensal' });
  assert.deepEqual(ipca.marks.map(m => m.text), ['01/07/2026 · 0,26% no mês', '01/08/2026 · 0,24% no mês']);
  const dolar = sparkMarks([{ refDate: '2026-08-31', value: 5.2 }, { refDate: '2026-09-25', value: 5.2 }],
    { money: true, unit: '' });
  assert.deepEqual(dolar.marks.map(m => m.text.replace(/\s/g, ' ')), ['31/08/2026 · R$ 5,20', '25/09/2026 · R$ 5,20']);
  // 15% e 14,75% em pontos diferentes com as mesmas duas casas.
  const casas = sparkMarks([{ refDate: '2025-12-31', value: 15 }, { refDate: '2026-01-02', value: 14.75 }],
    { unit: 'a.a.', cadencia: 'diaria' });
  assert.deepEqual(casas.marks.map(m => m.text),
    ['31/12/2025 · 15,00% a.a.', '02/01/2026 · 14,75% a.a.']);
  assert.equal(dolar.line, '0,20 100,20', 'série plana fica no chão, sem dividir por zero');
});

test('sparkMarks: sem dois pontos desenháveis não há linha nem ponto', () => {
  const { sparkMarks } = require('../web/mercado-model.js');
  assert.equal(sparkMarks([{ refDate: '2026-09-28', value: 13.75 }]), null);
  assert.equal(sparkMarks([{ refDate: '2026-08-31', value: NaN }, { refDate: '2026-09-28', value: 13.75 }]), null);
  assert.equal(sparkMarks([{ value: 1 }, { value: 2 }]), null, 'ponto sem data não tem tooltip');
  assert.equal(sparkMarks(undefined), null);
});

test('pointRows: uma linha por ponto desenhado, com a mesma data e valor do tooltip', () => {
  const { pointRows, sparkMarks } = require('../web/mercado-model.js');
  const history = [
    { refDate: '2026-07-01', value: 0.26 },
    { refDate: '2026-08-01', value: 0.24 },
  ];
  const meta = { unit: 'no mês', cadencia: 'mensal' };
  const rows = pointRows('ipca', history, meta);
  assert.deepEqual(rows.map(r => [r.date, r.value]), [
    ['01/07/2026', '0,26% no mês'],
    ['01/08/2026', '0,24% no mês'],
  ]);
  const marks = sparkMarks('ipca', history, meta);
  assert.deepEqual(rows.map(r => `${r.date} · ${r.value}`), marks.marks.map(m => m.text));
});

test('pointRows: a cotação invertida aparece na tabela com a unidade inversa', () => {
  const { pointRows, inverse } = require('../web/mercado-model.js');
  const flipped = inverse({
    value: 0.000879, prevValue: 0.0008732, refDate: '2026-10-09',
    history: [{ refDate: '2026-09-30', value: 0.0008 }, { refDate: '2026-10-09', value: 0.000879 }],
  }, { money: true, lote: 1000, unit: 'por mil guaranis', inverso: 'guaranis por real', cadencia: 'diaria' });
  const rows = pointRows('guarani', flipped.serie.history, flipped.meta);
  assert.deepEqual(rows.map(r => r.value), ['1.250 guaranis por real', '1.138 guaranis por real']);
});

test('sparkPeriod: a janela sai dos pontos desenhados — completa, curta e ausente', () => {
  const { sparkPeriod } = require('../web/mercado-model.js');
  const months = ['2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12',
    '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
  const full = sparkPeriod(months.map((m, i) => ({ refDate: `${m}-01`, value: i })));
  assert.deepEqual(
    { from: full.from, to: full.to, months: full.months, fromLabel: full.fromLabel, toLabel: full.toLabel },
    { from: '2025-07', to: '2026-06', months: 12, fromLabel: 'Jul/25', toLabel: 'Jun/26' });
  assert.equal(full.text, '12 meses, de julho de 2025 a junho de 2026');

  const short = sparkPeriod([{ refDate: '2026-05-29', value: 5.1 }, { refDate: '2026-06-30', value: 5.2 }]);
  assert.equal(short.months, 2);
  assert.equal(short.text, '2 meses, de maio de 2026 a junho de 2026');

  // Ponto sem valor finito não é desenhado, então também não abre a janela.
  const trimmed = sparkPeriod([{ refDate: '2026-01-31', value: NaN },
    { refDate: '2026-02-28', value: 1 }, { refDate: '2026-03-31', value: 2 }]);
  assert.equal(trimmed.from, '2026-02');

  assert.equal(sparkPeriod([{ refDate: '2026-06-30', value: 1 }]), null, 'um ponto não é linha');
  assert.equal(sparkPeriod([]), null);
  assert.equal(sparkPeriod(undefined), null);
});

test('cardList marca indisponível sem inventar número', () => {
  const { cardList } = require('../web/mercado-model.js');
  const out = cardList({ series: { cdi: { value: null, available: false, history: [] } } });
  assert.equal(out.find(c => c.key === 'cdi').unavailable, true);
});

test('GROUPS separa crédito, inflação e câmbio com IPCA/INPC mensal e 12m', () => {
  const { GROUPS, SERIES_ORDER } = require('../web/mercado-model.js');
  assert.deepEqual(GROUPS.map(group => group.label), ['Juros e crédito', 'Inflação', 'Câmbio', 'Criptomoedas']);
  assert.deepEqual(GROUPS.filter(group => group.note).map(group => group.key), ['cripto'], 'só a seção sem fonte oficial leva nota');
  // O plano gratuito da CoinGecko exige o crédito com link, perto do dado.
  assert.deepEqual(GROUPS.filter(group => group.source).map(group => [group.key, group.source]),
    [['cripto', { label: 'CoinGecko', url: 'https://www.coingecko.com/' }]]);
  assert.deepEqual(GROUPS.find(group => group.key === 'cambio').keys, ['dolar', 'euro', 'guarani', 'pesoArgentino']);
  assert.ok(SERIES_ORDER.includes('ipca') && SERIES_ORDER.includes('ipca12'));
  assert.ok(SERIES_ORDER.includes('inpc') && SERIES_ORDER.includes('inpc12'));
});

test('presentIndicator: Selic e CDI variam contra ONTEM, não contra a última troca', () => {
  // O `prevValue` das séries `distinct` é a última leitura DIFERENTE (o alerta
  // precisa dele). Na tela e no e-mail a variação é contra a leitura anterior:
  // dias depois do Copom a taxa está parada, e "▼0,25 p.p." anunciava uma
  // queda que não aconteceu naquele dia.
  const { presentIndicator, deltaOf } = require('../web/mercado-model.js');
  const parada = { value: 13.75, prevValue: 14, refDate: '2026-10-05', since: '2026-09-17' };
  const selic = presentIndicator('selic', parada, { label: 'Selic (meta)', unit: 'a.a.' });
  assert.equal(selic.delta.text, 'estável');
  assert.equal(selic.delta.dir, 'flat');
  assert.equal(selic.ref.short, 'desde 17/09', 'a data da troca continua dita');
  assert.deepEqual(deltaOf(parada), { pct: 0, dir: 'flat' });

  const cdi = presentIndicator('cdi', { value: 13.65, prevValue: 13.9, refDate: '2026-10-02', since: '2026-09-17' },
    { label: 'CDI', unit: 'a.a.' });
  assert.equal(cdi.delta.text, 'estável');
  assert.equal(cdi.ref.long, 'Referência 02/10', 'CDI é leitura diária: não diz "Vigente desde"');
  assert.equal(cdi.ref.short, '02/10');

  const diaDaTroca = presentIndicator('cdi', { value: 13.65, prevValue: 13.9, refDate: '2026-09-17', since: '2026-09-17' },
    { label: 'CDI', unit: 'a.a.' });
  assert.equal(diaDaTroca.delta.text, '▼0,25 p.p.', 'no dia em que a troca vale, a variação aparece');

  const semTrocaNaJanela = presentIndicator('selic', { value: 13.75, prevValue: null, refDate: '2026-10-05', since: '2024-10-05' },
    { label: 'Selic (meta)', unit: 'a.a.' });
  assert.equal(semTrocaNaJanela.delta.text, 'estável', 'parada há 24 meses é estável, não travessão');
});

test('presentIndicator: em dia não útil a série diária não varia', () => {
  // Sábado o PTAX de referência é o de sexta: "▼4,6%" seria a variação de
  // sexta contra quinta, repetida num dia em que o mercado não abriu.
  const { presentIndicator } = require('../web/mercado-model.js');
  const dolar = { value: 4.9859, prevValue: 5.2238, refDate: '2026-10-02' };
  const meta = { label: 'Dólar PTAX', money: true };
  assert.equal(presentIndicator('dolar', dolar, meta, { businessDay: false }).delta.text, 'estável');
  assert.equal(presentIndicator('dolar', dolar, meta, { businessDay: false }).delta.dir, 'flat');
  assert.equal(presentIndicator('dolar', dolar, meta).delta.text, '▼4,6%', 'sem a opção, é dia útil');
  const cdi = presentIndicator('cdi', { value: 13.65, prevValue: 13.9, refDate: '2026-09-18', since: '2026-09-18' },
    { label: 'CDI', unit: 'a.a.' }, { businessDay: false });
  assert.equal(cdi.delta.text, 'estável');
  const semDado = presentIndicator('dolar', { value: null, available: false }, meta, { businessDay: false });
  assert.equal(semDado.delta.text, '', 'indisponível continua sem variação');
});

test('presentIndicator: dinheiro, percentual com unidade, competência mensal e ausência', () => {
  const { presentIndicator } = require('../web/mercado-model.js');
  const dolar = presentIndicator('dolar', { value: 5.16, prevValue: 5.0, refDate: '2026-09-18' },
    { label: 'Dólar PTAX', money: true, unit: '' });
  assert.equal(dolar.value.replace(/\s/g, ' '), 'R$ 5,16');
  assert.equal(dolar.delta.text, '▲3,2%');
  assert.equal(dolar.ref.long, 'Referência 18/09');
  assert.equal(dolar.ref.short, '18/09');

  const selic = presentIndicator('selic', { value: 13.75, prevValue: 14, refDate: '2026-09-17', since: '2026-09-17' },
    { label: 'Selic (meta)', unit: 'a.a.' });
  assert.equal(selic.valueWithUnit, '13,75% a.a.');
  assert.equal(selic.delta.text, '▼0,25 p.p.', 'taxa varia em pontos percentuais, não em % relativo');
  assert.equal(selic.ref.long, 'Vigente desde 17/09');
  assert.equal(selic.ref.short, 'desde 17/09');

  const ipcaQueda = presentIndicator('ipca12',
    { value: 4.22, prevValue: 4.44, refDate: '2026-08-01', firstSeen: '2026-09-10' },
    { label: 'IPCA · 12 meses', unit: '', cadencia: 'mensal' }, { today: '2026-09-10' });
  assert.equal(ipcaQueda.delta.text, '▼0,22 p.p.', 'era "▼5%" — confuso para inflação');
  assert.equal(ipcaQueda.unit, 'em 12 meses');
  assert.equal(ipcaQueda.valueWithUnit, '4,22% em 12 meses', 'IPCA 12 meses diz a janela da unidade');

  const cambioParado = presentIndicator('dolar', { value: 5.1, prevValue: 5.1, refDate: '2026-09-22' },
    { label: 'Dólar PTAX', money: true });
  assert.equal(cambioParado.delta.text, 'estável');
  const taxaParada = presentIndicator('cdi', { value: 13.65, prevValue: 13.65, refDate: '2026-09-22' },
    { label: 'CDI', unit: 'a.a.' });
  assert.equal(taxaParada.delta.text, 'estável', 'nunca "0%" nem "0 p.p."');

  const ipca = presentIndicator('ipca12',
    { value: 4.22, prevValue: null, refDate: '2026-08-01', firstSeen: '2026-09-10' },
    { label: 'IPCA · 12 meses', unit: '', cadencia: 'mensal' }, { today: '2026-09-10' });
  assert.equal(ipca.ref.long, 'Competência Ago/26');
  assert.equal(ipca.ref.short, 'Ago/26');
  assert.equal(ipca.delta.text, '', 'sem leitura anterior não inventa variação');

  const fora = presentIndicator('cdi', { value: null, available: false }, { label: 'CDI', unit: 'a.a.' });
  assert.equal(fora.unavailable, true);
  assert.equal(fora.value, '—');
  assert.equal(fora.unit, '');
  assert.equal(fora.ref, null);
});

test('presentIndicator: Selic diz a data do próximo Copom, até onde a leitura vale', () => {
  const M = require('../web/mercado-model.js');
  const serie = { value: 13.75, prevValue: 14, refDate: '2026-10-07', since: '2026-09-17',
    nextEvent: '2026-11-04', history: [], available: true };
  const view = M.presentIndicator('selic', serie, { unit: 'a.a.' });
  assert.equal(view.ref.long, 'Vigente desde 17/09');
  assert.equal(view.next, 'Próximo Copom 04/11');
  assert.equal(M.presentIndicator('selic', { ...serie, nextEvent: undefined }, { unit: 'a.a.' }).next, '');
  assert.equal(M.presentIndicator('selic', { ...serie, available: false }, { unit: 'a.a.' }).next, '',
    'indisponível não anuncia agenda sobre um valor que não está na tela');
});

// A variação de uma série mensal acontece uma vez, quando a competência é
// divulgada. Repetida todo dia até a seguinte, passava por notícia do dia.
test('presentIndicator: série mensal só varia no dia em que a competência nova foi lida', () => {
  const { presentIndicator } = require('../web/mercado-model.js');
  const meta = { label: 'IPCA · 12 meses', unit: '', cadencia: 'mensal' };
  const lida = { value: 4.58, prevValue: 4.22, refDate: '2026-09-01', firstSeen: '2026-10-09' };
  const on = (serie, today, businessDay = true) => presentIndicator('ipca12', serie, meta, { today, businessDay }).delta;

  assert.deepEqual(on(lida, '2026-10-09'), { pct: 8.53, dir: 'up', text: '▲0,36 p.p.' }, 'dia da leitura');
  for (const day of ['2026-10-10', '2026-10-13', '2026-11-04']) {
    assert.deepEqual(on(lida, day), { pct: null, dir: 'flat', text: 'estável' }, `${day}: nada mudou hoje`);
  }
  // Leitura que só chega num sábado (o BCB carrega com atraso) é notícia do sábado.
  assert.equal(on({ ...lida, firstSeen: '2026-10-10' }, '2026-10-10', false).text, '▲0,36 p.p.');
  // Documento anterior à regra, ou primeira execução: sem data de leitura nova.
  assert.equal(on({ value: 4.58, prevValue: 4.22, refDate: '2026-09-01' }, '2026-10-09').text, 'estável');
  assert.equal(on({ ...lida, firstSeen: null }, '2026-10-09').text, 'estável');
  // Indisponível não é "estável": o valor em falta continua travessão.
  const fora = presentIndicator('ipca12', { value: null, available: false }, meta, { today: '2026-10-13' });
  assert.equal(fora.value, '—');
  assert.equal(fora.delta.text, '');
  // A referência continua dizendo de qual competência é o valor.
  assert.equal(presentIndicator('ipca12', lida, meta, { today: '2026-10-13' }).ref.short, 'Set/26');
});

test('presentIndicator: a cadência do catálogo decide competência ou dia (a TR é diária)', () => {
  const { presentIndicator } = require('../web/mercado-model.js');
  const serie = { value: 0.0879, prevValue: 0.1212, refDate: '2026-10-09' };
  const tr = presentIndicator('tr', serie, { label: 'TR', unit: 'no mês', cadencia: 'diaria' });
  assert.equal(tr.ref.long, 'Referência 09/10');
  assert.equal(tr.delta.text, '▼0,03 p.p.', 'leitura diária varia contra a de ontem');
  const poupanca = presentIndicator('poupanca', { ...serie, refDate: '2026-10-01' },
    { label: 'Poupança', unit: 'a.m.', cadencia: 'mensal' });
  assert.equal(poupanca.ref.long, 'Competência Out/26');
});

// Um guarani vale frações de centavo: por unidade, o formatador imprime R$ 0,00.
test('presentIndicator: moeda cotada por mil unidades; a variação sai do valor cru', () => {
  const { presentIndicator } = require('../web/mercado-model.js');
  const meta = { label: 'Guarani PTAX', money: true, lote: 1000, unit: 'por mil guaranis', inverso: 'guaranis por real', cadencia: 'diaria' };
  const view = presentIndicator('guarani', { value: 0.000879, prevValue: 0.0008732, refDate: '2026-10-09' }, meta);
  assert.equal(view.valueWithUnit.replace(/\s/g, ' '), 'R$ 0,88 por mil guaranis');
  assert.equal(view.delta.text, '▲0,7%', 'R$ 0,87 → R$ 0,88 arredondados dariam 1,1%');
  assert.equal(view.ref.long, 'Referência 09/10');
});

test('inverse: a cotação ao contrário leva valor, variação e histórico juntos', () => {
  const { presentIndicator, inverse, sparkMarks } = require('../web/mercado-model.js');
  const meta = { label: 'Guarani PTAX', money: true, lote: 1000, unit: 'por mil guaranis', inverso: 'guaranis por real', cadencia: 'diaria' };
  const serie = {
    value: 0.000879, prevValue: 0.0008732, refDate: '2026-10-09',
    history: [{ refDate: '2026-09-30', value: 0.0008 }, { refDate: '2026-10-09', value: 0.000879 }],
  };
  const flipped = inverse(serie, meta);
  const view = presentIndicator('guarani', flipped.serie, flipped.meta);
  assert.equal(view.valueWithUnit, '1.138 guaranis por real');
  assert.equal(view.money, false, 'unidades de moeda estrangeira não são reais');
  // O real passou a comprar MENOS guaranis: a seta inverte com o número.
  assert.equal(view.delta.text, '▼0,7%');
  assert.equal(view.delta.dir, 'down');
  const marks = sparkMarks(flipped.serie.history, flipped.meta);
  assert.deepEqual(marks.marks.map(m => m.text), ['30/09/2026 · 1.250 guaranis por real', '09/10/2026 · 1.138 guaranis por real']);
  assert.equal(marks.line, '0,0 100,20', 'a linha desce quando a leitura em reais sobe');

  const peso = inverse({ value: 0.003292, prevValue: 0.003292, refDate: '2026-10-09', history: [] },
    { ...meta, unit: 'por mil pesos', inverso: 'pesos por real' });
  const pesoView = presentIndicator('pesoArgentino', peso.serie, peso.meta);
  assert.equal(pesoView.valueWithUnit, '303,77 pesos por real', 'abaixo de mil, duas casas');
  assert.equal(pesoView.delta.text, 'estável');

  const semDado = inverse({ value: null, prevValue: null, available: false, history: [] }, meta);
  assert.equal(presentIndicator('guarani', semDado.serie, semDado.meta).value, '—');
});

// Mercado que não fecha: sem dia útil, variação contra 24 horas atrás e a hora
// da cotação na referência (o preço é o da última sincronização).
test('presentIndicator: criptomoeda varia em 24h, em qualquer dia, e diz a hora da leitura', () => {
  const { presentIndicator } = require('../web/mercado-model.js');
  const meta = { label: 'Bitcoin (BTC)', money: true, unit: '', cadencia: 'continua', fonte: 'CoinGecko' };
  const serie = { value: 416944, prevValue: 412260, refDate: '2026-10-13', readAt: '2026-10-13T19:05:00-03:00' };
  const view = presentIndicator('btc', serie, meta, { businessDay: false, today: '2026-10-13' });
  assert.equal(view.value.replace(/\s/g, ' '), 'R$ 416.944', 'a partir de mil reais, sem centavos');
  assert.equal(view.delta.text, '▲1,1% em 24h', 'sábado e feriado também variam');
  assert.match(view.ref.long, /^Leitura \d{2}\/\d{2}, \d{2}:\d{2}$/);
  assert.equal(view.money, true);

  const xrp = presentIndicator('xrp', { value: 6.84, prevValue: null, refDate: '2026-10-13', readAt: serie.readAt },
    { ...meta, label: 'XRP' });
  assert.equal(xrp.value.replace(/\s/g, ' '), 'R$ 6,84', 'abaixo de mil reais os centavos ficam');
  assert.equal(xrp.delta.text, '', 'sem variação na fonte, nada');
  const parado = presentIndicator('eth', { value: 12550, prevValue: 12550, refDate: '2026-10-13', readAt: serie.readAt }, meta);
  assert.equal(parado.delta.text, 'estável em 24h');
  // Dólar acima de mil reais não existe, mas a regra é do valor, não da moeda.
  assert.equal(presentIndicator('dolar', { value: 5.16, prevValue: 5.0, refDate: '2026-09-18' },
    { label: 'Dólar PTAX', money: true, cadencia: 'diaria' }).value.replace(/\s/g, ' '), 'R$ 5,16');
});

// A taxa sai de 0%: o percentual relativo dividiria por zero e a variação
// sumia, embora 0,00% → 0,25% seja justamente a leitura que interessa.
test('presentIndicator: taxa que sai de 0% varia em pontos percentuais', () => {
  const { presentIndicator } = require('../web/mercado-model.js');
  const ipca = presentIndicator('ipca', { value: 0.25, prevValue: 0, refDate: '2026-09-01', firstSeen: '2026-10-09' },
    { label: 'IPCA · mensal', unit: 'no mês', cadencia: 'mensal' }, { today: '2026-10-09' });
  assert.equal(ipca.delta.text, '▲0,25 p.p.', 'a divisão por zero não apaga a variação da taxa');
  assert.equal(ipca.delta.dir, 'up');

  const cdi = presentIndicator('cdi', { value: 0.25, prevValue: 0, refDate: '2026-10-09' },
    { label: 'CDI', unit: 'a.a.' });
  assert.equal(cdi.delta.text, '▲0,25 p.p.');
  assert.equal(cdi.delta.dir, 'up');

  const queda = presentIndicator('tr', { value: 0, prevValue: 0.03, refDate: '2026-10-09' },
    { label: 'TR', unit: 'no mês', cadencia: 'diaria' });
  assert.equal(queda.delta.text, '▼0,03 p.p.');
  assert.equal(queda.delta.dir, 'down');

  // Cotação que sai de zero continua sem percentual inventado: a divisão pela
  // leitura anterior não tem resposta.
  const dolar = presentIndicator('dolar', { value: 0.5, prevValue: 0, refDate: '2026-10-09' },
    { label: 'Dólar PTAX', money: true });
  assert.equal(dolar.delta.text, '');
  assert.equal(dolar.delta.dir, 'flat');
});
