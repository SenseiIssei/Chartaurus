//! Bitget spot, API v2 (`https://api.bitget.com`), read from
//! <https://www.bitget.com/docs/classic/rest-api> on 2027-01-02.
//!
//! Signature: `base64(HMAC-SHA256(secret, timestamp + METHOD + path with query + body))`
//! with epoch milliseconds, and a passphrase next to key and secret.
//!
//! A market **buy** takes its size in dollars here and there is no switch for
//! it. Such an order never leaves this file: [`CexConnector::buy_in_coins`]
//! turns it into a limit in coins first, and [`order_body`] refuses one that
//! got past it.
//!
//! Demo trading uses the same host with `paptrading: 1` and a demo key
//! (<https://www.bitget.com/docs/classic/demo-trading/rest-api>).

use super::super::{num, num_or0, sign, Balance, BrokerOrder, BrokerOrderStatus, ConnectorError, KeyRights, OrderRequest, OrderType, Side};
use super::{is_dollar, normalize_asset, plain_id, price_text, stop_order, CexConnector, FeeSplit, StopPhase};
use reqwest::Method;
use serde_json::Value;

pub(super) const BASE: &str = "https://api.bitget.com";
/// Stops are kept in lists of their own, with calls of their own.
const STOP_ID: &str = "plan:";
/// The list of stops that are over reaches back 90 days at most.
const HISTORY_MS: i64 = 89 * 24 * 3_600_000;
/// A fill that names no fee yet is held back this long, then taken as it is.
const FEE_WAIT_MS: i64 = 15_000;

async fn private(c: &CexConnector, method: Method, path: &str, body: Option<&Value>) -> Result<Value, ConnectorError> {
    let ts = sign::epoch_ms().to_string();
    let raw = body.map(Value::to_string).unwrap_or_default();
    let mut rb = c
        .http
        .request(method.clone(), format!("{}{path}", c.base(BASE)))
        .header("ACCESS-KEY", c.key.trim())
        .header("ACCESS-SIGN", sign::hmac_sha256_b64(c.secret.trim(), &format!("{ts}{method}{path}{raw}")))
        .header("ACCESS-TIMESTAMP", &ts)
        .header("ACCESS-PASSPHRASE", c.passphrase.trim())
        .header("Content-Type", "application/json")
        .header("locale", "en-US");
    if c.env.is_demo() {
        rb = rb.header("paptrading", "1");
    }
    if body.is_some() {
        rb = rb.body(raw);
    }
    let v = c.send(rb, path.split('?').next().unwrap_or(path)).await?;
    match refused(200, &v) {
        Some(e) => Err(e),
        None => Ok(v.get("data").cloned().unwrap_or(Value::Null)),
    }
}

/// What an answer with a code other than `00000` means
/// (<https://www.bitget.com/docs/classic/error-code/restapi>). `None`: it is
/// no error, or the HTTP status says more.
pub(super) fn refused(http: u16, v: &Value) -> Option<ConnectorError> {
    let code = v.get("code").and_then(Value::as_str)?;
    if code == "00000" || http >= 500 {
        return None;
    }
    let text = v.get("msg").and_then(Value::as_str).filter(|m| !m.is_empty()).unwrap_or("no reason given");
    Some(match code {
        "40005" | "40008" => ConnectorError::NotSent("Bitget refused the time of the request. Let this computer set its clock by itself".into()),
        "429" => ConnectorError::NotSent("Bitget rate limited the call".into()),
        "40012" | "40036" | "40011" => ConnectorError::Auth("Bitget: the passphrase does not belong to this key".into()),
        "40018" | "40038" => ConnectorError::Auth("Bitget: the internet address of this computer is not on the list of this key".into()),
        "40014" | "40040" => ConnectorError::Auth(format!("Bitget: this key lacks a right it needs ({text})")),
        "40001" | "40002" | "40003" | "40006" | "40009" | "40037" | "40041" => ConnectorError::Auth(format!("Bitget: {text} ({code})")),
        // Timeouts, upgrades and unknown errors: nobody knows. 43118 is an id
        // that was used before, and ours never are: the order is there.
        "40010" | "40015" | "40200" | "40725" | "40910" | "43059" | "45001" | "43118" => {
            ConnectorError::Network(format!("Bitget: {text} ({code})"))
        }
        _ => ConnectorError::Rejected(format!("Bitget: {text} ({code})")),
    })
}

