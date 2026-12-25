#!/bin/bash
# Tests deploy/install.sh as root in a private mount namespace: no file on this machine changes. It uses port 8787
# while it runs. systemctl is a stand-in that runs the real service process as the real service user.
# Run: sudo service/test/install.sh   (TRACE=1 shows the first install step by step)
set -euo pipefail
app=$(cd "$(dirname "$0")/../.." && pwd)
# Everything below covers /etc, /opt, /var/lib and /usr/local/bin with test folders, so it may only happen in a mount
# namespace that the calling process isn't in. The kernel is asked, not a variable or an argument.
apart() { [ -n "$(readlink /proc/$PPID/ns/mnt)" ] && [ "$(readlink /proc/self/ns/mnt)" != "$(readlink /proc/$PPID/ns/mnt)" ]; }
apart || exec unshare -m --propagation private "$0"
apart || { echo "Not in a private mount namespace: stopping."; exit 1; }
! (exec 3<>/dev/tcp/127.0.0.1/8787) 2>/dev/null || { echo 'Port 8787 is in use.'; exit 1; }
w=$(mktemp -d /dev/shm/fdm-install.XXXXXX); mount -t tmpfs tmpfs "$w"
chmod 755 "$w"; (umask 022; mkdir -p "$w/etc" "$w/opt" "$w/lib" "$w/bin" "$w/usrlocal"); (cd /etc && cp -a --parents passwd group login.defs nsswitch.conf ssl/openssl.cnf pam.d security ld.so.cache alternatives hosts "$w/etc/"); mkdir -p "$w/etc/systemd/system"; mount --bind "$w/etc" /etc; mount --bind "$w/opt" /opt; mount --bind "$w/lib" /var/lib
cp -a /usr/local/bin/. "$w/usrlocal/" 2>/dev/null || true; mount --bind "$w/usrlocal" /usr/local/bin
cat > "$w/bin/systemctl" <<'S'
#!/bin/bash
pid=/etc/fdm-test.pid
case "$1" in
  start) set -a; . /etc/front-door-monitor.env; set +a; STATE_DIRECTORY=/var/lib/front-door-monitor setsid runuser -u front-door-monitor -- node /opt/front-door-monitor/current/service/main.mjs serve >/etc/fdm-test.log 2>&1 & echo $! > $pid;;
  stop) [ -f $pid ] && { pkill -TERM -s "$(cat $pid)" || true; for _ in $(seq 50); do pgrep -s "$(cat $pid)" >/dev/null || break; sleep .1; done; rm -f $pid; } || true;;
esac
S
printf '#!/bin/sh\ntail -5 /etc/fdm-test.log\n' > "$w/bin/journalctl"; printf '#!/bin/sh\nexit 1\n' > "$w/bin/tailscale"; chmod +x "$w/bin/"*
export PATH="$w/bin:$PATH"; trap 'systemctl stop; cd /; umount -l "$w" && rmdir "$w"' EXIT
umask 077; src="$w/src"; mkdir "$src"; cp -R "$app/service" "$app/web" "$src/"; inst="$src/service/deploy/install.sh"
ok() { echo "ok   $1"; }; fail() { echo "FAIL $1"; exit 1; }
health() { node -e 'fetch("http://127.0.0.1:8787/health").then(r=>r.json()).then(j=>console.log(j.version),()=>console.log("down"))'; }

if [ -n "${TRACE:-}" ]; then bash -x "$inst"; else "$inst" >"$w/out" 2>&1; fi || { cat "$w/out" /etc/fdm-test.log 2>/dev/null; fail install; }
{ [ "$(health)" = 1.0.0 ]; } && ok "installs and answers, also from a shell with a strict umask" || fail "installs and answers, also from a shell with a strict umask"
{ grep -qx 'FRONT_DOOR_LISTEN=127.0.0.1:8787' /etc/front-door-monitor.env; } && ok "without a VPN it listens on this machine only" || fail "without a VPN it listens on this machine only"
key=$(front-door-monitor access add Tester --configure | head -1); front-door-monitor import "$src/service/deploy/site.example.json" >/dev/null
{ [ "$(stat -c %U /var/lib/front-door-monitor/monitor.db)" = front-door-monitor ] && [ "$(stat -c %a /var/lib/front-door-monitor)" = 700 ]; } && ok "data belongs to the service alone" || fail "data belongs to the service alone"
sed -i "s/^export const VERSION = .*/export const VERSION = '1.0.1';/" "$src/service/lib/ops.mjs"
{ "$inst" >/dev/null 2>&1; [ "$(health)" = 1.0.1 ]; } && ok "updates" || fail "updates"
cams() { node -e 'fetch("http://127.0.0.1:8787/v1/cameras",{headers:{authorization:"Bearer "+process.argv[1]}}).then(r=>r.json()).then(j=>console.log(j.cameras.length))' "$key"; }
{ [ "$(cams)" = 1 ]; } && ok "keeps settings and keys" || fail "keeps settings and keys"
sed -i "s/^export const VERSION = .*/export const VERSION = '1.0.2';/" "$src/service/lib/ops.mjs"; sed -i 's/^const MIGRATIONS = \[`/const MIGRATIONS = [`CREATE TABLE broken (x);`, `/; s/for (let v = from;/if (from) db.exec("PRAGMA user_version = 9"); if (from) throw new Error("bad update"); for (let v = from;/' "$src/service/lib/db.mjs"
if "$inst" >"$w/out" 2>&1; then fail "a broken update reported success"; fi
{ grep -q 'bad update' "$w/out" && [ "$(health)" = 1.0.1 ] && [ "$(cams)" = 1 ]; } && ok "a broken update that spoils the database is undone" || fail "a broken update that spoils the database is undone"
{ "$inst" rollback >/dev/null 2>&1; [ "$(health)" = 1.0.0 ] && [ "$(cams)" = 1 ]; } && ok "goes back by hand" || fail "goes back by hand"
{ [ "$(ls /opt/front-door-monitor/releases | wc -l)" = 2 ]; } && ok "keeps two versions" || fail "keeps two versions"
