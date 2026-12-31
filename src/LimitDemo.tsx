import { useEffect, useState } from 'react';
import { demo } from './content';
import { reducedMotion, useInView } from './motion';

// The core idea: your limit is the light. Each trade is a streak that fills the tube; the
// trade that would pass the cap bounces off the end and is refused. It loops while in view.

const STEP_MS = 1150;
const total = demo.trades.length;
// 0 = empty, 1..total = trades in, total + 1 = refused attempt, total + 2 = hold, then reset.
const LAST = total + 2;

const usd = (n: number) => `${n} SUI`;
// How far (in % of the tube) the refused trade pushes past the limit before it bounces back.
const OVERSHOOT = 5;

export function LimitDemo() {
	const [ref, seen] = useInView<HTMLDivElement>(0.3);
	const [step, setStep] = useState(() => (reducedMotion() ? total + 1 : 0));

	useEffect(() => {
		if (!seen || reducedMotion()) return;
		const t = setTimeout(() => setStep((s) => (s >= LAST ? 0 : s + 1)), step === 0 ? 700 : step >= total + 1 ? 2600 : STEP_MS);
		return () => clearTimeout(t);
	}, [seen, step]);

	const placed = demo.trades.slice(0, Math.min(step, total));
	const spent = placed.reduce((a, t) => a + t.amount, 0);
	const refusing = step === total + 1;
	const refused = step >= total + 1;

	return (
		<div className={`limit ${refusing ? 'is-refusing' : ''}`} ref={ref}>
			<div className="limit-head">
				<span className="tag">{demo.label}</span>
				<span className="limit-title">{demo.title}</span>
				<b className="num">{usd(demo.cap)}</b>
				<span className="muted small">{demo.ends}</span>
			</div>

			<div className="tube" role="img" aria-label={`Spent ${usd(spent)} of a ${usd(demo.cap)} limit`}>
				{demo.trades.map((t, i) => (
					<span key={i} className={`seg ${i < placed.length ? 'in' : ''}`} style={{ width: i < placed.length ? `${(t.amount / demo.cap) * 100}%` : '0%' }} />
				))}
				{refused && (
					<span
						className={`seg seg-refused ${refusing ? 'bounce' : 'gone'}`}
						style={{ left: `${(spent / demo.cap) * 100}%`, width: `${((demo.cap - spent) / demo.cap) * 100 + OVERSHOOT}%` }}
					/>
				)}
				<span className="cap" />
			</div>

			<div className="spent">
				Spent <b className="num">{usd(spent)}</b> of {usd(demo.cap)}
			</div>

			<ul className="trades">
				{demo.trades.map((t, i) => (
					<li key={i} className={i < placed.length ? 'in' : ''}>
						<span className="mark yes">✓</span>
						<span>{t.what}</span>
						<span className="num">{usd(t.amount)}</span>
					</li>
				))}
				<li className={`refused ${refused ? 'in' : ''}`}>
					<span className="mark no">✕</span>
					<span>
						{demo.refused.what}
						<em>{demo.refusedNote}</em>
					</span>
					<span className="num">{usd(demo.refused.amount)}</span>
				</li>
			</ul>
		</div>
	);
}
