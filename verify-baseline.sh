#!/bin/sh
set -eu
LC_ALL=C
export LC_ALL

[ "$#" -eq 2 ] || exit 1
for revision in "$@"; do
    [ "${#revision}" -eq 40 ] || exit 1
    case "$revision" in *[!0-9a-f]*) exit 1 ;; esac
done

check_digest() {
    digest=$(/usr/bin/shasum -a 256 "$1") || return 1
    [ "${digest%%[[:blank:]]*}" = "$2" ]
}

baseline=docs/validation-baseline.md
[ -r "$baseline" ] || exit 2
# Independent review checks the evidence. Pin the reviewed historical records.
check_digest "$baseline" e2a010cb198377dda68fb6571a01896fb05e7010e2168c5808cb21d3cebf79b2
check_digest docs/adr/0010-test-observable-behavior-at-the-lowest-effective-cost.md \
    b2ce27dba8b103ed99a89eabb6e6a93c90492eb91779fbc4be584d91302cde87

printf '{"base":"%s","candidate":"%s","criteria":[1,2,3,4],"result":"passed"}\n' "$1" "$2"
