#!/bin/bash
# Keeps one enclave running and ends when it does, so systemd starts a new one. Never in debug
# mode: that would zero its fingerprint, and the contract would refuse it.
set -euo pipefail
nitro-cli terminate-enclave --enclave-name weir >/dev/null 2>&1 || true
nitro-cli run-enclave --enclave-name weir --eif-path /etc/weir/weir.eif --cpu-count 1 --memory 3072 --enclave-cid 16
while [[ "$(nitro-cli describe-enclaves)" == *'"EnclaveName": "weir"'* ]]; do sleep 2; done
echo "The enclave ended"
exit 1
