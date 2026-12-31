import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import type { Transaction } from '@mysten/sui/transactions';
import { Transaction as Tx } from '@mysten/sui/transactions';
import { client, errorText, holding, limitEvents, limitsOf, pickLimit, quoteBuy, quoteSell, readConfig, readSignedTx, remaining, runTrade, tradePrices, withSlippage } from '../server/chain.js';
import { BOT_ADDRESS, CONFIG_ID, DAY_MS, DEEP, DEEP_SUI_POOL, GAS_RESERVE_MIST, PKG, SUI, cancelTransaction, fmt, limitTransaction, txUrl, withdrawAll } from '../shared/chain.js';
import { NEW_BOT_KEY, fromKeychain } from './keychain.js';

// The money path on testnet, with a throwaway test user standing in for the Slush wallet:
// set a limit -> bot buys DEEP -> bot sells it -> user cancels and takes the balance back.
//   pnpm e2e:chain

fromKeychain('BOT_SECRET_KEY', NEW_BOT_KEY);
fromKeychain('TEST_USER_KEY', 'sui-tg-bot-testuser-testnet');
const user = Ed25519Keypair.fromSecretKey(process.env.TEST_USER_KEY!);
const me = user.getPublicKey().toSuiAddress();
const ok = (cond: unknown, what: string) => {
	if (!cond) throw new Error(`FAILED: ${what}`);
	console.log(`  ✓ ${what}`);
};

async function userSigns(tx: Transaction, what: string) {
	const r = await client().core.signAndExecuteTransaction({ transaction: tx, signer: user });
	const t = r.Transaction ?? r.FailedTransaction!;
	await client().core.waitForTransaction({ result: r, timeout: 20_000 });
	ok(r.$kind === 'Transaction' && t.status.success, `${what} (${txUrl(t.digest)})`);
	return t.digest;
}

const show = async () => {
	const [s, d] = await Promise.all([holding(me, SUI.type), holding(me, DEEP.type)]);
	console.log(`  user: ${fmt(s.total, SUI)} (trading ${fmt(s.trading, SUI)}), ${fmt(d.total, DEEP)} (trading ${fmt(d.trading, DEEP)})`);
	return { s, d };
};

console.log(`test user ${me}`);
const config = await readConfig();
ok(config.live, 'contract is live');

console.log('\n1. Set a limit: 2 SUI over 7 days, moving 3 SUI into the trading balance');
const old = await limitsOf(me);
const limitDigest = await userSigns(
	limitTransaction({ sender: me, depositMist: 3_000_000_000n, capMist: 2_000_000_000n, expiresAtMs: Date.now() + 7 * DAY_MS, replace: old }),
	`limit set${old.length ? `, replacing ${old.length} old` : ''}`,
);
const signed = await readSignedTx(limitDigest);
const events = limitEvents(signed);
ok(events.length === 2 && events.every((e) => e.funder === signed.sender), 'two LimitSet events from the user (SUI buy, DEEP sell)');
let limits = await limitsOf(me);
const suiLimit = pickLimit(limits, SUI.type);
ok(suiLimit && suiLimit.cap === 2_000_000_000n && suiLimit.spent === 0n, 'bot sees a 2 SUI limit, nothing spent');
await show();

console.log('\n2. Bot buys DEEP with 1 SUI');
const bq = await quoteBuy(1_000_000_000n, config.feeBps);
console.log(`  quote: ${fmt(bq.deepOut, DEEP)} for 1 SUI, fee ${fmt(bq.fee, SUI)}`);
const bought = await runTrade('buy', suiLimit!, 1_000_000_000n, withSlippage(bq.deepOut, 200n), async () => {}, { feeBps: config.feeBps });
ok(bought.status === 'success', `buy ${bought.status} (${txUrl(bought.digest)})${bought.status !== 'success' ? `: ${bought.error}` : ''}`);
const b = bought.status === 'success' && bought.result.kind === 'buy' ? bought.result : null;
ok(b && b.deepReceived > 0n && b.fee === bq.fee, `received ${fmt(b?.deepReceived ?? 0n, DEEP)}, fee ${fmt(b?.fee ?? 0n, SUI)} as quoted`);
ok(b && b.floor > 0n && b.deepReceived >= b.floor, `cleared the Pyth floor on chain: ${fmt(b?.deepReceived ?? 0n, DEEP)} ≥ ${fmt(b?.floor ?? 0n, DEEP)}`);
await show();

