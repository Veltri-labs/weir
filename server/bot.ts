import { DEFAULT_BUTTONS, MAX_EACH, buyName, parseBuy, parseSell, sellName } from './buttons.js';
import { linkCard as linkPicture } from './card.js';
import * as chain from './chain.js';
import type { BotConfig, Holding, Limit, PriceCheck, TradeOutcome } from './chain.js';
import { GIFT_MIST, rightCode } from './gift.js';
import type * as gift from './gift.js';
import type * as keys from './keys.js';
import type * as lofi from './lofi.js';
import type { Store, TradeRow } from './store.js';
import type { InlineButton, TgApi } from './tg.js';
import { meter } from '../shared/meter.js';
import { DEEP, SUI, faucetUrl, fmt, needsSui, sameType, toUnits, txUrl, type Token } from '../shared/chain.js';
import { cancelPath, dashboardPath, limitPath, linkPath, sendPath, shortAddress, slushBrowseUrl } from '../shared/link.js';
import { feeBpsFor, type LofiHolding } from '../shared/lofi.js';

// Everything the bot says and does in a chat. Telegram, the store and the chain are passed in,
// so the whole flow can run in tests with a fake Telegram and the real testnet.
//
// The chat always has one current panel, and it alone says where you stand and what you can do
// (docs/UX.md). A tap on a panel turns it into that trade's receipt, and a fresh panel follows.

export type Chain = Pick<
	typeof chain,
	| 'readConfig'
	| 'limitsOf'
	| 'pickLimit'
	| 'holding'
	| 'quoteBuy'
	| 'quoteSell'
	| 'tradePrices'
	| 'runTrade'
	| 'settled'
	| 'checkTrade'
	| 'withSlippage'
	| 'remaining'
> &
	Pick<typeof keys, 'allowedKeys' | 'seenOnChain'> &
	Pick<typeof lofi, 'lofiOf'> &
	Pick<typeof gift, 'signGift' | 'sendGift'>;
export type Deps = { store: Store; tg: TgApi; chain: Chain; site: string; code: (chatId: number) => string; viewCode: (chatId: number) => string; now?: () => number };

type Chat = { id: number; type: string };
type Message = { message_id: number; text?: string; chat: Chat; reply_to_message?: { text?: string } };
type CallbackQuery = { id: string; data?: string; message?: Message };
export type Update = { update_id?: number; message?: Message; callback_query?: CallbackQuery };

/** Price protection: a trade fails rather than fill more than 2% worse than quoted. */
const SLIPPAGE_BPS = 200n;
/** A panel older than this refreshes instead of trading, so nobody trades on a stale price. */
const PANEL_TTL_SECS = 120;
const ONE_SUI = 1_000_000_000n;
const DAY_MS = 86_400_000;
const NO_SUI = 'You have no test SUI yet. It is free: tap the button below, and your address is filled in for you.';
const NO_PRICE = 'I could not get a price just now. Nothing was spent.';
const ASK_CODE = 'What is the code? It is in our launch post on X.';
const ASK_AMOUNT = 'How much SUI should Weir spend on DEEP?';
const ASK_BUY_BUTTONS = 'Which buy buttons do you want?';
const ASK_SELL_BUTTONS = 'Which sell buttons do you want?';

const now = (d: Deps) => (d.now ?? Date.now)();
const btn = (text: string, data: string): InlineButton => ({ text, callback_data: data });
const url = (text: string, href: string): InlineButton => ({ text, url: href });
const copy = (text: string, value: string): InlineButton => ({ text, copy_text: { text: value } });
/** Coloured by Telegram: green spends SUI, red sells DEEP, blue goes to the wallet. */
const go = (text: string, data: string): InlineButton => ({ text, callback_data: data, style: 'success' });
const red = (text: string, data: string): InlineButton => ({ text, callback_data: data, style: 'danger' });
const blue = (text: string, data: string): InlineButton => ({ text, callback_data: data, style: 'primary' });
const next = (text: string, href: string): InlineButton => ({ text, url: href, style: 'primary' });
const when = (ms: number) =>
	`${new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC`;
const pct = (bps: bigint) => `${Number(bps) / 100}%`;
/** Undefined when mainnet could not be read. The ordinary fee applies then, and nobody is told they hold nothing. */
type Lofi = LofiHolding | undefined;
const lofiRead = (address: string, d: Deps): Promise<Lofi> => d.chain.lofiOf(address).catch(() => undefined);
const HOLDS = { lofi: 'you hold 1,000 LOFI or more', yeti: 'you hold a Mystic Yeti' };
const min = (a: bigint, b: bigint) => (a < b ? a : b);

const HELP = [
	'Weir trades DEEP on Sui testnet from this chat, inside a limit you sign in your own wallet.',
	'',
	'Most of it is the panel: send /balance to get a fresh one. You can also type:',
	'/buy 2.5 – buy DEEP with 2.5 SUI',
	'/sell 10 or /sell all – sell DEEP back to SUI',
	'/limit – set how much Weir may spend, and until when',
	'/buttons – choose the amounts on your buy and sell buttons',
	'/dashboard – your balances, limit, trades and profit on one page',
	'/history – your last trades',
	'/cancel – end your limit (only you can)',
	'/send – send SUI or DEEP to someone, signed in your wallet',
	'/claim – free test SUI for the first people to try Weir',
	'/lofi – half fees and free gas for Lofi holders',
	'/link – connect a different wallet',
	'/reset – start over, as if you were new here',
	'',
	'Weir never sees your secret key. Testnet only: no real money.',
].join('\n');

// === Entry ===

