// Shared by the link page and the server, so both build the exact bytes the wallet signs.

export function linkMessage(code: string): string {
	return ['Link this wallet to Weir on Telegram.', 'This sends no money and approves no spending.', `Code: ${code}`].join('\n');
}

/** The bot on Telegram, for the way back from the pages. */
export const BOT_NAME = 'WeirTradeBot';

export const linkPath = (code: string) => `/link/${code}`;
export const limitPath = (code: string) => `/limit/${code}`;
export const cancelPath = (code: string) => `/cancel/${code}`;
/** The code sits after the #, which browsers never send to a server or to the next site. */
export const dashboardPath = (viewCode: string) => `/dashboard#${viewCode}`;

// Opens a web page inside the Slush app's own browser, where the wallet is already connected.
// Same link format Yosuku uses for its phone sign-in.
export const slushBrowseUrl = (url: string) => `https://my.slush.app/browse/${encodeURIComponent(url)}`;

export const shortAddress = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

export const isAddress = (a: unknown): a is string => typeof a === 'string' && /^0x[0-9a-f]{64}$/.test(a);
