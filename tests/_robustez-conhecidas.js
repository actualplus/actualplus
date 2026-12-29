'use strict';
// @ts-check
/** Defeitos que já estavam na main quando a trava entrou. A lista só diminui. */
module.exports = new Map(/** @type {[string, string][]} */ ([
  ['/configuracao | baseline | carga grava sem ação: POST /api/config/llm-models',
    'POST só de leitura: lista os modelos do provedor'],
  ['/sobre | faults | hang em /api/alertas: conteúdo some sem aviso',
    'o sino fica fora da página: a diferença é o tempo relativo, que anda nos 5 min da simulação'],
  ['/sobre | faults | stall em /api/alertas: conteúdo some sem aviso',
    'o sino fica fora da página: a diferença é o tempo relativo, que anda nos 5 min da simulação'],
]));
