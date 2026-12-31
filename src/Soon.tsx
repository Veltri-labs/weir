import { MovingMark } from './Logo';

/** The whole front page until launch (src/launch.ts). */
export const Soon = () => (
	<main className="soon">
		<div className="soon-in">
			<MovingMark on="onRiver" />
			<h1 className="soon-name">Weir</h1>
		</div>
		<p className="soon-line">Keep your key.</p>
		<p className="soon-when">Coming to Sui</p>
	</main>
);
