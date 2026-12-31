#!/bin/bash
# Sets a freshly published weir package up and opens it, in one transaction signed by the active
# Sui CLI address. After this, code, markets and upgrades can only change with the public wait.
#   setup.sh <package> <config> <admin cap> <upgrade cap> <wait in ms> <pcr0> <pcr1> <pcr2>
# Pyth feeds, pool and currency are the ones in shared/chain.ts and move/suitg/README.md.
set -euo pipefail
[ $# = 8 ] || { sed -n '2,6p' "$0"; exit 1; }
PKG=$1 CONFIG=$2 ADMIN=$3 UPGRADE=$4 WAIT=$5
bytes() { local h=${1#0x} out=; for ((i = 0; i < ${#h}; i += 2)); do out+="0x${h:i:2}u8,"; done; echo "vector[${out%,}]"; }
DEEP=0x36dbef866a1d62bf7328989a10fb2f07d769f4ee587c0de4a0a256e57e0a58a8::deep::DEEP
POOL=0x48c95963e9eac37a316b7ae04a0deb761bcdcc2b67912374d6036e7f0e9bae9f
CURRENCY=0xbf1b77e244f649c736a44898585cc8ac939fbb0bbdf1d8d2a183978cc312e613
DEEP_USD=0x29bdd5248234e33bd93d3b81100b5fa32eaa5997843847e2c2cb16d7c6d9f7ff
SUI_USD=0x23d7315113f5b1d3ba7a83604c44b94d79f4fd69af77f804fc7f920a6dc65744
# 50% slippage: testnet's DEEP pool is far from the real price (move/suitg/README.md). Mainnet needs 1-2%.
sui client ptb \
  --move-call "$PKG::trade::set_delay" "@$CONFIG" "@$ADMIN" "$WAIT" \
  --move-call "$PKG::trade::list_market" "<$DEEP>" "@$CONFIG" "@$ADMIN" "@$POOL" "@$CURRENCY" "$(bytes $DEEP_USD)" "$(bytes $SUI_USD)" 5000 @0x6 \
  --move-call "$PKG::trade::approve_code" "@$CONFIG" "@$ADMIN" "$(bytes $6)" "$(bytes $7)" "$(bytes $8)" @0x6 \
  --move-call "$PKG::trade::lock_upgrades" "@$CONFIG" "@$ADMIN" "@$UPGRADE" \
  --move-call "$PKG::trade::open" "@$CONFIG" "@$ADMIN" \
  --json
