import { BOT_HANDLE, BOT_URL, CONTRACT_URL, footer } from './content';

export const Foot = () => (
	<footer className="foot">
		<div className="wrap foot-in">
			<span>Weir · {footer}</span>
			<nav aria-label="Footer">
				<a href={BOT_URL}>{BOT_HANDLE}</a>
				<a href={CONTRACT_URL} target="_blank" rel="noreferrer">
					Contract
				</a>
				<a href="/privacy">Privacy</a>
			</nav>
		</div>
	</footer>
);
