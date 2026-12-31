import { normalizeStructTag } from '@mysten/sui/utils';

// The Lofi perk. Holding is read on Sui mainnet, where LOFI and the Yetis live; the perk applies to
// trades and gas on testnet. An address is the same on both networks, and the person proved it is
// theirs when they linked it.

/** LOFI. Verified 2026-12-30 and 12-31: mainnet coin metadata says LOFI, 9 decimals, supply 1B; DexScreener lists this type with lofitheyeti.com. */
export const LOFI_TYPE = normalizeStructTag('0xf22da9a24ad027cccb5f2d496cbe91de953d363513db08a3a734d361c7c17503::LOFI::LOFI');
/** Mystic Yetis. Verified 2026-12-31: TradePort lists this type, and its on-chain Display says "Mystic Yetis … part of the Lofi community". */
export const YETI_TYPE = normalizeStructTag('0xb07b09b016d28f989b6adda8069096da0c0a0ff6490f6e0866858c023b061bee::mystic_yeti::MysticYeti');
/** 1,000 LOFI, in base units (9 decimals). */
export const LOFI_NEEDED = 1_000n * 10n ** 9n;

/** Why this wallet gets the perk, or null when it holds neither. */
export type LofiHolding = 'lofi' | 'yeti' | null;

/** Holders pay half. The contract lets the bot charge less than its set fee, never more. */
export const feeBpsFor = (setFeeBps: bigint, holding: LofiHolding) => (holding ? setFeeBps / 2n : setFeeBps);
