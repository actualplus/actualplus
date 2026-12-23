- Dados: os bancos auxiliares (aprendizado de regras e conexões de Mercado Livre e Amazon) são copiados
  para o `actualplus.sqlite` numa migração, com tabelas prefixadas; os arquivos antigos continuam no lugar
  mas deixam de ser abertos. As chaves das integrações seguem em arquivo.
- Cache de respostas: a impressão passa a usar o contador `geracao` do banco (sobe em toda escrita de
  dado, não em telemetria/sessão) mais o `parameters.json` e o banco do orçamento, sem varrer o CACHE_DIR.
- Configuração do Mercado Livre: a impressão do cache passa a usar o payload gravado no banco, então um
  gerenciador vê a alteração feita por outro mesmo antes do checkpoint do WAL.
- Backup diário: o snapshot passa a ser o banco único e o `parameters.json`; os JSON legados ainda não
  importados são importados antes da cópia, e só o que não pôde ser importado vai como fallback.
