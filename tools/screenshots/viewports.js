'use strict';
// @ts-check
// Resoluções de referência do produto, fonte única para as capturas e os testes
// de browser: o aparelho do usuário (iPhone 14, 390×844 pontos, tela inteira do
// PWA com `viewport-fit=cover`), o desktop 1920×1080 e o iPad Pro (M4) de 11" e
// 13" em retrato — tela de toque mais larga que o degrau de 768px do telefone.

const IPHONE_VIEWPORT  = Object.freeze({ width: 390, height: 844 });
const DESKTOP_VIEWPORT = Object.freeze({ width: 1920, height: 1080 });
const IPAD_PRO_11_VIEWPORT = Object.freeze({ width: 834, height: 1210 });
const IPAD_PRO_13_VIEWPORT = Object.freeze({ width: 1032, height: 1376 });

module.exports = { IPHONE_VIEWPORT, DESKTOP_VIEWPORT, IPAD_PRO_11_VIEWPORT, IPAD_PRO_13_VIEWPORT };
