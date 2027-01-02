// Stand-ins for Bitget, KuCoin and Gate. KuCoin and Gate have no demo account
// for spot. Each speaks the few spot calls Chartaurus uses, checks the request
// signature, keeps one wallet of virtual money in memory and fills at the real
// public price. They are written from the exchanges' documents, so they prove
// that Chartaurus says what the documents ask for, not that the exchange agrees.
// Only a debug build with the `mock-venue` feature talks to them. Such a build
// sends nothing to the real exchange while the variable is set; a build without
// it ignores the variable, so only ever use the made-up key below.
//
//   node scripts/mock-spot.mjs
//   PYTHIA_MOCK_KUCOIN=http://127.0.0.1:9382 PYTHIA_EXCHANGE=kucoin \
//   PYTHIA_EXCHANGE_KEY=demo PYTHIA_EXCHANGE_SECRET=demo PYTHIA_EXCHANGE_PASSPHRASE=demo \
//     cargo run -p pythia-server --features mock-venue
//
// Bitget listens on 9381, KuCoin on 9382, Gate on 9383 (PYTHIA_MOCK_BITGET,
// PYTHIA_MOCK_KUCOIN, PYTHIA_MOCK_GATE). All three at once without the app:
//
//   PYTHIA_MOCK_BITGET=http://127.0.0.1:9381 PYTHIA_MOCK_KUCOIN=http://127.0.0.1:9382 \
//   PYTHIA_MOCK_GATE=http://127.0.0.1:9383 \
//     cargo test -p pythia-core --features mock-venue --lib a_whole_trade -- --ignored --nocapture
//
// LOSE_ANSWER=2 books the second order of each exchange and then drops the
// connection, which is how a timeout at a real exchange looks.
// POST /stand-in/price {"pair":"BTC/USDT","price":1} pins a price, without a
// signature; 0 lets it go again.

import { createHash, createHmac, randomInt } from "node:crypto";
import { createServer } from "node:http";

const LOSE = Number(process.env.LOSE_ANSWER ?? 0);
const FEE = 0.001;
const KEY = "demo";

class Refused extends Error {
  constructor(status, body) {
    super(JSON.stringify(body));
    Object.assign(this, { status, body });
  }
}

const b64 = (text) => createHmac("sha256", KEY).update(text).digest("base64");
const onStep = (v, step) => Math.abs(Number(v) / step - Math.round(Number(v) / step)) < 1e-6;
const isOpen = (o) => o.state === "open";

/** One exchange: wallet, orders, stops and the real public price. */
class Desk {
  wallet = new Map([["USDT", 1000], ["USDC", 1000], ["EUR", 1000]]);
  orders = [];
  stops = [];
  pinned = new Map();
  rules = new Map();
  sent = 0;