export async function handleUpdate(u: Update, d: Deps): Promise<void> {
	if (u.callback_query) return onButton(u.callback_query, d);
	const m = u.message;
	if (!m?.chat) return;
	if (m.chat.type !== 'private') {
		await d.tg.sendMessage(m.chat.id, 'Talk to me in a private chat for now.');
		return;
	}
	const id = m.chat.id;
	const text = (m.text ?? '').trim();
	if (m.reply_to_message?.text?.includes(ASK_CODE) && text && !text.startsWith('/')) return claim(id, d, text);
	if (m.reply_to_message?.text?.startsWith(ASK_AMOUNT) && text) return buyQuote(id, text, d);
	if (m.reply_to_message?.text?.startsWith(ASK_BUY_BUTTONS) && text) return saveButtons(id, 'buy', text, d);
	if (m.reply_to_message?.text?.startsWith(ASK_SELL_BUTTONS) && text) return saveButtons(id, 'sell', text, d);
	const [rawCmd = '', ...args] = text.split(/\s+/);
	switch (rawCmd.replace(/@\w+$/, '').toLowerCase()) {
		case '/start':
			await d.store.reached(id, 'opened');
			// The website's buttons come back here as t.me/<bot>?start=limit and so on.
			if (args[0] === 'link') return linkCard(id, d);
			if (args[0] === 'limit') return limitCard(id, d);
			if (args[0] === 'cancel') return cancelCard(id, d);
			if (args[0] === 'send') return sendCard(id, d);
			if (args[0] === 'lofi') return lofiCard(id, d);
			// The post's link carries the code: ?start=claim_CODE
			if (args[0]?.startsWith('claim')) return claim(id, d, args[0].slice('claim_'.length));
			if (args[0] === 'dashboard') return dashboardCard(id, d);
			return start(id, d);
		case '/link':
			return linkCard(id, d);
		case '/limit':
			return limitCard(id, d);
		case '/buy':
			return args[0] ? buyQuote(id, args[0], d) : showPanel(id, d);
		case '/sell':
			return args[0] ? sellQuote(id, args[0], d) : showPanel(id, d);
		case '/balance':
		case '/wallet':
		case '/panel':
			return showPanel(id, d);
		case '/dashboard':
			return dashboardCard(id, d);
		case '/buttons':
			return buttonsCard(id, d);
		case '/history':
			return history(id, d);
		case '/cancel':
			return cancelCard(id, d);
		case '/send':
			return sendCard(id, d);
		case '/claim':
			return claim(id, d, args[0]);
		case '/lofi':
			return lofiCard(id, d);
		case '/reset':
			return resetCard(id, d);
		case '/help':
			return void (await d.tg.sendMessage(id, HELP, [[btn('Start over', 'm:reset'), btn('Back to the panel', 'p:r')]]));
		default:
			return pasted(id, text, d);
	}
}

/** A coin type, a Suiscan coin link, or anything else typed into the chat. */
async function pasted(id: number, text: string, d: Deps) {
	const coin = /0x[0-9a-fA-F]{1,64}::\w+::\w+/.exec(text)?.[0];
	if (coin) {
		let deep = false;
		try {
			deep = sameType(coin, DEEP.type);
		} catch {
			// not a type we can read: treated as another coin
		}
		return showPanel(
			id,
			d,
			deep
				? 'That is DEEP, the coin Weir trades. Tap a button to trade it.'
				: 'Weir only trades coins that have a Pyth price on chain, so a trade can never fill below what the coin is worth. Today that is DEEP.',
		);
	}
	if (/^\$?deep$/i.test(text)) return showPanel(id, d);
	return showPanel(id, d, "I didn't catch that. Tap a button below, or send /help.");
}

async function onButton(cb: CallbackQuery, d: Deps) {
	const m = cb.message;
	const data = cb.data ?? '';
	if (!m) return void (await d.tg.answerCallback(cb.id));
	const id = m.chat.id;
	const [a, b, c, t] = data.split(':');
	if (a === 'p') return panelTap(cb, m, b ?? '', c ?? '', t ?? '', d);
	if (a === 'ok' && (b === 'b' || b === 's') && /^\d+$/.test(c ?? '')) {
		if ((await d.store.panelOf(id)) !== m.message_id) return oldPanel(cb, m, d);
		return confirm(cb, m, b === 'b' ? 'buy' : 'sell', BigInt(c!), d);
	}
	await d.tg.answerCallback(cb.id);
	if (a === 'x') {
		await d.tg.editMessage(id, m.message_id, 'Cancelled. Nothing was spent.');
		return showPanel(id, d, undefined, { keep: m.message_id });
	}
	if (a === 'q' && b === 'b' && /^\d+$/.test(c ?? '')) return buyQuote(id, (Number(c) / 1e9).toString(), d);
	if (a === 'q' && b === 's' && c) return sellQuote(id, c, d);
	if (a === 'e' && (b === 'b' || b === 's')) return askButtons(id, b === 'b' ? 'buy' : 'sell', d);
	if (a === 'e' && b === 'd') {
		await d.store.setButtons(id, null);
		return showPanel(id, d, 'Your buttons are back to the usual amounts.');
	}
	if (a === 'm' && b === 'lim') return limitCard(id, d);
	if (a === 'm' && b === 'reset') return resetCard(id, d);
	if (a === 'r') return startOver(id, m.message_id, b === 'y', d);
	if (a === 'm' && b === 'hist') return history(id, d);
	if (a === 'm' && b === 'cancel') return cancelCard(id, d);
	if (a === 'm' && b === 'claim') return claim(id, d);
	if (a === 'm' && b === 'lofi') return lofiCard(id, d);
	// Buttons from messages the bot no longer sends.
	if (a === 'm' || a === 'k') return showPanel(id, d);
}

/** Everything on a panel. Trades only go through from the chat's current, fresh panel. */
/** Only the current panel trades. Any other message loses its buttons and the current one is shown. */
async function oldPanel(cb: CallbackQuery, m: Message, d: Deps) {
	await d.tg.answerCallback(cb.id, 'That panel is old. Here is the current one.');
	await d.tg.editButtons(m.chat.id, m.message_id, []);
	return showPanel(m.chat.id, d);
}

