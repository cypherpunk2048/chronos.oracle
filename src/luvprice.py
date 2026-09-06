"""oracle.luv — the price of LUV in actual, stamped by chronos.oracle.

Zero dependencies (stdlib urllib + Decimal). Python 3.10+.

The price of LUV is created by its liquidity pair and expressed on Uniswap.
This instrument reads the two reserves of the LUV/WETH V2 pair by eth_call
AT A STATED BLOCK and derives the price both ways at 18dp. Reserves are
exact wei (source resolution 1 wei); the ratios are derived by integer
floor division so the JS twin agrees to the last digit. Every reading
carries the block it was taken at — chronos.oracle's stamp — because a
price without a block is a rumour.

usage:
    python3 src/luvprice.py [rpc]          # speak the price at the head
"""

from __future__ import annotations

import json
import sys
import urllib.request
from decimal import Decimal, getcontext

getcontext().prec = 60  # reserves are ~1e33 wei; keep the display exact

SCALE = 10**18
Q18 = Decimal(1).scaleb(-18)

LUV = "0x2711111111683B8708cb9a48cBf36a51315F8254"
PAIR = "0x57D2085Aa859a145cB107845AD03c0eAAFBD8a31"  # token0 = LUV, token1 = WETH
USDC_WETH = "0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc"  # token0 = USDC (6 dec), token1 = WETH
SEED_WEI_PER_LUV = 10
DEFAULT_RPC = "https://ethereum-rpc.publicnode.com"

SEL_GET_RESERVES = "0x0902f1ac"


def _rpc(rpc: str, method: str, params: list) -> dict:
    req = urllib.request.Request(
        rpc,
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "oracle.luv/1.0"},
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        out = json.load(r)
    if "error" in out:
        raise RuntimeError(f"rpc {method}: {out['error']}")
    return out["result"]


def _fmt18(scaled: int) -> str:
    """Exact 18dp decimal string of an integer scaled by 1e18 (no float)."""
    neg = scaled < 0
    v = -scaled if neg else scaled
    return f"{'-' if neg else ''}{v // SCALE}.{v % SCALE:018d}"


def latest_block(rpc: str = DEFAULT_RPC) -> dict:
    b = _rpc(rpc, "eth_getBlockByNumber", ["latest", False])
    return {"number": int(b["number"], 16), "timestamp": int(b["timestamp"], 16)}


def reserves_at(pair: str, block: int, rpc: str = DEFAULT_RPC) -> dict:
    """getReserves() pinned to `block`: exact integers, source resolution 1 wei."""
    raw = _rpc(rpc, "eth_call", [{"to": pair, "data": SEL_GET_RESERVES}, hex(block)])
    words = raw[2:]
    r0 = int(words[0:64], 16)
    r1 = int(words[64:128], 16)
    ts_last = int(words[128:192], 16)
    return {"reserve0": r0, "reserve1": r1, "blockTimestampLast": ts_last}


