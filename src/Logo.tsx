import { useEffect, useRef } from 'react';
import { inks, MARK_SECONDS, markAt, markPaths, WORD, wordPaths } from './brand/mark';
import { iconPaths, type IconName } from './brand/icons';
import { reducedMotion, useInView } from './motion';

export const Wordmark = ({ height = 24 }: { height?: number }) => (
	<svg height={height} width={(height * WORD.width) / WORD.height} viewBox={`0 0 ${WORD.width} ${WORD.height}`} role="img" aria-label="Weir" dangerouslySetInnerHTML={{ __html: wordPaths(inks.onRiver) }} />
);

export const Mark = ({ size = 20, on = 'onRiver' }: { size?: number; on?: keyof typeof inks }) => (
	<svg width={size} height={size} viewBox="0 0 50 50" aria-hidden="true" dangerouslySetInnerHTML={{ __html: markPaths(inks[on]) }} />
);

export const Icon = ({ name, size = 30 }: { name: IconName; size?: number }) => (
	<svg className="icon" width={size} height={size} viewBox="0 0 50 50" aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconPaths(name, 'currentColor', 'var(--accent)') }} />
);

/** The gauge's E turns into the W, fills to the low wall, and the extra runs back over it. */
export function MovingMark({ on = 'onGauge' }: { on?: keyof typeof inks }) {
	const svg = useRef<SVGSVGElement>(null);
	const [ref, seen] = useInView<HTMLDivElement>(0.4);
	useEffect(() => {
		const el = svg.current;
		if (!el) return;
		const still = reducedMotion();
		el.innerHTML = markAt(still ? MARK_SECONDS : 0, inks[on]);
		if (still || !seen) return;
		let raf = 0;
		const from = performance.now();
		const tick = (now: number) => {
			el.innerHTML = markAt(((now - from) / 1000) % (MARK_SECONDS + 1.4), inks[on]);
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [seen, on]);
	return (
		<div ref={ref} className="moving-mark" role="img" aria-label="The Weir logo: a gauge mark turns on its side, fills with water up to the low wall, and the rest runs back over it">
			<svg ref={svg} viewBox="0 0 50 50" overflow="visible" aria-hidden="true" />
		</div>
	);
}
