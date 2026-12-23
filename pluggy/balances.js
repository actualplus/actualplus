'use strict';
// @ts-check
// pluggy/balances.js — saldo POR CONTA na API oficial da Pluggy.
//
// Só rede, zero domínio: quem decide o que fazer com a divergência é
// `actual/balance-check.js`. A separação é o que permite testar a guarda contra
// divergências inventadas sem tocar na Pluggy.
//
// A âncora é `GET /accounts/{id}`, e a escolha do endpoint importa: uma lista
// de itens envelhece — a extinta `pluggy.itemIds` da configuração chegou a
// apontar só para itens aposentados em produção. Uma guarda ancorada em item
// checaria itens mortos e passaria verde para sempre. `/accounts/{id}` responde por CONTA, sem
// precisar de item, e o id da conta é exatamente o `accounts.account_id` que o
// Actual guarda — a mesma lição de `actual/accounts.js`: casar por ID, nunca por
// nome nem por catálogo paralelo.
//
// **A unidade aqui é REAIS, não centavos.** A API devolve `balance` como float
// (`-15284.66`); o Actual guarda inteiro em centavos. A conversão mora em
// `actual/balance-check.js`, junto da comparação, para não haver dois lugares
// arredondando.
//
// **O sinal é preservado.** Conta em cheque especial vem negativa da Pluggy
// (`-15284.66` na CEF) e negativa no razão. Nada de `Math.abs` — a regra de ouro
// do repositório vale aqui inteira, e é justamente do sinal que a comparação
// depende.

const { _ensureApiKey, _apiGet } = require('./api.js');

/** @param {any} conta @returns {PluggyAccountSnapshot|null} */
function _snapshot(conta) {
  if (!conta || typeof conta.id !== 'string' || typeof conta.balance !== 'number') return null;
  return {
    id: conta.id,
    // `itemId` de `GET /accounts/{id}` pode ser o item agregador/espelho. É
    // guardado só como leitura da resposta e nunca usado como id de conexão
    // original do catálogo; não é persistido.
    itemId: typeof conta.itemId === 'string' && conta.itemId ? conta.itemId : null,
    balance: conta.balance,
    type: String(conta.type || ''),
    subtype: conta.subtype ?? null,
    currencyCode: conta.currencyCode ?? null,
    updatedAt: conta.updatedAt ?? null,
    bankData: conta.bankData && typeof conta.bankData === 'object' ? conta.bankData : null,
    creditData: conta.creditData && typeof conta.creditData === 'object' ? conta.creditData : null,
  };
}

async function fetchPluggyAccounts(accountIds) {
  const accounts = new Map();
  const failures = new Map();
  if (!accountIds.length) return { accounts, failures };
  const apiKey = await _ensureApiKey();
  for (const id of accountIds) {
    try {
      const conta = await _apiGet(apiKey, `/accounts/${encodeURIComponent(id)}`);
      if (!conta) { failures.set(id, 'not-found'); continue; }
      const snapshot = _snapshot(conta);
      if (!snapshot || snapshot.id !== id) { failures.set(id, 'unavailable'); continue; }
      accounts.set(id, snapshot);
    } catch {
      failures.set(id, 'unavailable');
    }
  }
  return { accounts, failures };
}

/**
 * Resolve a conta do Actual (`accounts.account_id` = UUID da conta na Pluggy)
 * para o ITEM do catálogo do Meu Pluggy que a contém.
 *
 * Por que não `GET /accounts/{id}` direto: para itens do conector agregador
 * MeuPluggy (todos os deste projeto), `GET /accounts/{id}` devolve o `itemId`
 * do item agregador (connector 200, "MeuPluggy") — um id que NÃO aparece na
 * listagem do Meu Pluggy e cujo `connector.name` é inútil como filtro. Já
 * `GET /accounts?itemId={itemDoCatálogo}` lista a MESMA conta (mesmo UUID) sob
 * o item do conector real ("Caixa Econômica Federal" etc.). O UUID da conta é
 * compartilhado entre os dois; o item, não. Casar por UUID contra o catálogo
 * vivo é o que dá o nome da conexão original no catálogo preservado.
 *
 * @param {string} pluggyAccountId  UUID da conta na Pluggy (`accounts.account_id`)
 * @param {Array<{id:string, institutionName:string|null}>} catalogItems  de `resolvePluggyItems()`
 * @returns {Promise<{itemId:string, institutionName:string|null}|null>}
 */
async function resolveCatalogItemForAccount(pluggyAccountId, catalogItems) {
  if (!pluggyAccountId || !Array.isArray(catalogItems) || catalogItems.length === 0) return null;
  const apiKey = await _ensureApiKey();
  for (const item of catalogItems) {
    if (!item || !item.id) continue;
    let resp;
    try {
      resp = await _apiGet(apiKey, `/accounts?itemId=${encodeURIComponent(item.id)}`);
    } catch {
      continue;
    }
    const rows = resp && Array.isArray(resp.results) ? resp.results : [];
    if (rows.some(r => r && r.id === pluggyAccountId)) {
      return { itemId: item.id, institutionName: item.institutionName ?? null };
    }
  }
  return null;
}

module.exports = { fetchPluggyAccounts, resolveCatalogItemForAccount };