def price_from_reserves(r0: int, r1: int) -> dict:
    """Both directions from the two reserves, 18dp by integer floor division."""
    if r0 == 0 or r1 == 0:
        raise ValueError("oracle.luv: empty reserve — no price exists")
    eth_per_luv = (r1 * SCALE) // r0          # scaled 1e18
    luv_per_eth = (r0 * SCALE) // r1          # scaled 1e18
    wei_per_luv = (r1 * SCALE * SCALE) // r0  # (r1/r0)·1e18 at 18dp
    return {
        "eth_per_luv_18dp": _fmt18(eth_per_luv),
        "luv_per_eth_18dp": _fmt18(luv_per_eth),
        "wei_per_luv_18dp": _fmt18(wei_per_luv),
        "wei_per_luv_over_seed_18dp": _fmt18(wei_per_luv // SEED_WEI_PER_LUV),
    }


def price_at(block: int | None = None, rpc: str = DEFAULT_RPC) -> dict:
    """The price of LUV in actual, at one block, stamped."""
    head = latest_block(rpc)
    number = head["number"] if block is None else block
    if block is not None:
        b = _rpc(rpc, "eth_getBlockByNumber", [hex(block), False])
        head = {"number": block, "timestamp": int(b["timestamp"], 16)}
    res = reserves_at(PAIR, number, rpc)
    out = {
        "oracle": "oracle.luv",
        "pair": PAIR,
        "token0": LUV,
        "reserves": {"luv_wei": str(res["reserve0"]), "weth_wei": str(res["reserve1"])},
        **price_from_reserves(res["reserve0"], res["reserve1"]),
        "stamp": {
            "block": head["number"],
            "timestamp": head["timestamp"],
            "reserves_updated": res["blockTimestampLast"],
            "rpc": rpc,
            "class": "reserves@block",
        },
        "source_resolution": "1 wei (reserve granularity); ratios derived, 18dp, floor",
    }
    return out


def eth_usd_at(block: int, rpc: str = DEFAULT_RPC) -> dict:
    """ETH/USD from the USDC/WETH V2 pair at the SAME block. USDC has 6 decimals."""
    res = reserves_at(USDC_WETH, block, rpc)
    usdc, weth = res["reserve0"], res["reserve1"]
    if weth == 0:
        raise ValueError("oracle.luv: empty WETH reserve on USDC/WETH")
    # usd per eth = (usdc / 1e6) / (weth / 1e18) = usdc · 1e12 / weth ; scaled 1e18
    usd_per_eth = (usdc * 10**12 * SCALE) // weth
    return {
        "usd_per_eth_18dp": _fmt18(usd_per_eth),
        "pair": USDC_WETH,
        "block": block,
        "source_resolution": "1e-6 USDC / 1 wei; derived 18dp, floor",
        "note": "one on-chain leg; the deployed collector medians several — this is the actual, not the median",
    }


def price_usd(eth_per_luv_18dp: str, usd_per_eth_18dp: str) -> str:
    """USD per LUV, 18dp, from two 18dp strings — labelled derived."""
    a = int(eth_per_luv_18dp.replace(".", ""))
    b = int(usd_per_eth_18dp.replace(".", ""))
    return _fmt18((a * b) // SCALE)


def price_shift(prev: dict, curr: dict, seconds_per_block: Decimal) -> dict:
    """chronos.oracle sentiment.shift, applied to price.

    prev/curr: {"eth_per_luv_18dp": str, "block": int}. Normalized by MEASURED
    average blocktime (chronos.oracle avg_blocktime), never an assumed 12 s.
    """
    d_blocks = curr["block"] - prev["block"]
    if d_blocks <= 0:
        raise ValueError("price.shift: non-advancing blocks")
    d = Decimal(curr["eth_per_luv_18dp"]) - Decimal(prev["eth_per_luv_18dp"])
    per_block = (d / Decimal(d_blocks)).quantize(Q18)
    per_second = (per_block / seconds_per_block).quantize(Q18)
    return {
        "d_eth_per_luv": str(d),
        "d_blocks": d_blocks,
        "per_block_18dp": str(per_block),
        "per_second_18dp": str(per_second),
        "clock": "blocktime, normalized by measured average blocktime (chronos.oracle)",
    }


def speak(rpc: str = DEFAULT_RPC, with_usd: bool = True) -> dict:
    p = price_at(None, rpc)
    if with_usd:
        try:
            u = eth_usd_at(p["stamp"]["block"], rpc)
            p["eth_usd"] = u
            p["usd_per_luv_18dp"] = price_usd(p["eth_per_luv_18dp"], u["usd_per_eth_18dp"])
            p["usd_per_trillion_luv_18dp"] = _fmt18(int(p["usd_per_luv_18dp"].replace(".", "")) * 10**12)
        except Exception as e:  # the USD leg is optional; the native price never depends on it
            p["eth_usd"] = {"error": str(e)}
    return p


if __name__ == "__main__":
    print(json.dumps(speak(sys.argv[1] if len(sys.argv) > 1 else DEFAULT_RPC), indent=2))
