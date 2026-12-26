'use strict';
// @ts-check
// Frases que ancoram a filosofia do Actual+ — uma por email, no rodapé, e uma
// na página Plano. Cada entrada carrega o próprio autor: a base é Morgan Housel
// (sobrevivência, margem de erro, "o suficiente"), com Ramit Sethi na camada de
// política de gasto (guilt-free spending, grandes decisões sobre cafezinho).
// São traduções e paráfrases fiéis das ideias que cada autor repete há anos —
// não citações literais.
// Fontes: "The Psychology of Money" e "Same as Ever" (Housel); "I Will Teach You
// To Be Rich", podcast IWT, Netflix "How to Get Rich" (Sethi).

/** @typedef {{ text: string, author: string, key: string }} Quote */

/** @type {Quote[]} */
const QUOTES = [
  // ── Morgan Housel — sobrevivência e permanência ──
  { key: 'housel.gettingAndStayingRich', text: 'Ficar rico e permanecer rico são duas habilidades diferentes. A primeira exige correr risco; a segunda, ter medo de perder o que já se conquistou.', author: 'Morgan Housel' },
  { key: 'housel.surviveFirst', text: 'Nada compensa financeiramente se te obriga a vender numa baixa. Sobreviver primeiro; render é consequência de continuar no jogo.', author: 'Morgan Housel' },
  { key: 'housel.planForFailure', text: 'O elemento mais importante de qualquer plano é planejar que o plano não vai sair como planejado.', author: 'Morgan Housel' },
  { key: 'housel.marginOfSafety', text: 'Espaço para o erro — a margem de segurança — é a única forma honesta de conviver com um futuro que você não controla.', author: 'Morgan Housel' },
  { key: 'housel.allowForError', text: 'Use a margem de segurança em tudo: no orçamento, no prazo, na expectativa de retorno. O mundo raramente coopera com a sua melhor estimativa.', author: 'Morgan Housel' },

  // ── Morgan Housel — o suficiente ──
  { key: 'housel.enough', text: 'A habilidade financeira mais difícil é fazer a trave parar de se mover depois que o suficiente já foi alcançado.', author: 'Morgan Housel' },
  { key: 'housel.riskWhatYouNeed', text: 'Não há razão para arriscar o que você tem e precisa por aquilo que não tem e não precisa.', author: 'Morgan Housel' },
  { key: 'housel.unspentIncome', text: 'Riqueza é a renda que você não gastou. É o que você não vê: o carro não comprado, a viagem adiada, a compra recusada.', author: 'Morgan Housel' },
  { key: 'housel.saveWithoutGoal', text: 'Poupar não precisa de um objetivo. Poupar pelo simples fato de poupar já é o objetivo — é a distância entre o seu ego e a sua renda.', author: 'Morgan Housel' },

  // ── Morgan Housel — tempo e juros compostos ──
  { key: 'housel.controlYourTime', text: 'O maior dividendo do dinheiro é poder decidir o que fazer com o seu tempo.', author: 'Morgan Housel' },
  { key: 'housel.compounding', text: 'A força dos juros compostos não está no retorno alto, e sim no retorno bom sustentado por muito tempo sem interrupção.', author: 'Morgan Housel' },
  { key: 'housel.keepInvesting', text: 'Bons investimentos não são sobre tomar a melhor decisão. É sobre não estragar tudo e conseguir repetir por décadas.', author: 'Morgan Housel' },

  // ── Morgan Housel — risco, sorte e caudas ──
  { key: 'housel.luckAndRisk', text: 'Sorte e risco são irmãos: os dois vêm da ideia de que o resultado da sua vida é guiado por forças além do seu esforço.', author: 'Morgan Housel' },
  { key: 'housel.tailEvents', text: 'Poucos eventos respondem pela maior parte do resultado. A cauda longa domina — na carteira, na carreira, na vida.', author: 'Morgan Housel' },
  { key: 'housel.volatility', text: 'Volatilidade não é multa por fazer algo errado. É o preço do ingresso — e o preço vale a pena.', author: 'Morgan Housel' },

  // ── Morgan Housel — comportamento e narrativa ──
  { key: 'housel.sustainableStrategy', text: 'Uma estratégia mediana que você consegue manter vale mais que uma ótima que te faz desistir no meio.', author: 'Morgan Housel' },
  { key: 'housel.personalHistory', text: 'Finanças pessoais são mais pessoais do que finanças. Ninguém é maluco: cada um decide a partir da própria história.', author: 'Morgan Housel' },
  { key: 'housel.pessimism', text: 'O pessimismo soa mais inteligente que o otimismo. Mas quem aposta contra o longo prazo quase sempre perde.', author: 'Morgan Housel' },
  { key: 'housel.badMonth', text: 'Um mês ruim não é uma tendência. Reagir a cada oscilação é como se planejar para o clima e não para o clima do ano.', author: 'Morgan Housel' },
  { key: 'housel.whatStaysSame', text: 'As coisas que nunca mudam merecem mais atenção do que as que estão mudando agora.', author: 'Morgan Housel' },

  // ── Ramit Sethi — gasto consciente ──
  { key: 'sethi.spendOnWhatYouLove', text: 'Gaste extravagantemente no que você ama e corte sem piedade no que não importa para você.', author: 'Ramit Sethi' },
  { key: 'sethi.dontCutEverything', text: 'Gasto consciente não é cortar tudo. Essa abordagem não dura dois dias.', author: 'Ramit Sethi' },
  { key: 'sethi.priorities', text: 'O problema real não é o café — é gastar sem pensar em coisas que não importam enquanto negligencia prioridades.', author: 'Ramit Sethi' },
  { key: 'sethi.guilt', text: 'Culpa é uma das maiores emoções em torno do dinheiro — e a mais desnecessária quando você tem um plano.', author: 'Ramit Sethi' },
  { key: 'sethi.precision', text: 'Não se preocupe em registrar cada centavo. Chegue a 85% de precisão e siga em frente com sua vida.', author: 'Ramit Sethi' },
  { key: 'sethi.richLifeQuestion', text: 'A pergunta não é "posso comprar?". A pergunta é "isso me aproxima da minha vida rica?".', author: 'Ramit Sethi' },
  { key: 'sethi.toxicFrugality', text: 'Frugalidade também pode ser tóxica. Você pode se privar até da sua própria vida rica.', author: 'Ramit Sethi' },

  // ── Ramit Sethi — grandes decisões e sistemas ──
  { key: 'sethi.earningPotential', text: 'Há um limite para quanto você pode economizar. Não há limite para quanto você pode ganhar.', author: 'Ramit Sethi' },
  { key: 'sethi.bigQuestions', text: 'Faça as perguntas de R$ 30.000, não as de R$ 3.', author: 'Ramit Sethi' },
  { key: 'sethi.systems', text: 'Sistemas e automação sempre superam força de vontade e microgerenciamento.', author: 'Ramit Sethi' },
  { key: 'sethi.automateSavings', text: 'Automatize a poupança antes que o dinheiro chegue à sua conta corrente.', author: 'Ramit Sethi' },
  { key: 'sethi.emergencyFund', text: 'A reserva de emergência não é opcional. É o alicerce de tudo.', author: 'Ramit Sethi' },
  { key: 'sethi.moneyIsATool', text: 'Dinheiro é uma ferramenta. Uma vida rica é o objetivo.', author: 'Ramit Sethi' },
  { key: 'sethi.whatFor', text: 'Uma das maiores tragédias é passar a vida poupando e investindo sem nunca perguntar: para quê?', author: 'Ramit Sethi' },
];

