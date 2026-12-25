#!/usr/bin/env bash
# Installs or updates the Kitchen Cleaning Monitor on a Linux computer with systemd.
#   sudo service/deploy/install.sh [listen address:port ...]     default 127.0.0.1:8788
#   sudo service/deploy/install.sh --rollback                    back to the version before
# Settings, history and pictures live in /var/lib/kitchen-cleaning-monitor and are never touched.
# ROOT=<folder> installs into that folder without users or systemd, to look at the result.
set -euo pipefail
root=${ROOT:-} name=kitchen-cleaning-monitor
app=$root/opt/$name bin=$root/usr/local/bin/kitchen-monitor unit=$root/etc/systemd/system/$name.service env=$root/etc/$name.env
say() { printf '%s\n' "$*"; }; die() { say "$*" >&2; exit 1; }
[ -n "$root" ] || [ "$(id -u)" = 0 ] || die 'Run this with sudo.'
restart() { [ -n "$root" ] || { systemctl daemon-reload; systemctl enable --quiet $name; systemctl restart $name; }; }

if [ "${1:-}" = --rollback ]; then
  [ -L "$app/previous" ] || die 'There is no earlier version to go back to.'
  now=$(readlink "$app/current") before=$(readlink "$app/previous")
  ln -sfn "$before" "$app/current"; ln -sfn "$now" "$app/previous"; restart; say "Back on $before."; exit 0
fi

command -v node >/dev/null || die 'Node.js 22.13 or newer is needed, and must be on the system path (/usr/bin or /usr/local/bin).'
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' || die "Node.js 22.13 or newer is needed; this is $(node -v)."
command -v ffmpeg >/dev/null || die 'ffmpeg is needed: apt install ffmpeg'

here=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
version=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1])).version' "$here/package/applet.json")
dest="$version-$(date +%Y%m%d%H%M%S)"
install -d -m 755 "$app" "$app/$dest" "$app/$dest/service" "$(dirname "$bin")" "$(dirname "$unit")"
cp -R "$here/service/main.mjs" "$here/service/lib" "$app/$dest/service/"; cp -R "$here/web" "$here/README.md" "$app/$dest/"
chmod -R u=rwX,go=rX "$app/$dest"
[ -L "$app/current" ] && ln -sfn "$(readlink "$app/current")" "$app/previous"
ln -sfn "$dest" "$app/current"

if [ $# -gt 0 ]; then listen=$(IFS=,; say "$*"); say "KITCHEN_LISTEN=$listen" > "$env"; chmod 644 "$env"; fi
[ -n "$root" ] || id kitchen-monitor >/dev/null 2>&1 || useradd --system --home-dir /nonexistent --shell /usr/sbin/nologin kitchen-monitor
install -m 644 "$here/service/deploy/$name.service" "$unit"
cat > "$bin" <<'W'
#!/bin/sh
# Runs a command as the monitor's own user, on its own data.
exec sudo -u kitchen-monitor env STATE_DIRECTORY=/var/lib/kitchen-cleaning-monitor node /opt/kitchen-cleaning-monitor/current/service/main.mjs "$@"
W
chmod 755 "$bin"; restart
# Keeps this version, the one before it, and nothing older.
for d in "$app"/*-*; do [ -d "$d" ] && [ ! -L "$d" ] || continue; b=$(basename "$d"); [ "$b" = "$dest" ] || [ "$b" = "$(readlink "$app/previous" 2>/dev/null || true)" ] || rm -rf -- "$d"; done
say "Kitchen Cleaning Monitor $version is installed$([ -n "$root" ] || say ' and running')."
say 'Next: sudo kitchen-monitor access add <name> --configure, then open the page and enter the key.'
