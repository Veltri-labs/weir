import { privacy } from './content';
import { Foot } from './Foot';
import { Top } from './Top';

export function Privacy() {
	return (
		<>
			<Top />
			<main className="doc wrap">
				<p className="eyebrow">{privacy.eyebrow}</p>
				<h1 className="display small-display">{privacy.title}</h1>
				{privacy.sections.map((s) => (
					<section key={s.h}>
						<h2>{s.h}</h2>
						{s.p.map((p) => (
							<p key={p}>{p}</p>
						))}
					</section>
				))}
				<p className="muted small">{privacy.updated}</p>
			</main>
			<Foot />
		</>
	);
}
