#!/bin/sh
set -eu

scratch=$(mktemp -d "${RUNNER_TEMP:-/private/tmp}/promotion.XXXXXXXX")
scratch=$(cd "$scratch" && pwd -P)
trap 'rm -rf "$scratch"' EXIT
private=$scratch/home
mkdir "$private"
: > "$scratch/probe"

/usr/bin/env -i HOME="$private" TMPDIR="$private" PATH=/usr/bin:/bin \
  MELIAN_DESTINATION="${MELIAN_DESTINATION-}" MELIAN_APPROVAL="${MELIAN_APPROVAL-}" \
  MELIAN_CANDIDATE="${MELIAN_CANDIDATE-}" MELIAN_PREVIOUS="${MELIAN_PREVIOUS-}" MELIAN_SCENARIO="${MELIAN_SCENARIO-healthy}" \
  /usr/bin/sandbox-exec -D ROOT="$private" -p '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath (param "ROOT")) (literal "/dev/null"))' \
  /bin/sh -eu -s "$scratch/probe" <<'ISOLATED'
# A missing file or refused connection would not demonstrate isolation.
/usr/bin/perl -MSocket -MErrno=EPERM -MFcntl=O_WRONLY -e '
  sysopen(my $probe, $ARGV[0], O_WRONLY) and exit 2;
  exit 2 unless $! == EPERM;
  socket(my $s, AF_INET, SOCK_STREAM, 0) or exit 2;
  connect($s, sockaddr_in(1, inet_aton("127.0.0.1"))) and exit 2;
  exit($! == EPERM ? 0 : 2);
' "$1" || { echo "promotion isolation unverified" >&2; exit 2; }
exec ./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install --no-env-file ./tools/ci/promotion.ts
ISOLATED
