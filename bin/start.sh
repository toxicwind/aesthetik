#!/bin/sh
# aesthetik daemon launcher (pitchfork-owned). Foreground exec so pitchfork
# supervises the real process. No --watch: it restart-loops on symlinked
# local deps (@flux/fluxling via file:); pitchfork restart is the deploy path.
cd /home/toxic/pens/dedicated/product/aesthetik
# HYPER-NSS-CENSUS (2026-12-12): host systemd-resolved wedged (PID1 D-state);
# NSS resolve module hangs external DNS ~120s. aesthetik live-mint fetches
# arbitrary source URLs at runtime (render.ts fetch) — run in user+mount ns
# with fake nsswitch (files dns) + resolv.conf (1.1.1.1). Remove when PID1 recovers.
mkdir -p /tmp/hyper-fakeetc
printf 'hosts: files dns\npasswd: files\ngroup: files\n' > /tmp/hyper-fakeetc/nsswitch.conf
printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\noptions timeout:3 attempts:2\n' > /tmp/hyper-fakeetc/resolv.conf
exec unshare -Urm bash -c 'mount --bind /tmp/hyper-fakeetc/nsswitch.conf /etc/nsswitch.conf && mount --bind /tmp/hyper-fakeetc/resolv.conf /etc/resolv.conf && exec "$@"' hyper-nss bun run src/index.ts
