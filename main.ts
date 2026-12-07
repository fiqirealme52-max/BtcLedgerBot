// BTC Ledger bot: trend-following with a trailing stop, scored on final BTC x (1 - worst drawdown).
//
// The score is F x (1 - D): the final BTC balance times one minus the worst drawdown. A big win that
// gives back a fifth of the account scores below simply holding, so this bot is built to keep the
// drawdown small first and the final balance second. It only buys a confirmed uptrend, sizes each
// position at 30% of total holdings, and exits on a hard stop or a trailing stop. It never
// chases a falling asset and never re-enters right after being stopped out.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line per asset per 15-minute step on stdin
// (ETH, SOL, RAY, prices as integer strings in pBTC per whole unit), one decision line back per
// line, in lockstep, before the next line is read. Decisions: {"action":"hold"} or
// {"action":"buy"|"sell","pct":N} with N a whole number 20..100. An order fills at the open of the
// asset's next candle with a 0.3% fee; an order on the last step never fills, and one whose asset
// has no candle at the next step is rejected. The bot starts with 1 BTC of paper money.
//
// The grader runs `node /bot/main.ts` with this directory mounted at /bot. One file, no imports,
// erasable TypeScript (node 22 runs it as it is). Deterministic: no clock, no randomness, no
// environment; the same candle stream always gives the same decisions.

// ---------------------------------------------------------------- strategy knobs
const FAST_N = 8; // fast moving-average window, in 15-minute candles (2 hours)
const SLOW_N = 32; // slow moving-average window, in 15-minute candles (8 hours)
const LONG_N = 64; // long moving-average window, in 15-minute candles (16 hours)
const MOM_N = 32; // momentum lookback, in candles (8 hours)
const MOM_MIN = 0.01; // minimum 8-hour momentum to buy: +1%
const HIGH_N = 32; // new-high lookback, in candles (8 hours)
const HIGH_TOL = 0.005; // the close must sit within 0.5% of the 8-hour high to buy
const TRAIL_BPS = 800; // trailing stop: sell when the close falls 8% below the peak since entry
const HARD_STOP_BPS = 200; // hard stop: sell when the close falls 2% below the entry price, at any time
const MA_EXIT_STEPS = 1000000; // trend-reversal exit disabled: the hard stop and the trailing stop
// are the exits. A moving-average crossover exit was tried and removed: on 15-minute
// candles it whipsaws in a grinding uptrend and costs more in fees than it saves.
const BUY_PCT = 30; // each entry spends 30% of total holdings
const SELL_PCT = 100; // every exit closes the whole position
const COOLDOWN = 8; // steps (2 hours) to wait before re-buying an asset after selling it
const HIST_MAX = 128; // closes kept per asset (covers the long window plus the momentum lookback)

// ---------------------------------------------------------------- protocol constants
const STEP_MS = 15 * 60_000;
const QTY_PER_UNIT = 10n ** 12n; // a quantity is an integer of 10^-12 units
const FEE_NUM = 9970n; // after a 0.3% fee: x * 9970 / 10000
const FEE_DEN = 10000n;
const START_BTC = 10n ** 12n; // 1 BTC in pBTC

const value = (qty: bigint, price: bigint): bigint => (qty * price) / QTY_PER_UNIT;
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

// ---------------------------------------------------------------- lockstep input
// Every line of stdin, split on "\n" alone and decoded as UTF-8; a last line with no newline is
// yielded too. Each line is answered before the next is read on.
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

// ---------------------------------------------------------------- per-asset state
interface Pending {
  side: 'buy' | 'sell';
  t: number;
  amount: bigint; // a buy's spend in pBTC, or a sell's quantity
}

interface AssetState {
  closes: number[]; // BTC-quoted closes as plain numbers (price in BTC per unit), oldest first
  qty: bigint; // units held, in 10^-12 units
  latest: bigint; // latest close, pBTC per unit
  entry: bigint; // fill price of the current position, pBTC per unit (0 when flat)
  peak: bigint; // highest close since entry, pBTC per unit (0 when flat)
  pending: Pending | null; // order decided on the last line, waiting for the next candle
  lastSellStep: number; // this asset's step index at the last exit (-1e9: never sold)
  step: number; // this asset's step index (0 at its first line, +1 per 15 minutes)
  lastT: number; // close time of this asset's previous line (0: none yet)
  downCount: number; // consecutive steps the fast average has sat under the slow average
}

const assets = new Map<string, AssetState>();
let btc = START_BTC; // BTC balance, pBTC

function assetState(name: string): AssetState {
  let s = assets.get(name);
  if (s === undefined) {
    s = {
      closes: [],
      qty: 0n,
      latest: 0n,
      entry: 0n,
      peak: 0n,
      pending: null,
      lastSellStep: -1e9,
      step: 0,
      lastT: 0,
      downCount: 0,
    };
    assets.set(name, s);
  }
  return s;
}

/** Total holdings E: the BTC balance plus every position at its latest close, no fee. */
function equity(): bigint {
  let e = btc;
  for (const s of assets.values()) {
    if (s.qty > 0n) e += value(s.qty, s.latest);
  }
  return e;
}