/// 43001 and 40109: no such order. 43025: no such stop.
fn unknown_order(e: &ConnectorError) -> bool {
    matches!(e, ConnectorError::Rejected(m) if ["(43001)", "(40109)", "(43025)"].iter().any(|c| m.ends_with(c)))
}

/// Nothing left to cancel: unknown, or over already.
fn nothing_to_cancel(e: &ConnectorError) -> bool {
    unknown_order(e) || matches!(e, ConnectorError::Rejected(m) if ["(43004)", "(43026)"].iter().any(|c| m.ends_with(c)))
}

/// There is no such pair.
pub(super) fn pair_missing(v: &Value) -> bool {
    matches!(v.get("code").and_then(Value::as_str), Some("40034" | "40102" | "40309"))
}

/// What the order paid, as (coin, amount). `feeDetail` is JSON inside a text:
/// one entry per coin (`feeCoinCode`, `totalFee`, negative for a fee paid),
/// plus `newFees`, whose `t` is the total without a name. A buy pays in the
/// coin bought, a sale in the money. `None`: no fee is named.
fn fee_legs(v: &Value, buy: bool, base: &str, quote: &str) -> Option<Vec<(String, f64)>> {
    let detail = match v.get("feeDetail")? {
        Value::String(s) => serde_json::from_str::<Value>(s).ok()?,
        other => other.clone(),
    };
    let all = detail.as_object()?;
    let coins: Vec<(String, f64)> = all
        .values()
        .filter_map(|f| {
            let coin = f.get("feeCoinCode")?.as_str()?.to_string();
            // Paid with Bitget's own coin, the amount is in the other field.
            let paid = [num_or0(f.get("totalFee")), num_or0(f.get("totalDeductionFee"))].into_iter().map(|x| (-x).max(0.0)).fold(0.0, f64::max);
            Some((coin, paid))
        })
        .collect();
    if coins.iter().any(|c| c.1 > 0.0) {
        return Some(coins);
    }
    let total = num(all.get("newFees").and_then(|f| f.get("t")))?;
    Some(vec![(if buy { base } else { quote }.to_string(), (-total).max(0.0))])
}

/// One order as `orderInfo` shows it, read at `now`
/// (<https://www.bitget.com/docs/catalog/classic-spot-trade/classic-spot-trade>).
fn parse_order(v: &Value, base: &str, quote: &str, now: i64) -> Result<BrokerOrder, ConnectorError> {
    let text = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
    let id = text("orderId").ok_or_else(|| ConnectorError::Network("Bitget's answer has no orderId".into()))?;
    let status = text("status").unwrap_or("live");
    let (filled, value) = (num_or0(v.get("baseVolume")), num_or0(v.get("quoteVolume")));
    let fees = fee_legs(v, text("side") == Some("buy"), base, quote);
    // A fee that comes after its fill would never be booked.
    let changed = num(v.get("uTime")).map_or(0, |t| t as i64);
    let hold = filled > 0.0 && fees.is_none() && now - changed < FEE_WAIT_MS;
    let mut o = BrokerOrder::acknowledged(id, text("clientOid").map(str::to_string));
    o.raw_status = format!("{status}{}", if hold { ", the fee is still being settled" } else { "" });
    o.status = match status {
        _ if hold => BrokerOrderStatus::Working,
        "filled" => BrokerOrderStatus::Filled,
        "partially_filled" => BrokerOrderStatus::PartiallyFilled,
        "cancelled" | "canceled" => BrokerOrderStatus::Canceled,
        _ => BrokerOrderStatus::Working, // init, new, live
    };
    if !hold && filled > 0.0 {
        o.filled_qty = filled;
        o.avg_price = if value > 0.0 { Some(value / filled) } else { num(v.get("priceAvg")).filter(|p| *p > 0.0) };
        FeeSplit::fold(fees.unwrap_or_default(), base, quote).apply(&mut o);
    }
    Ok(o)
}

