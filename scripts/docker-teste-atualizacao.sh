#!/usr/bin/env bash
# Prova que trocar a imagem preserva os dados: semeia configuração, estado e
# orçamento na imagem anterior, sobe a nova nos mesmos volumes e compara.
#   scripts/docker-teste-atualizacao.sh simples|completo <anterior> <nova> [dados|servidor]
# O 4º argumento troca aquele volume por um vazio. Saída 3: os dados não são os
# semeados; qualquer outra falha é do próprio teste.
set -euo pipefail

kind="$1" old="$2" new="$3" swap="${4:-}"
id="upd-$kind-$$"
app="$id-app" server="$id-server" data="$id-data" serverdata="$id-serverdata"
base=http://127.0.0.1:18765
work="$(mktemp -d)"

cleanup() {
  status=$?
  if [ "$status" != 0 ] && [ -z "$swap" ]; then
    docker logs "$app" 2>&1 | tail -n 60 || true
  fi
  docker rm -f "$app" "$server" >/dev/null 2>&1 || true
  docker volume rm "$data" "$serverdata" "$data-vazio" "$serverdata-vazio" >/dev/null 2>&1 || true
  docker network rm "$id" >/dev/null 2>&1 || true
}
trap cleanup EXIT

api_version() {
  docker run --rm --entrypoint node "$1" -p "require('/app/package.json').dependencies['@actual-app/api']"
}

wait_for() {
  for _ in $(seq 1 90); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "tempo esgotado: $*" >&2
  return 1
}

budget_ready() {
  curl -sf "$base/api/health" | grep -q '"budgetReady":true'
}

# Sobe o Actual+ (e, no tipo simples, o servidor) sobre os volumes dados.
start() {
  local image="$1" appvolume="$2" servervolume="$3" url=http://127.0.0.1:5006
  if [ "$kind" = simples ]; then
    url=http://actual:5006
    docker run -d --name "$server" --network "$id" --network-alias actual \
      -e ACTUAL_LOGIN_METHOD=password -v "$servervolume:/data" \
      "actualbudget/actual-server:$(api_version "$image")" >/dev/null
  fi
  # O semeador pede reinício ao daemon: sem --restart o container ficaria parado.
  docker run -d --name "$app" --network "$id" --restart unless-stopped -p 127.0.0.1:18765:8765 -v "$appvolume:/data" \
    -e ACTUALPLUS_DEMO=1 -e FRONTEND_ENABLE=1 -e FRONTEND_HOST=0.0.0.0 \
    -e "DEMO_ACTUAL_URL=$url" "$image" >/dev/null
  wait_for curl -sf -o /dev/null "$base/login"
  wait_for docker exec "$app" node -e \
    "fetch('$url/info').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
}

# Configuração, estado, arquivos do servidor e lançamentos, como o app os lê.
snapshot() {
  docker exec "$app" node -e '
    const { loadParameters } = require("/app/lib/parameters.js");
    const parameters = loadParameters().data;
    const state = require("/app/lib/state.js").loadState();
    const post = (path, body) => fetch(process.env.DEMO_ACTUAL_URL + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    (async () => {
      const login = await (await post("/account/login", { password: "actualplus" })).json();
      const token = login.data && login.data.token;
      const files = token ? await (await fetch(process.env.DEMO_ACTUAL_URL + "/sync/list-user-files",
        { headers: { "x-actual-token": token } })).json() : null;
      console.log("SNAPSHOT " + JSON.stringify({
        budgetId: parameters?.actual?.budgetId ?? null,
        rotulo: parameters?.contas?.[0]?.rotulo ?? null,
        marca: state.marcaDeAtualizacao ?? null,
        arquivos: files ? files.data.filter(f => !f.deleted).map(f => f.fileId).sort() : null,
      }));
      process.exit(0);
    })();
  ' | sed -n 's/^SNAPSHOT //p'
  local jar="$work/jar"
  curl -s -c "$jar" -o /dev/null -d password=actualplus "$base/login"
  curl -s -b "$jar" "$base/api/transacoes?month=$(TZ=America/Sao_Paulo date +%Y-%m)&limit=50" |
    node -p "
      const body = require('fs').readFileSync(0, 'utf8');
      let ids = null;
      try { ids = JSON.parse(body).transactions.map(t => t.id).sort(); } catch {}
      JSON.stringify(ids)"
}

restarted_and_ready() {
  [ "$(docker inspect -f '{{.State.StartedAt}}' "$app" 2>/dev/null)" != "$started_before" ] && budget_ready
}

docker network create "$id" >/dev/null
start "$old" "$data" "$serverdata"
started_before="$(docker inspect -f '{{.State.StartedAt}}' "$app")"
docker exec "$app" node tools/demo/semear.js
# O semeador pede reinício ao daemon e termina: só segue depois que o container
# reiniciou de fato e o orçamento abriu, senão o docker exec abaixo cai com 137.
wait_for restarted_and_ready
docker exec "$app" node -e '
  const store = require("/app/lib/parameters.js");
  const parameters = store.loadParameters().data;
  parameters.contas[0].rotulo = "Conta marcada antes de atualizar";
  store.saveParameters(parameters);
  require("/app/lib/state.js").saveState({ marcaDeAtualizacao: "antes" });
'
snapshot >"$work/antes"
# Sem estes valores a comparação não provaria nada.
grep -q '"rotulo":"Conta marcada antes de atualizar","marca":"antes","arquivos":\["' "$work/antes"
grep -q '^\["' "$work/antes"

docker stop "$app" >/dev/null
docker rm "$app" >/dev/null
if [ "$kind" = simples ]; then docker rm -f "$server" >/dev/null; fi
if [ "$swap" = dados ]; then data="$data-vazio"; fi
if [ "$swap" = servidor ]; then serverdata="$serverdata-vazio"; fi
start "$new" "$data" "$serverdata"
data="$id-data" serverdata="$id-serverdata"

snapshot >"$work/depois"
if ! diff "$work/antes" "$work/depois"; then
  echo "PERDA: os dados depois da atualização não são os de antes ($kind)" >&2
  exit 3
fi
wait_for budget_ready
echo "atualização preservou configuração, estado e orçamento ($kind)"
