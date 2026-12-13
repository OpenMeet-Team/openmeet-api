#!/bin/sh
# dnsmasq for the sealed test network. Every name under $SG_DOMAIN answers $SG_GATEWAY's
# address; nothing else is answered and no other server is asked. Docker's embedded DNS answers
# the compose service names first and asks this only for names it does not know.
# The gateway's address changes when it is recreated, so it is looked up again every few
# seconds. This script never exits while dnsmasq can be restarted: the API shares this
# container's network namespace and would lose its network with it.
set -eu
: "${SG_DOMAIN:?}"
: "${SG_GATEWAY:=sg-gateway}"
ip_of_gateway() { getent hosts "${SG_GATEWAY}" | awk 'NR == 1 { print $1 }'; }
start() {
  dnsmasq -k --no-resolv --no-hosts \
    --local="/${SG_DOMAIN}/" --address="/${SG_DOMAIN}/$1" &
  pid=$!
}
trap 'kill "${pid:-0}" 2>/dev/null; exit 0' TERM INT
ip=""
until [ -n "${ip}" ]; do
  ip=$(ip_of_gateway || true)
  [ -n "${ip}" ] || sleep 1
done
start "${ip}"
while sleep 5; do
  now=$(ip_of_gateway || true)
  if [ -n "${now}" ] && [ "${now}" != "${ip}" ]; then
    kill "${pid}" 2>/dev/null || true
    wait "${pid}" 2>/dev/null || true
    ip="${now}"
    start "${ip}"
  elif ! kill -0 "${pid}" 2>/dev/null; then
    echo "names.sh: dnsmasq exited; starting it again" >&2
    wait "${pid}" 2>/dev/null || true
    start "${ip}"
  fi
done