/** Link de referência do método, por autor. `null` quando não há. */
const AUTHOR_REF = {
  'Morgan Housel': 'https://www.morganhousel.com/',
  'Ramit Sethi':   'https://www.iwillteachyoutoberich.com/conscious-spending-basics/',
};

/**
 * Sorteia uma frase do catálogo. Com contexto, o texto sai do catálogo do
 * idioma (a chave é a mesma), preservando autor e referência.
 * @param {ReturnType<typeof import('../lib/i18n.js').createLocaleContext>} [context]
 * @returns {{ text: string, author: string, ref: string|null }}
 */
function getRandomQuote(context) {
  const q = QUOTES[Math.floor(Math.random() * QUOTES.length)];
  return {
    text: context ? context.t('quotes:' + q.key) : q.text,
    author: q.author,
    ref: AUTHOR_REF[q.author] || null,
  };
}

/** Neutral identity for web payloads and financial caches. A frase é a mesma o dia todo:
 * sorteada a cada cálculo, mudaria a ETag de dados financeiros idênticos.
 * @param {string} today YYYY-MM-DD */
function getDailyQuoteFacts(today) {
  const day = Math.floor(Date.parse(`${today}T00:00:00Z`) / 86_400_000);
  const q = QUOTES[day % QUOTES.length];
  return { key: q.key, author: q.author, ref: AUTHOR_REF[q.author] || null };
}

module.exports = { getRandomQuote, getDailyQuoteFacts, QUOTES, AUTHOR_REF };
