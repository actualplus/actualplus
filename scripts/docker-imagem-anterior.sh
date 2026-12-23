#!/usr/bin/env bash
# Deixa em actualplus:anterior e actualplus-completo:anterior a versão de onde a
# atualização parte: a última imagem publicada; sem ela, a construída de um ref
# git (a base do PR, a tag anterior ou o commit anterior); sem ref utilizável,
# as próprias imagens :ci.
#   scripts/docker-imagem-anterior.sh [<base do PR>]
set -euo pipefail

base="${1:-}"
registry=ghcr.io/actualplus
# Respostas do registro para imagem inexistente ou sem acesso.
absent='error from registry: denied|manifest unknown|name unknown|:latest: not found'
absent="$absent|pull access denied|401 Unauthorized|403 Forbidden"

# 0: baixou a publicada. 1: não há. Outra falha do registro encerra o script.
published() {
  local image="$registry/$1:latest" error
  if error="$(docker pull -q "$image" 2>&1 >/dev/null)"; then
    docker tag "$image" "$1:anterior" || exit
    return 0
  fi
  if grep -qiE "$absent" <<<"$error"; then return 1; fi
  printf 'falha ao consultar %s:\n%s\n' "$image" "$error" >&2
  exit 1
}

usable() {
  git cat-file -e "$1:Dockerfile" 2>/dev/null &&
    git cat-file -e "$1:Dockerfile.completo" 2>/dev/null
}

previous_ref() {
  local candidate
  for candidate in "$base" \
    "$(git describe --tags --abbrev=0 --match 'v*' HEAD^ 2>/dev/null || true)" \
    "$(git rev-parse --verify -q 'HEAD^' || true)"; do
    if [ -n "$candidate" ] && usable "$candidate"; then
      echo "$candidate"
      return 0
    fi
  done
}

build_from() {
  local version
  git archive "$1" | docker build -t actualplus:anterior -
  version="$(git show "$1:package.json" |
    node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).dependencies['@actual-app/api']")"
  git archive "$1" | docker build -f Dockerfile.completo --build-arg BASE_IMAGE=actualplus:anterior \
    --build-arg "ACTUAL_VERSION=$version" -t actualplus-completo:anterior -
}

if published actualplus && published actualplus-completo; then
  echo 'atualização a partir das imagens publicadas'
  exit 0
fi

ref="$(previous_ref)"
if [ -n "$ref" ]; then
  echo "sem imagem publicada: construindo a partir de $ref"
  build_from "$ref"
  exit 0
fi

notice='sem imagem publicada nem ref anterior com os dois Dockerfiles: o teste de'
notice="$notice atualização parte das próprias imagens :ci"
echo "$notice"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "$notice" >>"$GITHUB_STEP_SUMMARY"; fi
docker tag actualplus:ci actualplus:anterior
docker tag actualplus-completo:ci actualplus-completo:anterior
