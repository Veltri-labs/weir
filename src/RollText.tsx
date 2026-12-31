import { useEffect, useState } from 'react';
import { reducedMotion } from './motion';

// Characters cycle through random glyphs and settle left to right (the house RollText idea).
// Screen readers get the real text; the cycling copy is hidden from them.

const GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#%&*+=';
const FRAME_MS = 32;

export function RollText({ text, delay = 0 }: { text: string; delay?: number }) {
	const [shown, setShown] = useState(() => (reducedMotion() ? text : text.replace(/\S/g, ' ')));
	useEffect(() => {
		if (reducedMotion()) return setShown(text);
		let frame = 0;
		let id = 0;
		const start = setTimeout(() => {
			id = window.setInterval(() => {
				frame++;
				let done = true;
				const out = [...text]
					.map((ch, i) => {
						if (ch === ' ') return ' ';
						const settleAt = 4 + i * 2;
						if (frame >= settleAt) return ch;
						done = false;
						return frame < i ? ' ' : GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
					})
					.join('');
				setShown(out);
				if (done) clearInterval(id);
			}, FRAME_MS);
		}, delay);
		return () => {
			clearTimeout(start);
			clearInterval(id);
		};
	}, [text, delay]);
	return (
		<span className="roll" aria-label={text}>
			<span aria-hidden="true">{shown}</span>
		</span>
	);
}
