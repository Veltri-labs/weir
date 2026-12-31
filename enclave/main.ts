import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { makeCode, makeViewCode } from '../server/code.js';
import { liveChain, liveStore } from '../server/deps.js';
import { register } from './register.js';
import { runBot } from './run.js';

// What starts inside the enclave. Everything that decides where the bot connects and which contract
// it obeys is written here or in shared/, so it is part of the image's fingerprint. The machine
// outside only hands in the four values the helper lets through (enclave/helper).

/** @WeirTradeBot's public id: the digits before the colon in its token (read 2026-12-30). */
const BOT_ID = Number(process.env.WEIR_BOT_ID ?? 9_048_503_126);
const SITE = process.env.WEIR_SITE ?? 'https://weirtrade.xyz';

const bot = await runBot({
	botId: BOT_ID,
	gas: Ed25519Keypair.fromSecretKey(process.env.GAS_KEY!),
	register,
	deps: { store: liveStore(), chain: liveChain, site: SITE, code: makeCode, viewCode: makeViewCode },
});
await bot.done;
process.exit(0);
