"""locker.time / time.locker — the age of a lock and the time it still holds, stamped by chronos.oracle.

Zero dependencies (stdlib urllib). Python 3.10+.

Two readings, both taken at ONE head block (the stamp):
  locker.time  = head - creation      the locker's age: blocks (exact, the ledger's own count)
                                      and seconds (chain timestamps, 1 s resolution)
  time.locker  = unlock_at - head     what the lock still holds: seconds (exact against the
                                      head timestamp) and blocks PROJECTED by the measured
                                      average blocktime — future blocks are a projection, labelled so

The creation block is not trusted from a note: `creation_block` proves it on chain
(no code at block-1, code at block). The unlock is read from the locker itself
(lock_at(id).unlock_at), never from a document. Derived quantities are 18dp by
integer floor division so the JS twin agrees to the last digit.

usage:
    python3 src/lockertime.py [rpc]        # speak locker.time / time.locker for the LUV LP lock
"""

from __future__ import annotations

import json
import sys
import urllib.request

try:
    import financialtime as _ft                          # the price record as a clock (chainmarketcap)
except Exception:  # pragma: no cover
    _ft = None

SCALE = 10**18
DAY = 86_400

LOCKER = "0x111111f70cb3469B5285862d7a4e7Cb53d04f502"  # liquidity_locker, ownerless, extend-only
LP = "0x57D2085Aa859a145cB107845AD03c0eAAFBD8a31"      # the LUV/WETH pair = the LP token
CREATION_BLOCK = 25_822_914                            # deploy tx 0x113ba138…f38d (proved by creation_block)
LOCK_ID = 1                                            # lock #1: 100 % of circulating LP
DEFAULT_RPC = "https://ethereum-rpc.publicnode.com"
ARCHIVE_RPC = "https://eth.drpc.org"                  # historic state (the creation proof); publicnode refuses archive
AVG_SPAN = 7_200                                       # ~1 day of blocks for the measured average

SEL_LOCK_AT = "0xe1377a5b"      # lock_at(uint256) -> (token, beneficiary, amount, unlock_at, withdrawn)
SEL_LOCK_COUNT = "0x293f2067"   # lock_count()
SEL_IS_LOCKED = "0x5f042807"    # is_locked(uint256)


def _rpc(rpc: str, method: str, params: list):
    req = urllib.request.Request(
        rpc,
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "chronos.oracle/1.0"},
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        out = json.load(r)
    if "error" in out:
        raise RuntimeError(f"rpc {method}: {out['error']}")
    return out["result"]


def _fmt18(scaled: int) -> str:
    neg = scaled < 0
    v = -scaled if neg else scaled
    return f"{'-' if neg else ''}{v // SCALE}.{v % SCALE:018d}"


def _block(rpc: str, tag) -> dict:
    b = _rpc(rpc, "eth_getBlockByNumber", [tag if isinstance(tag, str) else hex(tag), False])
    return {"number": int(b["number"], 16), "timestamp": int(b["timestamp"], 16)}


def _word(h: str, i: int) -> int:
    return int(h[2 + 64 * i: 2 + 64 * (i + 1)], 16)


def dhms(seconds: int) -> str:
    sign = "-" if seconds < 0 else ""
    s = abs(seconds)
    d, s = divmod(s, DAY)
    h, s = divmod(s, 3600)
    m, s = divmod(s, 60)
    return f"{sign}{d}d {h:02d}h {m:02d}m {s:02d}s"


def creation_block(address: str, block: int, rpc: str = DEFAULT_RPC) -> dict:
    """Prove `block` is where `address` came into being: no code at block-1, code at block."""
    try:
        before = _rpc(rpc, "eth_getCode", [address, hex(block - 1)])
        at = _rpc(rpc, "eth_getCode", [address, hex(block)])
    except Exception as e:  # historic state needs an archive node; say so, never guess
        return {"block": block, "proved": None, "reason": f"archive read refused: {e}", "rpc": rpc}
    proved = before in ("0x", "0x0") and at not in ("0x", "0x0")
    return {"block": block, "proved": proved, "code_bytes": (len(at) - 2) // 2,
            "method": "eth_getCode at block-1 (empty) and block (present)", "rpc": rpc}


def lock_at(lock_id: int, block: int, locker: str = LOCKER, rpc: str = DEFAULT_RPC) -> dict:
    arg = hex(lock_id)[2:].rjust(64, "0")
    r = _rpc(rpc, "eth_call", [{"to": locker, "data": SEL_LOCK_AT + arg}, hex(block)])
    locked = _word(_rpc(rpc, "eth_call", [{"to": locker, "data": SEL_IS_LOCKED + arg}, hex(block)]), 0)
    return {
        "id": lock_id,
        "token": "0x" + r[2 + 24: 2 + 64],
        "beneficiary": "0x" + r[2 + 64 + 24: 2 + 128],
        "amount_wei": str(_word(r, 2)),
        "unlock_at": _word(r, 3),
        "withdrawn": bool(_word(r, 4)),
        "is_locked": bool(locked),
    }


