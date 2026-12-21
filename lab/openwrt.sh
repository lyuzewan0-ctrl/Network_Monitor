#!/bin/sh
# Run in WSL2 as a normal user after generating diagnostics/guest.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
src=$root/diagnostics/research
tmp=$(mktemp -d /tmp/nm-router.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir -p disk/overlay disk/files
cp "$root"/diagnostics/guest/openclash-*.yaml disk/files/
cp "$root"/lab/router-test.sh disk/files/
gcc -Wall -Wextra -static -O2 -pthread "$root/lab/witness.c" -o disk/files/witness
# Only staged packages with verified checksums are extracted, including OpenClash.
python3 - "$src" "$root/lab/assets.json" <<'PY'
import json, hashlib, pathlib, sys, tarfile
src=pathlib.Path(sys.argv[1])
files=json.loads(pathlib.Path(sys.argv[2]).read_text())['openwrt']
def unpack(p):
    with tarfile.open(p) as pack:
        with tarfile.open(fileobj=pack.extractfile('./data.tar.gz')) as data:
            for f in data:
                if f.islnk() or f.issym():
                    if f.linkname.startswith('/'): continue
                data.extract(f,'disk/overlay',filter='data')
for name, (_, sha) in files.items():
    path=src/name
    if hashlib.sha256(path.read_bytes()).hexdigest()!=sha.lower(): raise ValueError(name)
    if name.endswith('.ipk'): unpack(path)
PY
gzip -dc "$src"/mihomo-linux-amd64-v1-v1.19.31.gz > disk/files/mihomo
chmod +x disk/files/mihomo
gzip -dc "$src"/openwrt-24.10.5-x86-64-generic-ext4-rootfs.img.gz > root.img
mkfs.ext4 -q -d disk -F lab.img 256M
cat > init <<'SH'
#!/bin/sh
(
mount -t ext4 -o ro /dev/sdb /mnt || exit 1
cp -a /mnt/overlay/. /
sh /mnt/files/router-test.sh
) >/dev/ttyS0 2>&1
echo "NM_ROUTER_END $?" >/dev/ttyS0
poweroff -f
SH
debugfs -w -R 'rm /etc/rc.local' root.img 2>/dev/null
debugfs -w -R 'write init /etc/rc.local' root.img 2>/dev/null
debugfs -w -R 'set_inode_field /etc/rc.local mode 0100755' root.img 2>/dev/null
accel=tcg
if [ -w /dev/kvm ]; then accel=kvm; fi
timeout 180 qemu-system-x86_64 -accel "$accel" -m 768 -smp 2 -display none -serial stdio -monitor none \
 -no-reboot -nic none -snapshot -kernel "$src/openwrt-24.10.5-x86-64-generic-kernel.bin" \
 -append 'root=/dev/sda rootwait console=ttyS0 loglevel=3' \
 -drive file=root.img,format=raw,if=ide -drive file=lab.img,format=raw,if=ide >console 2>&1 || { tail -20 console; exit 1; }
grep -E 'NM_|^OpenWrt|^Ruby |^Mihomo|error|not found|failed|Error' console | uniq -c | tail -45
grep -q '^NM_ROUTER_PASS' console && grep -q 'NM_ROUTER_END 0' console || { tail -35 console; exit 1; }
