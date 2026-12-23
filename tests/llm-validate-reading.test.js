'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateReading, extractNumbers, READING_MAX_CHARS } = require('../integrations/llm/validate-reading.js');

// Fatos no formato que o e-mail imprime: `fmtBRL` usa espaço NÃO separável.
const FACTS = [
  'Semana: 13/09 a 19/09',
  'Gasto da semana: R$ 1.324,00',
  'Variação: +11% vs semana anterior (+R$ 135,00)',
  'Supermercado: R$ 395,00 (+R$ 45,00 vs semana anterior)',
  '17/09 — Mercado Azul: R$ 234,00 (Supermercado)',
  'Gasto livre: 18,5% (meta 20%) — R$ 2.130,00; R$ 270,00 até o teto',
].join('\n');

test('aceita texto que só usa números dos fatos, em qualquer grafia de espaço', () => {
  const text = 'Semana de R$ 1.324,00, 11% acima da anterior, puxada por Supermercado '
    + '(R$ 395,00), com a compra de 17/09 no Mercado Azul. Gasto livre segue com R$270,00 até o teto.';
  assert.deepEqual(validateReading(text, FACTS), { ok: true, text });
});

test('rejeita valor em reais que não está nos fatos', () => {
  const r = validateReading('Gasto de R$ 1.400,00 na semana.', FACTS);
  assert.equal(r.ok, false);
  assert.match(r.reason, /R\$ 1\.400,00/);
});

test('valor sem centavos é o mesmo número; arredondado para outro, não', () => {
  assert.equal(validateReading('Semana de R$ 1.324.', FACTS).ok, true);
  // Arredondar para outro valor, não.
  assert.equal(validateReading('Semana de quase R$ 1.300.', FACTS).ok, false);
});

test('rejeita dinheiro sem símbolo que não está nos fatos', () => {
  assert.equal(validateReading('Foram 999,90 no mercado.', FACTS).ok, false);
});

test('rejeita percentual calculado pelo modelo', () => {
  const r = validateReading('Supermercado subiu 13% na semana.', FACTS);
  assert.equal(r.ok, false);
  assert.match(r.reason, /13%/);
  assert.equal(validateReading('Gasto livre em 18,5% da renda.', FACTS).ok, true);
});

test('rejeita data que não está nos fatos', () => {
  assert.equal(validateReading('A compra de 18/09 pesou.', FACTS).ok, false);
  assert.equal(validateReading('A compra de 17/9 pesou.', FACTS).ok, true, 'sem zero à esquerda é a mesma data');
});

test('rejeita HTML, markdown, vazio e texto longo', () => {
  assert.equal(validateReading('<b>Semana</b> tranquila.', FACTS).ok, false);
  assert.equal(validateReading('**Semana** tranquila.', FACTS).ok, false);
  assert.equal(validateReading('# Semana', FACTS).ok, false);
  assert.equal(validateReading('   ', FACTS).ok, false);
  assert.equal(validateReading(null, FACTS).ok, false);
  assert.equal(validateReading('a'.repeat(READING_MAX_CHARS + 1), FACTS).ok, false);
  assert.equal(validateReading('a'.repeat(READING_MAX_CHARS), FACTS).ok, true);
});

test('rejeita sugestão de antecipar receita', () => {
  assert.equal(validateReading('Vale tentar antecipar o salário.', FACTS).ok, false);
  assert.equal(validateReading('Peça para adiantarem o reembolso.', FACTS).ok, false);
  assert.equal(validateReading('Antecipar a parcela do cartão é uma opção.', FACTS).ok, true,
    'antecipar pagamento de dívida é outra alavanca');
});

test('devolve o texto aparado', () => {
  assert.deepEqual(validateReading('  Semana tranquila.\n', FACTS), { ok: true, text: 'Semana tranquila.' });
});

// ─── Inglês (F5) ─────────────────────────────────────────────────────────────

const EN_FACTS = [
  'Week: Sep 13 to Sep 19',
  'Weekly spending: R$ 1,324.00',
  'Change: +11% vs previous week (+R$ 135.00)',
  'Groceries: R$ 395.00 (+R$ 45.00 vs previous week)',
  'Sep 17 — Mercado Azul: R$ 234.00 (Groceries)',
  'Guilt-free spending: 18.5% (target 20%) — R$ 2,130.00; R$ 270.00 left before the cap',
  'US account: US$ 1,324.00',
].join('\n');

test('inglês: aceita dinheiro, percentual e data na grafia dos fatos', () => {
  const text = 'The week reached R$ 1,324.00, 11% above the previous one, driven by Groceries '
    + '(R$ 395.00) and the Sep 17 purchase at Mercado Azul. Guilt-free spending still has R$ 270.00 before the cap.';
  assert.deepEqual(validateReading(text, EN_FACTS, { locale: 'en' }), { ok: true, text });
});

test('inglês: rejeita dinheiro e percentual fora dos fatos', () => {
  const money = validateReading('Weekly spending was R$ 1,400.00.', EN_FACTS, { locale: 'en' });
  assert.equal(money.ok, false);
  assert.match(money.reason, /R\$ 1,400\.00/);
  assert.equal(validateReading('Groceries rose 13% this week.', EN_FACTS, { locale: 'en' }).ok, false);
});

test('inglês: aceita data por extenso equivalente e rejeita o dia errado', () => {
  assert.equal(validateReading('The September 17 purchase drove the week.', EN_FACTS, { locale: 'en' }).ok, true);
  assert.equal(validateReading('The 17th of September purchase drove the week.', EN_FACTS, { locale: 'en' }).ok, true);
  assert.equal(validateReading('The Sep 18 purchase drove the week.', EN_FACTS, { locale: 'en' }).ok, false);
});

