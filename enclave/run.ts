import type { Keypair } from '@mysten/sui/cryptography';
import { MLDSA65Keypair } from '@mysten/sui/keypairs/mldsa65';
import { changeCard, chatLimits, handleUpdate, linkedCard, showPanel, when, type Deps, type Update } from '../server/bot.js';
import { isActive, moveLimits, readConfig, useSigners, type Limit } from '../server/chain.js';
import { makeSealer, sealedTelegram } from '../server/seal.js';
import { telegram, tg } from '../server/tg.js';
import { SUI, fmt, sameAddress, sameType } from '../shared/chain.js';

// The bot, as it runs inside the enclave: make a key, prove it, then take orders straight from
// Telegram. Nothing here listens on a port, so there is no way in for the machine around it.

/** Never more waiting than this, so a restart leaves little behind. */
const BATCH = 16;
const WATCH_MS = 3_000;
/** As long as the links in those messages work (server/code.ts), and a little more to sign. */
const WATCH_FOR_MS = 20 * 60_000;

export type Options = {
	/** The one Telegram bot this code will run. Without it anyone could run our public code and push the real bot out. */
	botId: number;
	/** Pays network fees. Handed in from outside; it can't trade. */
	gas: Keypair;
	/** Has the hardware sign for this address and hands the proof to the contract. */
	register: (bot: string, gas: Keypair) => Promise<void>;
	deps: Omit<Deps, 'tg'>;
	/** How often to look for changes and for a newer enclave. */
	checkMs?: number;
	log?: (line: string) => void;
};

