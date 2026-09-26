// locker.time / time.locker — the age of a lock and the time it still holds, stamped by chronos.oracle
// Zero dependencies. Node ≥18 (global fetch) or any modern browser.
//
// Two readings, both taken at ONE head block (the stamp):
//   locker.time  = head − creation     the locker's age: blocks (exact, the ledger's own count)
//                                      and seconds (chain timestamps, 1 s resolution)
//   time.locker  = unlock_at − head    what the lock still holds: seconds (exact against the
//                                      head timestamp) and blocks PROJECTED by the measured
//                                      average blocktime — future blocks are a projection, labelled so
//
// The creation block is not trusted from a note: creationBlock() proves it on chain
// (no code at block−1, code at block). The unlock is read from the locker itself
// (lock_at(id).unlock_at), never from a document. Derived quantities are 18dp by BigInt
// floor division so the Python twin agrees to the last digit.
//
// Instruments:
//   creationBlock(address, block, rpc)  → { block, proved, code_bytes }
//   lockAt(id, block, locker, rpc)      → { token, beneficiary, amount_wei, unlock_at, withdrawn, is_locked }
//   avgBlocktime(head, span, rpc)       → BigInt seconds-per-block × 1e18
//   lockerTime(created, head)           → locker.time
//   timeLocker(unlockAt, head, avg18)   → time.locker
//   speak(rpc)                          → both, for the LUV LP lock

import * as FT from "./financialtime.js";      // the price record as a clock (chainmarketcap)

const SCALE = 10n ** 18n;
const DAY = 86400;

export const LOCKER = "0x111111f70cb3469B5285862d7a4e7Cb53d04f502"; // liquidity_locker, ownerless, extend-only
export const LP = "0x57D2085Aa859a145cB107845AD03c0eAAFBD8a31";     // the LUV/WETH pair = the LP token
export const CREATION_BLOCK = 25822914;                               // deploy tx 0x113ba138…f38d (proved by creationBlock)
export const LOCK_ID = 1;                                             // lock #1: 100 % of circulating LP
export const DEFAULT_RPC = "https://ethereum-rpc.publicnode.com";
export const ARCHIVE_RPC = "https://eth.drpc.org";                    // historic state (the creation proof); publicnode refuses archive
export const AVG_SPAN = 7200;                                         // ~1 day of blocks for the measured average

const SEL_LOCK_AT = "0xe1377a5b";   // lock_at(uint256) → (token, beneficiary, amount, unlock_at, withdrawn)
const SEL_IS_LOCKED = "0x5f042807"; // is_locked(uint256)

// BigInt `/` truncates toward zero; the Python twin floors. Floor here too, so negatives agree.
const floorDiv = (a, b) => { const q = a / b; return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q; };
const hex = (n) => "0x" + n.toString(16);

async function rpcCall(rpc, method, params) {
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`rpc ${method}: ${j.error.message}`);
  return j.result;
}

function fmt18(scaled) {
  const neg = scaled < 0n;
  const v = neg ? -scaled : scaled;
  return `${neg ? "-" : ""}${v / SCALE}.${(v % SCALE).toString().padStart(18, "0")}`;
}

async function block(rpc, tag) {
  const b = await rpcCall(rpc, "eth_getBlockByNumber", [typeof tag === "string" ? tag : hex(tag), false]);
  return { number: parseInt(b.number, 16), timestamp: parseInt(b.timestamp, 16) };
}

const word = (h, i) => BigInt("0x" + h.slice(2 + 64 * i, 2 + 64 * (i + 1)));

export function dhms(seconds) {
  const sign = seconds < 0 ? "-" : "";
  let s = Math.abs(seconds);
  const d = Math.floor(s / DAY); s %= DAY;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  const p = (n) => String(n).padStart(2, "0");
  return `${sign}${d}d ${p(h)}h ${p(m)}m ${p(s)}s`;
}

/** Prove `blk` is where `address` came into being: no code at blk−1, code at blk. */
export async function creationBlock(address, blk, rpc = DEFAULT_RPC) {
  let before, at;
  try {
    before = await rpcCall(rpc, "eth_getCode", [address, hex(blk - 1)]);
    at = await rpcCall(rpc, "eth_getCode", [address, hex(blk)]);
  } catch (e) { // historic state needs an archive node; say so, never guess
    return { block: blk, proved: null, reason: `archive read refused: ${e.message || e}`, rpc };
  }
  const empty = (c) => c === "0x" || c === "0x0";
  return { block: blk, proved: empty(before) && !empty(at), code_bytes: (at.length - 2) / 2,
    method: "eth_getCode at block-1 (empty) and block (present)", rpc };
}

