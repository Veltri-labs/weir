import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleUpdate, type Chain, type Deps } from './bot.js';
import { DEFAULT_BUTTONS, buttonsFromJson } from './buttons.js';
import type { Limit, TradeOutcome } from './chain.js';
import { memoryStore } from './store.js';
import type { InlineButton, TgApi } from './tg.js';
import { BOT_ADDRESS, BOT_KEYS, DEEP, SUI } from '../shared/chain.js';

// The bot's trade rules with a fake chain: no network. The real chain path is scripts/e2e-bot.ts.

const CHAT = 42;
const ME = `0x${'ab'.repeat(32)}`;
const T0 = 1_766_400_000_000;
const limit: Limit = { allowanceId: '0x1', capId: '0x2', coinType: SUI.type, funder: ME, cap: 5_000_000_000n, spent: 0n, expiresAtMs: T0 + 86_400_000 * 7 };
const deepLimit: Limit = { ...limit, allowanceId: '0x3', capId: '0x4', coinType: DEEP.type, cap: 1_000_000_000_000n };

type Msg = { text: string; buttons: InlineButton[][] };
/** The first quote (the card) is fine; the next one (at confirm) is `later`. */
const thenFails = (later: Chain['quoteBuy']): Chain['quoteBuy'] => {
	let n = 0;
	return async (spend, fee) => (n++ === 0 ? { spend, fee: 5_000_000n, deepOut: 37_000_000n, suiUnfilled: 0n } : later(spend, fee));
};
const isMoney = (b: InlineButton) => 'callback_data' in b && /^(p:[bs]|ok):/.test(b.callback_data);

