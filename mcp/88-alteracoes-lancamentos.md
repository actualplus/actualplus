# Ferramenta: alteracoes_lancamentos

| Ferramenta | O que devolve |
|---|---|
| `alteracoes_lancamentos` | A trilha de auditoria do razão a partir do início da captura: `operacao`, `estado`, `lancamentoId`, `contaId`, `camposAlterados`, `antes`, `depois`, `antesDesconhecido`, `ator`, `proveniencia` e os horários |

- `de`/`ate` (`YYYY-MM-DD`) delimitam a janela; `lancamentoId`, `contaId`, `operacao` e `ator` filtram.
- Sem `incluirNaoConfirmados`, só alterações `committed`; com `true`, entram `intent` e `failed`.
  `skipped` é o no-op da importação e nunca aparece.
- `antes`/`depois` preservam a presença do campo: zero, `null` e campo ausente são diferentes.
  `amount` vem em reais; textos do razão são dados e passam pela mesma limpeza das outras ferramentas.
- `cobertura` informa o início real da captura e o piso de retenção da fonte `razao`:
  - `ok` quando a janela está inteira dentro da captura e da retenção;
  - `partial` quando a janela só começa antes do piso (o que existe vem a partir dele), com
    `motivo: "fora_da_retencao"` quando o piso é a retenção e não o início da captura;
  - `unavailable` com `motivo` quando a captura não começou, a janela inteira é anterior a ela
    (`janela_anterior_ao_inicio`) ou já foi expurgada (`fora_da_retencao`).
  `retencaoInicio` publica o primeiro instante ainda retido (null enquanto nenhum expurgo ocorreu).
- A paginação usa cursor assinado por `seq`, preso ao orçamento e aos filtros e válido por 15 minutos;
  reiniciar o Actual+ também o invalida. `aviso` indica que os dados mudaram entre as páginas.
- Eventos de outro orçamento não aparecem nem revelam existência.
