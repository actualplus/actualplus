#!/usr/bin/env bash
# Diz se a tag é a maior entre as v20* do remoto `origin` (publicação da imagem:
# só a maior move `latest`). Uso: docker-maior-tag.sh <tag>
# Saída: latest=true|false. Sem lista de tags não há decisão: falha.
set -euo pipefail

tag="${1:?uso: docker-maior-tag.sh <tag>}"
refs="$(git ls-remote --tags --refs origin 'v20*')"
if [[ -z "$refs" ]]; then
  echo "docker-maior-tag: nenhuma tag v20* em origin; confira o remoto" >&2
  exit 1
fi
maior="$(awk '{ sub("refs/tags/", "", $2); print $2 }' <<<"$refs" | sort -V | tail -n 1)"

if [[ "$tag" == "$maior" ]]; then
  echo 'latest=true'
else
  echo 'latest=false'
fi
