- Dados: banco único da aplicação (`actualplus.sqlite`) com migrações versionadas e gravação
  transacional entre processos. Faturas, empréstimos e guarda de saldo passam a morar nele; os JSON
  antigos são importados uma vez e mantidos no lugar. O banco entra no backup diário.
