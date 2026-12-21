#!/bin/bash
set -euo pipefail
trap 'echo "NM_FAIL at $LINENO"' ERR
test "$HOME" = /tmp/nm && test -x "$HOME/witness" && test "$(ip -o link show | cut -d: -f2 | xargs)" = lo || exit 1
cd "$HOME"
version=$1
case "$version" in
    initial|rollback) expected=f1/b1 ;;
    updated) expected=f2/b1 ;;
    *) exit 1 ;;
esac
echo NM_DESKTOP "$version"
Xvfb -displayfd 3 3>display -screen 0 1280x900x24 -nolisten tcp >x.log 2>&1 &
sleep 1
export DISPLAY=:$(cat display)
xdotool getdisplaygeometry
./witness >trace &
click_at(){ xdotool mousemove "$1" "$2" click 1; sleep .8; }
request(){
    curl -q --noproxy '' -si -m 5 "$@" http://127.0.0.1:18904/traffic | tr -d '\r' | grep -i '^X-Test-Route: ' || true
}
exercise(){
    local route
    route=$(request "$@")
    echo "$route"
    grep -qi "^X-Test-Route: $expected$" <<<"$route"
    if [ "$version" = initial ]; then
        touch down1 down2
        test -z "$(request "$@")"
        grep -q 'NM_REJECT f1' trace
        echo NM_ALL_DOWN
        rm down1 down2
    fi
}
echo 'synthetic' | gnome-keyring-daemon --unlock --components=secrets >/dev/null
mkdir feed
cp "guest/clashmi-$version.yaml" feed/lab.yaml
./opt/clashmi/clashmi 'clashmi://install-config?url=http%3A%2F%2F127.0.0.1%3A18905%2Flab.yaml' >cm.log 2>&1 &
mi=$!
sleep 9
click_at 752 525
click_at 815 114
sleep 3
grep -q NM_DOWNLOAD trace
cmp feed/lab.yaml .local/share/com.nebula.clashmi/profiles/*.yaml
echo NM_CLASHMI_IMPORT
kill "$mi"
wait "$mi" || true

sing-box version | head -1
python3 - "$version" <<'PY'
import json,sys
doc=json.load(open('guest/singbox-'+sys.argv[1]+'.json'))
doc['inbounds']=[dict(type='http',listen='127.0.0.1',listen_port=17890)]
json.dump(doc,open('sb.json','w'))
PY
sing-box check -c "guest/singbox-$version.json"
sing-box run -c sb.json >sb.log 2>&1 &
sb=$!
sleep 1
exercise -x http://127.0.0.1:17890
kill "$sb"
wait "$sb" || true

./opt/v2rayN/bin/xray/xray version | head -1
./opt/v2rayN/v2rayN >vn.log 2>&1 &
sleep 8
python3 - "guest/v2rayn-$version.json" <<'PY' &
import gi,sys
gi.require_version('Gtk','3.0')
from gi.repository import Gtk,Gdk
clip=Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
clip.set_text(open(sys.argv[1]).read(),-1)
Gtk.main()
PY
sleep 1
xdotool search --name "v2rayN -" windowfocus
click_at 208 283
xdotool key ctrl+v
sleep 3
click_at 159 200
xdotool key Return
sleep 1
click_at 523 77
sleep 5
exercise --socks5-hostname 127.0.0.1:10808
grep -E 'NM_TRAFFIC|NM_DOWNLOAD|NM_BYPASS|NM_UNEXPECTED' trace
echo "NM_EXTERNAL_BLOCKED $(grep -c NM_BLOCKED_EXTERNAL trace || :)"
if grep -qE 'BYPASS|UNEXPECTED' trace; then exit 1; fi
echo NM_DESKTOP_PASS "$version"