function setup(trade: () => Promise<TradeOutcome>, opts: { limits?: Limit[]; quoteBuy?: Chain['quoteBuy']; holding?: Chain['holding']; allowedKeys?: Chain['allowedKeys']; seenOnChain?: Chain['seenOnChain']; lofi?: Chain['lofiOf']; gifts?: number; sendGift?: Chain['sendGift']; signGift?: Chain['signGift'] } = {}) {
	const said: string[] = [];
	const edits: string[] = [];
	const buttons: InlineButton[][][] = [];
	const photos: { caption: string; buttons: InlineButton[][] }[] = [];
	const asked: string[] = [];
	const answers: string[] = [];
	const messages = new Map<number, Msg>();
	let nextId = 100;
	let clock = T0;
	let trades = 0;
	const fees: bigint[] = [];
	const gifts: { signed: string[]; sent: string[] } = { signed: [], sent: [] };
	const tg: TgApi = {
		sendMessage: async (_c, text, b) => {
			said.push(text);
			buttons.push(b ?? []);
			const message_id = nextId++;
			messages.set(message_id, { text, buttons: b ?? [] });
			return { message_id };
		},
		sendPhoto: async (_c, _p, caption, b) => void photos.push({ caption, buttons: b }),
		editMessage: async (_c, m, text, b) => {
			edits.push(text);
			messages.set(m, { text, buttons: b ?? [] });
		},
		editButtons: async (_c, m, b) => {
			const old = messages.get(m);
			if (old) messages.set(m, { ...old, buttons: b });
		},
		ask: async (_c, text) => {
			asked.push(text);
			return { message_id: nextId++ };
		},
		answerCallback: async (_id, text) => void answers.push(text ?? ''),
	};
	const chain: Chain = {
		readConfig: async () => ({ live: true, bot: '0x0', feeBps: 50n, maxPriceAgeSecs: 60, markets: [] }),
		limitsOf: async () => opts.limits ?? [limit, deepLimit],
		pickLimit: (ls, type) => ls.find((l) => l.coinType === type) ?? null,
		holding: opts.holding ?? (async (_a, type) =>
			type === SUI.type ? { total: 10_000_000_000n, trading: 10_000_000_000n, coins: 0n } : { total: 37_000_000n, trading: 37_000_000n, coins: 0n }),
		quoteBuy: opts.quoteBuy ?? (async (spend) => ({ spend, fee: 5_000_000n, deepOut: 37_000_000n, suiUnfilled: 0n })),
		quoteSell: async (spend) => ({ spend, suiGross: 900_000_000n, fee: 4_500_000n, suiOut: 895_500_000n, deepUnfilled: 0n }),
		// Like the real one: nothing is sent until the quote and the prices are in.
		runTrade: async (_k, _l, _a, minOut, onDigest, o) => {
			try {
				await minOut;
			} catch (e) {
				return { status: 'failed', digest: '', error: (e as Error).message };
			}
			const p = await o?.prices;
			if (p && !p.ok) return { status: 'failed', digest: '', error: p.error };
			trades++;
			fees.push(o.feeBps);
			await onDigest('Digest1111111111111111111111111111111111111');
			return trade();
		},
		tradePrices: async () => ({ ok: true, prices: {} as never }),
		settled: async () => {},
		checkTrade: async () => ({ status: 'unknown', digest: 'Digest1111111111111111111111111111111111111', error: 'still checking' }),
		withSlippage: (out, bps) => (out * (10_000n - bps)) / 10_000n,
		remaining: (l) => l.cap - l.spent,
		allowedKeys: opts.allowedKeys ?? (async (all) => all.map((a) => [a])),
		seenOnChain: opts.seenOnChain ?? (async () => ({})),
		lofiOf: opts.lofi ?? (async () => null),
		signGift: async (to) => {
			const p = opts.signGift ? await opts.signGift(to) : { digest: `gift${gifts.signed.length + 1}`, bytes: 'b', signature: 's' };
			gifts.signed.push(to);
			return p;
		},
		sendGift: async (p) => {
			gifts.sent.push(p.digest);
			return opts.sendGift ? opts.sendGift(p) : 'paid';
		},
	};
	const store = memoryStore(opts.gifts);
	const d: Deps = { store, tg, chain, site: 'https://bot.example', code: () => 'c'.repeat(32), viewCode: () => 'v'.repeat(32), now: () => clock };
	const tap = (data: string, messageId = 7) =>
		handleUpdate({ callback_query: { id: 'cb', data, message: { message_id: messageId, chat: { id: CHAT, type: 'private' } } } }, d);
	const say = (text: string, replyTo?: string) =>
		handleUpdate({ message: { message_id: 1, text, chat: { id: CHAT, type: 'private' }, ...(replyTo ? { reply_to_message: { text: replyTo } } : {}) } }, d);
	/** Messages that still have a button that moves money. The rule says: exactly one. */
	const live = () => [...messages].filter(([, m]) => m.buttons.flat().some(isMoney)).map(([id]) => id);
	/** The callback data of the current panel's button whose label matches. */
	const press = async (label: RegExp) => {
		const id = (await store.panelOf(CHAT))!;
		const b = messages.get(id)!.buttons.flat().find((x) => label.test(x.text));
		assert.ok(b && 'callback_data' in b, `no ${label} on the panel`);
		return { id, data: b.callback_data };
	};
	return {
		fees, gifts, said, edits, buttons, photos, asked, answers, messages, store, tap, say, live, press,
		trades: () => trades,
		later: (secs: number) => void (clock += secs * 1000),
	};
}

const bought: TradeOutcome = {
	status: 'success',
	digest: 'Digest1111111111111111111111111111111111111',
	result: { kind: 'buy', suiSpent: 1_000_000_000n, fee: 5_000_000n, suiRefunded: 0n, deepReceived: 37_000_000n, floor: 30_000_000n },
};

test('two taps on the same confirm button trade once', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/buy 1');
	await Promise.all([t.tap('ok:b:1000000000', 100), t.tap('ok:b:1000000000', 100)]);
	assert.equal(t.trades(), 1);
	assert.ok(t.edits.some((e) => e.startsWith('Bought 37 DEEP')));
	assert.equal((await t.store.getTrade(`${CHAT}:100`))?.status, 'success');
});

test('a confirm button on a message that is not the current panel never trades', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/buy 1');
	await t.say('/balance');
	await t.tap('ok:b:1000000000', 100);
	await t.tap('ok:b:1000000000', 7);
	assert.equal(t.trades(), 0);
	assert.equal(t.answers.filter((a) => /panel is old/.test(a)).length, 2);
	assert.equal(t.live().length, 1);
});