export async function lockAt(id, blk, locker = LOCKER, rpc = DEFAULT_RPC) {
  const arg = id.toString(16).padStart(64, "0");
  const r = await rpcCall(rpc, "eth_call", [{ to: locker, data: SEL_LOCK_AT + arg }, hex(blk)]);
  const l = await rpcCall(rpc, "eth_call", [{ to: locker, data: SEL_IS_LOCKED + arg }, hex(blk)]);
  return {
    id,
    token: "0x" + r.slice(2 + 24, 2 + 64),
    beneficiary: "0x" + r.slice(2 + 64 + 24, 2 + 128),
    amount_wei: word(r, 2).toString(),
    unlock_at: Number(word(r, 3)),
    withdrawn: word(r, 4) !== 0n,
    is_locked: word(l, 0) !== 0n,
  };
}

/** Measured seconds-per-block over `span` blocks ending at head, BigInt scaled 1e18, floor. */
export async function avgBlocktime(head, span = AVG_SPAN, rpc = DEFAULT_RPC) {
  const past = await block(rpc, head.number - span);
  return floorDiv(BigInt(head.timestamp - past.timestamp) * SCALE, BigInt(span));
}

/** locker.time = head − creation. Blocks are exact; seconds are chain timestamps (1 s). */
export function lockerTime(created, head) {
  const blocks = head.number - created.number;
  const seconds = head.timestamp - created.timestamp;
  return {
    blocks,
    seconds,
    days_18dp: fmt18(floorDiv(BigInt(seconds) * SCALE, BigInt(DAY))),
    dhms: dhms(seconds),
    avg_blocktime_since_creation_18dp: blocks ? fmt18(floorDiv(BigInt(seconds) * SCALE, BigInt(blocks))) : null,
    source_resolution: "blocks exact; seconds 1 s (chain timestamp granularity)",
  };
}

/** time.locker = unlock_at − head. Seconds exact; blocks projected by the measured average. */
export function timeLocker(unlockAt, head, avg18) {
  const seconds = unlockAt - head.timestamp;
  return {
    seconds,
    days_18dp: fmt18(floorDiv(BigInt(seconds) * SCALE, BigInt(DAY))),
    dhms: dhms(seconds),
    blocks_projected_18dp: fmt18(floorDiv(BigInt(seconds) * SCALE * SCALE, avg18)),
    source_resolution: "seconds 1 s against the head timestamp; blocks = seconds / measured " +
      "average blocktime (a projection, not a count)",
  };
}

/** locker.time and time.locker in financial ticks, and how much of the lock the price record has seen. */
export async function financialReading(created, head, age, left) {
  let ft;
  try { ft = FT.financialTime(await FT.readHealth()); }
  catch (e) { return { error: `pricepoints health unreachable: ${e.message || e}` }; } // enrichment; the lock reading stands
  const firstS = Number(floorDiv(FT.tsUs(ft.record.first), 1000000n));
  const seen = head.timestamp - Math.max(firstS, created.timestamp);
  return {
    "locker.time_ticks_18dp": FT.ticks(age.seconds, ft),
    "time.locker_ticks_18dp": left.seconds > 0 ? FT.ticks(left.seconds, ft) : null,
    record_first: ft.record.first,
    record_seen_fraction_of_locker_time_18dp: age.seconds
      ? fmt18(floorDiv(BigInt(Math.max(seen, 0)) * SCALE, BigInt(age.seconds))) : null,
    cadence: ft.cadence,
    anchor: ft.anchor,
    source: ft.source,
  };
}

export async function speak(rpc = DEFAULT_RPC, lockId = LOCK_ID, span = AVG_SPAN, archiveRpc = ARCHIVE_RPC) {
  const head = await block(rpc, "latest");
  const proof = await creationBlock(LOCKER, CREATION_BLOCK, archiveRpc);
  const created = await block(rpc, CREATION_BLOCK);
  const lock = await lockAt(lockId, head.number, LOCKER, rpc);
  const avg18 = await avgBlocktime(head, span, rpc);
  const age = lockerTime(created, head);
  const left = timeLocker(lock.unlock_at, head, avg18);
  const term = lock.unlock_at - created.timestamp;
  const fin = await financialReading(created, head, age, left);
  return {
    oracle: "chronos.oracle · locker.time / time.locker",
    locker: LOCKER,
    created: { ...created, proof },
    lock,
    "locker.time": age,
    "time.locker": left,
    span_creation_to_unlock: { seconds: term, dhms: dhms(term) },
    elapsed_fraction_18dp: term ? fmt18(floorDiv(BigInt(age.seconds) * SCALE, BigInt(term))) : null,
    ratio_locker_time_over_time_locker_18dp: left.seconds > 0
      ? fmt18(floorDiv(BigInt(age.seconds) * SCALE, BigInt(left.seconds))) : null,
    avg_blocktime: { seconds_per_block_18dp: fmt18(avg18), span, head_block: head.number },
    "financial.time": fin,
    stamp: { block: head.number, timestamp: head.timestamp, rpc, class: "state@block" },
  };
}

if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("lockertime.js")) {
  speak(process.argv[2] || DEFAULT_RPC).then((r) => console.log(JSON.stringify(r, null, 2)));
}
