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

-- Each time Weir paid the gas for something a Lofi holder signed, to keep it within a daily number.
create table if not exists free_gas (
	id bigint generated always as identity primary key,
	address text not null check (address ~ '^0x[0-9a-f]{64}$'),
	at timestamptz not null default now()
);
create index if not exists free_gas_by_time on free_gas (at desc, address);

-- What kind of key an address belongs to, learned from its own signatures. Never changes for a key:
-- the address is a hash of the key and its kind. Which keys a wallet allows is read from the chain.
create table if not exists wallet_keys (
	address text primary key check (address ~ '^0x[0-9a-f]{64}$'),
	kind text not null check (kind in ('mldsa65', 'classical', 'zklogin', 'passkey', 'multisig')),
	seen_at timestamptz not null default now()
);

-- Free test SUI for the first people to try Weir. One row per gift, made by `pnpm gifts`, so there
-- can never be more than were opened. One per Telegram account and one per wallet, for good.
-- The signed payment is kept before it is sent: asking again resends the same one, never a second.
create table if not exists gifts (
	slot int primary key,
	chat_id bigint unique,
	address text unique check (address ~ '^0x[0-9a-f]{64}$'),
	digest text,
	bytes text,
	signature text,
	paid boolean not null default false,
	taken_at timestamptz
);

-- Chats that gave the code from the launch post. Kept apart from the link, because the post's own
-- link gives the code before the person has connected a wallet.
create table if not exists gift_codes (
	chat_id bigint primary key,
	at timestamptz not null default now()
);

-- When a chat last started over. Its trades stay for the totals and so a tap can never repeat one,
-- but the person's history and profit begin again from here.
create table if not exists resets (
	chat_id bigint primary key,
	at timestamptz not null default now()
);

-- The first time each chat reached each step, so we can see where people stop. Only that it
-- happened and when: claims, trades and amounts are counted from their own tables.
create table if not exists steps (
	chat_id bigint not null,
	step text not null check (step in ('opened', 'page', 'linked', 'limit')),
	at timestamptz not null default now(),
	primary key (chat_id, step)
);
-- People who linked before this table existed must have opened the bot and the page, and a trade needs a limit.
insert into steps (chat_id, step, at) select chat_id, s, linked_at from chats, unnest(array['opened', 'page', 'linked']) s on conflict do nothing;
insert into steps (chat_id, step, at) select chat_id, 'limit', min(created_at) from trades where status = 'success' group by chat_id on conflict do nothing;
