#!/bin/bash
# Installs or updates Front Door Monitor on a Linux machine with systemd. Run it from a checkout of this repository:
#   sudo portals/front-door-monitor/service/deploy/install.sh            install, or update to this checkout
#   sudo portals/front-door-monitor/service/deploy/install.sh rollback   go back to the version before
# An update keeps settings and history. If the new version doesn't answer within 30 seconds, the old one comes back
# together with the database as it was.
set -euo pipefail
umask 022 # the service's own user has to be able to read the program, whatever the caller's umask is
BASE=/opt/front-door-monitor STATE=/var/lib/front-door-monitor ENV=/etc/front-door-monitor.env NAME=front-door-monitor
here=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
die() { echo "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "Run this with sudo."
command -v systemctl >/dev/null || die "This needs systemd."

port() { sed -n 's/^FRONT_DOOR_LISTEN=[^,]*:\([0-9]*\).*/\1/p' "$ENV" | head -1; }
healthy() { for _ in $(seq 30); do node -e 'fetch(`http://127.0.0.1:${process.argv[1]}/health`).then(r=>r.json()).then(j=>process.exit(j.version===process.argv[2]?0:1),()=>process.exit(1))' "$(port)" "$1" && return 0; sleep 1; done; return 1; }
version() { sed -n "s/^export const VERSION = '\(.*\)';/\1/p" "$1/service/lib/ops.mjs"; }
point() { ln -sfn "$1" "$BASE/next" && mv -T "$BASE/next" "$BASE/current"; }
restore() { # <release> <database copy, or nothing>
  systemctl stop $NAME; point "$1"
  if [ -n "${2:-}" ] && [ -f "$2" ]; then rm -f $STATE/monitor.db-wal $STATE/monitor.db-shm; install -o $NAME -g $NAME -m 600 "$2" $STATE/monitor.db; fi
  systemctl start $NAME
}

if [ "${1:-}" = rollback ]; then
  [ -L $BASE/previous ] || die "There is no earlier version."
  old=$(readlink -f $BASE/previous) now=$(readlink -f $BASE/current)
  echo "Going back to $(basename "$old"). Events since the update are lost if the database had changed format."
  # The older version refuses a newer database, so its own copy is used only when it has to be.
  restore "$old"; if ! healthy "$(version "$old")"; then restore "$old" "$old/monitor.db.after"; healthy "$(version "$old")" || die "The earlier version doesn't start either: journalctl -u $NAME"; fi
  ln -sfn "$now" $BASE/previous; echo "Running $(basename "$old")"; exit 0
fi

node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' 2>/dev/null || die "Node.js 22.13 or newer is needed (https://nodejs.org, or your distribution's nodejs package)."
case "$(command -v node)" in /usr/bin/*|/usr/local/bin/*) ;; *) die "Install Node.js for the whole system (/usr/bin or /usr/local/bin); the service can't use $(command -v node).";; esac
command -v ffmpeg >/dev/null || die "ffmpeg is needed: sudo apt install ffmpeg"
[ -f "$here/web/index.html" ] || die "web/index.html is missing: node $here/package/build.mjs"

id $NAME >/dev/null 2>&1 || useradd --system --home-dir $STATE --shell /usr/sbin/nologin $NAME
install -d -o $NAME -g $NAME -m 700 $STATE; install -d -m 755 $BASE/releases
if [ ! -f $ENV ]; then
  # This machine, and its VPN address when it has one. Not the open network: the page is plain http, which the VPN encrypts.
  vpn=$(tailscale ip -4 2>/dev/null | head -1 || true)
  echo "FRONT_DOOR_LISTEN=127.0.0.1:8787${vpn:+,$vpn:8787}" > $ENV; chmod 644 $ENV
fi

v=$(version "$here"); [ -n "$v" ] || die "Can't read the version."
new="$BASE/releases/$v-$(date -u +%Y%m%d%H%M%S)"
mkdir -p "$new/web"; cp -R "$here/service" "$new/"; rm -rf "$new/service/test"; cp "$here/web/index.html" "$new/web/"; chmod -R a+rX,go-w "$new"
install -m 755 "$here/service/deploy/front-door-monitor" /usr/local/bin/front-door-monitor
install -m 644 "$here/service/deploy/front-door-monitor.service" /etc/systemd/system/
systemctl daemon-reload

old=; [ ! -L $BASE/current ] || old=$(readlink -f $BASE/current)
systemctl stop $NAME 2>/dev/null || true
if [ -n "$old" ] && [ -f $STATE/monitor.db ]; then
  node --disable-warning=ExperimentalWarning -e 'const {DatabaseSync}=require("node:sqlite"); const d=new DatabaseSync(process.argv[1]); d.exec("PRAGMA wal_checkpoint(TRUNCATE)"); d.close()' $STATE/monitor.db
  install -m 600 $STATE/monitor.db "$old/monitor.db.after"
  chown $NAME:$NAME $STATE/monitor.db*
fi
point "$new"; systemctl enable $NAME >/dev/null 2>&1; systemctl start $NAME
if ! healthy "$v"; then
  echo "Version $v doesn't answer. Its last messages:" >&2; journalctl -u $NAME -n 20 --no-pager >&2 || true
  if [ -n "$old" ]; then restore "$old" "$old/monitor.db.after"; rm -rf "$new"; die "The earlier version is running again."; fi
  die "Fix the cause and run this again."
fi
[ -z "$old" ] || ln -sfn "$old" $BASE/previous
# Keep the running version and the one before it.
for r in $BASE/releases/*; do [ "$r" = "$new" ] || [ "$r" = "$old" ] || rm -rf "$r"; done
echo "Front Door Monitor $v is running. Addresses: $(sed -n 's/^FRONT_DOOR_LISTEN=//p' $ENV)"
[ -n "$old" ] || echo "Next: front-door-monitor access add <name> --configure"
