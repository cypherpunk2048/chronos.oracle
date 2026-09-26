"""financial.time — the clock of the price record, anchored to the ledger by chronos.oracle.

Zero dependencies (stdlib urllib). Python 3.10+.

The chainmarketcap board (deltaverse.pythai.net/chainmarketcap) keeps its durable twin in Postgres:
chain-price-keeper writes one BATCH every 5 minutes, stamped twice — the database's own `ts`
(timestamptz, microseconds) and the ledger's clock via chronos.oracle (block number, block
timestamp, drift, measured average blocktime, per chain). financial.time is that record read
back as a clock:

  anchor     the newest batch: db ts (µs) ↔ ethereum block + block timestamp; drift = db − block
  cadence    MEASURED seconds per batch over the whole record ((last − first) / (batches − 1)),
             never the nominal 300 s
  coverage   nominal ticks / observed ticks over the record — 1 when no run was missed
  ticks      any duration expressed in financial ticks (one tick = one measured batch interval)
  block_at   a database timestamp mapped onto the ledger: anchor block ± Δt / measured blocktime

Source: GET https://deltaverse.pythai.net/pricepoints/health (free; the history endpoints are
x402-gated). Database timestamps resolve to 1 µs, block timestamps to 1 s; every reading says so.
Derived quantities are 18dp by integer floor division so the JS twin agrees to the last digit.

usage:
    python3 src/financialtime.py [health_url]
"""

from __future__ import annotations

import json
import sys
import urllib.request
from datetime import datetime

SCALE = 10**18
US = 10**6
NOMINAL_CADENCE_S = 300
HEALTH_URL = "https://deltaverse.pythai.net/pricepoints/health"


def _fmt18(scaled: int) -> str:
    neg = scaled < 0
    v = -scaled if neg else scaled
    return f"{'-' if neg else ''}{v // SCALE}.{v % SCALE:018d}"


def parse18(s: str) -> int:
    neg = s.startswith("-")
    w, _, f = (s[1:] if neg else s).partition(".")
    v = int(w) * SCALE + int(f.ljust(18, "0")[:18])
    return -v if neg else v


def ts_us(iso: str) -> int:
    """ISO-8601 timestamptz → integer microseconds since epoch (exact; no float)."""
    main, _, rest = iso.partition(".")
    frac, tz = rest, ""
    for sep in ("+", "-", "Z"):
        if sep in rest:
            i = rest.index(sep)
            frac, tz = rest[:i], rest[i:]
            break
    if not rest:  # no fractional part: the tz is on `main`
        return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()) * US
    secs = int(datetime.fromisoformat(main + (tz.replace("Z", "+00:00") or "+00:00")).timestamp())
    return secs * US + int(frac.ljust(6, "0")[:6])


def read_health(url: str = HEALTH_URL) -> dict:
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "chronos.oracle/1.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)


