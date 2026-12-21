#!/bin/sh
# Guest only. No host interfaces or persistent root filesystem.
set -eu
[ -f /mnt/files/openclash-initial.yaml ] && [ -f /etc/openwrt_release ] || exit 1
cd /tmp
mkdir -p /etc/openclash/config /etc/openclash/core /tmp/feed
cat /etc/openwrt_version
ruby -ryaml -e 'puts "Ruby " + RUBY_VERSION'
ln -sf /mnt/files/mihomo /etc/openclash/clash
/etc/openclash/clash -v
uci set openclash.nm=config_subscribe
uci set openclash.nm.enabled=1
uci set openclash.nm.name=lab
uci set openclash.nm.sub_convert=0
uci set openclash.nm.address='http://127.0.0.1:18905/lab.yaml'
uci commit openclash
/mnt/files/witness >trace &
sleep 1
traffic(){
 curl --noproxy '' -fsSi -m 4 -x http://127.0.0.1:17890 http://127.0.0.1:18904/traffic 2>/dev/null | grep -i 'X-Test-Route: ' | tr -d '\r'
}
expect(){
 route=$(traffic)
 echo "NM_EXPECT $1 $route"
 echo "$route" | grep -q "f$1/b1"
}
for version in initial updated rollback; do
 cp "/mnt/files/openclash-$version.yaml" feed/lab.yaml
 echo "NM_SUBSCRIBE $version"
 /bin/bash /usr/share/openclash/openclash.sh lab norestart || { tail /tmp/openclash.log; exit 1; }
 tail -5 /tmp/openclash.log
 cmp feed/lab.yaml /etc/openclash/config/lab.yaml || exit 1
 { echo 'mixed-port: 17890'; cat /etc/openclash/config/lab.yaml; } > lab.yml
 /etc/openclash/clash -d /tmp -f /tmp/lab.yml >core.log 2>&1 &
 core=$!
 sleep 2
 if [ "$version" = initial ]; then
  expect 1
  touch down1
  sleep 7
  expect 2
  touch down2
  test -z "$(traffic)"
  grep -q 'NM_REJECT f2' trace
  echo NM_ALL_DOWN
  rm down2
 elif [ "$version" = updated ]; then
  expect 2
  rm down1
 else
  expect 1
 fi
 kill "$core"
 wait "$core" || true
done
cat trace
if grep -qE 'BYPASS|UNEXPECTED' trace; then exit 1; fi
echo NM_ROUTER_PASS