async function panelTap(cb: CallbackQuery, m: Message, action: string, arg: string, drawn: string, d: Deps) {
	const id = m.chat.id;
	const current = (await d.store.panelOf(id)) === m.message_id;
	if (action === 'b' || action === 's') {
		if (!current) return oldPanel(cb, m, d);
		const age = Math.floor(now(d) / 1000) - parseInt(drawn, 36);
		if (!(age >= 0 && age <= PANEL_TTL_SECS)) {
			await d.tg.answerCallback(cb.id, 'Prices refreshed. Tap again to trade.');
			return showPanel(id, d, undefined, { edit: m.message_id });
		}
		const amount = action === 'b' ? (/^\d+$/.test(arg) ? BigInt(arg) : null) : await sellAmount(id, arg, d);
		if (amount === null) {
			await d.tg.answerCallback(cb.id, 'I could not read your balance just now.');
			return showPanel(id, d, undefined, { edit: m.message_id });
		}
		return confirm(cb, m, action === 'b' ? 'buy' : 'sell', amount, d);
	}
	await d.tg.answerCallback(cb.id);
	if (action === 'r') return current ? showPanel(id, d, undefined, { edit: m.message_id }) : showPanel(id, d);
	if (action === 'o') return void (await d.tg.ask(id, `${ASK_AMOUNT} Send a number, like 2.5. To sell, send /sell and an amount.`, 'Amount of SUI'));
	if (action === 'e') return buttonsCard(id, d);
	if (action === 'l') return limitCard(id, d);
	if (action === 'h') return history(id, d);
}

/** A share (1 to 100, "half" or "all") of the DEEP in the trading balance, read now. Null when the chain can't be read. */
async function sellAmount(id: number, which: string, d: Deps): Promise<bigint | null> {
	const address = await d.store.addressOf(id);
	if (!address) return null;
	const h = await d.chain.holding(address, DEEP.type).catch(() => null);
	if (!h) return null;
	const share = which === 'all' ? 100 : which === 'half' ? 50 : /^\d{1,3}$/.test(which) ? Number(which) : 0;
	return share >= 1 && share <= 100 ? (h.trading * BigInt(share)) / 100n : null;
}

// === The panel ===

const coinLine = (t: Token, h: Holding | null) =>
	h ? `${t.symbol}: ${formatPlain(h.total, t)}${h.trading !== h.total ? ` (trading balance ${formatPlain(h.trading, t)})` : ''}` : `${t.symbol}: unknown (couldn't read the chain)`;

type View = { text: string; buttons: InlineButton[][] };

/** Reads the wallet, the limits and a price, and draws the panel. Unknowns say so; none is 0. */
async function panelView(id: number, address: string, d: Deps, header?: string): Promise<View> {
	const nowMs = now(d);
	const configRead = d.chain.readConfig();
	const holds = lofiRead(address, d);
	const [config, quote, limits, sui, deep, mine, lofi, gift] = await Promise.all([
		configRead.catch(() => null),
		// The quote needs only the fee, so it runs while the limits are read.
		configRead.then(async (c) => (c.live ? d.chain.quoteBuy(ONE_SUI, feeBpsFor(c.feeBps, (await holds) ?? null)) : null)).catch(() => null),
		d.chain.limitsOf(address).catch(() => null),
		d.chain.holding(address, SUI.type).catch(() => null),
		d.chain.holding(address, DEEP.type).catch(() => null),
		// Each button names its size, so falling back to the usual ones can't mislead anyone.
		d.store.buttonsOf(id).catch(() => DEFAULT_BUTTONS),
		holds,
		d.store.giftOpen(id, address).catch(() => false),
	]);
	const live = config?.live === true;
	const buyLimit = limits && d.chain.pickLimit(limits, SUI.type, nowMs);
	const sellLimit = limits && d.chain.pickLimit(limits, DEEP.type, nowMs);
	const left = buyLimit ? d.chain.remaining(buyLimit) : 0n;
	const low = buyLimit && (left * 5n <= buyLimit.cap || buyLimit.expiresAtMs - nowMs < 3 * DAY_MS);

	const empty = sui !== null && needsSui(sui);
	const room = buyLimit && sui ? min(left, sui.trading) : 0n;
	const fits = mine.buy.filter((a) => a <= room);
	// A size someone chose must not vanish without a word.
	const chosen = mine.buy.join() !== DEFAULT_BUTTONS.buy.join();
	const hidden = live && buyLimit && sui && chosen ? mine.buy.filter((a) => a > room) : [];

	const text = [
		...(header ? [header, ''] : []),
		`Weir · ${shortAddress(address)} · Sui testnet`,
		coinLine(SUI, sui),
		coinLine(DEEP, deep),
		...(empty ? ['', `${NO_SUI} Then tap Refresh.`] : []),
		'',
		`Buy limit: ${limits ? limitLine(buyLimit ?? null, SUI, nowMs) : "unknown (couldn't read the chain)"}`,
		...limitMeter(buyLimit ?? null),
		...(hidden.length ? [`Your ${hidden.map(buyName).join(' and ')} button${hidden.length > 1 ? 's need' : ' needs'} a bigger limit or trading balance.`] : []),
		...(low ? [left * 5n <= buyLimit.cap ? 'Most of your limit is used. Set a new one to keep trading.' : `Your limit ends ${when(buyLimit.expiresAtMs)}.`] : []),
		'',
		!config
			? "I couldn't read Weir's contract just now."
			: !live
				? 'Trading is paused right now.'
				: quote && quote.deepOut > 0n
					? `1 SUI buys about ${fmt(quote.deepOut, DEEP)} now.`
					: 'No price for DEEP right now.',
		...(config
			? [
					lofi
						? `❄️ Lofi holder: your fee is ${pct(feeBpsFor(config.feeBps, lofi))} instead of ${pct(config.feeBps)}, and Weir pays all your gas (/lofi).`
						: `Fee ${pct(config.feeBps)}, and Weir pays the gas on trades.${lofi === undefined ? ' I could not check for LOFI just now.' : ''}`,
					'The contract checks every trade against the Pyth price.',
				]
			: []),
	].join('\n');

	const t = Math.floor(nowMs / 1000).toString(36);
	const rows: InlineButton[][] = [];
	if (live && buyLimit && sui) {
		const sizes = fits.length ? fits : room > 0n ? [room] : [];
		if (sizes.length) rows.push(sizes.map((a) => go(`${sizes.length > 2 ? 'Buy' : 'Buy with'} ${fmt(a, SUI)}`, `p:b:${a}:${t}`)));
	}
	if (live && sellLimit && deep && deep.trading > 0n) rows.push(mine.sell.map((n) => red(`Sell ${sellName(n)}${mine.sell.length > 2 ? '' : ' DEEP'}`, `p:s:${n}:${t}`)));
	if (gift) rows.push([go(`Claim ${fmt(GIFT_MIST, SUI)} (test)`, 'm:claim')]);
	if (empty) rows.push([next('Get free test SUI', faucetUrl(address)), copy('Copy my address', address)]);
	rows.push([btn('Other amount', 'p:o'), btn('Settings', 'p:e'), btn('↻ Refresh', 'p:r')]);
	const first = !empty && (!buyLimit || low || left === 0n);
	const limitText = buyLimit ? 'Adjust limit' : 'Set my limit';
	rows.push([
		first ? blue(limitText, 'p:l') : btn(limits ? limitText : 'Limit', 'p:l'),
		...(buyLimit || sellLimit ? [btn('Cancel limit', 'm:cancel')] : []),
		url('Dashboard', dashboardUrl(id, d)),
	]);
	return { text, buttons: rows };
}

