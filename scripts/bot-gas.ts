import { Transaction } from '@mysten/sui/transactions';
import { botKey, client, holding } from '../server/chain.js';
import { BOT_ADDRESS, SUI, fmt, toUnits } from '../shared/chain.js';
import { NEW_BOT_KEY, fromKeychain } from './keychain.js';

// The bot pays gas from its address balance, so parallel trades never fight over one gas coin.
// This moves SUI from the bot's coins into that balance:   pnpm bot-gas 10

fromKeychain('BOT_SECRET_KEY', NEW_BOT_KEY);
const amount = toUnits(process.argv[2] ?? '', SUI.decimals);
const before = await holding(BOT_ADDRESS, SUI.type);
console.log(`bot ${BOT_ADDRESS}\n  coins ${fmt(before.coins, SUI)}, gas balance ${fmt(before.trading, SUI)}`);
if (!amount) process.exit(0);

const tx = new Transaction();
tx.setSender(BOT_ADDRESS);
const [coin] = tx.splitCoins(tx.gas, [amount]);
tx.moveCall({ target: '0x2::coin::send_funds', typeArguments: [SUI.type], arguments: [coin, tx.pure.address(BOT_ADDRESS)] });
const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer: botKey() });
const t = r.Transaction ?? r.FailedTransaction;
console.log(`  ${r.$kind === 'Transaction' ? 'moved' : 'FAILED'} ${fmt(amount, SUI)}: ${t?.digest}`);
await client().core.waitForTransaction({ digest: t!.digest });
const after = await holding(BOT_ADDRESS, SUI.type);
console.log(`  now coins ${fmt(after.coins, SUI)}, gas balance ${fmt(after.trading, SUI)}`);