test('an unclear result is recorded as unknown and never sent again', async () => {
	const t = setup(async () => ({ status: 'unknown', digest: 'Digest1111111111111111111111111111111111111', error: 'timeout' }));
	await t.store.linkChat(CHAT, ME);
	await t.say('/buy 1');
	await t.tap('ok:b:1000000000', 100);
	await t.tap('ok:b:1000000000', 100);
	assert.equal(t.trades(), 1);
	const row = await t.store.getTrade(`${CHAT}:100`);
	assert.equal(row?.status, 'unknown');
	assert.ok(row?.digest, 'the digest is kept so the result can be checked later');
	assert.ok(t.edits.some((e) => /won't send it again/.test(e)));
});

test('a confirm over the limit is refused before anything is sent', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/buy 1');
	// A forged or outdated button asking for more than the limit has left.
	await t.tap('ok:b:6000000000', 100);
	assert.equal(t.trades(), 0);
	assert.equal((await t.store.getTrade(`${CHAT}:100`))?.status, 'failed');
	assert.ok(t.edits.some((e) => /more than your limit has left/.test(e)));
});

test('trades need a linked wallet', async () => {
	const t = setup(async () => bought);
	await t.say('/buy 1');
	assert.equal(t.trades(), 0);
	assert.ok(t.said.some((s) => /Link your wallet first/.test(s)));
});

test('amounts are read exactly or refused', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/buy 1e9');
	await t.say('/buy -1');
	await t.say('/buy 0.0000000001');
	assert.equal(t.said.filter((s) => /Send an amount of SUI/.test(s)).length, 3);
	await t.say('/buy 1.5');
	assert.ok(t.said.some((s) => /Buy DEEP with 1\.5 SUI/.test(s)));
});

test('/start for a new person is one message: the welcome, the code and the Slush button', async () => {
	const t = setup(async () => bought);
	await t.say('/start');
	assert.equal(t.said.length, 0);
	assert.equal(t.photos.length, 1);
	assert.match(t.photos[0]!.caption, /This is Weir.*First, connect your wallet.*never sees your secret key.*Testnet only/s);
	assert.ok(t.photos[0]!.caption.length <= 1024, 'Telegram cuts captions at 1024');
	assert.equal(t.photos[0]!.buttons[0]![0]!.style, 'primary');
});

test('the chat has one live panel, and an old panel loses its buttons', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	await t.say('/balance');
	assert.deepEqual(t.live(), [101]);
	assert.equal(await t.store.panelOf(CHAT), 101);
	const panel = t.messages.get(101)!;
	assert.match(panel.text, /0xabab…abab/);
	assert.match(panel.text, /SUI: 10\b/);
	assert.match(panel.text, /DEEP: 37\b/);
	assert.match(panel.text, /Buy limit: 5 SUI left of 5 SUI/);
	assert.ok(panel.buttons.length <= 4 && panel.buttons.flat().length <= 12, 'at most 12 buttons in 4 rows');
});

test('the dashboard is a plain web link, never a Mini App', async () => {
	// Telegram allows bots with a Mini App only TON's crypto features. See docs/UX.md.
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	await t.say('/dashboard');
	const all = [...t.messages.values()].flatMap((m) => m.buttons.flat());
	assert.equal(all.filter((b) => 'url' in b && b.url === `https://bot.example/dashboard#${'v'.repeat(32)}`).length, 2);
	assert.ok(!all.some((b) => 'web_app' in b));
	await t.say('/start limit');
	assert.match(t.said.at(-1)!, /^Your limit: /);
});

test('an empty wallet is pointed to free test SUI, and an unreadable one is not called empty', async () => {
	const none = async () => ({ total: 0n, trading: 0n, coins: 0n });
	const t = setup(async () => bought, { limits: [], holding: none });
	await t.store.linkChat(CHAT, ME);
	const faucet = () => [...t.messages.values()].at(-1)!.buttons.flat().filter((b) => 'url' in b && b.url === `https://faucet.sui.io/?network=testnet&address=${ME}`).length;
	await t.say('/balance');
	assert.match(t.said.at(-1)!, /You have no test SUI yet/);
	assert.equal(faucet(), 1);
	await t.say('/limit');
	assert.match(t.said.at(-1)!, /First: you have no test SUI yet/);
	assert.equal(faucet(), 1);

	for (const holding of [async () => Promise.reject(new Error('down')), async () => ({ total: 1_000_000_000n, trading: 0n, coins: 1_000_000_000n })]) {
		const u = setup(async () => bought, { limits: [], holding });
		await u.store.linkChat(CHAT, ME);
		await u.say('/balance');
		await u.say('/limit');
		assert.ok(!u.said.some((s) => /no test SUI/.test(s)));
	}
});

