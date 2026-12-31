import { useEffect, useRef, useState } from 'react';

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// True once the element has been on screen (stays true).
export function useInView<T extends Element>(threshold = 0.25) {
	const ref = useRef<T>(null);
	const [seen, setSeen] = useState(false);
	useEffect(() => {
		const el = ref.current;
		if (!el || seen) return;
		if (reducedMotion() || typeof IntersectionObserver === 'undefined') return setSeen(true);
		const io = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { threshold });
		io.observe(el);
		return () => io.disconnect();
	}, [seen, threshold]);
	return [ref, seen] as const;
}
