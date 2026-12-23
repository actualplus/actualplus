# Ferramenta: completude_importacao

| Ferramenta | O que devolve |
|---|---|
| `completude_importacao` | Execuções e itens da coleta Open Finance a partir do início da captura: estado, totais, `desfecho`, páginas, contagens e código de erro |

- `de`/`ate` (`YYYY-MM-DD`) delimitam a janela de `iniciadaEm`; `contaId`, `gatilho` e `desfecho`
  filtram. `somenteProblemas` deixa só execuções `partial` ou `failed`.
- Cada execução traz `gatilho` (`tick`, `manual`, `conta`, `extrato`), `estado` (`running`, `ok`,
  `partial`, `failed`), `itensNaoRegistrados`, `motivoIncompleto` e os totais gravados pelo produtor.
  Cada item traz `itemId`, `contaId`, janela consultada, `paginas`, `completo`, `recebidos`,
  `importados`, `fundidos`, `ignorados`, `desfecho`, `erroCodigo` e `erroMensagem`.
- `desfecho` é exclusivo: `ok`, `empty`, `partial`, `failed` ou `skipped`. Coleta vazia (`empty`) e
  falha (`failed`) têm contadores separados — uma nunca vira a outra.
- `resumo` conta o conjunto filtrado (antes da página) por desfecho, por conta e por estado das
  execuções; é o retrato do período, não só da página entregue.
- `erroMensagem` sai como foi sanitizada pelo produtor e pode ser `null`; texto de terceiros passa
  pela mesma limpeza das outras ferramentas.
- `cobertura` informa o início real da captura da fonte `coleta`:
  - `ok` quando a janela está inteira dentro da captura;
  - `partial` quando a janela só começa antes do início (o que existe vem a partir dele);
  - `unavailable` com `motivo` quando nunca houve execução ou a janela inteira é anterior a ela.
- A paginação usa cursor assinado por `iniciadaEm` e `id`, preso ao orçamento e aos filtros e válido
  por 15 minutos; reiniciar o Actual+ também o invalida. `aviso` indica que os dados mudaram entre as
  páginas.
- Execuções de outro orçamento não aparecem nem revelam existência.