def avg_blocktime(head: dict, span: int, rpc: str = DEFAULT_RPC) -> int:
    """Measured seconds-per-block over `span` blocks ending at head, scaled 1e18, floor."""
    past = _block(rpc, head["number"] - span)
    return ((head["timestamp"] - past["timestamp"]) * SCALE) // span


def locker_time(created: dict, head: dict) -> dict:
    """locker.time = head - creation. Blocks are exact; seconds are chain timestamps (1 s)."""
    blocks = head["number"] - created["number"]
    seconds = head["timestamp"] - created["timestamp"]
    return {
        "blocks": blocks,
        "seconds": seconds,
        "days_18dp": _fmt18((seconds * SCALE) // DAY),
        "dhms": dhms(seconds),
        "avg_blocktime_since_creation_18dp": _fmt18((seconds * SCALE) // blocks) if blocks else None,
        "source_resolution": "blocks exact; seconds 1 s (chain timestamp granularity)",
    }


def time_locker(unlock_at: int, head: dict, avg18: int) -> dict:
    """time.locker = unlock_at - head. Seconds exact; blocks projected by the measured average."""
    seconds = unlock_at - head["timestamp"]
    return {
        "seconds": seconds,
        "days_18dp": _fmt18((seconds * SCALE) // DAY),
        "dhms": dhms(seconds),
        "blocks_projected_18dp": _fmt18((seconds * SCALE * SCALE) // avg18),
        "source_resolution": "seconds 1 s against the head timestamp; blocks = seconds / measured "
                             "average blocktime (a projection, not a count)",
    }


def financial_reading(created: dict, head: dict, age: dict, left: dict) -> dict:
    """locker.time and time.locker in financial ticks, and how much of the lock the price record has seen."""
    if _ft is None:
        return {"error": "financialtime module unavailable"}
    try:
        ft = _ft.financial_time(_ft.read_health())
    except Exception as e:  # the record is enrichment; the lock reading stands without it
        return {"error": f"pricepoints health unreachable: {e}"}
    first_s = _ft.ts_us(ft["record"]["first"]) // _ft.US
    seen = head["timestamp"] - max(first_s, created["timestamp"])
    return {
        "locker.time_ticks_18dp": _ft.ticks(age["seconds"], ft),
        "time.locker_ticks_18dp": _ft.ticks(left["seconds"], ft) if left["seconds"] > 0 else None,
        "record_first": ft["record"]["first"],
        "record_seen_fraction_of_locker_time_18dp": _fmt18((max(seen, 0) * SCALE) // age["seconds"]) if age["seconds"] else None,
        "cadence": ft["cadence"],
        "anchor": ft["anchor"],
        "source": ft["source"],
    }


def speak(rpc: str = DEFAULT_RPC, lock_id: int = LOCK_ID, span: int = AVG_SPAN,
          archive_rpc: str = ARCHIVE_RPC) -> dict:
    head = _block(rpc, "latest")
    proof = creation_block(LOCKER, CREATION_BLOCK, archive_rpc)
    created = _block(rpc, CREATION_BLOCK)
    lock = lock_at(lock_id, head["number"], LOCKER, rpc)
    avg18 = avg_blocktime(head, span, rpc)
    age = locker_time(created, head)
    left = time_locker(lock["unlock_at"], head, avg18)
    term = lock["unlock_at"] - created["timestamp"]
    fin = financial_reading(created, head, age, left)
    return {
        "oracle": "chronos.oracle · locker.time / time.locker",
        "locker": LOCKER,
        "created": {**created, "proof": proof},
        "lock": lock,
        "locker.time": age,
        "time.locker": left,
        "span_creation_to_unlock": {"seconds": term, "dhms": dhms(term)},
        "elapsed_fraction_18dp": _fmt18((age["seconds"] * SCALE) // term) if term else None,
        "ratio_locker_time_over_time_locker_18dp": _fmt18((age["seconds"] * SCALE) // left["seconds"])
        if left["seconds"] > 0 else None,
        "avg_blocktime": {"seconds_per_block_18dp": _fmt18(avg18), "span": span, "head_block": head["number"]},
        "financial.time": fin,
        "stamp": {"block": head["number"], "timestamp": head["timestamp"], "rpc": rpc, "class": "state@block"},
    }


if __name__ == "__main__":
    print(json.dumps(speak(sys.argv[1] if len(sys.argv) > 1 else DEFAULT_RPC), indent=2))