// ---------------------------------------------------------------- indicators
function mean(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/**
 * The trend read for one asset: the fast average above the slow average, the close above the
 * fast average and above the 16-hour average, the slow average itself rising, 8-hour momentum
 * above +1%, and the close at a new 8-hour high. All six must hold to buy, so the bot only
 * enters a clean, established uptrend and sits in BTC while the market is flat or falling.
 */
function uptrend(s: AssetState): boolean {
  if (s.closes.length < LONG_N + MOM_N) return false;
  const fast = mean(s.closes.slice(-FAST_N));
  const slow = mean(s.closes.slice(-SLOW_N));
  const close = s.closes[s.closes.length - 1]!;
  const ago = s.closes[s.closes.length - 1 - MOM_N]!;
  const long = mean(s.closes.slice(-LONG_N));
  // The slow average itself must be rising over the last 8 hours: this keeps the bot out
  // of counter-trend bounces in a falling market, where the fast average can briefly pop
  // above a falling slow average without any real uptrend behind it.
  const slowNow = slow;
  const slowAgo = mean(s.closes.slice(-SLOW_N - MOM_N, -MOM_N));
  // And the close must sit at a new 8-hour high (within 0.5%): the bot buys breakouts, not
  // bounces. A bounce in a falling market rarely reclaims its 8-hour high; a real uptrend
  // makes new highs as it goes.
  let high = 0;
  for (let i = s.closes.length - 1 - HIGH_N; i < s.closes.length - 1; i++) {
    if (s.closes[i]! > high) high = s.closes[i]!;
  }
  return (
    fast > slow &&
    close > fast &&
    close > long &&
    slowNow > slowAgo &&
    close / ago - 1 > MOM_MIN &&
    close >= high * (1 - HIGH_TOL)
  );
}

/** The trend has turned: the fast average has fallen back under the slow average. */
function downtrend(s: AssetState): boolean {
  if (s.closes.length < SLOW_N) return false;
  return mean(s.closes.slice(-FAST_N)) < mean(s.closes.slice(-SLOW_N));
}

// ---------------------------------------------------------------- decision
const HOLD = '{"action":"hold"}\n';

/**
 * One decision for one candle line. The order decided on this asset's previous line is resolved
 * first: it filled at this candle's open when this is the very next step, and was rejected when
 * the asset had no candle at the next step (this line is later than t + 15 minutes).
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const name = asset as string;
  const tt = t as number;
  const o = BigInt(open as string);
  const k = BigInt(close as string);
  const s = assetState(name);

  // Advance this asset's step index from its own timestamps.
  if (s.lastT === 0) s.step = 0;
  else s.step += Math.round((tt - s.lastT) / STEP_MS);
  s.lastT = tt;

  // Resolve this asset's pending order against this candle.
  if (s.pending !== null) {
    if (tt === s.pending.t + STEP_MS) {
      if (s.pending.side === 'buy') {
        const q = (afterFee(s.pending.amount) * QTY_PER_UNIT) / o;
        if (q > 0n) {
          btc -= s.pending.amount;
          s.qty += q;
          s.entry = o;
          s.peak = o;
        }
      } else {
        const gross = value(s.pending.amount, o);
        const proceeds = afterFee(gross);
        btc += proceeds;
        s.qty -= s.pending.amount;
        if (s.qty === 0n) {
          s.entry = 0n;
          s.peak = 0n;
        }
      }
    }
    // Any later line means the asset had no candle at the next step: the order was rejected.
    s.pending = null;
  }
  s.latest = k;
  s.closes.push(Number(k) / 1e12);
  if (s.closes.length > HIST_MAX) s.closes.shift();

  // Holding: exit on the hard stop (2% under the entry), the trailing stop (8% under
  // the peak since entry), or a confirmed trend reversal, else hold. The hard stop caps
  // the loss on a bad entry; the trailing stop lets a winner run and locks in gains.
  if (s.qty > 0n) {
    if (k > s.peak) s.peak = k;
    s.downCount = downtrend(s) ? s.downCount + 1 : 0;
    const stop = (s.peak * BigInt(10000 - TRAIL_BPS)) / 10000n;
    const hard = (s.entry * BigInt(10000 - HARD_STOP_BPS)) / 10000n;
    if (k < stop || k < hard || s.downCount >= MA_EXIT_STEPS) {
      s.pending = { side: 'sell', t: tt, amount: s.qty };
      s.lastSellStep = s.step;
      return `{"action":"sell","pct":${SELL_PCT}}\n`;
    }
    return HOLD;
  }

  // Flat: buy a confirmed uptrend after the cooldown, sized at BUY_PCT of total holdings,
  // and only when the BTC balance covers it (a buy the replay would reject is a wasted line).
  if (uptrend(s) && s.step - s.lastSellStep >= COOLDOWN) {
    const e = equity();
    const spend = (e * BigInt(BUY_PCT)) / 100n;
    let waiting = 0n;
    for (const a of assets.values()) {
      if (a.pending !== null && a.pending.side === 'buy') waiting += a.pending.amount;
    }
    if (spend > 0n && spend <= btc - waiting) {
      s.pending = { side: 'buy', t: tt, amount: spend };
      return `{"action":"buy","pct":${BUY_PCT}}\n`;
    }
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