  constructor(venue) {
    this.venue = venue;
  }
  add(coin, n) {
    this.wallet.set(coin, (this.wallet.get(coin) ?? 0) + n);
  }
  held(coin) {
    const sells = [...this.orders.filter((o) => isOpen(o) && o.side === "sell"), ...this.stops.filter(isOpen)].filter((o) => o.base === coin);
    const buys = this.orders.filter((o) => isOpen(o) && o.side === "buy" && o.quote === coin);
    return sells.reduce((n, o) => n + o.qty, 0) + buys.reduce((n, o) => n + o.qty * o.price * (1 + FEE), 0);
  }
  async price(base, quote) {
    const p = this.pinned.get(`${base}/${quote}`);
    return p ? { bid: p, ask: p } : this.venue.price(base, quote);
  }
  async rule(base, quote) {
    const k = `${base}/${quote}`;
    if (!this.rules.has(k)) this.rules.set(k, await this.venue.rule(base, quote));
    return this.rules.get(k);
  }
  /** `qty` is in coins. The dialect says so, or refuses. */
  async place({ base, quote, side, qty, price, ioc, cid, stop }) {
    const { bid, ask } = await this.price(base, quote);
    const r = await this.rule(base, quote);
    if (!onStep(qty, r.qty)) this.venue.no("step", `the amount ${qty} is not on the step ${r.qty}`);
    for (const p of [price, stop]) if (p != null && !onStep(p, r.price)) this.venue.no("step", `the price ${p} is not on the step ${r.price}`);
    if (qty * (price ?? stop ?? bid) < r.least) this.venue.no("small", `less than ${r.least}`);
    const [pay, need] = side === "buy" ? [quote, qty * (price ?? ask) * (1 + FEE)] : [base, qty];
    if ((this.wallet.get(pay) ?? 0) - this.held(pay) < need * (1 - 1e-9)) this.venue.no("money", "balance not enough");
    const o = { id: String(Date.now()) + randomInt(1000, 9999), cid, base, quote, side, qty, price, stop, ioc, state: "open", filled: 0, value: 0, at: Date.now() };
    (stop ? this.stops : this.orders).push(o);
    await this.settle();
    return o;
  }
  /** Whatever can happen at the price of this moment happens. */
  async settle() {
    for (const s of this.stops.filter(isOpen)) {
      const { bid } = await this.price(s.base, s.quote);
      if (bid > s.stop) continue;
      s.state = "fired";
      const child = { ...s, id: s.id + "1", cid: undefined, stop: undefined, state: "open", at: Date.now() };
      s.child = child.id;
      this.orders.push(child);
    }
    for (const o of this.orders.filter(isOpen)) {
      const { bid, ask } = await this.price(o.base, o.quote);
      const buy = o.side === "buy";
      const at = buy ? ask : bid;
      if (o.price != null && (buy ? at > o.price : at < o.price)) {
        if (o.ioc) o.state = "cancelled";
        continue;
      }
      Object.assign(o, { state: "filled", filled: o.qty, value: o.qty * at, at: Date.now() });
      // Like the real ones: Bitget and Gate take the fee of a buy in coins.
      const coins = buy && this.venue.feeInCoins;
      o.fee = coins ? o.qty * FEE : o.value * FEE;
      o.feeCoin = coins ? o.base : o.quote;
      this.add(o.base, buy ? o.qty : -o.qty);
      this.add(o.quote, buy ? -o.value : o.value);
      this.add(o.feeCoin, -o.fee);
    }
  }
}

const fetched = async (url) => (await fetch(url)).json();
const places = (n) => 10 ** -Number(n);
/** "BTCUSDT" in its two coins. */
const split = (s) => {
  const quote = ["USDT", "USDC", "EUR"].find((q) => s.endsWith(q));
  return [s.slice(0, -quote.length), quote];
};
const text = (n) => String(Number(Number(n).toPrecision(12)));