test('green buys, red sells, and money buttons say how much', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	const all = t.messages.get(100)!.buttons.flat();
	const data = (b: InlineButton) => ('callback_data' in b ? b.callback_data : '');
	assert.deepEqual(all.filter((b) => b.style === 'success').map((b) => b.text), ['Buy with 0.5 SUI', 'Buy with 1 SUI']);
	assert.deepEqual(all.filter((b) => b.style === 'danger').map((b) => b.text), ['Sell half DEEP', 'Sell all DEEP']);
	assert.ok(all.filter(isMoney).every((b) => (b.style === 'success') === data(b).startsWith('p:b')));
});

test('one tap on the panel trades once, turns the panel into the receipt, and a fresh panel follows', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	const { id, data } = await t.press(/^Buy with 1 SUI$/);
	await Promise.all([t.tap(data, id), t.tap(data, id)]);
	assert.equal(t.trades(), 1);
	const receipt = t.messages.get(id)!;
	assert.match(receipt.text, /^Bought 37 DEEP for 1 SUI\nFee 0\.005 SUI · gas paid by Weir\nThe contract would not have taken less than 30 DEEP\./);
	const proof = receipt.buttons.flat();
	assert.ok(proof.some((b) => 'url' in b && b.url.includes('/tx/')) && proof.some((b) => 'copy_text' in b), 'Suiscan and copy buttons');
	const now = (await t.store.panelOf(CHAT))!;
	assert.notEqual(now, id);
	assert.deepEqual(t.live(), [now]);
});

test('a tap on an old panel never trades', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	const old = await t.press(/^Buy with 1 SUI$/);
	await t.say('/balance');
	await t.tap(old.data, old.id);
	assert.equal(t.trades(), 0);
	assert.ok(t.answers.some((a) => /panel is old/.test(a)));
	assert.equal(t.live().length, 1);
});

test('a panel older than two minutes refreshes instead of trading', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	const { id, data } = await t.press(/^Buy with 1 SUI$/);
	t.later(121);
	await t.tap(data, id);
	assert.equal(t.trades(), 0);
	assert.ok(t.answers.some((a) => /Prices refreshed/.test(a)));
	assert.equal(await t.store.panelOf(CHAT), id, 'the same panel, redrawn');
	const fresh = await t.press(/^Buy with 1 SUI$/);
	await t.tap(fresh.data, fresh.id);
	assert.equal(t.trades(), 1);
});

test('sell all reads the trading balance when tapped', async () => {
	const t = setup(async () => ({
		status: 'success',
		digest: 'Digest1111111111111111111111111111111111111',
		result: { kind: 'sell', deepSpent: 37_000_000n, deepRefunded: 0n, suiGross: 900_000_000n, fee: 4_500_000n, suiReceived: 895_500_000n, floor: 300_000_000n },
	}));
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	const { id, data } = await t.press(/^Sell all DEEP$/);
	await t.tap(data, id);
	assert.equal(t.trades(), 1);
	assert.equal((await t.store.getTrade(`${CHAT}:${id}`))?.amount, 37_000_000n);
	assert.match(t.messages.get(id)!.text, /^Sold 37 DEEP for 0\.8955 SUI/);
});

test('a typed amount gets a quote card, which becomes the only live panel', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	await t.say('/buy 1');
	assert.deepEqual(t.live(), [101]);
	assert.match(t.messages.get(101)!.text, /^Buy DEEP with 1 SUI/);
});

test('"Other amount" asks, and the typed reply gets a quote', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	const { id, data } = await t.press(/^Other amount$/);
	await t.tap(data, id);
	assert.equal(t.asked.length, 1);
	await t.say('2.5', t.asked[0]);
	assert.ok(t.said.some((s) => /^Buy DEEP with 2\.5 SUI/.test(s)));
});

