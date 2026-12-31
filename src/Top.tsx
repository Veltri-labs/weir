import { BOT_URL, nav } from './content';
import { LAUNCHED } from './launch';
import { Wordmark } from './Logo';

/** `bare` is for the wallet pages: one job there, so no links away from it. */
export function Top({ bare = false }: { bare?: boolean }) {
	return (
		<header className={`top ${bare ? '' : 'top-stuck'}`}>
			<div className="top-in wrap">
				<a className="brand" href="/">
					<Wordmark />
				</a>
				<span className="pill pill-live">Testnet</span>
				{!bare && LAUNCHED && (
					<nav aria-label="Main">
						{nav.map((l) => (
							<a key={l.href} className="nav-link" href={l.href}>
								{l.label}
							</a>
						))}
						<a className="nav-open" href={BOT_URL}>
							Open the bot
						</a>
					</nav>
				)}
			</div>
		</header>
	);
}