test('inglês: USD dos fatos casa com o símbolo curto e não com outro valor', () => {
  assert.equal(validateReading('The US account holds US$ 1,324.00.', EN_FACTS, { locale: 'en' }).ok, true);
  assert.equal(validateReading('The US account holds $1,324.00.', EN_FACTS, { locale: 'en' }).ok, true);
  assert.equal(validateReading('The US account holds $1,400.00.', EN_FACTS, { locale: 'en' }).ok, false);
});

test('pt-BR: USD também é policiado na grafia brasileira', () => {
  const facts = 'Conta USD: US$ 1.324,00\nGasto: R$ 1.324,00';
  assert.equal(validateReading('A conta USD tem US$ 1.324,00.', facts).ok, true);
  assert.equal(validateReading('A conta USD tem US$ 1.400,00.', facts).ok, false);
  assert.equal(validateReading('A conta USD tem US$ 1,324.00.', facts).ok, false,
    'separador inglês não vira o mesmo valor em pt-BR');
});

test('inglês: rejeita sugestão de antecipar receita e poupa antecipar dívida', () => {
  assert.equal(validateReading('You could advance the salary to close the gap.', EN_FACTS, { locale: 'en' }).ok, false);
  assert.equal(validateReading('Ask for an early paycheck this month.', EN_FACTS, { locale: 'en' }).ok, false);
  assert.equal(validateReading('You could get your salary early this month.', EN_FACTS, { locale: 'en' }).ok, false);
  assert.equal(validateReading('Advance the card payment to avoid interest.', EN_FACTS, { locale: 'en' }).ok, true);
  assert.equal(validateReading('Early in the month, income was low.', EN_FACTS, { locale: 'en' }).ok, true,
    '"early in the month" não é sugestão de antecipar receita');
});

test('inglês: extrai os mesmos valores canônicos dos fatos', () => {
  assert.deepEqual(extractNumbers('R$ 1,324.00 e US$ 1,324.00, 11%, Sep 17', 'en').sort(),
    ['11%', 'R$ 132400', 'US$ 132400', 'date:09-17', 'day:17'].sort());
});

test('sinal invertido é recusado; ausência de sinal não contradiz', () => {
  const facts = 'Aportes: +R$ 500,00\nResultado: −R$ 1.200,00';
  assert.equal(validateReading('Aportes: −R$ 500,00.', facts).ok, false);
  assert.equal(validateReading('Resultado: +R$ 1.200,00.', facts).ok, false);
  assert.equal(validateReading('Aportes: R$ 500,00.', facts).ok, true,
    'sem sinal é compatível com o fato assinado');
  assert.equal(validateReading('Aportes: -R$ 500,00.', facts).ok, false, 'hífen ASCII também é sinal');
});

test('sinal entre o símbolo e o número não troca a moeda', () => {
  assert.deepEqual(extractNumbers('US$ -1,234.00', 'en'), ['US$ -123400']);
  assert.deepEqual(extractNumbers('R$ −1.234,00', 'pt-BR'), ['R$ -123400']);
});

test('inglês: percentual e pontos percentuais por extenso também são policiados', () => {
  const facts = 'Change: +11% vs previous week.';
  assert.equal(validateReading('Spending rose 13 percent.', facts, { locale: 'en' }).ok, false);
  assert.equal(validateReading('Spending rose 11 percent.', facts, { locale: 'en' }).ok, true);
  assert.equal(validateReading('Fixed costs are 50 percentage points above target.', facts, { locale: 'en' }).ok, false);
});

test('pt-BR: percentual por extenso também é policiado', () => {
  const facts = 'Variação: +11% vs semana anterior.';
  assert.equal(validateReading('O gasto subiu 13 por cento.', facts).ok, false);
  assert.equal(validateReading('O gasto subiu 11 por cento.', facts).ok, true);
  assert.equal(validateReading('Ficou 50 pontos percentuais acima.', facts).ok, false);
});

test('inglês: data com hífen usa a mesma chave canônica', () => {
  assert.equal(validateReading('The week closed on 09-17.', EN_FACTS, { locale: 'en' }).ok, true);
  assert.equal(validateReading('The week closed on 09-18.', EN_FACTS, { locale: 'en' }).ok, false);
});

test('inglês: "early" no início do mês não vira sugestão de antecipar receita', () => {
  for (const valid of [
    'Income early in the month was low.',
    'The paycheck arrives early next month.',
    'The salary is scheduled for early next month.',
    'With income stable, you could advance the card payment.',
    'Income is steady, so advance the card bill this month.',
  ]) assert.equal(validateReading(valid, EN_FACTS, { locale: 'en' }).ok, true, valid);
  assert.equal(validateReading('You could pull the paycheck forward.', EN_FACTS, { locale: 'en' }).ok, false);
});

test('pt-BR: falar de receita e sugerir antecipar dívida continua válido', () => {
  assert.equal(validateReading('Com a receita estável, dá para antecipar a parcela do cartão.', FACTS).ok, true);
});

test('opções nulas continuam usando pt-BR', () => {
  assert.deepEqual(validateReading('  Semana tranquila.\n', FACTS, null), { ok: true, text: 'Semana tranquila.' });
});

test('rejeita crase e link markdown além de HTML e título', () => {
  assert.equal(validateReading('`Semana` tranquila.', FACTS).ok, false);
  assert.equal(validateReading('[Semana](https://example.com) tranquila.', FACTS).ok, false);
});