test('a pasted coin type opens the panel, and says why other coins cannot trade', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say(`look at ${DEEP.type}`);
	assert.match(t.said.at(-1)!, /^That is DEEP/);
	await t.say('0x5d4b302506645c37ff133b98c4b50a5ae14841659738d6d733d59d0d217a93bf::coin::COIN');
	assert.match(t.said.at(-1)!, /only trades coins that have a Pyth price/);
	assert.equal(t.live().length, 1);
});

test('a limit that is mostly used says so and points to a new one', async () => {
	const t = setup(async () => bought, { limits: [{ ...limit, spent: 4_500_000_000n }, deepLimit] });
	await t.store.linkChat(CHAT, ME);
	await t.say('/balance');
	const panel = t.messages.get(100)!;
	assert.match(panel.text, /Most of your limit is used/);
	assert.deepEqual(panel.buttons[0]!.map((b) => b.text), ['Buy with 0.5 SUI']);
	assert.ok(panel.buttons.flat().some((b) => b.text === 'Adjust limit' && b.style === 'primary'));
});

test('a quote that cannot be read sends nothing and says so in plain words', async () => {
	const t = setup(async () => bought, { quoteBuy: thenFails(async () => Promise.reject(new Error('14 UNAVAILABLE: upstream connect error'))) });
	await t.store.linkChat(CHAT, ME);
	await t.say('/buy 1');
	await t.tap('ok:b:1000000000', 100);
	assert.equal(t.trades(), 0);
	assert.equal(t.edits.at(-1), 'The buy did not go through: I could not get a price just now. Nothing was spent.');
});

test('an empty order book sends nothing, and "Nothing was spent" is said once', async () => {
	const t = setup(async () => bought, { quoteBuy: thenFails(async (spend) => ({ spend, fee: 0n, deepOut: 0n, suiUnfilled: spend })) });
	await t.store.linkChat(CHAT, ME);
	await t.say('/buy 1');
	await t.tap('ok:b:1000000000', 100);
	assert.equal(t.trades(), 0);
	assert.equal(t.edits.at(-1), 'The buy did not go through: The order book has nothing to fill this right now. Nothing was spent.');
});

// === The person's own buttons ===

const labels = (t: ReturnType<typeof setup>, re: RegExp) => [...t.messages.values()].at(-1)!.buttons.flat().filter((b) => re.test(b.text)).map((b) => b.text);
const ASK_BUY = 'Which buy buttons do you want? Send';
const ASK_SELL = 'Which sell buttons do you want? Send';

test('chosen sizes appear on the panel and trade exactly what they say', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.tap('e:b');
	assert.ok(t.asked.at(-1)!.startsWith(ASK_BUY));
	await t.say('3 0.25 2.5 SUI', t.asked.at(-1));
	assert.match(t.said.at(-1)!, /^Saved\. Your buy buttons: 0\.25 SUI, 2\.5 SUI, 3 SUI\./);
	await t.say('25% half all', ASK_SELL);
	assert.deepEqual(labels(t, /^(Buy|Sell)/), ['Buy 0.25 SUI', 'Buy 2.5 SUI', 'Buy 3 SUI', 'Sell 25%', 'Sell half', 'Sell all']);
	const panel = [...t.messages.values()].at(-1)!;
	assert.ok(panel.buttons.length <= 4 && panel.buttons.flat().length <= 12);
	const { id, data } = await t.press(/^Buy 2\.5 SUI$/);
	await t.tap(data, id);
	assert.equal((await t.store.getTrade(`${CHAT}:${id}`))?.amount, 2_500_000_000n);
	const quarter = await t.press(/^Sell 25%$/);
	await t.tap(quarter.data, quarter.id);
	assert.equal((await t.store.getTrade(`${CHAT}:${quarter.id}`))?.amount, 9_250_000n);
});

test('a size the limit cannot cover is explained, not offered', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('1 50', ASK_BUY);
	assert.deepEqual(labels(t, /^Buy/), ['Buy with 1 SUI']);
	assert.match(t.said.at(-1)!, /Your 50 SUI button needs a bigger limit or trading balance\./);
});

