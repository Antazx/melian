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
# This covers internal modules too, including the compiler behind the tsc shim.
expected=bfbc9113727fcbbe37e4bb800bead6c89e2ee09e180a1c39618f9ae8d36337d8
inventory=$(find node_modules -type f | LC_ALL=C sort | /usr/bin/shasum -a 256)
[ "${inventory%% *}" = "$expected" ] || infra 'incomplete or unexpected package files, run /bin/sh ./bootstrap.sh in a clean clone'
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
"$1" --no-install run check:fast
OFFLINE
[ -f "$home/probe" ] || infra 'cannot verify network isolation on this machine'
exit "$rc"
