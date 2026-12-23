# Fragmentos de CHANGELOG

Cada PR acrescenta **um arquivo** `changelog.d/<data>-<assunto>.md` com as linhas da
mudança, no formato do [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/), por
exemplo:

```markdown
- MCP: nova ferramenta `exemplo`, somente leitura.
```

O nome começa pela data (`AAAA-MM-DD`) para manter a ordem; o assunto é curto e em
minúsculas (`2026-11-21-mcp-exemplo.md`). Não há lista de arquivos a editar: dois PRs
paralelos acrescentam fragmentos diferentes e não conflitam.

No release, `npm run changelog:release` insere os fragmentos, em ordem de nome, no topo
da seção `## [Não lançado]` do `CHANGELOG.md` e apaga os arquivos. Use `-- --dry-run`
para ver o resultado sem gravar. Este `README.md` não é fragmento.
