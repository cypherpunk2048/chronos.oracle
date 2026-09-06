# chronos.oracle

**Time-truth instruments for block-denominated measurement — the cypherpunk2048 standard.**

> I speak the time. That is all I do.

This is the **live public codebase** of `chronos.oracle` — the time oracle of the
mindX / PYTHAI constellation, published under the cypherpunk2048 standard:
honest labeling, measured quantities only, 18-decimal precision where derivation
warrants it and *never* where it would overstate source resolution.

## Doctrine

1. **The ledger's tempo is the shared clock.** Block height, not wall time, is
   the only clock every participant verifiably shares. Instruments here
   denominate time in **blocktime**.
2. **Average blocktime is measured, never assumed.** No hard-coded 12s. The
   normalizer is computed from the chain itself over a stated span, so readings
   are comparable across networks and cadence changes.
3. **Honest precision.** Chain timestamps resolve to whole seconds. The 18dp
   arithmetic (BigInt-scaled in JS, `Decimal` in Python) applies to *derived*
   quantities — averages, rates — and every reading carries its
   `source_resolution` label. Precision is never claimed beyond the source.
4. **Level · shift · latency.** Level indicators locate a quantity;
   **sentiment.shift** (the first difference per normalized block) orients its
   trajectory; the **return-from-ping interval** (blocks between an outreach
   and the first returned gesture) bounds attention latency. All three are
   enacted, block-stamped quantities; none is a forecast.

## Instruments

| instrument | reading |
|---|---|
| `latestBlock` / `latest_block` | head block number + timestamp |
| `avgBlocktime` / `avg_blocktime` | measured seconds-per-block, 18dp, with span + source resolution |
| `blocksToSeconds` / `blocks_to_seconds` | block count → 18dp seconds via the measured average |
| `sentimentShift` / `sentiment_shift` | Δindicator per block and per normalized second |
| `returnFromPing` / `return_from_ping` | attention latency: outreach block → first-reply block |

Implementations: [`src/blocktime.js`](src/blocktime.js) (zero-dep ES module,
Node ≥18 / browser) · [`src/blocktime.py`](src/blocktime.py) (zero-dep stdlib).

## oracle.luv — the price twin

`chronos.oracle` duplicated as a service and pointed at a liquidity pair. The price of
LUV is created by the LUV/WETH Uniswap V2 pair (`0x57D2085A…8a31`, token0 = LUV) and
expressed on Uniswap; aggregators are enrichment, never the source. **In actual** means
`getReserves()` read by `eth_call` **at the block the reading is stamped with**, so price
and time are one atomic observation. Spec: [`oracle.luv`](oracle.luv).

| instrument | reading |
|---|---|
| `reservesAt` / `reserves_at` | the two reserves, exact wei, pinned to a block |
| `priceAt` / `price_at` | ETH/LUV, LUV/ETH and WEI/LUV at 18dp + the chronos stamp `{block, timestamp, reserves_updated}` |
| `ethUsdAt` / `eth_usd_at` | ETH/USD from the USDC/WETH pair at the **same** block (one leg, labelled) |
| `priceShift` / `price_shift` | Δ(ETH/LUV) per block and per measured second — sentiment.shift applied to price |
| `speak` | all of the above in one stamped reading |

Implementations: [`src/luvprice.js`](src/luvprice.js) · [`src/luvprice.py`](src/luvprice.py).
Ratios are derived by integer floor division so the two agree to the last digit. Verified
live, mainnet block 25 916 793 (2026-09-06): **106.569102812396530373 WEI/LUV**
(seed was exactly 10), 9 383 582 798 481 401.223041230724649447 LUV/ETH, both implementations identical.

Honest precision: ETH/LUV at 18dp is `0.000000000000000106` — three significant digits.
It is published for form; **WEI/LUV** and **LUV/ETH** carry the full 18 decimals and are
the numbers to compare.

```
python3 src/luvprice.py            # speak the price at the head, stamped
node src/luvprice.js
```

## Lineage and consumers

- **`chronos.oracle`** (spec, [`chronos.oracle`](chronos.oracle)): signal
  classes — cpu · solar/lunar · **blocktime** · transaction-anchor — with this
  repo as the blocktime class's live implementation.
- **`Chronos.agent`** (mindX): the behavior contract — every verifiable mindX
  artifact is stamped with promised time, 18dp, confidence-intervaled by
  transaction anchors. Chronos speaks; Kairos acts.
- **LUV indicators** ([luv.pythai.net](https://luv.pythai.net)): sentiment.shift
  and return-from-ping are LUV sentiment instruments — community actions are
  the measure of community sentiment, and this oracle is their clock.
- **SCIEN·TIFIC**: chronos.oracle is the time-truth leg of the measurement
  stack — accuracy (SCIEN·TIFIC), attention (LUV), time (chronos).

## The standard

cypherpunk2048: fixed points, measured claims, honest labels. A quantity is
published with its derivation and its resolution or it is not published.

*Gutta cavat lapidem — the drop hollows the stone.*
