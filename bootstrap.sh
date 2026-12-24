#!/bin/sh
set -eu

manifest=7326612e3b96a09f0f968448b9c40fa5856379b4697a495348de8b07a01ceb03
if [ "$(/usr/bin/shasum -a 256 package.json | cut -d ' ' -f 1)" != "$manifest" ]; then
  echo 'Frozen manifest mismatch' >&2
  exit 10
fi
lock=2055beceb2ca61e6ec5c4df312cff2a9741b134ae85ed0cd7cd8f3ff41631b30
if [ "$(/usr/bin/shasum -a 256 package-lock.json | cut -d ' ' -f 1)" != "$lock" ]; then
  echo 'Frozen lockfile mismatch' >&2
  exit 11
fi

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != arm64 ]; then
  echo 'Requires macOS ARM64' >&2
  exit 12
fi

scratch=$(mktemp -d ./.melian-bootstrap.XXXXXXXX)
trap 'rm -rf "$scratch"' EXIT

install_archive() {
  destination=$scratch/$1
  url=$2
  digest=$3
  archive=$scratch/package.tgz
  if [ -n "${MELIAN_ARCHIVES:-}" ]; then
    cached=$MELIAN_ARCHIVES/$digest.tgz
    if [ ! -f "$cached" ] || [ -L "$cached" ]; then
      echo 'Expected a regular cached archive' >&2
      exit 13
    fi
    # Verify and extract the same private copy even if the cache changes.
    cat <"$cached" >"$archive"
  else
    /usr/bin/curl -q --proto '=https' --fail --silent --show-error --output "$archive" "$url"
  fi
  if [ "$(/usr/bin/shasum -a 512 "$archive" | cut -d ' ' -f 1)" != "$digest" ]; then
    echo 'Archive integrity mismatch' >&2
    exit 13
  fi
  mkdir -p "$destination"
  /usr/bin/tar -xzf "$archive" -C "$destination" --strip-components 1
}

runtime=node_modules/@oven/bun-darwin-aarch64
install_archive "$runtime" \
  https://registry.npmjs.org/@oven/bun-darwin-aarch64/-/bun-darwin-aarch64-1.3.14.tgz \
  3a68f6d12ba21c13948d4048caab643634942233ad10e27099b8b1fd9c851f805a43a3994da6915884784e31d5cf4c9a7478258ba94b4e2021d6e6ab9ef0f8f4
bun=$scratch/$runtime/bin/bun
export BUN_JSC_useJIT=0
if [ "$("$bun" --version)" != 1.3.14 ]; then
  echo 'Bun version mismatch' >&2
  exit 14
fi

"$bun" --no-install ./tools/bootstrap.ts > "$scratch/packages"
while read -r path url digest; do
  if [ "$#" = 1 ] && [ "$1" = --filter ] && [ -n "${MELIAN_ARCHIVES:-}" ]; then
    case "$path" in
      node_modules/@types/bun|node_modules/@types/node|node_modules/bun-types|node_modules/undici-types|node_modules/typescript|node_modules/zod) ;;
      *) continue ;;
    esac
  fi
  install_archive "$path" "$url" "$digest"
done < "$scratch/packages"

if [ -e node_modules ] || [ -L node_modules ]; then
  if [ -L node_modules ] || [ ! -d node_modules ] ||
    ! find node_modules ! -type d ! -type f -print >"$scratch/unsafe" ||
    [ -s "$scratch/unsafe" ] ||
    [ ! -x "$runtime/bin/bun" ] ||
    ! diff -qr "$scratch/node_modules" node_modules >/dev/null; then
    echo 'Existing node_modules differs from the frozen installation' >&2
    exit 15
  fi
else
  mv "$scratch/node_modules" node_modules
fi
