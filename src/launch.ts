// Until launch the front page says only what is coming. Set this to true to open the full site.
// The wallet pages, the dashboard and /privacy work either way, because the bot links to them.
export const LAUNCHED = false;

/** What browser tabs and link previews say. */
export const head = LAUNCHED
	? {
			title: 'Weir: trade on Sui from Telegram. Keep your key.',
			description: 'Weir is a Telegram trading bot for Sui. It trades from your own wallet, inside a limit you sign, and never sees your secret key. On testnet, no real money.',
			ogTitle: 'Weir: trade from Telegram, keep your key',
			ogDescription: 'A trading bot for Sui that uses your own wallet, inside a limit you sign. On testnet, no real money.',
			image: 'og.jpg',
			imageAlt: 'Weir. Trade from Telegram. Keep your key.',
			noscript: 'Weir is a Telegram trading bot for Sui testnet. This page needs JavaScript. The bot is at https://t.me/WeirTradeBot',
		}
	: {
			title: 'Weir',
			description: 'Keep your key. Coming to Sui.',
			ogTitle: 'Weir',
			ogDescription: 'Keep your key. Coming to Sui.',
			image: 'og-soon.jpg',
			imageAlt: 'Weir. Coming to Sui.',
			noscript: 'Weir. Keep your key. Coming to Sui.',
		};
