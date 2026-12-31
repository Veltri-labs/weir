import { useState } from 'react';
import { meter } from '../shared/meter';
import { panel } from './content';
import { Mark } from './Logo';

// A working copy of the bot's panel (server/bot.ts, panelView). A tap turns the panel into a
// receipt and a fresh one follows, the way the bot does it. Nothing leaves the page.

type State = { sui: number; deep: number; left: number; receipt: string[] | null };
const START: State = { sui: panel.sui, deep: 0, left: panel.cap, receipt: null };
const FEE = 0.005;
const n = (v: number) => String(Number(v.toFixed(3)));

export function ChatDemo() {
	const [s, set] = useState(START);

	const buy = (sui: number) => {
		const deep = Math.floor(sui * panel.deepPerSui);
		set({ sui: s.sui - sui, deep: s.deep + deep, left: s.left - sui, receipt: [`Bought ${deep} DEEP for ${n(sui)} SUI`, `Fee ${n(sui * FEE)} SUI · gas paid by Weir`, 'The DEEP is in your wallet.'] });
	};
	const sell = (share: number) => {
		const deep = share === 1 ? s.deep : Math.floor(s.deep * share);
		const sui = deep * panel.suiPerDeep;
		set({ ...s, sui: s.sui + sui, deep: s.deep - deep, receipt: [`Sold ${deep} DEEP for ${n(sui)} SUI`, `Fee ${n(sui * FEE)} SUI · gas paid by Weir`, 'The SUI is in your wallet.'] });
	};
	const sizes = [0.5, 1].filter((v) => v <= s.left);

	return (
		<div className="chat">
			<div className="chat-top">
				<span className="avatar">
					<Mark size={19} on="onGauge" />
				</span>
				<span>
					<b>{panel.bot}</b>
					<span className="muted small">bot</span>
				</span>
				<span className="tag">{panel.label}</span>
			</div>
			<div className="chat-body">
				<div className="msg bot receipt" key={`r${s.sui}-${s.deep}`} aria-live="polite">
					{(s.receipt ?? [`Limit set: up to ${panel.cap} SUI for 7 days.`, 'Tap a button below to trade.']).map((l) => (
						<span key={l}>{l}</span>
					))}
				</div>
				<div className="msg bot live">
					<span className="muted">Weir · {panel.wallet} · Sui testnet</span>
					<span>SUI: {n(s.sui)}</span>
					<span>DEEP: {s.deep}</span>
					<span className="gap">
						Buy limit: {n(s.left)} SUI left of {panel.cap} SUI
					</span>
					<span className="meter" aria-hidden="true">
						{meter(BigInt(Math.round(s.left * 10)), BigInt(panel.cap * 10))}
					</span>
					<span className="gap">1 SUI buys about {panel.deepPerSui} DEEP now.</span>
				</div>
				<div className="keys">
					{sizes.map((v) => (
						<button key={v} type="button" className="key key-buy" onClick={() => buy(v)}>
							Buy with {v} SUI
						</button>
					))}
					{!sizes.length && (
						<button type="button" className="key key-set" onClick={() => set(START)}>
							Limit used. Set it again
						</button>
					)}
					<button type="button" className="key key-sell" disabled={s.deep < 2} onClick={() => sell(0.5)}>
						Sell half DEEP
					</button>
					<button type="button" className="key key-sell" disabled={!s.deep} onClick={() => sell(1)}>
						Sell all DEEP
					</button>
				</div>
			</div>
			<p className="chat-hint">{panel.hint}</p>
		</div>
	);
}