/// The body of a new order that is no stop. `size` is in coins for a limit and
/// for a sale, in dollars for a market buy, which is therefore refused.
fn order_body(symbol: &str, req: &OrderRequest) -> Result<Value, ConnectorError> {
    let buy = req.side == Side::Buy;
    let limit = (req.order_type == OrderType::Limit).then_some(req.limit_price).flatten();
    if buy && limit.is_none() {
        return Err(ConnectorError::Preflight("Bitget counts a market buy in dollars, so Chartaurus sends none".into()));
    }
    let mut body = serde_json::json!({
        "symbol": symbol,
        "side": req.side.as_str(),
        "orderType": if limit.is_some() { "limit" } else { "market" },
        "force": if req.ioc { "ioc" } else { "gtc" },
        "size": price_text(req.qty),
        // Against an own order a buy gives way, and for a sale the other one.
        "stpMode": if buy { "cancel_taker" } else { "cancel_maker" },
    });
    if let Some(p) = limit {
        body["price"] = price_text(p).into();
    }
    if let Some(id) = plain_id(req.client_order_id.as_deref()) {
        body["clientOid"] = id.into();
    }
    Ok(body)
}

/// A stop: sells at the market once a trade happened at its price
/// (<https://www.bitget.com/docs/catalog/classic-spot-plan/classic-spot-plan>).
fn stop_body(symbol: &str, req: &OrderRequest, stop: f64) -> Value {
    let mut body = serde_json::json!({
        "symbol": symbol,
        "side": "sell",
        "orderType": "market",
        "triggerPrice": price_text(stop),
        "triggerType": "fill_price",
        "planType": "amount", // the size is in coins
        "size": price_text(req.qty),
    });
    if let Some(id) = plain_id(req.client_order_id.as_deref()) {
        body["clientOid"] = id.into();
    }
    body
}

pub(super) async fn submit(c: &CexConnector, req: OrderRequest) -> Result<BrokerOrder, ConnectorError> {
    let symbol = c.exchange.symbol(&req.symbol);
    let (path, body, mark) = match req.stop_price {
        Some(stop) => ("/api/v2/spot/trade/place-plan-order", stop_body(&symbol, &req, stop), STOP_ID),
        None => ("/api/v2/spot/trade/place-order", order_body(&symbol, &req)?, ""),
    };
    let data = private(c, Method::POST, path, Some(&body)).await?;
    let id = data
        .get("orderId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ConnectorError::Network("Bitget took the order but returned no orderId".into()))?;
    Ok(BrokerOrder::acknowledged(format!("{mark}{id}"), req.client_order_id))
}

/// One order by `orderId=` or `clientOid=`.
async fn find(c: &CexConnector, key: &str, base: &str, quote: &str) -> Result<Option<BrokerOrder>, ConnectorError> {
    match private(c, Method::GET, &format!("/api/v2/spot/trade/orderInfo?{key}"), None).await {
        Ok(d) => d.get(0).map(|v| parse_order(v, base, quote, sign::epoch_ms())).transpose(),
        Err(e) if unknown_order(&e) => Ok(None),
        Err(e) => Err(e),
    }
}

fn phase(status: &str) -> StopPhase {
    match status {
        "executed" | "executing" => StopPhase::Fired,
        "cancelled" | "canceled" => StopPhase::Canceled,
        "fail_execute" => StopPhase::Failed,
        _ => StopPhase::Waiting, // live, not_trigger
    }
}

/// The entry of one list of stops whose `field` is `want`.
fn listed<'a>(data: &'a Value, field: &str, want: &str) -> Option<&'a Value> {
    data.get("orderList")?.as_array()?.iter().find(|o| o.get(field).and_then(Value::as_str) == Some(want))
}

/// A stop by its `orderId` or `clientOid`, with what it sold. There is no call
/// for a single one: those that wait are in one list, the others in a second.
async fn find_stop(c: &CexConnector, field: &str, want: &str, symbol: &str, base: &str, quote: &str) -> Result<Option<BrokerOrder>, ConnectorError> {
    let now = sign::epoch_ms();
    let open = format!("/api/v2/spot/trade/current-plan-order?symbol={symbol}&limit=100");
    let over = format!("/api/v2/spot/trade/history-plan-order?symbol={symbol}&startTime={}&endTime={now}&limit=100", now - HISTORY_MS);
    let mut found = None;
    for path in [open, over] {
        let data = private(c, Method::GET, &path, None).await?;
        found = listed(&data, field, want).cloned();
        if found.is_some() {
            break;
        }
    }
    let Some(v) = found else { return Ok(None) };
    let text = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
    let id = text("orderId").ok_or_else(|| ConnectorError::Network("Bitget's stop has no orderId".into()))?;
    let status = text("status").unwrap_or("live");
    let at = phase(status);
    let mut children = Vec::new();
    if at != StopPhase::Waiting {
        let subs = private(c, Method::GET, &format!("/api/v2/spot/trade/plan-sub-order?planOrderId={id}"), None).await?;
        for sub in subs.as_array().into_iter().flatten().filter_map(|s| s.get("orderId")?.as_str()).filter(|s| !s.is_empty()) {
            let child = find(c, &format!("orderId={sub}"), base, quote).await?;
            children.push(child.ok_or_else(|| ConnectorError::Network(format!("Bitget does not show the order {sub} of the stop yet")))?);
        }
    }
    Ok(Some(stop_order(format!("{STOP_ID}{id}"), text("clientOid").map(str::to_string), at, status.into(), &children)))
}