test('sizes that could be misread are refused and nothing changes', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	for (const bad of ['1,5', '0', '-1', '1 2 3 4', 'lots', '0.00001', '1e3', '99999999', '/buy 1']) await t.say(bad, ASK_BUY);
	for (const bad of ['0', '101', '12.5', '1 2 3 4', 'some']) await t.say(bad, ASK_SELL);
	assert.deepEqual(await t.store.buttonsOf(CHAT), DEFAULT_BUTTONS);
	assert.equal(t.trades(), 0);
});

test('the usual buttons come back, and one side changes without the other', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('2', ASK_BUY);
	assert.deepEqual(await t.store.buttonsOf(CHAT), { buy: [2_000_000_000n], sell: DEFAULT_BUTTONS.sell });
	await t.tap('e:d');
	assert.deepEqual(await t.store.buttonsOf(CHAT), DEFAULT_BUTTONS);
	for (const junk of [null, 'x', { buy: ['-5'] }, { buy: [] }, { sell: [0] }, { sell: [50.5] }]) assert.deepEqual(buttonsFromJson(junk), DEFAULT_BUTTONS);
});

test('with a limit the card offers to adjust or cancel it, without one only to set it', async () => {
	const labels = async (limits: Limit[]) => {
		const t = setup(async () => bought, { limits });
		await t.store.linkChat(CHAT, ME);
		await t.say('/limit');
		return t.buttons.at(-1)!.flat().map((b) => b.text).join(' | ');
	};
	assert.equal(await labels([limit, deepLimit]), 'Adjust my limit in Slush | Adjust in my browser instead | Cancel my limit');
	assert.equal(await labels([]), 'Set my limit in Slush | Open in my browser instead');
	// Only the selling side is left: a new one to set, and still something to end.
	assert.equal(await labels([deepLimit]), 'Set my limit in Slush | Open in my browser instead | Cancel my limit');

	const panel = async (limits: Limit[]) => {
		const t = setup(async () => bought, { limits });
		await t.store.linkChat(CHAT, ME);
		await t.say('/balance');
		return t.buttons.at(-1)!.at(-1)!.map((b) => b.text).join(' | ');
	};
	assert.equal(await panel([limit, deepLimit]), 'Adjust limit | Cancel limit | Dashboard');
	assert.equal(await panel([]), 'Set my limit | Dashboard');

	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.tap('m:cancel');
	assert.match(t.said.at(-1)!, /^End your limit in your wallet/);
});

// === Wallet keys ===

test('the bot says nothing about wallet keys, and an old button from that card shows the panel', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/help');
	assert.doesNotMatch(t.said.at(-1)!, /secure|quantum/);
	await t.tap('k:r');
	assert.match(t.said.at(-1)!, /^Weir · /);
	assert.doesNotMatch(t.said.at(-1)!, /Wallet key/);
	assert.equal(t.live().length, 1);
});

test('a Lofi holder pays half the fee and is told so, on the panel and the receipt', async () => {
	for (const held of ['lofi', 'yeti'] as const) {
		const quoted: bigint[] = [];
		const t = setup(async () => bought, {
			lofi: async () => held,
			quoteBuy: async (spend, fee) => (quoted.push(fee), { spend, fee: 2_500_000n, deepOut: 37_000_000n, suiUnfilled: 0n }),
		});
		await t.store.linkChat(CHAT, ME);
		await t.say('/balance');
		assert.match(t.said.at(-1)!, /Lofi holder: your fee is 0\.25% instead of 0\.5%/);
		const buy = await t.press(/^Buy with 1 SUI$/);
		await t.tap(buy.data, buy.id);
		assert.deepEqual(t.fees, [25n]);
		// The least they must get is worked out at the fee they pay.
		assert.ok(quoted.every((f) => f === 25n));
		assert.match(t.edits.at(-1)!, /Lofi holder: 0\.25%/);
	}
});

test('without LOFI, or when mainnet cannot be read, the ordinary fee applies and trading goes on', async () => {
	for (const lofi of [async () => null, async () => Promise.reject(new Error('down'))]) {
		const t = setup(async () => bought, { lofi });
		await t.store.linkChat(CHAT, ME);
		await t.say('/buy 1');
		await t.tap('ok:b:1000000000', 100);
		assert.deepEqual(t.fees, [50n]);
		assert.doesNotMatch(t.edits.at(-1)!, /Lofi/);
	}
});