export async function runBot(o: Options) {
	const log = o.log ?? console.log;
	const me = await tg<{ id: number }>('getMe', {});
	if (me.id !== o.botId) throw new Error('This code only runs its own Telegram bot');

	const bot = MLDSA65Keypair.generate();
	const address = bot.toSuiAddress();
	await o.register(address, o.gas);
	for (let i = 0; ; i++) {
		const { bot: now } = await readConfig();
		if (now && sameAddress(now, address)) break;
		if (i >= 30) throw new Error('The contract did not take this enclave');
		await sleep(1_000);
	}
	useSigners({ bot, gas: o.gas });
	log(`bot ${address}`);

	const sealer = makeSealer(o.deps.now);
	const stopping = new AbortController();
	const queues = new Map<number, Promise<void>>();
	const watched = new Map<number, Watch>();
	let taken = 0;

	const d: Deps = {
		...o.deps,
		tg: sealedTelegram(telegram, sealer),
		// Every message that sends someone to their wallet makes a code, so this is where to start looking for what they sign.
		code: (chatId) => {
			void watch(chatId);
			return o.deps.code(chatId);
		},
	};

	/** Every chat that has a live limit, with its limits. Reads each wallet once. */
	async function withLimits(job: (chatId: number, limits: Limit[]) => Promise<void>) {
		const left = [...(await d.store.wallets())];
		const worker = async () => {
			for (let next = left.shift(); next; next = left.shift()) {
				const [wallet, chatIds] = next;
				try {
					const limits = (await d.chain.limitsOf(wallet)).filter((l) => isActive(l));
					if (!limits.length) continue;
					for (const chatId of chatIds) {
						const own = await chatLimits(chatId, wallet, { store: d.store, chain: { ...d.chain, limitsOf: async () => limits } });
						if (own.length) await job(chatId, own);
					}
				} catch (e) {
					log(`limits not read: ${e instanceof Error ? e.message : 'unknown'}`);
				}
			}
		};
		await Promise.all(Array.from({ length: 10 }, worker));
	}

	/** Moves everyone's limits to this key now, so nobody waits for it on their first trade. One that fails is moved by its next trade instead. */
	const adopt = () => withLimits((_, limits) => moveLimits(limits));

	// === Orders ===

	/** One chat's messages in order, different chats at the same time. */
	function enqueue(chatId: number, job: () => Promise<void>) {
		const p = (queues.get(chatId) ?? Promise.resolve()).then(job).catch((e) => log(`chat failed: ${e instanceof Error ? e.message : 'unknown'}`));
		queues.set(chatId, p);
		void p.finally(() => queues.get(chatId) === p && queues.delete(chatId));
	}

	async function take(u: Update) {
		const cb = u.callback_query;
		if (!cb) return handleUpdate(u, d);
		const chat = cb.message?.chat;
		if (!chat || chat.type !== 'private') return void (await d.tg.answerCallback(cb.id));
		const opened = sealer.open(chat.id, cb.data ?? '');
		if (opened.ok) return handleUpdate({ ...u, callback_query: { ...cb, data: opened.data } }, d);
		if (opened.why === 'used') return void (await d.tg.answerCallback(cb.id, 'Already on it'));
		await d.tg.answerCallback(cb.id, 'That button has expired. Here is a fresh panel.');
		return showPanel(chat.id, d);
	}

	async function listen() {
		// getUpdates does not work while a webhook is set.
		await tg('deleteWebhook', {});
		let offset = 0;
		while (!stopping.signal.aborted) {
			try {
				const updates = await tg<Update[]>('getUpdates', { offset, limit: BATCH, timeout: 25, allowed_updates: ['message', 'callback_query'] });
				// Stopped while waiting: leave them for the enclave that took over.
				if (stopping.signal.aborted) return;
				if (!updates.length) continue;
				offset = Math.max(...updates.map((u) => u.update_id!)) + 1;
				// Confirmed to Telegram before anything runs: a crash can lose a tap, but never repeat one.
				// Whatever this call returns is not confirmed yet, so the next one gets it again.
				await tg('getUpdates', { offset, limit: 1, timeout: 0, allowed_updates: ['message', 'callback_query'] });
				for (const u of updates) {
					const id = (u.message ?? u.callback_query?.message)?.chat.id;
					if (id !== undefined) enqueue(id, () => take(u));
				}
				taken = offset - 1;
			} catch (e) {
				if (stopping.signal.aborted) return;
				log(`telegram: ${e instanceof Error ? e.message : 'unreachable'}`);
				await sleep(2_000);
			}
		}
	}

	// === What people sign in their wallet ===

	type Watch = { until: number; address: string | null; limits: Set<string> | null };

	const spendable = async (chatId: number, wallet: string | null): Promise<Limit[]> => (wallet ? (await chatLimits(chatId, wallet, d)).filter((l) => isActive(l) && sameType(l.coinType, SUI.type)) : []);

	async function watch(chatId: number) {
		const w = watched.get(chatId) ?? { until: 0, address: null, limits: null };
		w.until = Date.now() + WATCH_FOR_MS;
		if (watched.has(chatId)) return;
		try {
			w.address = await d.store.addressOf(chatId);
			w.limits = new Set((await spendable(chatId, w.address)).map((l) => l.allowanceId));
			watched.set(chatId, w);
		} catch {
			// Not watched: the page still sends people back to the chat.
		}
	}

	async function look(chatId: number, w: Watch) {
		if (Date.now() > w.until) return void watched.delete(chatId);
		const wallet = await d.store.addressOf(chatId);
		const limits = await spendable(chatId, wallet);
		const ids = new Set(limits.map((l) => l.allowanceId));
		const linked = wallet !== null && wallet !== w.address;
		const fresh = limits.find((l) => !w.limits!.has(l.allowanceId));
		const ended = !linked && w.limits!.size > 0 && ids.size === 0;
		Object.assign(w, { address: wallet, limits: ids });
		if (linked) return enqueue(chatId, () => linkedCard(chatId, d));
		if (fresh) return enqueue(chatId, () => showPanel(chatId, d, `Limit set: Weir may spend up to ${fmt(fresh.cap, SUI)} on DEEP until ${when(fresh.expiresAtMs)}.`));
		if (ended) return enqueue(chatId, () => showPanel(chatId, d, 'Your limit has ended. Weir cannot spend anything now.'));
	}

	const watching = async () => {
		while (!stopping.signal.aborted) {
			await Promise.all([...watched].map(([id, w]) => look(id, w).catch(() => {})));
			await sleep(WATCH_MS);
		}
	};

	// === Changes the owner has queued, and a newer enclave ===

	const checking = async () => {
		while (!stopping.signal.aborted) {
			await sleep(o.checkMs ?? 30_000);
			const config = await readConfig().catch(() => null);
			if (!config) continue;
			if (!config.bot || !sameAddress(config.bot, address)) {
				log('another enclave is the bot now, or its code is no longer approved');
				return stop();
			}
			for (const change of config.pending.filter((c) => c.readyAtMs > Date.now())) {
				await withLimits(async (chatId) => {
					if (await d.store.startNotice(change.number, chatId)) enqueue(chatId, () => changeCard(chatId, change, d));
				}).catch(() => {});
			}
		}
	};

	const stop = () => stopping.abort();
	const loops = Promise.all([listen(), watching(), checking(), adopt().catch(() => {})]);
	return {
		address,
		stop,
		/** Ends when the enclave stops being the bot. */
		done: loops.then(() => {}),
		/** For tests: the last update that was queued. */
		taken: () => taken,
		/** For tests: nothing is waiting or running. */
		idle: async () => {
			while (queues.size) await Promise.all(queues.values());
		},
	};
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