pub(super) async fn status(c: &CexConnector, id: &str, symbol: &str, base: &str, quote: &str) -> Result<BrokerOrder, ConnectorError> {
    let (found, what) = match id.strip_prefix(STOP_ID) {
        Some(stop) => (find_stop(c, "orderId", stop, symbol, base, quote).await?, "stop"),
        None => (find(c, &format!("orderId={}", sign::urlencode(id)), base, quote).await?, "order"),
    };
    found.ok_or_else(|| ConnectorError::Rejected(format!("Bitget has no {what} {id}")))
}

pub(super) async fn by_client_id(c: &CexConnector, cid: &str, symbol: &str, base: &str, quote: &str) -> Result<Option<BrokerOrder>, ConnectorError> {
    let Some(id) = plain_id(Some(cid)) else { return Ok(None) };
    // The engine ends the id of a stop with an `s`.
    if id.ends_with('s') {
        return find_stop(c, "clientOid", &id, symbol, base, quote).await;
    }
    match find(c, &format!("clientOid={id}"), base, quote).await? {
        Some(o) if o.client_order_id.as_deref() != Some(&id) => Err(ConnectorError::Network("Bitget answered with another order".into())),
        o => Ok(o),
    }
}

pub(super) async fn cancel(c: &CexConnector, id: &str, symbol: &str) -> Result<(), ConnectorError> {
    let (path, body) = match id.strip_prefix(STOP_ID) {
        Some(stop) => ("/api/v2/spot/trade/cancel-plan-order", serde_json::json!({ "orderId": stop })),
        None => ("/api/v2/spot/trade/cancel-order", serde_json::json!({ "symbol": symbol, "orderId": id })),
    };
    match private(c, Method::POST, path, Some(&body)).await {
        Ok(d) if d.get("result").and_then(Value::as_str).is_some_and(|r| r != "success") => {
            Err(ConnectorError::Network("Bitget did not say that the stop is cancelled".into()))
        }
        // Over already: the next look at the order says how it ended.
        Err(e) if !nothing_to_cancel(&e) => Err(e),
        _ => Ok(()),
    }
}

pub(super) async fn balances(c: &CexConnector) -> Result<Vec<Balance>, ConnectorError> {
    read_balances(&private(c, Method::GET, "/api/v2/spot/account/assets", None).await?)
}

fn read_balances(v: &Value) -> Result<Vec<Balance>, ConnectorError> {
    let list = v.as_array().ok_or_else(|| ConnectorError::Network("Bitget returned no balances".into()))?;
    let mut out: Vec<Balance> = list
        .iter()
        .filter_map(|b| {
            let asset = normalize_asset(b.get("coin")?.as_str()?);
            let free = num_or0(b.get("available"));
            let total = free + num_or0(b.get("frozen")) + num_or0(b.get("locked"));
            let usd_value = is_dollar(&asset).then_some(total);
            (total > 0.0).then_some(Balance { asset, free, total, usd_value })
        })
        .collect();
    out.sort_by(|a, b| a.asset.cmp(&b.asset));
    Ok(out)
}

/// What the key may do and from where (`ips`, `authorities`).
pub(super) async fn key_rights(c: &CexConnector) -> Result<KeyRights, ConnectorError> {
    Ok(super::rights::bitget(&private(c, Method::GET, "/api/v2/spot/account/info", None).await?))
}

