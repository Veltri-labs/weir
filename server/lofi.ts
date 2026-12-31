import { bcs } from '@mysten/sui/bcs';
import { GrpcWebFetchTransport, SuiGrpcClient } from '@mysten/sui/grpc';
import { normalizeStructTag, normalizeSuiAddress } from '@mysten/sui/utils';
import { Agent } from 'undici';
import { LOFI_NEEDED, LOFI_TYPE, YETI_TYPE, type LofiHolding } from '../shared/lofi.js';

// Does this wallet hold 1,000 LOFI or a Mystic Yeti on Sui mainnet? Reads only: nothing here can
// sign, and Weir never sends anything to mainnet. A read that fails throws, so the caller charges
// the ordinary fee and says it could not check, never "you hold none".

const KIOSK_CAP = '0x2::kiosk::KioskOwnerCap';
/** Mysten's personal kiosks, which wrap the cap. Checked on mainnet 2026-12-31: `cap.for` is the kiosk. */
const PERSONAL_CAP = '0x0cb4bcc0560340eb1a1b929cabe56b33fc6449820ec8c1980d69bb98b649b802::personal_kiosk::PersonalKioskCap';
const KioskCap = bcs.struct('KioskOwnerCap', { id: bcs.Address, for: bcs.Address });
const PersonalCap = bcs.struct('PersonalKioskCap', { id: bcs.Address, cap: bcs.option(KioskCap) });

/** More than this and the answer is "could not check", so one odd wallet can't hold up a trade. */
const MAX_KIOSKS = 50;
const MAX_PAGES = 20;
const TIMEOUT_MS = 4_000;

export type Mainnet = Pick<SuiGrpcClient['core'], 'getBalance' | 'listOwnedObjects' | 'listDynamicFields'>;

const pool = new Agent({ allowH2: false, connections: 8 });
let _core: Mainnet | null = null;
const mainnet = (): Mainnet =>
	(_core ??= new SuiGrpcClient({
		network: 'mainnet',
		transport: new GrpcWebFetchTransport({
			baseUrl: 'https://fullnode.mainnet.sui.io:443',
			fetch: (url, init) => fetch(url, { ...init, dispatcher: pool } as RequestInit),
		}),
	}).core);

type Page<T> = { items: T[]; next: string | null };

/** Walks pages until `found` says yes. Throws rather than say no with pages left unread. */
async function anyPage<T>(read: (cursor: string | null) => Promise<Page<T>>, found: (items: T[]) => boolean): Promise<boolean> {
	let cursor: string | null = null;
	for (let i = 0; i < MAX_PAGES; i++) {
		const page: Page<T> = await read(cursor);
		if (found(page.items)) return true;
		if (!page.next) return false;
		cursor = page.next;
	}
	throw new Error('Too much to look through');
}

const owned = (core: Mainnet, owner: string, type: string, signal: AbortSignal) => async (cursor: string | null) => {
	const r = await core.listOwnedObjects({ owner, type, include: { content: true }, cursor, limit: 50, signal });
	return { items: r.objects, next: r.hasNextPage ? r.cursor : null };
};

async function hasYeti(core: Mainnet, owner: string, signal: AbortSignal): Promise<boolean> {
	const kiosks = new Set<string>();
	const collect = (type: string, kioskOf: (content: Uint8Array) => string | undefined) =>
		anyPage(owned(core, owner, type, signal), (caps) => {
			for (const c of caps) {
				const id = kioskOf(c.content);
				if (id) kiosks.add(normalizeSuiAddress(id));
			}
			return false;
		});
	const [loose] = await Promise.all([
		anyPage(owned(core, owner, YETI_TYPE, signal), (o) => o.length > 0),
		collect(KIOSK_CAP, (c) => KioskCap.parse(c).for),
		collect(PERSONAL_CAP, (c) => PersonalCap.parse(c).cap?.for),
	]);
	if (loose) return true;
	if (kiosks.size > MAX_KIOSKS) throw new Error('Too many kiosks to look through');
	// Nearly every Yeti sits in a kiosk, as an object field of it.
	return anyOf(
		[...kiosks].map((parentId) =>
			anyPage(
				async (cursor) => {
					const r = await core.listDynamicFields({ parentId, cursor, limit: 200, signal });
					return { items: r.dynamicFields, next: r.hasNextPage ? r.cursor : null };
				},
				(fields) => fields.some((f) => f.$kind === 'DynamicObject' && normalizeStructTag(f.valueType) === YETI_TYPE),
			),
		),
	);
}

/** True if any is true. A failed read only matters when none of the others is true. */
async function anyOf(checks: Promise<boolean>[]): Promise<boolean> {
	const all = await Promise.allSettled(checks);
	if (all.some((r) => r.status === 'fulfilled' && r.value)) return true;
	const failed = all.find((r) => r.status === 'rejected');
	if (failed) throw failed.reason;
	return false;
}

export async function readLofi(owner: string, core: Mainnet = mainnet()): Promise<LofiHolding> {
	const stop = new AbortController();
	const timer = setTimeout(() => stop.abort(new Error('Mainnet took too long')), TIMEOUT_MS);
	try {
		const lofi = core.getBalance({ owner, coinType: LOFI_TYPE, signal: stop.signal }).then((r) => BigInt(r.balance.balance) >= LOFI_NEEDED);
		const yeti = hasYeti(core, owner, stop.signal);
		yeti.catch(() => {});
		if (await lofi.catch(() => false)) return 'lofi';
		if (await yeti) return 'yeti';
		await lofi; // it failed: that is "unknown", not "none"
		return null;
	} finally {
		clearTimeout(timer);
		stop.abort();
	}
}

/** Long enough for a panel and the tap that follows it, short enough to notice a sale. */
const KEEP_MS = 60_000;
const known = new Map<string, { at: number; answer: Promise<LofiHolding> }>();

/** `readLofi`, remembered for a minute. A failure is not remembered. */
export function lofiOf(address: string): Promise<LofiHolding> {
	const owner = normalizeSuiAddress(address);
	const hit = known.get(owner);
	if (hit && Date.now() - hit.at < KEEP_MS) return hit.answer;
	if (known.size > 5_000) known.clear();
	const answer = readLofi(owner);
	known.set(owner, { at: Date.now(), answer });
	answer.catch(() => known.delete(owner));
	return answer;
}