const bitget = {
  name: "Bitget",
  port: 9381,
  feeInCoins: true,
  no(why, msg) {
    const code = { money: "43012", step: "40808", small: "45110", gone: "43001", sign: "40009", busy: "40010" }[why];
    throw new Refused(400, { code, msg, requestTime: Date.now(), data: null });
  },
  async price(base, quote) {
    const v = await fetched(`https://api.bitget.com/api/v2/spot/market/tickers?symbol=${base}${quote}`);
    if (v.code !== "00000") throw new Refused(400, v);
    return { bid: Number(v.data[0].bidPr), ask: Number(v.data[0].askPr) };
  },
  async rule(base, quote) {
    const v = await fetched(`https://api.bitget.com/api/v2/spot/public/symbols?symbol=${base}${quote}`);
    if (v.code !== "00000") throw new Refused(400, v);
    const r = v.data[0];
    return { raw: v, price: places(r.pricePrecision), qty: places(r.quantityPrecision), least: Number(r.minTradeUSDT) };
  },
  signed: (h, req, raw) =>
    h["access-key"] === KEY && h["access-passphrase"] === KEY && h["access-sign"] === b64(`${h["access-timestamp"]}${req.method}${req.url}${raw}`),
  open: ["/api/v2/spot/market/tickers", "/api/v2/spot/public/symbols"],
  say: (data) => ({ code: "00000", msg: "success", requestTime: Date.now(), data }),
  order(o) {
    const detail = { newFees: { c: 0, d: 0, deduction: false, r: -o.fee, t: -o.fee, totalDeductionFee: 0 }, [o.feeCoin]: { deduction: false, feeCoinCode: o.feeCoin, totalDeductionFee: 0, totalFee: -o.fee } };
    return {
      orderId: o.id, clientOid: o.cid ?? "", symbol: o.base + o.quote, side: o.side, orderType: o.price ? "limit" : "market", size: text(o.qty),
      status: { open: "live", filled: "filled", cancelled: "cancelled" }[o.state], baseVolume: text(o.filled), quoteVolume: text(o.value),
      priceAvg: o.filled ? text(o.value / o.filled) : "0", feeDetail: o.filled ? JSON.stringify(detail) : "", uTime: String(o.at),
    };
  },
  plan: (s) => ({ orderId: s.id, clientOid: s.cid ?? "", symbol: s.base + s.quote, triggerPrice: text(s.stop), size: text(s.qty), side: "sell", planType: "amount", status: { open: "live", fired: "executed", cancelled: "cancelled" }[s.state] }),
  routes: {
    "GET /api/v2/spot/market/tickers": async (d, _, q) => {
      const [b, c] = split(q.get("symbol"));
      const { bid, ask } = await d.price(b, c);
      return [{ symbol: q.get("symbol"), bidPr: text(bid), askPr: text(ask) }];
    },
    "GET /api/v2/spot/public/symbols": async (d, _, q) => (await d.rule(...split(q.get("symbol")))).raw.data,
    "GET /api/v2/spot/account/info": () => ({ userId: "1", ips: "127.0.0.1", authorities: ["stow", "stor"] }),
    "GET /api/v2/common/trade-rate": () => ({ makerFeeRate: String(FEE), takerFeeRate: String(FEE) }),
    "GET /api/v2/spot/account/assets": (d) => [...d.wallet].map(([coin, n]) => ({ coin, available: text(n - d.held(coin)), frozen: text(d.held(coin)), locked: "0" })),
    "POST /api/v2/spot/trade/place-order": async (d, b) => {
      const [base, quote] = split(b.symbol);
      if (b.orderType === "market" && b.side === "buy") throw new Refused(400, { code: "40808", msg: "the stand-in refuses a size in dollars: Chartaurus must never send one" });
      if (!["gtc", "ioc"].includes(b.force)) bitget.no("step", "force is wrong");
      if (b.clientOid && d.orders.some((o) => o.cid === b.clientOid)) throw new Refused(400, { code: "43118", msg: "clientOrderId duplicate" });
      const o = await d.place({ base, quote, side: b.side, qty: Number(b.size), price: b.price && Number(b.price), ioc: b.force === "ioc", cid: b.clientOid });
      return { orderId: o.id, clientOid: b.clientOid };
    },
    "GET /api/v2/spot/trade/orderInfo": (d, _, q) => d.orders.filter((o) => (q.get("orderId") ? o.id === q.get("orderId") : o.cid === q.get("clientOid"))).map(bitget.order),
    "POST /api/v2/spot/trade/cancel-order": (d, b) => {
      const o = d.orders.find((x) => x.id === b.orderId && isOpen(x));
      if (!o) bitget.no("gone", "The order does not exist");
      o.state = "cancelled";
      return { orderId: o.id };
    },
    "POST /api/v2/spot/trade/place-plan-order": async (d, b) => {
      const [base, quote] = split(b.symbol);
      if (b.planType !== "amount" || b.orderType !== "market" || b.side !== "sell") bitget.no("step", "the stand-in only takes stops in coins");
      const o = await d.place({ base, quote, side: "sell", qty: Number(b.size), stop: Number(b.triggerPrice), cid: b.clientOid });
      return { orderId: o.id, clientOid: b.clientOid };
    },
    "GET /api/v2/spot/trade/current-plan-order": (d) => ({ nextFlag: false, orderList: d.stops.filter(isOpen).map(bitget.plan) }),
    "GET /api/v2/spot/trade/history-plan-order": (d) => ({ nextFlag: false, orderList: d.stops.filter((s) => !isOpen(s)).map(bitget.plan) }),
    "GET /api/v2/spot/trade/plan-sub-order": (d, _, q) => d.stops.filter((s) => s.id === q.get("planOrderId") && s.child).map((s) => ({ orderId: s.child, type: "normal", status: "success" })),
    "POST /api/v2/spot/trade/cancel-plan-order": (d, b) => {
      const s = d.stops.find((x) => x.id === b.orderId && isOpen(x));
      if (!s) throw new Refused(400, { code: "43025", msg: "Plan order does not exist" });
      s.state = "cancelled";
      return { result: "success" };
    },
  },
  places: ["POST /api/v2/spot/trade/place-order", "POST /api/v2/spot/trade/place-plan-order"],
};