def financial_time(health: dict, chain: str = "ethereum") -> dict:
    """The price record as a clock: anchor, measured cadence, coverage."""
    b = health["batches"]
    n = int(b["batches"])
    first, last = ts_us(b["first"]), ts_us(b["last"])
    lb = health["last_batch"]
    blk = lb["blocks"][chain]
    anchor_db = ts_us(lb["ts"])
    drift_us = anchor_db - int(blk["timestamp"]) * US
    span_us = last - first
    cadence_us18 = (span_us * SCALE) // (n - 1) if n > 1 else None          # µs per tick, ×1e18
    return {
        "instrument": "financial.time",
        "source": "chainmarketcap pricepoints (chain-price-keeper → Postgres), " + chain + " anchor",
        "anchor": {
            "db_ts": lb["ts"], "db_ts_us": anchor_db,
            "block": int(blk["number"]), "block_timestamp": int(blk["timestamp"]),
            "drift_db_minus_block_us": drift_us,
            "keeper_drift_s": blk.get("drift_s"),
            "avg_blocktime_s": blk.get("avg_blocktime_s"),
        },
        "record": {"batches": n, "first": b["first"], "last": b["last"], "span_us": span_us,
                   "points": (health.get("points") or {}).get("points"),
                   "coins": (health.get("points") or {}).get("coins")},
        "cadence": {
            "nominal_s": NOMINAL_CADENCE_S,
            "measured_s_18dp": _fmt18(cadence_us18 // US) if cadence_us18 is not None else None,
            "coverage_18dp": _fmt18(((n - 1) * NOMINAL_CADENCE_S * US * SCALE) // span_us) if span_us else None,
        },
        "_cadence_us18": cadence_us18,
        "source_resolution": "db ts 1 µs; block timestamp 1 s; cadence and coverage derived, 18dp, floor",
    }


def ticks(seconds: int, ft: dict) -> str:
    """A duration in financial ticks (one tick = one measured batch interval), 18dp."""
    return _fmt18((seconds * US * SCALE * SCALE) // ft["_cadence_us18"])


def _block(rpc: str, n) -> dict:
    req = urllib.request.Request(rpc, data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "eth_getBlockByNumber",
                                 "params": [n if isinstance(n, str) else hex(n), False]}).encode(),
                                 headers={"Content-Type": "application/json", "User-Agent": "chronos.oracle/1.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        b = json.load(r)["result"]
    return {"number": int(b["number"], 16), "timestamp": int(b["timestamp"], 16)}


def block_at(db_iso: str, ft: dict, rpc: str | None = None) -> dict:
    """Map a database timestamp onto the ledger.

    Chain time of the row = db ts − the anchor's measured drift (db − block). With `rpc`, the block is
    FOUND: the last block whose timestamp ≤ that chain time, by binary search on headers (exact, a
    count). Without it, a projection through the anchor by the measured blocktime (labelled)."""
    a = ft["anchor"]
    chain_us = ts_us(db_iso) - a["drift_db_minus_block_us"]
    out = {"db_ts": db_iso, "chain_time_us": chain_us}
    if rpc:
        t = chain_us // US
        hi = a["block"] if t <= a["block_timestamp"] else _block(rpc, "latest")["number"]
        lo = min(hi, max(0, hi - (hi if t < 0 else ((a["block_timestamp"] - t) // 11 + 1000))))
        while _block(rpc, lo)["timestamp"] > t:  # widen until the bracket holds t
            lo = max(0, lo - (hi - lo))
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if _block(rpc, mid)["timestamp"] <= t:
                lo = mid
            else:
                hi = mid - 1
        b = _block(rpc, lo)
        future = t > b["timestamp"] and t > a["block_timestamp"] and _block(rpc, "latest")["number"] == lo
        out.update({"block": lo, "block_timestamp": b["timestamp"], "method": "binary search on block headers",
                    "reading": "the time is past the chain head: this is the head, not yet final" if future
                    else "exact: the last block at or before the row's chain time"})
    else:
        avg18 = parse18(str(a["avg_blocktime_s"]))
        dt_us = chain_us - a["block_timestamp"] * US
        blocks18 = (dt_us * SCALE * SCALE) // (avg18 * US)
        out.update({"block_18dp": _fmt18(a["block"] * SCALE + blocks18),
                    "reading": "projection through the anchor by a short-span average — drifts over long spans; pass rpc for the count"})
    return out


def public(ft: dict) -> dict:
    return {k: v for k, v in ft.items() if not k.startswith("_")}


if __name__ == "__main__":
    ft = financial_time(read_health(sys.argv[1] if len(sys.argv) > 1 else HEALTH_URL))
    out = public(ft)
    out["one_day_in_ticks_18dp"] = ticks(86_400, ft)
    out["first_batch_on_the_ledger"] = block_at(ft["record"]["first"], ft, "https://ethereum-rpc.publicnode.com")
    print(json.dumps(out, indent=2))