/**
 * Sends a fresh panel and makes it the current one; the panel it replaces loses its buttons.
 * `edit` redraws a panel in place instead. `keep` is a message that was the panel and is now a
 * receipt: its buttons stay.
 */
export async function showPanel(id: number, d: Deps, header?: string, opts: { edit?: number; keep?: number } = {}) {
	const address = await d.store.addressOf(id);
	if (!address) return linkCard(id, d);
	const view = await panelView(id, address, d, header);
	if (opts.edit !== undefined) return void (await d.tg.editMessage(id, opts.edit, view.text, view.buttons));
	const sent = await d.tg.sendMessage(id, view.text, view.buttons);
	await makeCurrent(id, sent.message_id, d, opts.keep);
}

/** Records `messageId` as the one message that can trade, and switches the old one off. */
async function makeCurrent(id: number, messageId: number, d: Deps, keep?: number) {
	const old = await d.store.swapPanel(id, messageId);
	if (old !== null && old !== messageId && old !== keep) await d.tg.editButtons(id, old, []).catch(() => {});
}

// === Linking and limits ===

async function start(id: number, d: Deps) {
	const address = await d.store.addressOf(id);
	if (!address) return linkCard(id, d, 'This is Weir. Trade on Sui from this chat, from your own wallet, inside a limit you sign.');
	await showPanel(id, d, `Your linked wallet (tap to copy):\n${address}`);
}

async function linkCard(id: number, d: Deps, welcome?: string) {
	const page = `${d.site}${linkPath(d.code(id))}`;
	const inSlush = slushBrowseUrl(page);
	await d.tg.sendPhoto(
		id,
		await linkPicture(inSlush),
		[
			...(welcome ? [welcome, '', 'First, connect your wallet.'] : ['Connect your Sui wallet']),
			'',
			'On this phone: tap "Open in Slush". In Slush, switch the network to Testnet first.',
			'On a computer: scan this code with your phone camera.',
			'',
			'Weir never sees your secret key. This link works once, for 15 minutes. Testnet only: no real money.',
		].join('\n'),
		[[next('Open in Slush', inSlush)], [url('Open in my browser instead', page)]],
	);
}

/** Asks first. The limit lives in the person's own wallet, so it has to say that this does not end it. */
async function resetCard(id: number, d: Deps) {
	const address = await d.store.addressOf(id);
	if (!address) return linkCard(id, d, 'You are already starting fresh. No wallet is linked to this chat.');
	const limits = await d.chain.limitsOf(address).catch(() => null);
	const active = limits && [SUI, DEEP].some((t) => d.chain.pickLimit(limits, t.type, now(d)));
	await d.tg.sendMessage(
		id,
		[
			'Start over?',
			'',
			`Weir will forget the wallet linked to this chat (${shortAddress(address)}) and your own buttons. Your history here starts empty.`,
			'Your money stays in your wallet. Nothing moves.',
			...(active === false ? [] : ['', `${active ? 'You still have a limit in that wallet.' : 'I could not check if you still have a limit in that wallet.'} Starting over does not end it. To end it, send /cancel first.`]),
		].join('\n'),
		[[red('Yes, start over', 'r:y'), btn('No, keep everything', 'r:n')]],
	);
}

async function startOver(id: number, messageId: number, yes: boolean, d: Deps) {
	if (!yes) {
		await d.tg.editMessage(id, messageId, 'Nothing changed.');
		return showPanel(id, d);
	}
	const panel = await d.store.startOver(id);
	await d.tg.editMessage(id, messageId, 'Done. Weir has forgotten your wallet and your buttons. To empty this chat too, delete it in Telegram.').catch(() => {});
	if (panel !== null) await d.tg.editButtons(id, panel, []).catch(() => {});
	return start(id, d);
}

/** Linked address, or a nudge to link first. */
async function linked(id: number, d: Deps): Promise<string | null> {
	const address = await d.store.addressOf(id);
	if (address) return address;
	await d.tg.sendMessage(id, 'Link your wallet first.');
	await linkCard(id, d);
	return null;
}

const limitLine = (l: Limit | null, t: Token, nowMs: number) =>
	!l
		? 'No active limit.'
		: `${fmt(chain.remaining(l), t)} left of ${fmt(l.cap, t)} · ends ${when(l.expiresAtMs)}${l.expiresAtMs - nowMs < 86_400_000 ? ' (soon)' : ''}`;

const limitMeter = (l: Limit | null) => (l ? [meter(chain.remaining(l), l.cap)] : []);

