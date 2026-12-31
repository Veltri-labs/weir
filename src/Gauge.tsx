import { useEffect, useRef } from 'react';
import { E_PATH } from './brand/mark';

// A river gauge down the edge of the page. The yellow is how far down you have read: it rises
// from the bottom as you scroll. Shown only where the margin has room for it.

const UNITS = 12;

const Board = ({ mark }: { mark: string }) => (
	<svg viewBox={`0 0 62 ${UNITS * 60}`} preserveAspectRatio="none">
		{Array.from({ length: UNITS }, (_, i) => (
			<path key={i} fill={mark} transform={`translate(6 ${i * 60 + 5})`} d={E_PATH} />
		))}
	</svg>
);

export function Gauge() {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		let raf = 0;
		const read = () => {
			raf = 0;
			const room = document.documentElement.scrollHeight - innerHeight;
			ref.current?.style.setProperty('--level', room > 0 ? Math.min(1, scrollY / room).toFixed(4) : '0');
		};
		const ask = () => (raf ||= requestAnimationFrame(read));
		read();
		addEventListener('scroll', ask, { passive: true });
		addEventListener('resize', ask);
		return () => {
			cancelAnimationFrame(raf);
			removeEventListener('scroll', ask);
			removeEventListener('resize', ask);
		};
	}, []);
	return (
		<div className="gauge" ref={ref} aria-hidden="true">
			<div className="gauge-dry">
				<Board mark="#5d7580" />
			</div>
			<div className="gauge-wet">
				<Board mark="#0b0e10" />
			</div>
		</div>
	);
}
