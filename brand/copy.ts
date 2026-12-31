// Every word on the brand pictures and the bot's Telegram profile, in one place.
// Rule: only what is true today. Testnet is said wherever trading is mentioned.

export const line = 'Trade from Telegram. Keep your key.';

/** Limits: name 64, about 120, description 512 (core.telegram.org/bots/api, read 2026-12-21). */
export const profile = {
	name: 'Weir',
	about: 'Trade on Sui from this chat, from your own wallet, inside a limit you sign. Testnet: no real money.',
	description: [
		'Trade on Sui from this chat, using your own wallet.',
		'',
		'1. Link your wallet in Slush.',
		'2. Sign a limit: how much Weir may spend, and until when.',
		'3. Buy and sell from the chat.',
		'',
		'Weir never sees your secret key. The chain stops it at your limit, and you can end the limit any time.',
		'',
		'Runs on Sui testnet for now. No real money.',
	].join('\n'),
	commands: [
		{ command: 'buy', description: 'Buy DEEP with SUI' },
		{ command: 'sell', description: 'Sell DEEP for SUI' },
		{ command: 'balance', description: 'Your wallet and what is left of your limit' },
		{ command: 'dashboard', description: 'Balances, limit, trades and profit' },
		{ command: 'buttons', description: 'Choose the amounts on your buttons' },
		{ command: 'limit', description: 'Set how much Weir may spend' },
		{ command: 'secure', description: 'Is your wallet key post-quantum' },
		{ command: 'history', description: 'Your last trades' },
		{ command: 'cancel', description: 'End your limit' },
		{ command: 'send', description: 'Send SUI or DEEP, signed in your wallet' },
		{ command: 'lofi', description: 'Half fees and free gas for Lofi holders' },
		{ command: 'claim', description: 'Free test SUI for the first people' },
		{ command: 'link', description: 'Connect your Sui wallet' },
	],
};

export const x = {
	name: 'Weir',
	bio: 'Trade on Sui from Telegram, from your own wallet, inside a limit you sign. We never hold your key. On testnet.',
	posts: [
		{
			image: 'post-1-intro',
			text: 'Most Telegram trading bots make you a wallet and keep its key.\n\nWeir trades from the wallet you already have, inside a limit you sign once. The chain stops it at the limit. We never see your key.\n\nRunning on Sui testnet.',
		},
		{
			image: 'post-2-name',
			text: 'Sui is named after 水, water.\n\nA weir is a low wall across a river. It doesn’t own the water, it only sets how much goes through.\n\nThat is the whole product.',
		},
		{
			image: 'post-3-logo',
			text: 'Many of the boards that measure rivers are printed with a row of Es.\n\nTurn one on its side and you get a W, and a weir: two channels, a low wall between them, and water that stops level with the wall.',
		},
		{
			image: 'post-4-limit',
			text: 'What happens when Weir tries to spend more than you allowed?\n\nThe chain refuses it and the money stays in your wallet. The limit is a Sui allowance you signed, not a setting on our server.',
		},
	],
};
