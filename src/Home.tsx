import { useEffect, useState } from 'react';
import { inks, wordPaths, WORD } from './brand/mark';
import { Btn } from './Btn';
import { ChatDemo } from './ChatDemo';
import { BOT_URL, CONTRACT_URL, facts, finale, hero, how, name, questions, rules, safety, steps } from './content';
import { Foot } from './Foot';
import { Gauge } from './Gauge';
import { LimitDemo } from './LimitDemo';
import { Icon, MovingMark } from './Logo';
import { useInView } from './motion';
import { RollText } from './RollText';
import { Top } from './Top';

function Drill() {
	const [ref, seen] = useInView<HTMLDivElement>(0.4);
	const d = safety.drill;
	return (
		<div className={`drill ${seen ? 'in' : ''}`} ref={ref}>
			<h3>{d.title}</h3>
			<p>{d.body}</p>
			{d.rows.map((r) => (
				<div className="drill-row" key={r.label}>
					<div className="drill-text">
						<span className="ledger-h">{r.label}</span>
						<b>{r.result}</b>
					</div>
					<div className="drill-bar" aria-hidden="true">
						<span className="kept" />
						<span className="lost" style={{ ['--lost' as string]: r.lost / d.total }} />
					</div>
				</div>
			))}
			<p className="small muted">{d.note}</p>
		</div>
	);
}

/** The bot's address as a code, for a visitor reading on a computer. */
function Scan() {
	const [qr, setQr] = useState<string | null>(null);
	useEffect(() => {
		import('qrcode').then((q) => q.toString(BOT_URL, { type: 'svg', margin: 0, color: { dark: '#0b0e10', light: '#ffb000' } })).then(setQr, () => {});
	}, []);
	if (!qr) return null;
	return (
		<div className="scan">
			<div role="img" aria-label="QR code that opens the Weir bot in Telegram" dangerouslySetInnerHTML={{ __html: qr }} />
			<span>{finale.scan}</span>
		</div>
	);
}

const Rules = ({ title, list, ok }: { title: string; list: { text: string; by: string }[]; ok: boolean }) => (
	<div>
		<h3 className="ledger-h">{title}</h3>
		{list.map((r) => (
			<div key={r.text} className="row">
				<span className={`mark ${ok ? 'yes' : 'no'}`}>{ok ? '✓' : '✕'}</span>
				<span>{r.text}</span>
				<span className="by">{r.by}</span>
			</div>
		))}
	</div>
);

export function Home() {
	return (
		<>
			<Top />
			<Gauge />
			<main>
				<section className="hero wrap">
					<div className="hero-copy">
						<p className="eyebrow">{hero.eyebrow}</p>
						<h1 className="display">
							{hero.title.map((line, i) => (
								<span key={line} className="line">
									<RollText text={line} delay={200 + i * 260} />
								</span>
							))}
						</h1>
						<p className="lede">{hero.lede}</p>
						<div className="actions">
							<Btn href={BOT_URL} label="Open the bot" />
							<Btn href="#how" label={hero.how} kind="line" />
						</div>
					</div>
					<div className="hero-demo">
						<LimitDemo />
					</div>
				</section>

				<dl className="proof wrap">
					{facts.map((f) => (
						<div key={f.label}>
							<dt>{f.label}</dt>
							<dd className="big">{f.big}</dd>
							<dd className="small muted">{f.note}</dd>
						</div>
					))}
				</dl>

				<section id="how" className="how wrap">
					<div>
						<p className="eyebrow">{how.eyebrow}</p>
						<h2>{how.title}</h2>
						<ol className="steps">
							{steps.map((s) => (
								<li key={s.icon}>
									<Icon name={s.icon} />
									<div>
										<h3>{s.title}</h3>
										<p>{s.body}</p>
									</div>
								</li>
							))}
						</ol>
					</div>
					<ChatDemo />
				</section>

				<section id="safety" className="rules wrap">
					<div className="safety">
						<div>
							<p className="eyebrow">{safety.eyebrow}</p>
							<h2>{safety.title}</h2>
							<p className="lede">{safety.lede}</p>
						</div>
						<Drill />
					</div>
					<h2 className="rules-title">{rules.title}</h2>
					<div className="ledger">
						<Rules title="The bot can" list={rules.can} ok />
						<Rules title="The bot can’t" list={rules.cannot} ok={false} />
					</div>
					<a className="text-link" href={CONTRACT_URL} target="_blank" rel="noreferrer">
						{rules.proof} ↗
					</a>
				</section>

				<section id="name" className="name">
					<div className="wrap">
						<div className="glyphs">
							{name.glyphs.map((g) => (
								<figure key={g.char}>
									<span lang="zh" className="glyph">
										{g.char}
									</span>
									<figcaption>{g.caption}</figcaption>
								</figure>
							))}
							<figure className="name-mark">
								<MovingMark />
							</figure>
						</div>
						<p className="eyebrow">{name.eyebrow}</p>
						<h2 className="display small-display">{name.title}</h2>
						<div className="name-cols">
							<div>
								{name.body.map((p) => (
									<p key={p}>{p}</p>
								))}
							</div>
							<div>
								<dl className="name-map">
									{name.map.map(([there, here]) => (
										<div key={there} className="row">
											<dt>{there}</dt>
											<dd>{here}</dd>
										</div>
									))}
								</dl>
								<p className="small">{name.logo}</p>
							</div>
						</div>
					</div>
				</section>

				<section id="questions" className="questions wrap">
					<div>
						<p className="eyebrow">{questions.eyebrow}</p>
						<h2>{questions.title}</h2>
					</div>
					<div>
						{questions.list.map((x) => (
							<details key={x.q}>
								<summary>{x.q}</summary>
								<p>{x.a}</p>
							</details>
						))}
					</div>
				</section>

				<section className="finale">
					<div className="wrap finale-in">
						<div>
							<h2 className="display">
								{finale.title.map((l) => (
									<span key={l} className="line">
										{l}
									</span>
								))}
							</h2>
							<p>{finale.body}</p>
							<Btn href={BOT_URL} label="Open the bot" kind="ink" />
						</div>
						<Scan />
					</div>
					<div className="wrap">
						<svg className="finale-word" viewBox={`0 0 ${WORD.width} ${WORD.height}`} aria-hidden="true" dangerouslySetInnerHTML={{ __html: wordPaths(inks.onGauge) }} />
					</div>
				</section>
			</main>
			<Foot />
		</>
	);
}
