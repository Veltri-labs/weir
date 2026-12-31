-- Weir. Run with: pnpm db:migrate (idempotent).
-- Money amounts are integer base units (numeric, never float).

create table if not exists chats (
	chat_id bigint primary key,
	address text not null check (address ~ '^0x[0-9a-f]{64}$'),
	linked_at timestamptz not null default now()
);
-- The chat's current panel. Only that message's buttons can trade; older panels are switched off.
alter table chats add column if not exists panel_message_id bigint;
-- The person's own one-tap sizes: {"buy": ["500000000"], "sell": [50, 100]}. Null means the usual ones.
alter table chats add column if not exists buttons jsonb;

-- Link codes work once: a copied link can't attach a second wallet to the chat.
create table if not exists used_codes (
	code_hash text primary key,
	used_at timestamptz not null default now()
);

-- One row per confirmed trade. The key is the chat and the confirm message, so a double tap
-- or a Telegram retry finds the row and never trades twice.
create table if not exists trades (
	key text primary key,
	chat_id bigint not null,
	kind text not null check (kind in ('buy', 'sell')),
	amount numeric(39, 0) not null check (amount > 0),
	status text not null default 'pending' check (status in ('pending', 'success', 'failed', 'unknown')),
	digest text,
	result jsonb,
	error text,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);
create index if not exists trades_by_chat on trades (chat_id, created_at desc);

-- What kind of key an address belongs to, learned from its own signatures. Never changes for a key:
-- the address is a hash of the key and its kind. Which keys a wallet allows is read from the chain.
create table if not exists wallet_keys (
	address text primary key check (address ~ '^0x[0-9a-f]{64}$'),
	kind text not null check (kind in ('mldsa65', 'classical', 'zklogin', 'passkey', 'multisig')),
	seen_at timestamptz not null default now()
);

-- Limits name their chat by a hash of the chat id and this salt (server/chat.ts).
create table if not exists chat_salts (
	chat_id bigint primary key,
	salt text not null check (salt ~ '^[0-9a-f]{64}$')
);

-- Which chats were told about a contract or enclave change that is waiting.
create table if not exists notices (
	change bigint not null,
	chat_id bigint not null,
	primary key (change, chat_id)
);
