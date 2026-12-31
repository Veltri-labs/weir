import { EXPLORER, TRADE_PKG } from '../shared/deployment';
import type { IconName } from './brand/icons';

// Every word on the site. Claims stay true to what exists today: linking, limits and DEEP/SUI
// trading are live on testnet. Nothing that isn't built is promised.

// The live bot on Telegram. Every "Open the bot" button goes here.
export const BOT_URL = 'https://t.me/WeirTradeBot';
export const X_URL = 'https://x.com/WeirTradeBot';
export const CONTRACT_URL = `${EXPLORER}/object/${TRADE_PKG}`;

export const nav = [
	{ href: '/#how', label: 'How it works' },
	{ href: '/#safety', label: 'Safety' },
	{ href: '/#questions', label: 'Questions' },
];

export const facts = [
	{ big: '0', label: 'secret keys held', note: 'You trade from the wallet you already have' },
	{ big: '0.5%', label: 'fee on each trade', note: 'Half that for Lofi holders. The contract caps it at 1%' },
	{ big: '0', label: 'gas to pay when you trade', note: 'Weir pays it' },
	{ big: '90', label: 'days at most', note: 'Then your limit ends by itself' },
];

export const hero = {
	eyebrow: 'A Telegram trading bot for Sui',
	title: ['Trade from', 'Telegram.', 'Keep your key.'],
	lede: 'Weir trades from the wallet you already have, inside a limit you sign. It never sees your secret key, and the chain stops it at your limit.',
	how: 'How it works',
};

export const demo = {
	label: 'Example',
	title: 'Your limit',
	cap: 10,
	ends: 'Ends in 7 days',
	trades: [
		{ amount: 2, what: '/buy 2 · DEEP' },
		{ amount: 3, what: '/buy 3 · DEEP' },
		{ amount: 1, what: 'Buy with 1 SUI · DEEP' },
		{ amount: 3, what: '/buy 3 · DEEP' },
	],
	refused: { amount: 2, what: '/buy 2 · DEEP' },
	refusedNote: 'Refused by the chain: it would pass your 10 SUI limit',
};

export const steps: { icon: IconName; title: string; body: string }[] = [
	{
		icon: 'link',
		title: 'Link your wallet',
		body: 'Send /start to the bot and tap Open in Slush. You sign a message to show the wallet is yours. It moves no money, and Weir learns only your address.',
	},
	{
		icon: 'limit',
		title: 'Sign a limit',
		body: 'Choose how much SUI Weir may spend and when that ends, up to 90 days. It’s a Sui allowance on chain, not a setting on our server. End it any time with /cancel.',
	},
	{
		icon: 'buy',
		title: 'Trade from the chat',
		body: 'One panel shows your balances, your limit and the price. Tap to buy or sell on DeepBook, with amounts you choose, and what you get lands in your own wallet.',
	},
];

export const how = { eyebrow: 'How it works', title: 'Two signatures. Then you just tap.' };

// The panel in the page. Rates are from a real testnet run on 2026-12-25: 37 DEEP bought for
// 0.9862 SUI, and the same 37 DEEP sold for 0.906 SUI.
export const panel = {
	label: 'Example · try it',
	bot: 'Weir',
	wallet: '0x4f2c…a91e',
	sui: 12,
	cap: 3,
	deepPerSui: 37,
	suiPerDeep: 0.906 / 37,
	hint: 'Tap a button. This is a copy of the bot’s panel, so nothing is really traded.',
};

export const safety = {
	eyebrow: 'Safety',
	title: 'Two walls, both on chain',
	lede: 'A limit stops a bot from spending too much. It doesn’t stop a bad price. So Weir has a second wall: the contract checks every trade against the Pyth market price and refuses one that falls too far below it.',
	drill: {
		title: 'We attacked our own contract',
		body: 'Say someone steals the bot’s key. They post fake offers at ten times the price and trade your 10 SUI limit into them.',
		rows: [
			{ label: 'With a limit alone', lost: 9.8, result: 'Attacker takes 9.8 SUI' },
			{ label: 'With the price check', lost: 0, result: 'Refused. You keep all 10 SUI' },
		],
		total: 10,
		note: 'Measured in our contract tests on a DeepBook pool. The check is loose on testnet, up to 50% below market, because test prices are far from real ones.',
	},
};

export const rules = {
	title: 'What Weir can and can’t do',
	can: [
		{ text: 'Trade inside the limit you signed', by: 'Sui allowance' },
		{ text: 'Send what it buys to your wallet', by: 'Our contract' },
		{ text: 'Trade until you cancel or time runs out', by: 'Sui allowance' },
	],
	cannot: [
		{ text: 'See or store your secret key', by: 'It never asks for it' },
		{ text: 'Spend past your limit or after it ends', by: 'Sui allowance' },
		{ text: 'Take a price far below the market', by: 'Pyth price check' },
		{ text: 'Charge more than 1%', by: 'Our contract' },
	],
	proof: 'Read the contract on Suiscan',
};

