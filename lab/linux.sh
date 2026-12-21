#!/bin/bash
# Start only as an ordinary user. The guest gets a new private /tmp, loopback,
# PID namespace, X server, clipboard, HOME and D-Bus for each version.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
if [ "$#" -eq 0 ]; then
    test "$(id -u)" -ne 0
    for version in initial updated rollback; do
        timeout 115 env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME=/tmp/nm XDG_RUNTIME_DIR=/tmp/nm/xdg \
          unshare -Urnpf --mount-proc --kill-child bash lab/linux.sh "$version"
    done
    exit
fi
test "$$" = 1 && test "$HOME" = /tmp/nm || exit 1
mount -t tmpfs -o size=1500M tmpfs /tmp
mkdir -m 1777 /tmp/.X11-unix
mkdir -m 700 -p "$XDG_RUNTIME_DIR"
ip link set lo up
export XDG_CONFIG_HOME=$HOME/.config XDG_DATA_HOME=$HOME/.local/share XDG_CACHE_HOME=$HOME/.cache
export GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1
python3 - "$HOME" <<'PY'
from pathlib import Path
import hashlib,json,sys,subprocess
for name,(_,sha) in json.loads(Path('lab/assets.json').read_text())['linux'].items():
    path=Path('diagnostics/research') / name
    if hashlib.sha256(path.read_bytes()).hexdigest()!=sha: raise ValueError(name)
    subprocess.run(['dpkg-deb','-x',str(path),sys.argv[1]],check=True)
PY
export PATH="$HOME/usr/bin:$PATH" LD_LIBRARY_PATH="$HOME/usr/lib/x86_64-linux-gnu"
gcc -pthread -O2 -Wall -Wextra lab/witness.c -o "$HOME/witness"
cp -r diagnostics/guest "$HOME/"
exec dbus-run-session -- bash lab/desktop-test.sh "$1"
