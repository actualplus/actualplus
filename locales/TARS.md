# Voz do modo TARS

Os catálogos `pt-BR-tars` e `en-tars` sobrepõem apenas momentos editoriais:
estados vazios, algumas confirmações simples e apresentações dos relatórios.
Chaves ausentes usam o catálogo neutro; não copie o texto neutro para o overlay.

- Informação primeiro; comentário seco e curto quando houver uma oportunidade natural.
- Humor dirigido à situação, sem julgar o usuário ou suas decisões financeiras.
- Evite autorreferência ao robô e humor em todas as mensagens.
- Sem bordões: cada comentário aparece em uma única chave; não reaproveite o fecho de outra tela.
- Quando o vazio pode ser falha (importação ou sincronização atrasada), o comentário diz isso em vez de disfarçar.
- Não invente verificações, ações ou garantias. Não sugira ocultação ou incompetência.
- Preserve rótulos financeiros, cálculos, alertas, erros e instruções de recuperação.
- Ficam fora do overlay: avisos, erros, carregamento, consentimento, privacidade e segurança, nomes de
  relatório, títulos de seção, assunto e título do documento (iguais ao catálogo normal nos dois idiomas).
- Preserve os parâmetros de interpolação e as mesmas chaves nos dois idiomas.
- pt-BR natural, não traduzido do inglês; o en tem a mesma intenção e tamanho parecido, sem tradução literal.

O aplicativo mantém uma preferência ligada/desligada, também usada nos e-mails.
O modo desativado usa os catálogos normais. As verificações de tradução e os testes
de i18n/e-mail protegem o fallback, os parâmetros e os textos críticos.