async function limitCard(id: number, d: Deps) {
	const address = await linked(id, d);
	if (!address) return;
	const [limits, sui] = await Promise.all([d.chain.limitsOf(address).catch(() => null), d.chain.holding(address, SUI.type).catch(() => null)]);
	const empty = sui !== null && needsSui(sui);
	const active = limits && d.chain.pickLimit(limits, SUI.type, now(d));
	const current = limits ? limitLine(active, SUI, now(d)) : 'Could not read your limit right now.';
	// A used-up buy limit can leave the one for selling, and that can be ended too.
	const any = limits && [SUI, DEEP].some((t) => d.chain.pickLimit(limits, t.type, now(d)));
	const page = `${d.site}${limitPath(d.code(id))}`;
	await d.tg.sendMessage(
		id,
		[
			`Your limit: ${current}`,
			...limitMeter(active),
			'',
			active
				? 'Adjust it to change how much SUI Weir may spend, or until when. The new limit replaces this one. Cancel it and Weir cannot spend anything. You sign either one in your wallet.'
				: 'Set a limit in your wallet: how much SUI Weir may spend, and until when.',
			'Weir can only buy DEEP with it and sell that DEEP back to SUI. Everything goes to your own wallet.',
			...(empty ? ['', `First: ${NO_SUI[0]!.toLowerCase()}${NO_SUI.slice(1)}`] : []),
		].join('\n'),
		[...(empty ? [[next('Get free test SUI', faucetUrl(address))]] : []), [next(active ? 'Adjust my limit in Slush' : 'Set my limit in Slush', slushBrowseUrl(page))], [url(active ? 'Adjust in my browser instead' : 'Open in my browser instead', page)], ...(any === false ? [] : [[red('Cancel my limit', 'm:cancel')]])],
	);
}

// An ordinary web page, never a Mini App: Telegram allows bots with a Mini App only TON's
// crypto features, and bots without one are exempt (core.telegram.org/bots/blockchain-guidelines).
const dashboardUrl = (id: number, d: Deps) => d.site + dashboardPath(d.viewCode(id));

async function dashboardCard(id: number, d: Deps) {
	if (!(await linked(id, d))) return;
	await d.tg.sendMessage(id, 'Your balances, limit, trades and profit on one page. The link only shows things and works for 24 hours. Keep it to yourself: anyone who has it can look.', [[url('Open my dashboard', dashboardUrl(id, d))]]);
}

async function cancelCard(id: number, d: Deps) {
	const address = await linked(id, d);
	if (!address) return;
	const page = `${d.site}${cancelPath(d.code(id))}`;
	await d.tg.sendMessage(
		id,
		'End your limit in your wallet. After that Weir cannot spend anything. You can also move your trading balance back to ordinary coins.',
		[[url('End my limit in Slush', slushBrowseUrl(page))], [url('Open in my browser instead', page)]],
	);
}

// === Free test SUI for the first people ===

/** One gift for each Telegram account and each wallet. Asking again never pays twice. */
async function claim(id: number, d: Deps, code?: string) {
	const say = (text: string, buttons?: InlineButton[][]) => d.tg.sendMessage(id, text, buttons);
	const amount = fmt(GIFT_MIST, SUI);
	if (code && rightCode(code)) await d.store.codeGiven(id);
	else if (!(await d.store.hasCode(id))) {
		await d.tg.ask(id, code ? `That is not the code. ${ASK_CODE}` : `${ASK_CODE} The first people to send it get ${amount} of test SUI.`, 'Code');
		return;
	}
	const address = await d.store.addressOf(id);
	if (!address) return linkCard(id, d, `${code ? 'Code accepted. ' : ''}Link your wallet first. If there are gifts left, the next message has a button for your free ${amount} (test).`);
	let g = await d.store.takeGift(id, address);
	if (g === 'gone') return void (await say('All the free test SUI has been claimed. You can still get some from Sui itself:', [[next('Get free test SUI', faucetUrl(address))]]));
	if (g === 'used') return void (await say('This wallet already had its free test SUI.'));
	const done = (digest: string) => [[url('View on Suiscan ↗', txUrl(digest))]];
	if (g.paid) return void (await say(`You already had your free ${amount}. It went to ${shortAddress(g.address)}.`, g.payment ? done(g.payment.digest) : undefined));
	if (!g.payment) {
		const p = await d.chain.signGift(g.address).catch((e) => void console.error('gift not signed:', e instanceof Error ? e.message : String(e)));
		if (!p) return void (await say(`I could not send it just now. Your ${amount} is kept for you: try again in a moment.`, [[go('Try again', 'm:claim')]]));
		// Written down before it is sent. If another tap got there first, that tap's payment is the one.
		if (await d.store.keepPayment(g.slot, p)) g = { ...g, payment: p };
		else return;
	}
	const p = g.payment!;
	const outcome = await d.chain.sendGift(p);
	if (outcome === 'unknown') return void (await say(`Your ${amount} is on its way, but I could not confirm it yet. Check again in a minute. You can't lose it or get it twice.`, [[btn('Check again', 'm:claim')]]));
	await d.store.endPayment(g.slot, p.digest, outcome === 'paid');
	if (outcome === 'failed') return void (await say(`That did not go through. Your ${amount} is kept for you: try again.`, [[go('Try again', 'm:claim')]]));
	await say(`${amount} sent to your wallet. It is test SUI, so it is worth nothing, but you can trade with it here.\n\nNext: set your limit, then tap Buy.`, done(p.digest));
	await d.chain.settled(p.digest);
	await showPanel(id, d);
}

// === Sending, and the Lofi perk ===

async function sendCard(id: number, d: Deps) {
	const address = await linked(id, d);
	if (!address) return;
	const lofi = await lofiRead(address, d);
	const page = `${d.site}${sendPath(d.code(id))}`;
	await d.tg.sendMessage(
		id,
		[
			'Send SUI or DEEP to any Sui address. You choose the amount on the page and sign it in your own wallet.',
			'Weir can never send your money by itself: your limit only lets it trade.',
			'',
			lofi ? '❄️ Lofi holder: Weir pays the gas.' : 'You pay a little gas. Lofi holders pay none (/lofi).',
		].join('\n'),
		[[next('Send from Slush', slushBrowseUrl(page))], [url('Open in my browser instead', page)]],
	);
}