console.log('\n3. The limit holds: 1.5 SUI more would pass 2 SUI');
limits = await limitsOf(me);
const after = pickLimit(limits, SUI.type)!;
ok(remaining(after) === 1_000_000_000n, `1 SUI left on the limit`);
const over = await runTrade('buy', after, 1_500_000_000n, 0n, async () => {}, { feeBps: config.feeBps });
ok(over.status === 'failed' && /past your limit/.test(over.error), `over-limit buy refused by the chain: ${over.status === 'failed' ? over.error : over.status}`);

console.log('\n4. Bot sells all the DEEP it bought');
const deepLimit = pickLimit(limits, DEEP.type)!;
const sq = await quoteSell(b!.deepReceived, config.feeBps);
const sold = await runTrade('sell', deepLimit, b!.deepReceived, withSlippage(sq.suiOut, 200n), async () => {}, { feeBps: config.feeBps });
ok(sold.status === 'success', `sell ${sold.status} (${txUrl(sold.digest)})${sold.status !== 'success' ? `: ${sold.error}` : ''}`);
const s = sold.status === 'success' && sold.result.kind === 'sell' ? sold.result : null;
ok(s && s.suiReceived > 0n, `received ${fmt(s?.suiReceived ?? 0n, SUI)} back`);
ok(s && s.floor > 0n && s.suiGross >= s.floor, `cleared the Pyth floor on chain: ${fmt(s?.suiGross ?? 0n, SUI)} before the fee ≥ ${fmt(s?.floor ?? 0n, SUI)}`);

console.log('\n4b. A buy handed the SUI price in place of the DEEP price (simulated, nothing sent)');
{
	const p = await tradePrices();
	ok(p.ok, 'both Pyth prices are fresh enough to trade');
	if (p.ok) {
		const tx = new Tx();
		tx.setSender(BOT_ADDRESS);
		const lim = pickLimit(await limitsOf(me), SUI.type)!;
		const w = tx.withdrawal({ from: 'allowance', allowance: lim.allowanceId, funder: lim.funder, amount: 100_000_000n, type: SUI.type });
		tx.moveCall({
			target: `${PKG}::trade::buy`,
			typeArguments: [DEEP.type],
			arguments: [tx.object(CONFIG_ID), tx.object(lim.allowanceId), w, tx.object(DEEP_SUI_POOL), tx.object(p.prices.sui.objectId), tx.object(p.prices.sui.objectId), tx.pure.u64(0n), tx.object.clock()],
		});
		const r = await client().core.simulateTransaction({ transaction: tx, include: { effects: true } });
		const err = r.$kind === 'FailedTransaction' ? JSON.stringify(r.FailedTransaction.status.error) : '';
		ok(/EWrongFeed/.test(err), `refused by the contract: ${errorText(err) || err.slice(0, 120)}`);
	}
}
const { s: suiNow, d: deepNow } = await show();

console.log('\n5. User cancels and takes the trading balance back');
limits = await limitsOf(me);
await userSigns(
	cancelTransaction({ sender: me, limits, withdraw: withdrawAll(suiNow, deepNow) }),
	`cancelled ${limits.length} limits`,
);
ok((await limitsOf(me)).length === 0, 'no limits left');
const end = await show();
ok(end.s.trading < 5n * GAS_RESERVE_MIST && end.d.trading === 0n, 'trading balance is back in the wallet (a few cents of SUI stay: the gas reserve plus the storage refund from ending the limits)');
console.log('\nAll good.');
