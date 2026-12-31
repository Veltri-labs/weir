import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { countVisit } from './analytics';
import { Atmosphere } from './Atmosphere';
import { LAUNCHED } from './launch';
import { Privacy } from './Privacy';
import { Soon } from './Soon';
import './style.css';

// Left out of the build until launch. `pnpm dev` always shows it.
const Home = LAUNCHED || import.meta.env.DEV ? lazy(() => import('./Home').then((m) => ({ default: m.Home }))) : Soon;
// The wallet pages carry the Sui SDK, so the home page never downloads it.
const Link = lazy(() => import('./Link').then((m) => ({ default: m.Link })));
const LimitPage = lazy(() => import('./Limit').then((m) => ({ default: m.LimitPage })));
const SendPage = lazy(() => import('./Limit').then((m) => ({ default: m.SendPage })));
const CancelPage = lazy(() => import('./Limit').then((m) => ({ default: m.CancelPage })));

const [, page, code] = /^\/(link|limit|cancel|send)\/([A-Za-z0-9_-]+)\/?$/.exec(location.pathname) ?? [];
const Wallet = page === 'link' ? Link : page === 'limit' ? LimitPage : page === 'cancel' ? CancelPage : page === 'send' ? SendPage : null;
const isPrivacy = /^\/privacy\/?$/.test(location.pathname);

if (!page) countVisit();

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<Atmosphere calm={!!page || isPrivacy} />
		<div className="page">
			<Suspense fallback={null}>{Wallet && code ? <Wallet code={code} /> : isPrivacy ? <Privacy /> : <Home />}</Suspense>
		</div>
	</StrictMode>,
);
