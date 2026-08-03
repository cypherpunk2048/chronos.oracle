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