async function lofiCard(id: number, d: Deps) {
	const address = await linked(id, d);
	if (!address) return;
	const [lofi, config] = await Promise.all([lofiRead(address, d), d.chain.readConfig().catch(() => null)]);
	const fee = config ? `${pct(feeBpsFor(config.feeBps, 'lofi'))} fee on trades instead of ${pct(config.feeBps)}` : 'Half the fee on trades';
	const head =
		lofi === undefined
			? 'I could not check Sui mainnet just now, so the usual fee applies. Try again in a moment.'
			: lofi
				? `❄️ You are a Lofi holder: ${HOLDS[lofi]}.`
				: 'This wallet does not hold enough LOFI or a Yeti yet.';
	await d.tg.sendMessage(
		id,
		[
			head,
			'',
			lofi ? 'What you get:' : 'What Lofi holders get:',
			`• ${fee}`,
			'• No gas at all: Weir pays it for your limits, cancels and sends too',
			'',
			...(lofi ? [] : ['To get it, hold 1,000 LOFI or one Mystic Yeti on Sui mainnet, in the wallet you linked:', address, '']),
			'Weir only looks at your mainnet wallet. It cannot touch anything there. Trading here is on testnet.',
		].join('\n'),
		[[...(lofi ? [] : [btn('Check again', 'm:lofi')]), btn('Back to the panel', 'p:r')]],
	);
}

// === The person's own buttons ===

async function buttonsCard(id: number, d: Deps) {
	const address = await linked(id, d);
	if (!address) return;
	const b = await d.store.buttonsOf(id);
	await d.tg.sendMessage(
		id,
		[`Linked wallet: ${shortAddress(address)}`, '', 'Your one-tap buttons', '', `Buy with: ${b.buy.map(buyName).join(', ')}`, `Sell: ${b.sell.map(sellName).join(', ')}`, '', `You can have up to ${MAX_EACH} of each. A button trades as soon as you tap it, always inside your limit.`].join('\n'),
		[[btn('Change buy', 'e:b'), btn('Change sell', 'e:s')], [btn('Use the usual ones', 'e:d'), btn('Start over', 'm:reset')], [btn('Back to the panel', 'p:r')]],
	);
}

const askButtons = async (id: number, side: 'buy' | 'sell', d: Deps) =>
	void (await (side === 'buy'
		? d.tg.ask(id, `${ASK_BUY_BUTTONS} Send up to ${MAX_EACH} amounts of SUI with spaces between them, like 0.5 1 5`, '0.5 1 5')
		: d.tg.ask(id, `${ASK_SELL_BUTTONS} Send up to ${MAX_EACH} percentages of your DEEP with spaces between them, like 25 50 100`, '25 50 100')));

async function saveButtons(id: number, side: 'buy' | 'sell', text: string, d: Deps) {
	if (!(await linked(id, d))) return;
	if (text.startsWith('/')) return void (await d.tg.sendMessage(id, 'Your buttons are unchanged. Send that again to use it as a command.'));
	const p = side === 'buy' ? parseBuy(text) : parseSell(text);
	if (!p.ok) {
		await d.tg.sendMessage(id, `${p.why} Your buttons are unchanged.`);
		return askButtons(id, side, d);
	}
	await d.store.setButtons(id, { [side]: p.sizes });
	const names = side === 'buy' ? (p.sizes as bigint[]).map(buyName) : (p.sizes as number[]).map(sellName);
	await showPanel(id, d, `Saved. Your ${side} buttons: ${names.join(', ')}.`);
}

// === Quotes for typed amounts ===

/** `feeBps` is what this person pays: the set fee, or half of it for a Lofi holder. */
type Ready = { address: string; limit: Limit; config: BotConfig; trading: bigint; feeBps: bigint; lofi: Lofi };

const feeLine = (fee: bigint, r: Ready) => `Fee ${fmt(fee, SUI)} (${pct(r.feeBps)}${r.lofi ? `, half price for Lofi holders` : ''}), and Weir pays the gas`;

type Say = (text: string, buttons?: InlineButton[][]) => Promise<unknown>;

/** Checks everything a trade needs and says what is missing. Null when the trade can't go ahead. */
async function ready(
	id: number,
	kind: 'buy' | 'sell',
	amount: bigint | 'all',
	d: Deps,
	say: Say,
	/** A config read the caller already started. */
	configRead: Promise<BotConfig> = d.chain.readConfig(),
): Promise<(Ready & { amount: bigint }) | null> {
	const stop = async (text: string, buttons?: InlineButton[][]) => {
		await say(text, buttons);
		return null;
	};
	const address = await linked(id, d);
	if (!address) return null;
	const token = kind === 'buy' ? SUI : DEEP;
	let config, limits, hold, lofi;
	try {
		[config, limits, hold, lofi] = await Promise.all([configRead, d.chain.limitsOf(address), d.chain.holding(address, token.type), lofiRead(address, d)]);
	} catch {
		return stop('I could not read the chain just now. Nothing was spent. Try again in a moment.');
	}
	if (!config.live) return stop('Trading is paused right now. Nothing was spent.');
	const limit = d.chain.pickLimit(limits, token.type, now(d));
	if (!limit) return stop('You have no active limit. Set one first.', [[blue('Set my limit', 'm:lim')]]);
	const take = amount === 'all' ? hold.trading : amount;
	if (take <= 0n) {
		const extra = kind === 'sell' && hold.coins > 0n ? ` You hold ${fmt(hold.coins, DEEP)} as ordinary coins, which the bot can't sell.` : '';
		return stop(`Nothing to ${kind === 'buy' ? 'spend' : 'sell'} in your trading balance.${extra}`);
	}
	const left = d.chain.remaining(limit);
	if (take > left) {
		const instead = kind === 'buy' ? `q:b:${left}` : `q:s:${formatPlain(left, token)}`;
		return stop(`That is more than your limit has left (${fmt(left, token)}).`, [
			...(left > 0n ? [[btn(`${kind === 'buy' ? 'Buy with' : 'Sell'} ${fmt(left, token)} instead`, instead)]] : []),
			[blue('Set a new limit', 'm:lim')],
		]);
	}
	if (hold.trading < take) return stop(`Your trading balance has ${fmt(hold.trading, token)}, not enough for ${fmt(take, token)}. Add SUI with /limit.`);
	return { address, limit, config, trading: hold.trading, amount: take, feeBps: feeBpsFor(config.feeBps, lofi ?? null), lofi };
}

