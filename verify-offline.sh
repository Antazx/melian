#!/bin/sh
set -eu

infra() {
  echo "infrastructure: $1" >&2
  exit 2
}

# Bun and its child processes can load dotenv files even with an empty environment.
for file in .env .env.* tools/.env tools/.env.*; do
  case "$file" in .env.example|tools/.env.example) continue ;; esac
  if [ -e "$file" ] || [ -L "$file" ]; then
    infra 'use a clean checkout without local dotenv files'
  fi
done

bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
[ -x "$bun" ] || infra 'missing Bun, run /bin/sh ./bootstrap.sh first'
for asset in prettier/bin/prettier.cjs eslint/bin/eslint.js typescript/lib/tsc.js \
  knip/bin/knip-bun.js typescript-eslint/package.json zod/package.json @types/bun/package.json
do
  [ -r "node_modules/$asset" ] || infra "missing $asset, provision a clean tree with /bin/sh ./bootstrap.sh"
done
[ -x /usr/bin/sandbox-exec ] || infra 'requires sandbox-exec on macOS ARM64'

home=$(mktemp -d /private/tmp/melian-offline.XXXXXXXX) || infra 'cannot create temporary home'
trap 'rm -rf "$home"' EXIT
profile='(version 1)
  (allow default)
  (deny network*)'

# A refused port or timeout would not demonstrate that the OS blocked connect.
rc=0
/usr/bin/env -i HOME="$home" TMPDIR="$home" PATH=/usr/bin:/bin \
  GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 BUN_CONFIG_NO_INSTALL=1 \
  /usr/bin/sandbox-exec -p "$profile" \
  /bin/sh -eu -s "$bun" <<'OFFLINE' || rc=$?
/usr/bin/perl -MSocket -MErrno=EPERM -e '
  socket(my $s, AF_INET, SOCK_STREAM, 0) or exit 2;
  connect($s, sockaddr_in(1, inet_aton("127.0.0.1"))) and exit 2;
  exit($! == EPERM ? 0 : 2);
'
echo 'offline: TCP connect denied (EPERM), external evidence unavailable'
echo ready > "$HOME/probe"
"$1" --no-install ./tools/bootstrap.ts > "$HOME/packages" || {
  echo 'infrastructure: check the frozen installation with /bin/sh ./bootstrap.sh' >&2
  exit 2
}
while read -r directory url digest; do
  if [ ! -f "$directory/package.json" ]; then
    echo 'infrastructure: incomplete package tree, run /bin/sh ./bootstrap.sh in a clean clone' >&2
    exit 2
  fi
done < "$HOME/packages"
"$1" --no-install run check:fast
OFFLINE
[ -f "$home/probe" ] || infra 'cannot verify network isolation on this machine'
exit "$rc"
