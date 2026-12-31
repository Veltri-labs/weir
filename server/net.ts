import { Agent, fetch as poolFetch } from 'undici';

// Node 26's fetch (the Vercel runtime too) speaks HTTP/2 where it can, and over it parallel calls to
// the same server ran one after another. Over HTTP/1.1 with a pool of connections they don't:
// - fullnode.testnet.sui.io, 5 reads at once: 1.6 s, then 0.22 s (measured 2026-12-22)
// - the database, 60 queries at once: 9.6 s, 0.16 s for each before it (measured 2026-12-31)
// The pool's own fetch goes with it: Node 22's built-in one can't use a pool from a newer undici, and
// the enclave runs Node 22. The number of connections is for each server.
const pool = new Agent({ allowH2: false, connections: 24 });
export const pooledFetch = (url: string, init?: object) => poolFetch(url, { ...init, dispatcher: pool });
