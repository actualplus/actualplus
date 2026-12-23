## Resumo

<!-- Em uma ou duas frases: o que o PR faz agora. -->

## Motivação e issue relacionada

<!-- Por que a mudança é necessária. -->

Closes #

## Mudanças principais

-

## Como testar

```bash
node --test tests/<arquivo>.test.js
```

1. Passos para ver a mudança funcionando.

## Evidência visual

<!-- Só para mudança de UI. Capturas antes/depois com dados sintéticos. -->

| Cenário \ largura | 360 | 390 | 412 | 440 | 1440 |
|---|---|---|---|---|---|
| Mês vazio | | | | | |
| Mês no meio | | | | | |
| Mês cheio | | | | | |

## Riscos e como reverter

<!-- O que pode quebrar e como desfazer (por exemplo, `git revert` do commit). -->

## Checklist

- [ ] O título segue Conventional Commits em português (`tipo(escopo): descrição`).
- [ ] Lint, typecheck, `tamanho-funcoes` e testes dos arquivos tocados passam.
- [ ] i18n: texto novo existe em pt e en (`npm run i18n:check`).
- [ ] Valores monetários seguem a escala: cabeçalho 28/22, card 22/18, faixa 18/15, listas 12–14.
- [ ] Número ambíguo tem tooltip.
- [ ] Fragmento em `changelog.d/` e documentação atualizados, quando cabe.
- [ ] Capturas e logs sem dado pessoal.
