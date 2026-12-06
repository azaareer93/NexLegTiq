#!/bin/sh
# The production Caddyfile's admin edge check (D-145, D-274): every spelling of an admin path that Express would route
# (it matches case-insensitively, MVP-179) answers 404 from outside ADMIN_ALLOWED_IPS, and is proxied from inside it.
# Runs the real Caddyfile in the compose file's Caddy image; the upstreams do not exist, so "proxied" shows as 5xx.
# Usage: sh infra/tests/caddy-admin-edge.sh   (needs Docker; CI job "Caddy admin edge")
set -eu
cd "$(dirname "$0")/../.."
image=$(sed -n 's/^ *image: \(caddy:[^ ]*\)$/\1/p' infra/production/compose.yml | head -n 1)
[ -n "$image" ] || { echo "no caddy image in infra/production/compose.yml" >&2; exit 2; }
port=18080
paths='/api/v1/admin /api/v1/admin/ /api/v1/admin/offices /api/v1/ADMIN/offices /api/v1/Admin /api/v1/aDmIn/plans
/api/v1//admin/offices /api/v1/./admin/offices /api/v1/cases/../admin/offices /api/v1/%61dmin/offices
/api/v1/%41DMIN/offices /api/v1/admin%2Foffices'

start() { # $1 = allow-list
  docker rm -f nlq-caddy-test >/dev/null 2>&1 || true
  docker run -d --name nlq-caddy-test -p "127.0.0.1:$port:8080" \
    -e "API_DOMAIN=http://:8080" -e "ADMIN_ALLOWED_IPS=$1" \
    -v "$PWD/infra/production/Caddyfile:/etc/caddy/Caddyfile:ro" "$image" >/dev/null
  i=0
  # Up once it accepts the request: from inside the list Caddy holds a proxied request for lb_try_duration, so a
  # timeout (curl exit 28) counts as up too; only "cannot connect" or an empty reply mean still starting.
  while :; do
    rc=0; curl -s -o /dev/null --max-time 1 "http://127.0.0.1:$port/api/v1/admin" || rc=$?
    [ "$rc" = 0 ] || [ "$rc" = 28 ] && break
    i=$((i + 1)); [ "$i" -lt 30 ] || { docker logs nlq-caddy-test >&2; exit 1; }; sleep 1
  done
}
status() { curl -s -o /dev/null --max-time 30 -w '%{http_code}' --path-as-is "http://127.0.0.1:$port$1" || true; }
check() { # $1 = path, $2 = "404" or "not404"
  got=$(status "$1")
  case "$2:$got" in
    404:404 | not404:[!4]* | not404:4[!0]* | not404:40[!4]) echo "ok   $got $1" ;;
    *) echo "FAIL $got $1 (expected $2)"; failed=1 ;;
  esac
}

failed=0
trap 'docker rm -f nlq-caddy-test >/dev/null 2>&1 || true' EXIT

echo "client outside the allow-list (TEST-NET-1 only):"
start '192.0.2.1/32'
for p in $paths; do check "$p" 404; done
check /api/v1/cases not404 # never blocked at the edge
check /api/v1/administrators not404 # only the admin segment itself

echo "client inside the allow-list:"
start '0.0.0.0/0 ::/0'
# Proxied to the upstreams, which do not exist here: Caddy answers 502/503 after lb_try_duration, but never the 404.
for p in /api/v1/admin/offices /api/v1/ADMIN/offices; do check "$p" not404; done

exit "$failed"
