- Dados: dívidas (contratos e condições), holerites, IRPF manual, extrato do FGTS, parcelas,
  investimentos, perfil financeiro, identidade, consentimentos, reconciliação, projeções emitidas e
  ocorrências de agendamentos passam a morar no `actualplus.sqlite`, sem perder gravação entre o
  daemon e os processos filhos. Os JSON antigos são importados uma vez e mantidos no lugar.
- Backup: os JSON legados dos stores de domínio são importados para o banco antes do snapshot
  diário, criando o banco se ele ainda não existir, para um documento ainda não lido não ficar
  fora do backup.