const kucoin = {
  name: "KuCoin",
  port: 9382,
  feeInCoins: false,
  no(why, msg) {
    const code = { money: "200004", step: "400100", small: "400100", gone: "400100", sign: "400005" }[why];
    throw new Refused(code === "400005" ? 401 : 400, { code, msg });
  },
  async price(base, quote) {
    const v = await fetched(`https://api.kucoin.com/api/v1/market/orderbook/level1?symbol=${base}-${quote}`);
    return v.data ? { bid: Number(v.data.bestBid), ask: Number(v.data.bestAsk) } : null;
  },
  async rule(base, quote) {
    const v = await fetched(`https://api.kucoin.com/api/v2/symbols/${base}-${quote}`);
    if (v.code !== "200000") throw new Refused(400, v);
    return { raw: v, price: Number(v.data.priceIncrement), qty: Number(v.data.baseIncrement), least: Number(v.data.quoteMinSize) };
  },
  signed: (h, req, raw) =>
    h["kc-api-key"] === KEY && h["kc-api-passphrase"] === b64(KEY) && h["kc-api-sign"] === b64(`${h["kc-api-timestamp"]}${req.method}${req.url}${raw}`),
  open: ["/api/v1/market/orderbook/level1", "/api/v2/symbols"],
  say: (data) => ({ code: "200000", data }),
  order: (o) => ({
    id: o.id, clientOid: o.cid, symbol: `${o.base}-${o.quote}`, side: o.side, type: o.price ? "limit" : "market", size: text(o.qty), dealSize: text(o.filled), dealFunds: text(o.value),
    fee: text(o.fee ?? 0), feeCurrency: o.quote, active: isOpen(o), inOrderBook: isOpen(o), cancelExist: o.state === "cancelled",
  }),
  routes: {
    "GET /api/v1/market/orderbook/level1": async (d, _, q) => {
      const p = await d.price(...q.get("symbol").split("-"));
      return p && { bestBid: text(p.bid), bestAsk: text(p.ask) };
    },
    "GET /api/v2/symbols": async (d, _, _q, id) => (await d.rule(...id.split("-"))).raw.data,
    "GET /api/v1/user/api-key": () => ({ permission: "General,Spot", ipWhitelist: "127.0.0.1", apiVersion: 3 }),
    "GET /api/v1/trade-fees": (_d, _, q) => [{ symbol: q.get("symbols"), takerFeeRate: String(FEE), makerFeeRate: String(FEE) }],
    "GET /api/v1/accounts": (d) => [...d.wallet].map(([currency, n]) => ({ currency, type: "trade", balance: text(n), available: text(n - d.held(currency)), holds: text(d.held(currency)) })),
    "POST /api/v1/hf/orders": async (d, b) => {
      const [base, quote] = b.symbol.split("-");
      if (b.funds != null) kucoin.no("step", "the stand-in refuses funds: Chartaurus must never send them");
      if (b.stop || b.stopPrice) kucoin.no("step", "Chartaurus puts no stops here");
      const o = await d.place({ base, quote, side: b.side, qty: Number(b.size), price: b.price && Number(b.price), ioc: b.timeInForce === "IOC", cid: b.clientOid });
      return { orderId: o.id, clientOid: b.clientOid };
    },
    "GET /api/v1/hf/orders": (d, _, _q, id) => {
      const o = d.orders.find((x) => x.id === id);
      return o ? kucoin.order(o) : null;
    },
    "GET /api/v1/hf/orders/client-order": (d, _, _q, id) => {
      const o = d.orders.find((x) => x.cid === id);
      return o ? kucoin.order(o) : null;
    },
    "DELETE /api/v1/hf/orders": (d, _, _q, id) => {
      const o = d.orders.find((x) => x.id === id && isOpen(x));
      if (!o) kucoin.no("gone", "order_not_exist_or_not_allow_to_cancel");
      o.state = "cancelled";
      return { orderId: o.id };
    },
  },
  places: ["POST /api/v1/hf/orders"],
};

