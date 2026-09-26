// financial.time — the clock of the price record, anchored to the ledger by chronos.oracle
// Zero dependencies. Node ≥18 (global fetch) or any modern browser.
//
// The chainmarketcap board (deltaverse.pythai.net/chainmarketcap) keeps its durable twin in Postgres:
// chain-price-keeper writes one BATCH every 5 minutes, stamped twice — the database's own `ts`
// (timestamptz, microseconds) and the ledger's clock via chronos.oracle (block number, block
// timestamp, drift, measured average blocktime, per chain). financial.time is that record read
// back as a clock:
//
//   anchor     the newest batch: db ts (µs) ↔ ethereum block + block timestamp; drift = db − block
//   cadence    MEASURED seconds per batch over the whole record, never the nominal 300 s
//   coverage   nominal ticks / observed ticks over the record — 1 when no run was missed
//   ticks      any duration in financial ticks (one tick = one measured batch interval)
//   blockAt    a database timestamp mapped onto the ledger — found by binary search on block
//              headers when given an rpc (a count), else projected through the anchor (labelled)
//
// Source: GET https://deltaverse.pythai.net/pricepoints/health (free; history is x402-gated).
// Database timestamps resolve to 1 µs, block timestamps to 1 s. Derived quantities are 18dp by
// BigInt floor division so the Python twin agrees to the last digit.

const SCALE = 10n ** 18n;
const US = 1000000n;
export const NOMINAL_CADENCE_S = 300;
export const HEALTH_URL = "https://deltaverse.pythai.net/pricepoints/health";

const floorDiv = (a, b) => { const q = a / b; return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q; };

function fmt18(scaled) {
  const neg = scaled < 0n;
  const v = neg ? -scaled : scaled;
  return `${neg ? "-" : ""}${v / SCALE}.${(v % SCALE).toString().padStart(18, "0")}`;
}

export function parse18(s) {
  const neg = s.startsWith("-");
  const [w, f = ""] = (neg ? s.slice(1) : s).split(".");
  const v = BigInt(w) * SCALE + BigInt(f.padEnd(18, "0").slice(0, 18));
  return neg ? -v : v;
}

/** ISO-8601 timestamptz → BigInt microseconds since epoch (exact; Date alone keeps only ms). */
export function tsUs(iso) {
  const m = iso.match(/^([^.]+?)(?:\.(\d+))?(Z|[+-]\d\d:?\d\d)?$/);
  if (!m) throw new Error(`financial.time: unparsable timestamp ${iso}`);
  const secs = Math.floor(Date.parse(m[1] + (m[3] || "Z")) / 1000);
  return BigInt(secs) * US + BigInt((m[2] || "").padEnd(6, "0").slice(0, 6));
}

export async function readHealth(url = HEALTH_URL) {
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`financial.time: health ${r.status}`);
  return r.json();
}

export function financialTime(health, chain = "ethereum") {
  const b = health.batches;
  const n = BigInt(b.batches);
  const first = tsUs(b.first), last = tsUs(b.last);
  const lb = health.last_batch;
  const blk = lb.blocks[chain];
  const anchorDb = tsUs(lb.ts);
  const driftUs = anchorDb - BigInt(blk.timestamp) * US;
  const spanUs = last - first;
  const cadenceUs18 = n > 1n ? floorDiv(spanUs * SCALE, n - 1n) : null;
  return {
    instrument: "financial.time",
    source: "chainmarketcap pricepoints (chain-price-keeper → Postgres), " + chain + " anchor",
    anchor: {
      db_ts: lb.ts, db_ts_us: Number(anchorDb),
      block: Number(blk.number), block_timestamp: Number(blk.timestamp),
      drift_db_minus_block_us: Number(driftUs),
      keeper_drift_s: blk.drift_s ?? null,
      avg_blocktime_s: blk.avg_blocktime_s ?? null,
    },
    record: { batches: Number(n), first: b.first, last: b.last, span_us: Number(spanUs),
      points: health.points?.points ?? null, coins: health.points?.coins ?? null },
    cadence: {
      nominal_s: NOMINAL_CADENCE_S,
      measured_s_18dp: cadenceUs18 !== null ? fmt18(floorDiv(cadenceUs18, US)) : null,
      coverage_18dp: spanUs ? fmt18(floorDiv((n - 1n) * BigInt(NOMINAL_CADENCE_S) * US * SCALE, spanUs)) : null,
    },
    _cadenceUs18: cadenceUs18,
    source_resolution: "db ts 1 µs; block timestamp 1 s; cadence and coverage derived, 18dp, floor",
  };
}

/** A duration in financial ticks (one tick = one measured batch interval), 18dp. */
export function ticks(seconds, ft) {
  return fmt18(floorDiv(BigInt(seconds) * US * SCALE * SCALE, ft._cadenceUs18));
}

async function block(rpc, n) {
  const r = await fetch(rpc, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber",
      params: [typeof n === "string" ? n : "0x" + n.toString(16), false] }) });
  const b = (await r.json()).result;
  return { number: parseInt(b.number, 16), timestamp: parseInt(b.timestamp, 16) };
}

/** Map a database timestamp onto the ledger (see header). */
export async function blockAt(dbIso, ft, rpc = null) {
  const a = ft.anchor;
  const chainUs = tsUs(dbIso) - BigInt(a.drift_db_minus_block_us);
  const out = { db_ts: dbIso, chain_time_us: Number(chainUs) };
  if (rpc) {
    const t = Number(floorDiv(chainUs, US));
    let hi = t <= a.block_timestamp ? a.block : (await block(rpc, "latest")).number;
    let lo = Math.min(hi, Math.max(0, hi - (t < 0 ? hi : Math.floor((a.block_timestamp - t) / 11) + 1000)));
    while ((await block(rpc, lo)).timestamp > t) lo = Math.max(0, lo - (hi - lo));
    while (lo < hi) {
      const mid = Math.floor((lo + hi + 1) / 2);
      if ((await block(rpc, mid)).timestamp <= t) lo = mid; else hi = mid - 1;
    }
    const b = await block(rpc, lo);
    const future = t > b.timestamp && t > a.block_timestamp && (await block(rpc, "latest")).number === lo;
    Object.assign(out, { block: lo, block_timestamp: b.timestamp, method: "binary search on block headers",
      reading: future ? "the time is past the chain head: this is the head, not yet final"
        : "exact: the last block at or before the row's chain time" });
  } else {
    const avg18 = parse18(String(a.avg_blocktime_s));
    const dtUs = chainUs - BigInt(a.block_timestamp) * US;
    const blocks18 = floorDiv(dtUs * SCALE * SCALE, avg18 * US);
    Object.assign(out, { block_18dp: fmt18(BigInt(a.block) * SCALE + blocks18),
      reading: "projection through the anchor by a short-span average — drifts over long spans; pass rpc for the count" });
  }
  return out;
}

export const publicView = (ft) => Object.fromEntries(Object.entries(ft).filter(([k]) => !k.startsWith("_")));

if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("financialtime.js")) {
  (async () => {
    const ft = financialTime(await readHealth(process.argv[2] || HEALTH_URL));
    const out = publicView(ft);
    out.one_day_in_ticks_18dp = ticks(86400, ft);
    out.first_batch_on_the_ledger = await blockAt(ft.record.first, ft, "https://ethereum-rpc.publicnode.com");
    console.log(JSON.stringify(out, null, 2));
  })();
}