const formatPlain = (v: bigint, t: Token) => {
	const base = 10n ** BigInt(t.decimals);
	const frac = (v % base).toString().padStart(t.decimals, '0').replace(/0+$/, '');
	return `${v / base}${frac ? `.${frac}` : ''}`;
};

/** A typed amount gets a quote with one Buy button. That card becomes the current panel. */
async function quoteCard(id: number, text: string, buttons: InlineButton[][], d: Deps) {
	const sent = await d.tg.sendMessage(id, text, buttons);
	await makeCurrent(id, sent.message_id, d);
}

async function buyQuote(id: number, text: string, d: Deps) {
	const amount = toUnits(text, SUI.decimals);
	if (!amount) return void (await d.tg.sendMessage(id, 'Send an amount of SUI, like /buy 1'));
	const say: Say = (t, b) => d.tg.sendMessage(id, t, b);
	const r = await ready(id, 'buy', amount, d, say);
	if (!r) return;
	const q = await d.chain.quoteBuy(r.amount, r.feeBps).catch(() => null);
	if (!q) return void (await say('I could not get a price just now. Nothing was spent.'));
	if (q.deepOut === 0n) return void (await say(`${fmt(r.amount, SUI)} is too small to fill right now. Try a bit more.`));
	await quoteCard(
		id,
		[
			`Buy DEEP with ${fmt(r.amount, SUI)}`,
			'',
			`You get about ${fmt(q.deepOut, DEEP)}`,
			`At least ${fmt(d.chain.withSlippage(q.deepOut, SLIPPAGE_BPS), DEEP)}, or it doesn't happen`,
			feeLine(q.fee, r),
			...(q.suiUnfilled > 0n ? [`About ${fmt(q.suiUnfilled, SUI)} won't fill and comes back to you`] : []),
			`Limit after: ${fmt(d.chain.remaining(r.limit) - r.amount, SUI)} left`,
		].join('\n'),
		[[go(`Buy with ${fmt(r.amount, SUI)}`, `ok:b:${r.amount}`), btn('Cancel', 'x')]],
		d,
	);
}

async function sellQuote(id: number, text: string, d: Deps) {
	const say: Say = (t, b) => d.tg.sendMessage(id, t, b);
	let amount: bigint | 'all' | null;
	if (text === 'all') amount = 'all';
	else if (text === 'half') {
		if (!(await linked(id, d))) return;
		amount = await sellAmount(id, 'half', d);
		if (amount === null) return void (await say('I could not read your balance just now.'));
	} else amount = toUnits(text, DEEP.decimals);
	if (amount === null) return void (await say('Send an amount of DEEP, like /sell 25, or /sell all'));
	const r = await ready(id, 'sell', amount, d, say);
	if (!r) return;
	const q = await d.chain.quoteSell(r.amount, r.feeBps).catch(() => null);
	if (!q) return void (await say('I could not get a price just now. Nothing was spent.'));
	if (q.suiOut <= 0n) return void (await say(`${fmt(r.amount, DEEP)} is too small to sell right now.`));
	await quoteCard(
		id,
		[
			`Sell ${fmt(r.amount, DEEP)}`,
			'',
			`You get about ${fmt(q.suiOut, SUI)}`,
			`At least ${fmt(d.chain.withSlippage(q.suiOut, SLIPPAGE_BPS), SUI)}, or it doesn't happen`,
			feeLine(q.fee, r),
			...(q.deepUnfilled > 0n ? [`About ${fmt(q.deepUnfilled, DEEP)} won't fill and comes back to you`] : []),
		].join('\n'),
		[[red(`Sell ${fmt(r.amount, DEEP)}`, `ok:s:${r.amount}`), btn('Cancel', 'x')]],
		d,
	);
}

// === Trades ===

/**
 * Trades once for this message (a panel or a quote card), turns the message into the receipt,
 * then sends a fresh panel. The key is the chat and the message: a second tap or a Telegram
 * retry finds the row and never trades twice.
 */
async function confirm(cb: CallbackQuery, m: Message, kind: 'buy' | 'sell', amount: bigint, d: Deps) {
	const id = m.chat.id;
	const key = `${id}:${m.message_id}`;
	const edit = (t: string, b?: InlineButton[][]) => d.tg.editMessage(id, m.message_id, t, b);
	const row = await d.store.startTrade({ key, chatId: id, kind, amount });
	if (!row) {
		await d.tg.answerCallback(cb.id, 'Already on it');
		const prev = await d.store.getTrade(key);
		if (prev?.status === 'pending' && prev.digest) return report(kind, key, await d.chain.checkTrade(kind, prev.digest), d, edit);
		return;
	}
	await d.tg.answerCallback(cb.id, kind === 'buy' ? 'Buying…' : 'Selling…');
	await edit(`${kind === 'buy' ? 'Buying DEEP with' : 'Selling'} ${fmt(amount, kind === 'buy' ? SUI : DEEP)}…`);
	const digest = await tradeOnce(kind, key, id, amount, d, edit);
	// The receipt is already shown; the next panel waits for the chain to index the trade.
	if (digest) await d.chain.settled(digest);
	await showPanel(id, d, undefined, { keep: m.message_id });
}