const gate = {
  name: "Gate",
  port: 9383,
  feeInCoins: true,
  no(why, message) {
    const label = { money: "BALANCE_NOT_ENOUGH", step: "INVALID_PARAM_VALUE", small: "INVALID_PARAM_VALUE", gone: "ORDER_NOT_FOUND", sign: "INVALID_SIGNATURE" }[why];
    throw new Refused(why === "sign" ? 401 : why === "gone" ? 404 : 400, { label, message });
  },
  async price(base, quote) {
    const v = await fetched(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${base}_${quote}`);
    if (v.label) throw new Refused(400, v);
    return { bid: Number(v[0].highest_bid), ask: Number(v[0].lowest_ask) };
  },
  async rule(base, quote) {
    const v = await fetched(`https://api.gateio.ws/api/v4/spot/currency_pairs/${base}_${quote}`);
    if (v.label) throw new Refused(400, v);
    return { raw: v, price: places(v.precision), qty: places(v.amount_precision), least: Number(v.min_quote_amount) };
  },
  signed(h, req, raw, url) {
    const body = createHash("sha512").update(raw).digest("hex");
    return h.key === KEY && h.sign === createHmac("sha512", KEY).update(`${req.method}\n${url.pathname}\n${url.search.slice(1)}\n${body}\n${h.timestamp}`).digest("hex");
  },
  open: ["/api/v4/spot/tickers", "/api/v4/spot/currency_pairs"],
  say: (data) => data,
  order: (o) => ({
    id: o.id, text: o.cid ?? "apiv4", currency_pair: `${o.base}_${o.quote}`, side: o.side, type: o.price ? "limit" : "market", account: "spot", amount: text(o.qty), left: text(o.qty - o.filled),
    status: { open: "open", filled: "closed", cancelled: "cancelled" }[o.state], finish_as: { open: "open", filled: "filled", cancelled: o.ioc ? "ioc" : "cancelled" }[o.state],
    filled_amount: text(o.filled), filled_total: text(o.value), avg_deal_price: o.filled ? text(o.value / o.filled) : "", fee: text(o.fee ?? 0), fee_currency: o.feeCoin ?? o.quote, gt_fee: "0", point_fee: "0",
  }),
  plan: (s) => ({ id: Number(s.id.slice(-9)), market: `${s.base}_${s.quote}`, ctime: Math.floor(s.at / 1000), status: { open: "open", fired: "finish", cancelled: "cancelled" }[s.state], fired_order_id: s.child ?? 0, put: { side: "sell", amount: text(s.qty) }, reason: "" }),
  routes: {
    "GET /api/v4/spot/tickers": async (d, _, q) => {
      const { bid, ask } = await d.price(...q.get("currency_pair").split("_"));
      return [{ currency_pair: q.get("currency_pair"), highest_bid: text(bid), lowest_ask: text(ask) }];
    },
    "GET /api/v4/spot/currency_pairs": async (d, _, _q, id) => (await d.rule(...id.split("_"))).raw,
    "GET /api/v4/wallet/fee": () => ({ user_id: 1, taker_fee: String(FEE), maker_fee: String(FEE) }),
    "GET /api/v4/spot/accounts": (d) => [...d.wallet].map(([currency, n]) => ({ currency, available: text(n - d.held(currency)), locked: text(d.held(currency)) })),
    "POST /api/v4/spot/orders": async (d, b) => {
      const [base, quote] = b.currency_pair.split("_");
      if (b.type === "market" && b.side === "buy") gate.no("step", "the stand-in refuses an amount in dollars: Chartaurus must never send one");
      if (b.type === "market" && b.time_in_force !== "ioc") gate.no("step", "a market order takes ioc or fok");
      if (b.text && !/^t-[0-9A-Za-z_.-]{1,28}$/.test(b.text)) gate.no("step", "text is invalid");
      const o = await d.place({ base, quote, side: b.side, qty: Number(b.amount), price: b.price && Number(b.price), ioc: b.time_in_force === "ioc", cid: b.text });
      return gate.order(o);
    },
    // By our own text only while it is open, like the real one.
    "GET /api/v4/spot/orders": (d, _, q, id) => {
      if (!id) return d.orders.filter((o) => !isOpen(o)).map(gate.order);
      const o = d.orders.find((x) => x.id === id || (x.cid === id && isOpen(x)));
      if (!o || !q.get("currency_pair")) gate.no("gone", "Order not found");
      return gate.order(o);
    },
    "DELETE /api/v4/spot/orders": (d, _, _q, id) => {
      const o = d.orders.find((x) => x.id === id && isOpen(x));
      if (!o) gate.no("gone", "Order not found");
      o.state = "cancelled";
      return gate.order(o);
    },
    "POST /api/v4/spot/price_orders": async (d, b) => {
      const [base, quote] = b.market.split("_");
      if (b.trigger.rule !== "<=" || b.put.type !== "market" || b.put.time_in_force !== "ioc" || !(Number(b.put.price) > 0)) gate.no("step", "the stand-in only takes stops");
      if (b.trigger.expiration > 2_592_000) gate.no("step", "expiration is too long");
      const s = await d.place({ base, quote, side: "sell", qty: Number(b.put.amount), stop: Number(b.trigger.price) });
      return { id: gate.plan(s).id };
    },
    "GET /api/v4/spot/price_orders": (d, _, q, id) => {
      if (!id) return d.stops.filter((s) => isOpen(s) === (q.get("status") === "open")).map(gate.plan);
      const s = d.stops.find((x) => String(gate.plan(x).id) === id);
      if (!s) gate.no("gone", "no such stop");
      return gate.plan(s);
    },
    "DELETE /api/v4/spot/price_orders": (d, _, _q, id) => {
      const s = d.stops.find((x) => String(gate.plan(x).id) === id && isOpen(x));
      if (!s) gate.no("gone", "no such stop");
      s.state = "cancelled";
      return gate.plan(s);
    },
  },
  places: ["POST /api/v4/spot/orders", "POST /api/v4/spot/price_orders"],
};

for (const venue of [bitget, kucoin, gate]) {
  const desk = new Desk(venue);
  createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let raw = "";
    for await (const part of req) raw += part;
    const say = (status, body) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json").end(JSON.stringify(body));
    };
    if (url.pathname === "/stand-in/price") {
      const { pair, price } = JSON.parse(raw);
      if (price > 0) desk.pinned.set(pair, price);
      else desk.pinned.delete(pair);
      return say(200, {});
    }
    // The whole path, or the path and an id behind it.
    let name = `${req.method} ${url.pathname}`;
    let id;
    if (!venue.routes[name]) {
      id = decodeURIComponent(name.slice(name.lastIndexOf("/") + 1));
      name = name.slice(0, name.lastIndexOf("/"));
    }
    const open = venue.open.some((p) => url.pathname.startsWith(p));
    try {
      if (!open && !venue.signed(req.headers, req, raw, url)) venue.no("sign", "the signature is wrong (the stand-in wants key, secret and passphrase demo)");
      if (!venue.routes[name]) return say(404, { msg: `the stand-in does not know ${req.method} ${url.pathname}` });
      if (!open) await desk.settle();
      const result = await venue.routes[name](desk, raw ? JSON.parse(raw) : null, url.searchParams, id);
      if (!open) console.log(venue.name, name, (raw || url.search).slice(0, 300));
      if (venue.places.includes(name) && ++desk.sent === LOSE) return req.socket.destroy();
      say(200, venue.say(result));
    } catch (e) {
      console.log(venue.name, name, "refused:", e.message);
      say(e.status ?? 503, e.body ?? { msg: String(e.message) });
    }
  }).listen(venue.port, "127.0.0.1", () => console.log(`stand-in for ${venue.name} on http://127.0.0.1:${venue.port}`));
}
