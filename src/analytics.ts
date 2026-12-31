import { inject } from '@vercel/analytics';

// Vercel counts visits to the front page and /privacy. It is never loaded on the wallet pages or
// the dashboard, because their addresses hold private codes. Anything after ? or # is cut off too,
// except the utm_ tags we put on our own links.

export function countVisit() {
	inject({
		framework: 'react',
		beforeSend: (e) => {
			const u = new URL(e.url);
			if (u.pathname !== '/' && !/^\/privacy\/?$/.test(u.pathname)) return null;
			for (const k of [...u.searchParams.keys()]) if (!k.startsWith('utm_')) u.searchParams.delete(k);
			u.hash = '';
			return { ...e, url: u.toString() };
		},
	});
}