/** Makes the trade and shows its receipt. Returns the digest when something was sent. */
async function tradeOnce(kind: 'buy' | 'sell', key: string, id: number, amount: bigint, d: Deps, edit: (t: string, b?: InlineButton[][]) => Promise<unknown>) {
	// The fresh quote and the Pyth prices need only the config, so they are read while the
	// limit and balance are checked. If a check refuses, they are dropped unsent.
	const configRead = d.chain.readConfig();
	// The holder check is remembered for a minute, so this is the same answer `ready` gets.
	const feeRead = Promise.all([configRead, d.store.addressOf(id).then((a) => (a ? lofiRead(a, d) : undefined))]).then(([c, lofi]) => feeBpsFor(c.feeBps, lofi ?? null));
	const minOut = feeRead
		.then((fee) => (kind === 'buy' ? d.chain.quoteBuy(amount, fee).then((q) => q.deepOut) : d.chain.quoteSell(amount, fee).then((q) => q.suiOut)))
		.then(
			(q) => {
				if (q <= 0n) throw new Error('The order book has nothing to fill this right now. Nothing was spent.');
				return d.chain.withSlippage(q, SLIPPAGE_BPS);
			},
			() => {
				throw new Error(NO_PRICE);
			},
		);
	const prices = configRead.then((c) => d.chain.tradePrices(undefined, c)).catch((): PriceCheck => ({ ok: false, error: NO_PRICE }));
	// Seen here so a refusal below never leaves it as an unhandled rejection; runTrade awaits it.
	minOut.catch(() => {});
	const r = await ready(
		id,
		kind,
		amount,
		d,
		async (t, b) => {
			await d.store.updateTrade(key, { status: 'failed', error: t });
			await edit(/Nothing was spent/.test(t) ? t : `${t}\nNothing was spent.`, b);
		},
		configRead,
	);
	if (!r) return null;
	try {
		const outcome = await d.chain.runTrade(kind, r.limit, amount, minOut, (digest) => d.store.updateTrade(key, { status: 'pending', digest }), {
			feeBps: r.feeBps,
			config: r.config,
			prices,
			wait: false,
		});
		await report(kind, key, outcome, d, edit, r.lofi ? ` (Lofi holder: ${pct(r.feeBps)})` : '');
		return outcome.digest || null;
	} catch (e) {
		const t = await d.store.getTrade(key);
		if (t?.digest) {
			await report(kind, key, { status: 'unknown', digest: t.digest, error: String(e) }, d, edit);
			return t.digest;
		}
		await d.store.updateTrade(key, { status: 'failed', error: e instanceof Error ? e.message : String(e) });
		await edit(NO_PRICE);
		return null;
	}
}

/** The receipt: what the chain measured, the floor the contract checked, and the proof. */
async function report(kind: 'buy' | 'sell', key: string, o: TradeOutcome, d: Deps, edit: (t: string, b?: InlineButton[][]) => Promise<unknown>, feeNote = '') {
	const proof = o.digest ? [[url('View on Suiscan ↗', txUrl(o.digest)), copy('Copy transaction ID', o.digest)]] : [];
	if (o.status === 'success') {
		const x = o.result;
		const result: Record<string, string> =
			x.kind === 'buy'
				? { suiSpent: String(x.suiSpent), fee: String(x.fee), suiRefunded: String(x.suiRefunded), deepReceived: String(x.deepReceived), floor: String(x.floor) }
				: { deepSpent: String(x.deepSpent), fee: String(x.fee), deepRefunded: String(x.deepRefunded), suiReceived: String(x.suiReceived), floor: String(x.floor) };
		await d.store.updateTrade(key, { status: 'success', digest: o.digest, result });
		const text =
			x.kind === 'buy'
				? [
						`Bought ${fmt(x.deepReceived, DEEP)} for ${fmt(x.suiSpent - x.suiRefunded, SUI)}`,
						`Fee ${fmt(x.fee, SUI)}${feeNote} · gas paid by Weir${x.suiRefunded > 0n ? ` · ${fmt(x.suiRefunded, SUI)} didn't fill and went back to you` : ''}`,
						`The contract would not have taken less than ${fmt(x.floor, DEEP)}.`,
						'The DEEP is in your wallet.',
					]
				: [
						`Sold ${fmt(x.deepSpent - x.deepRefunded, DEEP)} for ${fmt(x.suiReceived, SUI)}`,
						`Fee ${fmt(x.fee, SUI)}${feeNote} · gas paid by Weir${x.deepRefunded > 0n ? ` · ${fmt(x.deepRefunded, DEEP)} didn't fill and went back to you` : ''}`,
						`The contract would not have paid less than ${fmt(x.floor, SUI)} before the fee.`,
						'The SUI is in your wallet.',
					];
		await edit(text.join('\n'), proof);
		return;
	}
	if (o.status === 'failed') {
		await d.store.updateTrade(key, { status: 'failed', digest: o.digest || undefined, error: o.error });
		await edit(`The ${kind} did not go through: ${o.error}${/Nothing was spent/.test(o.error) ? '' : '\nNothing was spent.'}`, proof);
		return;
	}
	// Unknown: it may have worked. Say so plainly and never send it again.
	await d.store.updateTrade(key, { status: 'unknown', digest: o.digest, error: o.error });
	await edit(`Sent, but I can't see the result yet. It may have gone through, so I won't send it again.\nCheck it here, or send /history in a minute.`, proof);
}

// === History ===

const tradeLine = (t: TradeRow) => {
	const r = t.result;
	const what =
		t.kind === 'buy'
			? r
				? `Bought ${fmt(BigInt(r.deepReceived), DEEP)} for ${fmt(BigInt(r.suiSpent) - BigInt(r.suiRefunded), SUI)}`
				: `Buy with ${fmt(t.amount, SUI)}`
			: r
				? `Sold ${fmt(BigInt(r.deepSpent) - BigInt(r.deepRefunded), DEEP)} for ${fmt(BigInt(r.suiReceived), SUI)}`
				: `Sell ${fmt(t.amount, DEEP)}`;
	const status = { success: '✓', failed: '✕ failed', pending: '… sending', unknown: '? not confirmed yet' }[t.status];
	return `${status} ${what}${t.digest ? `\n   ${txUrl(t.digest)}` : ''}`;
};

async function history(id: number, d: Deps) {
	if (!(await linked(id, d))) return;
	const trades = await d.store.recentTrades(id, 8);
	// Recheck anything we couldn't confirm before, so history never shows a stale "unknown".
	for (const t of trades) {
		if ((t.status === 'pending' || t.status === 'unknown') && t.digest) {
			const o = await d.chain.checkTrade(t.kind, t.digest);
			if (o.status !== 'unknown') await report(t.kind, t.key, o, d, async () => {});
		}
	}
	const fresh = await d.store.recentTrades(id, 8);
	await d.tg.sendMessage(id, fresh.length ? `Your last trades:\n\n${fresh.map(tradeLine).join('\n')}` : 'No trades yet.', [[btn('Back to the panel', 'p:r')]]);
}
