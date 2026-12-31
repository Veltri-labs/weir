export function Btn({ href, label, kind = 'accent' }: { href: string; label: string; kind?: 'accent' | 'line' | 'ink' }) {
	return (
		<a className={`btn btn-${kind}`} href={href}>
			<span>{label}</span>
			<span className="arr" aria-hidden="true">
				→
			</span>
		</a>
	);
}
