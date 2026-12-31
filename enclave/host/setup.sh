#!/bin/bash
# Gets a fresh Amazon Linux 2023 arm64 machine (m6g.large, enclaves enabled) ready to run the
# sealed image. Run as root, with weir.eif next to this script and the four settings in
# /etc/weir/settings.json (root only). The machine only carries encrypted bytes: see docs/ENCLAVE.md.
#   DB_HOST=api.<region>.aws.neon.tech ./setup.sh
set -euo pipefail
cd "$(dirname "$0")"
[[ "${DB_HOST:-}" =~ ^api\.[a-z0-9.-]+\.neon\.tech$ ]] || { echo "Set DB_HOST"; exit 1; }
[ -f weir.eif ] && [ -f /etc/weir/settings.json ] || { echo "weir.eif or /etc/weir/settings.json is missing"; exit 1; }
chown root:root /etc/weir/settings.json && chmod 600 /etc/weir/settings.json

dnf install -y aws-nitro-enclaves-cli socat
install -m 644 weir.eif /etc/weir/weir.eif
cat > /etc/nitro_enclaves/allocator.yaml <<Y
---
memory_mib: 3072
cpu_count: 1
Y
# The only four places the enclave can reach through this machine.
{
	echo "allowlist:"
	for h in api.telegram.org fullnode.testnet.sui.io graphql.testnet.sui.io "$DB_HOST"; do echo "- {address: $h, port: 443}"; done
} > /etc/weir/allowlist.yaml

unit() { printf '[Unit]\nAfter=network-online.target nitro-enclaves-allocator.service\nWants=network-online.target\n[Service]\nRestart=always\nRestartSec=2\nExecStart=%s\n%s\n[Install]\nWantedBy=multi-user.target\n' "$2" "${3:-}" > "/etc/systemd/system/$1.service"; }
port=8001
for h in api.telegram.org fullnode.testnet.sui.io graphql.testnet.sui.io "$DB_HOST"; do
	unit "weir-out-$port" "/usr/bin/vsock-proxy $port $h 443 --config /etc/weir/allowlist.yaml"
	port=$((port + 1))
done
unit weir-settings "/usr/bin/socat -U VSOCK-LISTEN:7000,reuseaddr,fork OPEN:/etc/weir/settings.json,rdonly"
unit weir-log "/usr/bin/socat -u VSOCK-LISTEN:7001,reuseaddr,fork STDOUT"
install -m 755 run.sh /usr/local/bin/weir-run
unit weir "/usr/local/bin/weir-run"

systemctl daemon-reload
systemctl enable --now nitro-enclaves-allocator weir-out-800{1,2,3,4} weir-settings weir-log weir
echo "Started. Watch it with: journalctl -fu weir-log -u weir"
