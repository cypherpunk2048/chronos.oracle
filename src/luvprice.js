// oracle.luv — the price of LUV in actual, stamped by chronos.oracle
// Zero dependencies. Node ≥18 (global fetch) or any modern browser.
//
// The price of LUV is created by its liquidity pair and expressed on
// Uniswap. This instrument reads the two reserves of the LUV/WETH V2 pair
// by eth_call AT A STATED BLOCK and derives the price both ways at 18dp.
// Reserves are exact wei (source resolution 1 wei); ratios are derived by
// BigInt floor division so the Python twin agrees to the last digit. Every
// reading carries the block it was taken at — chronos.oracle's stamp —
// because a price without a block is a rumour.
//
// Instruments:
//   latestBlock(rpc)                → { number, timestamp }
//   reservesAt(pair, block, rpc)    → { reserve0, reserve1, blockTimestampLast } (BigInt)
//   priceFromReserves(r0, r1)       → both directions, 18dp strings
//   priceAt(block|null, rpc)        → the stamped reading
//   ethUsdAt(block, rpc)            → USDC/WETH at the same block
//   priceShift(prev, curr, avg18)   → Δprice per block / per measured second
//   speak(rpc)                      → priceAt + the USD leg

const SCALE = 10n ** 18n;

export const LUV = "0x2711111111683B8708cb9a48cBf36a51315F8254";
export const PAIR = "0x57D2085Aa859a145cB107845AD03c0eAAFBD8a31"; // token0 = LUV, token1 = WETH
export const USDC_WETH = "0xB4e16d0168e52d35CaCD2c6185b44281Ec28C9Dc"; // token0 = USDC (6 dec)
export const SEED_WEI_PER_LUV = 10n;
export const DEFAULT_RPC = "https://ethereum-rpc.publicnode.com";
const SEL_GET_RESERVES = "0x0902f1ac";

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

function parse18(s) {
  const neg = s.startsWith("-");
  const [w, f = ""] = (neg ? s.slice(1) : s).split(".");
  const scaled = BigInt(w) * SCALE + BigInt(f.padEnd(18, "0").slice(0, 18));
  return neg ? -scaled : scaled;
}

export async function latestBlock(rpc = DEFAULT_RPC) {
  const b = await rpcCall(rpc, "eth_getBlockByNumber", ["latest", false]);
  return { number: parseInt(b.number, 16), timestamp: parseInt(b.timestamp, 16) };
}

/** getReserves() pinned to `block`: exact BigInt wei, source resolution 1 wei. */
export async function reservesAt(pair, block, rpc = DEFAULT_RPC) {
  const raw = await rpcCall(rpc, "eth_call", [
    { to: pair, data: SEL_GET_RESERVES }, "0x" + block.toString(16),
  ]);
  const w = raw.slice(2);
  return {
    reserve0: BigInt("0x" + w.slice(0, 64)),
    reserve1: BigInt("0x" + w.slice(64, 128)),
    blockTimestampLast: Number(BigInt("0x" + w.slice(128, 192))),
  };
}

/** Both directions from the two reserves, 18dp by BigInt floor division. */
export function priceFromReserves(r0, r1) {
  if (r0 === 0n || r1 === 0n) throw new Error("oracle.luv: empty reserve — no price exists");
  const ethPerLuv = (r1 * SCALE) / r0;
  const luvPerEth = (r0 * SCALE) / r1;
  const weiPerLuv = (r1 * SCALE * SCALE) / r0;
  return {
    eth_per_luv_18dp: fmt18(ethPerLuv),
    luv_per_eth_18dp: fmt18(luvPerEth),
    wei_per_luv_18dp: fmt18(weiPerLuv),
    wei_per_luv_over_seed_18dp: fmt18(weiPerLuv / SEED_WEI_PER_LUV),
  };
}

/** The price of LUV in actual, at one block, stamped. */
export async function priceAt(block = null, rpc = DEFAULT_RPC) {
  let head = await latestBlock(rpc);
  if (block !== null) {
    const b = await rpcCall(rpc, "eth_getBlockByNumber", ["0x" + block.toString(16), false]);
    head = { number: block, timestamp: parseInt(b.timestamp, 16) };
  }
  const res = await reservesAt(PAIR, head.number, rpc);
  return {
    oracle: "oracle.luv",
    pair: PAIR,
    token0: LUV,
    reserves: { luv_wei: res.reserve0.toString(), weth_wei: res.reserve1.toString() },
    ...priceFromReserves(res.reserve0, res.reserve1),
    stamp: {
      block: head.number,
      timestamp: head.timestamp,
      reserves_updated: res.blockTimestampLast,
      rpc,
      class: "reserves@block",
    },
    source_resolution: "1 wei (reserve granularity); ratios derived, 18dp, floor",
  };
}

/** ETH/USD from the USDC/WETH V2 pair at the SAME block. USDC has 6 decimals. */
export async function ethUsdAt(block, rpc = DEFAULT_RPC) {
  const { reserve0: usdc, reserve1: weth } = await reservesAt(USDC_WETH, block, rpc);
  if (weth === 0n) throw new Error("oracle.luv: empty WETH reserve on USDC/WETH");
  return {
    usd_per_eth_18dp: fmt18((usdc * 10n ** 12n * SCALE) / weth),
    pair: USDC_WETH,
    block,
    source_resolution: "1e-6 USDC / 1 wei; derived 18dp, floor",
    note: "one on-chain leg; the deployed collector medians several — this is the actual, not the median",
  };
}

/** USD per LUV, 18dp, from two 18dp strings — labelled derived. */
export function priceUsd(ethPerLuv18, usdPerEth18) {
  return fmt18((parse18(ethPerLuv18) * parse18(usdPerEth18)) / SCALE);
}

/**
 * price.shift — chronos.oracle sentiment.shift applied to price: Δ(ETH/LUV)
 * per block and per MEASURED second (avg18 from chronos.oracle avgBlocktime).
 * prev/curr: { eth_per_luv_18dp, block }.
 */
export function priceShift(prev, curr, avg18) {
  const dBlocks = curr.block - prev.block;
  if (dBlocks <= 0) throw new Error("price.shift: non-advancing blocks");
  const d = parse18(curr.eth_per_luv_18dp) - parse18(prev.eth_per_luv_18dp);
  const perBlock = d / BigInt(dBlocks);
  const perSecond = (perBlock * SCALE) / parse18(avg18);
  return {
    d_eth_per_luv: fmt18(d),
    d_blocks: dBlocks,
    per_block_18dp: fmt18(perBlock),
    per_second_18dp: fmt18(perSecond),
    clock: "blocktime, normalized by measured average blocktime (chronos.oracle)",
  };
}

export async function speak(rpc = DEFAULT_RPC, withUsd = true) {
  const p = await priceAt(null, rpc);
  if (withUsd) {
    try {
      const u = await ethUsdAt(p.stamp.block, rpc);
      p.eth_usd = u;
      p.usd_per_luv_18dp = priceUsd(p.eth_per_luv_18dp, u.usd_per_eth_18dp);
      p.usd_per_trillion_luv_18dp = fmt18(parse18(p.usd_per_luv_18dp) * 10n ** 12n);
    } catch (e) {
      p.eth_usd = { error: String(e.message || e) };
    }
  }
  return p;
}

if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("luvprice.js")) {
  speak(process.argv[2] || DEFAULT_RPC).then((r) => console.log(JSON.stringify(r, null, 2)));
}