// The full story, with sources, is in README.md.
export const name = {
	eyebrow: 'Why it’s called Weir',
	title: 'It doesn’t own the river.',
	glyphs: [
		{ char: '水', caption: 'Sui · Water' },
		{ char: '堰', caption: 'Weir · The low wall' },
	],
	body: [
		'Sui is named after 水, water. A weir (say “weer”) is a low wall across a river. It sets how much goes through and leaves the rest where it was.',
		'At Dujiangyan in China, builders divided a river instead of damming it, around 256 BC. When too much comes down the channel, it spills over a low wall and back to the river. Weir does the same with money.',
	],
	map: [
		['The river', 'Your wallet. It stays yours.'],
		['The channel', 'What Weir may trade with'],
		['The low wall', 'The limit you sign'],
		['What spills back', 'Anything over the limit. It never leaves your wallet.'],
	] as [string, string][],
	logo: 'The logo is the E printed on river gauges, turned on its side.',
};

export const questions = {
	eyebrow: 'Questions',
	title: 'Before you try it',
	list: [
		{ q: 'Is this real money?', a: 'No. Weir runs on Sui testnet, where the coins are free and worth nothing. Get test SUI from faucet.sui.io.' },
		{ q: 'What do I need?', a: 'Telegram and the Slush wallet, with its network set to Testnet. A little test SUI covers your limit and the gas for signing it.' },
		{ q: 'What can I trade?', a: 'DEEP and SUI, on DeepBook. That’s the only pair today.' },
		{ q: 'What does it cost?', a: '0.5% of each trade. Weir pays the gas on trades. You pay a small amount of gas when you set or end your limit, or send coins.' },
		{ q: 'What do Lofi holders get?', a: 'Half the fee, 0.25%, and no gas to pay at all: Weir also covers your limits, cancels and sends. Hold 1,000 LOFI or a Mystic Yeti on Sui mainnet, in the wallet you link. Weir only looks at it there, and the trading is on testnet. Send /lofi to check.' },
		{ q: 'Can I see how I’m doing?', a: 'Yes. Send /dashboard for one page with your balances, your limit, every trade and your profit or loss. It can only show things, never spend.' },
		{ q: 'How do I stop it?', a: 'Send /cancel and sign in your wallet. After that Weir can’t spend anything. If you do nothing, the limit ends on the date you chose.' },
		{ q: 'What if Weir disappears?', a: 'Your money is in your own wallet the whole time, not in an account with us. The limit still ends on its date.' },
		{ q: 'What am I trusting?', a: 'Our contract. It has our own tests but no outside audit yet, and we can still upgrade it. That’s one reason Weir is on testnet only.' },
	],
};

export const finale = {
	title: ['Your river.', 'Your limit.', 'Your key.'],
	body: 'Open the bot, link a wallet, and make a test trade. No real money.',
	scan: 'Scan with your phone',
};

export const privacy = {
	eyebrow: 'Privacy',
	title: 'What Weir knows',
	updated: 'Last changed 31 December 2026',
	sections: [
		{
			h: 'What we store',
			p: [
				'Your Telegram chat number and the wallet address you linked, so the bot knows which wallet belongs to which chat.',
				'Whether your address holds LOFI or a Mystic Yeti on Sui mainnet is looked up when it is needed, and not stored.',
				'What type of key your wallet signs with, read from its public signatures. Never the key itself.',
				'Trades you make through the bot: buy or sell, the amount, the result, the time and the transaction ID.',
				'The first time you open the bot, open the link page, link a wallet and set a limit, so we can see where people get stuck.',
				'Whether you used a launch code and got free test SUI, with your chat number, your address and the payment.',
				'The buy and sell amounts you choose for your buttons.',
				'When Weir pays the gas for you, your address and the time, to keep it within a daily number.',
				'A scrambled copy of each used link code, so a link can’t be used twice.',
			],
		},
		{ h: 'Starting over', p: ['Send /reset and the bot forgets which wallet is linked to your chat and your buttons, and your history there starts empty. We keep the past trades, free test SUI and first-time steps, for our totals and so a gift is given only once.'] },
		{ h: 'What we never ask for', p: ['Your secret key or recovery phrase. Anyone who asks for them in Weir’s name is not us.'] },
		{ h: 'What is public anyway', p: ['Your address, your limit and your trades are on the Sui blockchain. Anyone can see them, and nobody can delete them.'] },
		{
			h: 'Who else handles it',
			p: ['Telegram carries the messages. Vercel runs the bot and this site, and Neon stores the database. Your wallet app and the Sui network handle what you sign.'],
		},
		{
			h: 'Your dashboard link',
			p: ['The bot makes a private link to your dashboard that works for 24 hours. Anyone you give it to can see your balances and trades until then. They can’t spend or change anything.'],
		},
		{ h: 'This website', p: ['It has no ads and no tracking cookies. Vercel counts visits to the front page and this page: the page, where you came from, your country and your kind of device. It is not loaded on the pages where you link, set a limit or send, or on your dashboard.'] },
	],
};

export const linkPage = {
	eyebrow: 'Link · Step 1 of 3',
	title: ['Link your', 'wallet'],
	lede: 'Connect your Sui wallet to Weir on Telegram. Weir never sees your secret key.',
	does: ['Proves this wallet is yours', 'Tells Weir your address'],
	doesNot: ['Move any money', 'Approve any spending', 'Share your secret key'],
	steps: ['Connect', 'Sign', 'Done'],
};

export const footer = 'Sui testnet · No real money';
