### Destaque: as dicas do criador do Claude Code

O código do Actual+ é escrito por IA, e esta versão muda o jeito de trabalhar dela. A origem é a
[thread de Boris Cherny](https://x.com/bcherny/status/2135821781680509089), criador do Claude Code, com
12 dicas de uso. Três delas aparecem neste repositório:

- **Princípios escritos no projeto** (dica 8): o que o produto é, como as telas devem ser e contra o que
  ele se protege agora estão em `docs/PRODUCT.md`, `docs/DESIGN.md` e `docs/THREAT-MODEL.md`. A IA lê
  antes de mudar o código, e quem contribui também pode ler.
- **A IA confere o próprio trabalho** (dica 4): `node tools/demo/servir.js` sobe o app de verdade com
  dados fictícios, captura as telas e consulta as rotas. A mudança é vista funcionando, além de testada.
- **Explicar o sistema** (dica 11): a apresentação "Actual+ por dentro" mostra a arquitetura e o processo.

