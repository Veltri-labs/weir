// Small icons on the logo's 5 × 5 grid. '#' is wall, 'o' is the money.

export const ICONS = {
	link: ['###..', '#.#..', '##o##', '..#.#', '..###'],
	limit: ['#...#', '#...#', '#.#o#', '#.#o#', '#####'],
	buy: ['..o..', '#.o.#', '#ooo#', '#.o.#', '#####'],
	sell: ['..o..', '.ooo.', '#.o.#', '#.o.#', '#####'],
	balance: ['#####', '#...#', '#..oo', '#...#', '#####'],
	history: ['#.###', '.....', '#.###', '.....', 'o.ooo'],
	end: ['#...#', '.#.#.', '..o..', '.#.#.', '#...#'],
	wait: ['#####', '.#o#.', '..o..', '.#.#.', '#####'],
	done: ['.....', '....o', '...o.', 'o.o..', '.o...'],
} as const;
export type IconName = keyof typeof ICONS;

export const iconPaths = (name: IconName, wall: string, money: string) =>
	ICONS[name]
		.flatMap((row, y) => [...row].map((c, x) => (c === '.' ? '' : `<rect x="${x * 10}" y="${y * 10}" width="10.2" height="10.2" fill="${c === '#' ? wall : money}"/>`)))
		.join('');
