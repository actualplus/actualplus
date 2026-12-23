# Ferramenta: irpf_deducoes

| Ferramenta | O que devolve |
|---|---|
| `irpf_deducoes` | Lançamentos candidatos à dedução do IRPF no ano, reembolsos, sobreposição com os totais manuais e o que falta comprovar. Somente leitura; candidata não é dedução confirmada |

## Entrada

- `ano`: ano-calendário (obrigatório).
- `types`: `medical`, `education`, `eligible_pension`, `social_security`, `other`; padrão: todos.
- `status`: `candidate`, `documented`, `verified`, `ineligible`, `ambiguous`. Filtra só os itens.
- `includeItems` (padrão `true`), `limit` (até 200) e `cursor` assinado.

## Configuração

As candidatas vêm das listas `categorias.irpfSaude`, `categorias.irpfInstrucao` e `categorias.irpfPrevidencia`
(vazias por padrão), sem inferência pelo nome. Uma categoria em duas listas é erro de validação; quando a
sobreposição só aparece no orçamento (grupo numa lista, categoria dele em outra), ela sai das duas, com o aviso
`categoria_em_duas_listas`. Sem lista preenchida: `available: false` com `mapeamento_nao_configurado`. Categoria
apagada vira o aviso `categoria_mapeada_inexistente`.

## Regras

- Entram as despesas na data do pagamento, do ano e até hoje, em contas do orçamento; numa dividida, as linhas
  filhas. Ficam fora transferências (mesmo categorizadas, com aviso), pagamento de fatura e pós-datados.
- Crédito em categoria mapeada é reembolso: entra em `knownReimbursements` do tipo e reduz
  `netCandidateAmount`. No item, `reimbursements` só traz o crédito da mesma dividida quando há uma única
  despesa do tipo nela.
- Crédito sem vínculo com o mesmo favorecido ou valor de uma despesa anterior só a marca `ambiguous`, sem
  abater do item. Ele aparece em `unresolvedItems`; indício de outro ano é `reembolso_de_outro_ano` e não é
  alocado à despesa.
- Todo item é `candidate` ou `ambiguous`. `documentedAmount`, `verifiedEligibleAmount` e `ineligibleAmount` são
  `null` com `coverage.documents: unavailable`: não há fonte documental.
- `social_security` e `other` não têm fonte (`sem_fonte`). INSS e previdência da folha já entram no ajuste
  pelos holerites e não são recontados.
- `manualAmount` é o total da página Holerite (zero vira `null`). Com total manual e candidatas,
  `overlapUnknown: true` e `overlapConfirmedAmount: null`; os dois nunca são somados. A saída não alimenta
  `irpf` nem `irpf_simular`.
- Contas em USD têm linhas próprias por moeda.
- Limite de instrução por pessoa e teto de 12% da previdência aparecem só em `meta.warnings`.
- Os totais valem antes do filtro `status` e da paginação. Os blocos do resumo se sobrepõem e não devem ser
  somados.
- Sem notas, descrições ou nomes: só IDs.