/// The account's fees on one spot pair.
pub(super) async fn trade_rate(c: &CexConnector, symbol: &str) -> Result<Value, ConnectorError> {
    private(c, Method::GET, &format!("/api/v2/common/trade-rate?symbol={symbol}&businessType=spot"), None).await
}

pub(super) fn quote_url(c: &CexConnector, symbol: &str) -> String {
    format!("{}/api/v2/spot/market/tickers?symbol={symbol}", c.base(BASE))
}

pub(super) fn instrument_url(c: &CexConnector, symbol: &str) -> String {
    format!("{}/api/v2/spot/public/symbols?symbol={symbol}", c.base(BASE))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const NOW: i64 = 1_798_893_392_696;

    fn order(status: &str, filled: &str, value: &str, fee: &str) -> Value {
        json!({"orderId": "11", "clientOid": "pythiaab12cd34ord7", "symbol": "BTCUSDT", "side": "buy", "status": status,
            "baseVolume": filled, "quoteVolume": value, "priceAvg": "50000", "feeDetail": fee, "uTime": NOW.to_string()})
    }

    #[test]
    fn a_market_buy_is_never_sent_because_it_would_be_counted_in_dollars() {
        let mut r = OrderRequest::market("BTC/USD", Side::Buy, 0.01);
        assert!(matches!(order_body("BTCUSDT", &r), Err(ConnectorError::Preflight(_))));
        r.order_type = OrderType::Limit;
        assert!(order_body("BTCUSDT", &r).is_err(), "a limit without a price would be one too");
        r.limit_price = Some(50_500.0);
        r.ioc = true;
        r.client_order_id = Some("pythia-ab12cd34-ord_7".into());
        let b = order_body("BTCUSDT", &r).unwrap();
        assert_eq!((&b["orderType"], &b["force"], &b["size"], &b["price"]), (&"limit".into(), &"ioc".into(), &"0.01".into(), &"50500".into()));
        assert_eq!((&b["clientOid"], &b["stpMode"]), (&"pythiaab12cd34ord7".into(), &"cancel_taker".into()));
        // A sale is in coins either way.
        let b = order_body("BTCUSDT", &OrderRequest::market("BTC/USD", Side::Sell, 0.01)).unwrap();
        assert_eq!((&b["orderType"], &b["size"], &b["side"]), (&"market".into(), &"0.01".into(), &"sell".into()));
        assert!(b.get("price").is_none());
    }

    #[test]
    fn a_stop_waits_for_its_price_and_sells_coins_at_the_market() {
        let mut r = OrderRequest::market("BTC/USD", Side::Sell, 0.01);
        r.client_order_id = Some("pythia-ab12cd34-ord_7s".into());
        let b = stop_body("BTCUSDT", &r, 42_000.5);
        assert_eq!((&b["side"], &b["orderType"], &b["triggerPrice"]), (&"sell".into(), &"market".into(), &"42000.5".into()));
        assert_eq!((&b["planType"], &b["size"], &b["triggerType"]), (&"amount".into(), &"0.01".into(), &"fill_price".into()));
        assert_eq!(b["clientOid"], "pythiaab12cd34ord7s");
        assert_eq!(phase("live"), StopPhase::Waiting);
        assert_eq!(phase("not_trigger"), StopPhase::Waiting);
        assert_eq!((phase("executed"), phase("fail_execute"), phase("cancelled")), (StopPhase::Fired, StopPhase::Failed, StopPhase::Canceled));
        let list = json!({"orderList": [{"orderId": "1", "clientOid": "a"}, {"orderId": "2", "clientOid": "b"}]});
        assert_eq!(listed(&list, "clientOid", "b").unwrap()["orderId"], "2");
        assert!(listed(&list, "orderId", "3").is_none() && listed(&json!({"orderList": null}), "orderId", "3").is_none());
    }

    #[test]
    fn the_fee_of_a_buy_is_in_coins_and_one_paid_in_bgb_is_named() {
        let fee = r#"{"newFees":{"c":0,"d":0,"deduction":false,"r":-0.00001,"t":-0.00001,"totalDeductionFee":0},"BTC":{"deduction":false,"feeCoinCode":"BTC","totalDeductionFee":0,"totalFee":-0.00001}}"#;
        let o = parse_order(&order("filled", "0.01", "500", fee), "BTC", "USDT", NOW).unwrap();
        assert_eq!((o.status, o.filled_qty, o.avg_price, o.fee_base), (BrokerOrderStatus::Filled, 0.01, Some(50_000.0), 0.00001));
        assert!((o.fee - 0.5).abs() < 1e-9, "{}", o.fee);
        // Only the total is named: a buy pays in the coin, a sale in dollars.
        let total = r#"{"newFees":{"t":-0.00001}}"#;
        assert_eq!(parse_order(&order("filled", "0.01", "500", total), "BTC", "USDT", NOW).unwrap().fee_base, 0.00001);
        let mut sale = order("filled", "0.01", "500", r#"{"newFees":{"t":-0.5}}"#);
        sale["side"] = "sell".into();
        let o = parse_order(&sale, "BTC", "USDT", NOW).unwrap();
        assert_eq!((o.fee, o.fee_base), (0.5, 0.0));
        let bgb = r#"{"newFees":{"t":0},"BGB":{"deduction":true,"feeCoinCode":"BGB","totalDeductionFee":-0.1,"totalFee":0}}"#;
        let o = parse_order(&order("filled", "0.01", "500", bgb), "BTC", "USDT", NOW).unwrap();
        assert_eq!((o.fee, o.fee_unpriced), (0.0, vec![("BGB".to_string(), 0.1)]));
    }

    #[test]
    fn a_fill_without_its_fee_waits_a_moment_and_a_part_is_kept() {
        let v = order("filled", "0.01", "500", "");
        let o = parse_order(&v, "BTC", "USDT", NOW + 1_000).unwrap();
        assert_eq!((o.status, o.filled_qty), (BrokerOrderStatus::Working, 0.0));
        let o = parse_order(&v, "BTC", "USDT", NOW + FEE_WAIT_MS).unwrap();
        assert_eq!((o.status, o.filled_qty, o.fee), (BrokerOrderStatus::Filled, 0.01, 0.0));
        let part = parse_order(&order("cancelled", "0.004", "200", r#"{"newFees":{"t":-0.000004}}"#), "BTC", "USDT", NOW).unwrap();
        assert_eq!((part.status, part.filled_qty), (BrokerOrderStatus::Canceled, 0.004));
        let open = parse_order(&order("live", "0", "0", ""), "BTC", "USDT", NOW).unwrap();
        assert_eq!((open.status, open.avg_price), (BrokerOrderStatus::Working, None));
    }

    #[test]
    fn a_refusal_is_told_from_an_answer_that_knows_nothing() {
        let e = |code: &str| refused(400, &json!({"code": code, "msg": "text"}));
        assert!(e("00000").is_none());
        assert!(matches!(e("43012"), Some(ConnectorError::Rejected(m)) if m.contains("text (43012)")));
        for code in ["40037", "40009", "40012", "40038", "40014"] {
            assert!(matches!(e(code), Some(ConnectorError::Auth(_))), "{code}");
        }
        for code in ["40010", "40015", "40725", "45001", "43118"] {
            assert!(matches!(e(code), Some(ConnectorError::Network(_))), "{code}: look the order up");
        }
        for code in ["40008", "429"] {
            assert!(matches!(e(code), Some(ConnectorError::NotSent(_))), "{code}");
        }
        assert!(refused(502, &json!({"code": "40808", "msg": "x"})).is_none(), "a broken gateway knows nothing");
        assert!(unknown_order(&e("43001").unwrap()) && unknown_order(&e("43025").unwrap()) && !unknown_order(&e("43012").unwrap()));
        assert!(nothing_to_cancel(&e("43026").unwrap()) && !nothing_to_cancel(&e("43012").unwrap()));
    }

    #[test]
    fn money_that_is_held_is_not_free() {
        let v = json!([{"coin": "usdt", "available": "90", "frozen": "10", "locked": "0"}, {"coin": "BTC", "available": "0", "frozen": "0", "locked": "0"},
            {"coin": "EUR", "available": "5", "frozen": "0", "locked": "0"}]);
        let b = read_balances(&v).unwrap();
        let all: Vec<_> = b.iter().map(|x| (x.asset.as_str(), x.free, x.total, x.usd_value)).collect();
        assert_eq!(all, [("EUR", 5.0, 5.0, None), ("USDT", 90.0, 100.0, Some(100.0))], "euros are no dollars");
        assert!(read_balances(&Value::Null).is_err());
    }
}
