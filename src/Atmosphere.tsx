import { useEffect, useState } from 'react';
import { River } from './River';

// The river at night, under colour film grain (design card: textrnr-noise). The grain sits over
// the water and under the page, so text stays readable and the glass cards blur it.
// The grain is drawn once into two small tiles; CSS jumps them around in steps so it flickers
// like film. Reduced motion keeps one still frame.

type Tile = { url: string; size: number };

// `dark` biases the grain towards black, so a `screen` blend adds bright specks without
// lifting the blacks to grey. `wobble` gives each channel its own value: the colour speckle.
function grainTile(size: number, opts: { dark: number; wobble: number; alpha: number }): Tile {
	const c = document.createElement('canvas');
	c.width = c.height = size;
	const ctx = c.getContext('2d');
	if (!ctx) return { url: '', size };
	const img = ctx.createImageData(size, size);
	for (let i = 0; i < img.data.length; i += 4) {
		const v = Math.pow(Math.random(), opts.dark) * 255;
		img.data[i] = v + (Math.random() - 0.5) * opts.wobble;
		img.data[i + 1] = v + (Math.random() - 0.5) * opts.wobble;
		img.data[i + 2] = v + (Math.random() - 0.5) * opts.wobble;
		img.data[i + 3] = opts.alpha;
	}
	ctx.putImageData(img, 0, 0);
	return { url: c.toDataURL('image/png'), size };
}

export function Atmosphere({ calm = false }: { calm?: boolean }) {
	const [tiles, setTiles] = useState<{ specks: Tile; colour: Tile; scale: number } | null>(null);
	useEffect(() => {
		// About 1.5 device pixels per grain on any screen, like film scanned at the same size.
		const scale = Math.min(1, 1.5 / (window.devicePixelRatio || 1));
		setTiles({
			specks: grainTile(180, { dark: 4, wobble: 60, alpha: 255 }),
			colour: grainTile(220, { dark: 1, wobble: 150, alpha: 110 }),
			scale,
		});
	}, []);
	const bg = (t: Tile, scale: number) => ({ backgroundImage: `url(${t.url})`, backgroundSize: `${t.size * scale}px` });
	return (
		<>
			<div className="atmo" aria-hidden="true" />
			<River calm={calm} />
			{tiles && (
				<div className="grain-wrap" aria-hidden="true">
					<div className="grain grain-colour" style={bg(tiles.colour, tiles.scale)} />
					<div className="grain grain-specks" style={bg(tiles.specks, tiles.scale)} />
				</div>
			)}
		</>
	);
}
