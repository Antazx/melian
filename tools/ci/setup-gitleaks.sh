#!/bin/sh
set -eu

if [ "$(uname -s)-$(uname -m)" != Darwin-arm64 ] || [ "$#" -gt 1 ]; then
  echo 'Usage on macOS ARM64: sh tools/ci/setup-gitleaks.sh [archive]' >&2
  exit 1
fi

scratch=$(mktemp -d ./.melian-gitleaks.XXXXXXXX)
trap 'rm -rf "$scratch"' EXIT
archive=$scratch/gitleaks.tar.gz
if [ "$#" -eq 1 ]; then
  cat <"$1" >"$archive"
else
  /usr/bin/curl -q --proto '=https' --fail --silent --show-error --location \
    --output "$archive" https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_darwin_arm64.tar.gz
fi

digest=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5
if ! printf '%s  %s\n' "$digest" "$archive" | /usr/bin/shasum -a 256 -c - >/dev/null 2>&1; then
  echo 'Gitleaks archive integrity mismatch' >&2
  exit 1
fi
/usr/bin/tar -xzf "$archive" -C "$scratch" gitleaks
if [ -L .melian-tools ]; then exit 1; fi
mkdir -p .melian-tools
target=.melian-tools/gitleaks
if [ -e "$target" ] || [ -L "$target" ]; then
  if [ -L "$target" ] || [ ! -f "$target" ] || [ ! -x "$target" ] || ! cmp -s "$target" "$scratch/gitleaks"; then
    echo 'Existing Gitleaks installation differs' >&2
    exit 1
  fi
else
  mv "$scratch/gitleaks" "$target"
fi