test('/lofi never tells someone they hold nothing when it could not look', async () => {
	const down = setup(async () => bought, { lofi: async () => Promise.reject(new Error('down')) });
	await down.store.linkChat(CHAT, ME);
	await down.say('/lofi');
	assert.match(down.said.at(-1)!, /could not check Sui mainnet/);
	assert.doesNotMatch(down.said.at(-1)!, /does not hold/);
	const none = setup(async () => bought);
	await none.store.linkChat(CHAT, ME);
	await none.say('/lofi');
	assert.match(none.said.at(-1)!, /does not hold/);
});

// === Free test SUI for the first people ===

const OTHER = `0x${'cd'.repeat(32)}`;
process.env.GIFT_CODE = 'TestCode';
const hasClaim = (t: ReturnType<typeof setup>) => t.buttons.at(-1)!.flat().some((b) => /^Claim/.test(b.text));

test('a gift is paid once, and the button goes away', async () => {
	const t = setup(async () => bought, { gifts: 2 });
	await t.store.linkChat(CHAT, ME);
	await t.store.codeGiven(CHAT);
	await t.say('/balance');
	assert.ok(hasClaim(t));
	await t.tap('m:claim');
	assert.ok(t.said.some((s) => /^10 SUI sent to your wallet/.test(s)));
	assert.equal(hasClaim(t), false);
	await t.say('/claim');
	assert.match(t.said.at(-1)!, /already had/);
	assert.deepEqual(t.gifts, { signed: [ME], sent: ['gift1'] });
});

test('two taps at once send one payment', async () => {
	const t = setup(async () => bought, { gifts: 5 });
	await t.store.linkChat(CHAT, ME);
	await t.store.codeGiven(CHAT);
	await Promise.all([t.tap('m:claim'), t.tap('m:claim'), t.tap('m:claim')]);
	assert.equal(new Set(t.gifts.sent).size, 1);
});

test('one gift per wallet and per chat, also after linking another wallet', async () => {
	const t = setup(async () => bought, { gifts: 5 });
	await t.store.linkChat(99, ME);
	await t.store.takeGift(99, ME);
	await t.store.linkChat(CHAT, ME);
	await t.store.codeGiven(CHAT);
	await t.say('/claim');
	assert.match(t.said.at(-1)!, /This wallet already had/);
	await t.store.linkChat(CHAT, OTHER);
	await t.say('/claim');
	await t.store.linkChat(CHAT, `0x${'ef'.repeat(32)}`);
	await t.say('/claim');
	assert.match(t.said.at(-1)!, /already had/);
	assert.deepEqual(t.gifts.signed, [OTHER]);
});

test('when none are left it says so and points to the faucet', async () => {
	const t = setup(async () => bought, { gifts: 1 });
	await t.store.takeGift(99, OTHER);
	await t.store.linkChat(CHAT, ME);
	await t.store.codeGiven(CHAT);
	await t.say('/balance');
	assert.equal(hasClaim(t), false);
	await t.say('/claim');
	assert.match(t.said.at(-1)!, /All the free test SUI has been claimed/);
	assert.equal(t.gifts.signed.length, 0);
});

test('an unclear gift resends the same payment, and a failed one makes a new one', async () => {
	const answers = ['unknown', 'failed', 'paid'] as const;
	let n = 0;
	const t = setup(async () => bought, { gifts: 1, sendGift: async () => answers[n++]! });
	await t.store.linkChat(CHAT, ME);
	await t.store.codeGiven(CHAT);
	await t.say('/claim');
	assert.match(t.said.at(-1)!, /could not confirm it yet/);
	await t.say('/claim');
	assert.match(t.said.at(-1)!, /did not go through/);
	await t.say('/claim');
	assert.deepEqual(t.gifts.sent, ['gift1', 'gift1', 'gift2']);
});

test('if signing fails the gift is kept for the person', async () => {
	let down = true;
	const t = setup(async () => bought, { gifts: 1, signGift: async () => { if (down) throw new Error('node down'); return { digest: 'g', bytes: '', signature: '' }; } });
	await t.store.linkChat(CHAT, ME);
	await t.store.codeGiven(CHAT);
	await t.say('/claim');
	assert.match(t.said.at(-1)!, /kept for you/);
	down = false;
	await t.say('/claim');
	assert.deepEqual(t.gifts.sent, ['g']);
});

test('claiming before linking asks for the wallet first', async () => {
	const t = setup(async () => bought, { gifts: 1 });
	await t.say('/start claim_TESTCODE');
	assert.match(t.photos[0]!.caption, /Link your wallet first/);
	assert.equal(t.gifts.signed.length, 0);
});

test('the code is needed once, in any case, and a wrong one pays nothing', async () => {
	const t = setup(async () => bought, { gifts: 1 });
	await t.store.linkChat(CHAT, ME);
	await t.tap('m:claim');
	assert.match(t.asked.at(-1)!, /What is the code/);
	await t.say('nope', t.asked.at(-1));
	assert.match(t.asked.at(-1)!, /That is not the code/);
	assert.equal(t.gifts.signed.length, 0);
	await t.say(' testcode ', t.asked.at(-1));
	assert.deepEqual(t.gifts.sent, ['gift1']);
});

test('the link in the post gives the code before the wallet is linked, and the button then pays', async () => {
	const t = setup(async () => bought, { gifts: 1 });
	await t.say('/start claim_TESTCODE');
	await t.store.linkChat(CHAT, ME);
	await t.tap('m:claim');
	assert.deepEqual(t.gifts.sent, ['gift1']);
	assert.equal(t.asked.length, 0);
});

test('with no code set the claim is closed to everyone', async () => {
	const t = setup(async () => bought, { gifts: 1 });
	await t.store.linkChat(CHAT, ME);
	delete process.env.GIFT_CODE;
	await t.say('/claim');
	await t.say('/claim undefined');
	process.env.GIFT_CODE = 'TestCode';
	assert.equal(t.gifts.signed.length, 0);
});

test('opening the bot is counted once per chat', async () => {
	const t = setup(async () => bought);
	await t.say('/start');
	await t.say('/start claim_x');
	assert.deepEqual([...t.store.steps], [`${CHAT}:opened`]);
});

test('starting over forgets the wallet, buttons and history, and keeps the totals', async () => {
	const t = setup(async () => bought, { gifts: 2 });
	await t.store.linkChat(CHAT, ME);
	await t.store.setButtons(CHAT, { buy: [2_000_000_000n] });
	await t.say('/claim TESTCODE');
	await t.tap((await t.press(/^Buy/)).data, (await t.press(/^Buy/)).id);
	const panel = (await t.store.panelOf(CHAT))!;
	const steps = [...t.store.steps];

	await t.tap('m:reset');
	assert.match(t.said.at(-1)!, /still have a limit.*does not end it/);
	assert.equal(await t.store.addressOf(CHAT), ME, 'nothing happens before the yes');
	await t.tap('r:y', 500);

	assert.equal(await t.store.addressOf(CHAT), null);
	assert.deepEqual(await t.store.buttonsOf(CHAT), DEFAULT_BUTTONS);
	assert.deepEqual(await t.store.recentTrades(CHAT, 8), []);
	assert.deepEqual(t.messages.get(panel)!.buttons, []);
	assert.equal(t.live().length, 0);
	assert.match(t.photos.at(-1)!.caption, /This is Weir/);
	// What the stats page counts is all still there.
	assert.equal(t.store.trades.size, 1);
	assert.deepEqual([...t.store.steps], steps);

	// The one free gift stays used, even with a new wallet.
	await t.store.linkChat(CHAT, `0x${'cd'.repeat(32)}`);
	await t.say('/claim');
	assert.equal(t.gifts.sent.length, 1);
	assert.match(t.said.at(-1)!, /already had/);
});

test('saying no to starting over changes nothing', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.say('/reset');
	await t.tap('r:n', 500);
	assert.equal(await t.store.addressOf(CHAT), ME);
	assert.equal(t.live().length, 1);
});

test('a trade that is still not certain stays in sight after starting over', async () => {
	const t = setup(async () => bought);
	await t.store.linkChat(CHAT, ME);
	await t.store.startTrade({ key: 'u', chatId: CHAT, kind: 'buy', amount: 1n });
	await t.store.updateTrade('u', { status: 'unknown' });
	await t.store.startOver(CHAT);
	assert.deepEqual((await t.store.recentTrades(CHAT, 8)).map((x) => x.key), ['u']);
});
