//! Gate spot, API v4 (`https://api.gateio.ws`, accounts of Gate's European
//! site `https://api.gateeu.com`), read from
//! <https://www.gate.com/docs/developers/apiv4/en/> and
//! <https://www.gate.com/en-eu/docs/developers/apiv4/> on 2027-01-02.
//!
//! Signature: `hex(HMAC-SHA512(secret, METHOD \n path \n query \n hex(SHA512(body)) \n seconds))`.
//!
//! A market **buy** takes its amount in dollars here and there is no switch
//! for it. Such an order never leaves this file: [`CexConnector::buy_in_coins`]
//! turns it into a limit in coins first, and [`order_body`] refuses one that
//! got past it.
//!
//! Gate does not tell what a key may do. The order window then asks the user.

use super::super::{num, num_or0, sign, Balance, BrokerOrder, BrokerOrderStatus, ConnectorError, OrderRequest, OrderType, Side, STOP_LIMIT_BAND};
use super::{is_dollar, normalize_asset, plain_id, price_text, stop_order, CexConnector, FeeSplit, StopPhase};
use reqwest::Method;
use serde_json::Value;

pub(super) const BASE: &str = "https://api.gateio.ws";
pub(super) const BASE_EU: &str = "https://api.gateeu.com";
/// Stops are kept in a list of their own, with calls of their own.
const STOP_ID: &str = "trigger:";
/// A stop has to name when it ends, and the documents name no longest time.
/// Thirty days are asked for first; one day is what others use.
const STOP_SECS: [i64; 2] = [30 * 86_400, 86_400];
const ORDERS: &str = "/api/v4/spot/orders";
const STOPS: &str = "/api/v4/spot/price_orders";

fn signature(secret: &str, method: &str, path: &str, query: &str, body: &str, ts: &str) -> String {
    sign::hmac_sha512_hex(secret.trim(), &format!("{method}\n{path}\n{query}\n{}\n{ts}", sign::sha512_hex(body)))
}

async fn private(c: &CexConnector, method: Method, path: &str, query: &str, body: Option<&Value>) -> Result<Value, ConnectorError> {
    let ts = (sign::epoch_ms() / 1000).to_string();
    let raw = body.map(Value::to_string).unwrap_or_default();
    let url = format!("{}{path}{}{query}", c.base(BASE), if query.is_empty() { "" } else { "?" });
    let mut rb = c
        .http
        .request(method.clone(), url)
        .header("KEY", c.key.trim())
        .header("Timestamp", &ts)
        .header("SIGN", signature(&c.secret, method.as_str(), path, query, &raw, &ts))
        .header("Accept", "application/json")
        .header("Content-Type", "application/json");
    if body.is_some() {
        rb = rb.body(raw);
    }
    c.send(rb, path).await
}

/// What an error answer (`label`, `message`) means. `None`: the HTTP status
/// says more.
pub(super) fn refused(http: u16, v: &Value) -> Option<ConnectorError> {
    let label = v.get("label").and_then(Value::as_str)?;
    if http >= 500 {
        return None;
    }
    let text = v.get("message").and_then(Value::as_str).filter(|m| !m.is_empty()).unwrap_or("no reason given");
    Some(match label {
        "REQUEST_EXPIRED" => ConnectorError::NotSent("Gate refused the time of the request. Let this computer set its clock by itself".into()),
        "TOO_MANY_REQUESTS" => ConnectorError::NotSent("Gate rate limited the call".into()),
        "INVALID_KEY" => ConnectorError::Auth("Gate does not know this key. Keys of Gate's European and of its global site only work on their own site".into()),
        "IP_FORBIDDEN" => ConnectorError::Auth("Gate: the internet address of this computer is not on the list of this key".into()),
        "READ_ONLY" | "FORBIDDEN" => ConnectorError::Auth(format!("Gate: this key lacks a right it needs ({text})")),
        "INVALID_SIGNATURE" | "INVALID_CREDENTIALS" | "MISSING_REQUIRED_HEADER" => ConnectorError::Auth(format!("Gate: {text} ({label})")),
        // Nobody knows, or the order is there already: it is looked up.
        "TOO_BUSY" | "INTERNAL" | "SERVER_ERROR" | "ORDER_EXISTS" | "DUPLICATE_REQUEST" => ConnectorError::Network(format!("Gate: {text} ({label})")),
        _ => ConnectorError::Rejected(format!("Gate: {text} ({label})")),
    })
}

fn labelled(e: &ConnectorError, labels: &[&str]) -> bool {
    matches!(e, ConnectorError::Rejected(m) if labels.iter().any(|l| m.ends_with(&format!("{l})"))))
}

fn unknown_order(e: &ConnectorError) -> bool {
    labelled(e, &["ORDER_NOT_FOUND"])
}

/// There is no such pair, or no such coin.
pub(super) fn pair_missing(v: &Value) -> bool {
    matches!(v.get("label").and_then(Value::as_str), Some("INVALID_CURRENCY" | "INVALID_CURRENCY_PAIR"))
}

/// The `text` an engine client id is sent as: `t-` and at most 28 letters and
/// digits. The end of an id is what tells it from the others, so that stays.
fn text_id(cid: Option<&str>) -> Option<String> {
    let id = plain_id(cid)?;
    Some(format!("t-{}", &id[id.len().saturating_sub(28)..]))
}

/// A number or a text, as text. Ids come as either.
fn id_of(v: &Value, key: &str) -> Option<String> {
    match v.get(key)? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
    .filter(|s| !s.is_empty() && s != "0")
}

/// One order as Gate shows it. `fee_currency` names the coin of `fee`; what
/// was paid in Gate's own coin or in points stands in fields of its own.
fn parse_order(v: &Value, base: &str, quote: &str) -> Result<BrokerOrder, ConnectorError> {
    let text = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
    let id = id_of(v, "id").ok_or_else(|| ConnectorError::Network("Gate's answer has no id".into()))?;
    let status = text("status").unwrap_or("open");
    let value = num_or0(v.get("filled_total"));
    let price = num(v.get("avg_deal_price")).filter(|p| *p > 0.0);
    let filled = match num(v.get("filled_amount")) {
        Some(f) => f,
        // An older answer: what is left of an amount in coins. None of ours
        // is in dollars.
        None => (num_or0(v.get("amount")) - num_or0(v.get("left"))).max(0.0),
    };
    let mut o = BrokerOrder::acknowledged(id, text("text").map(str::to_string));
    o.status = match status {
        "closed" if filled > 0.0 => BrokerOrderStatus::Filled,
        "closed" | "cancelled" | "canceled" => BrokerOrderStatus::Canceled,
        _ if filled > 0.0 => BrokerOrderStatus::PartiallyFilled,
        _ => BrokerOrderStatus::Working,
    };
    o.raw_status = match text("finish_as").filter(|f| *f != status && *f != "open") {
        Some(f) => format!("{status}, {f}"),
        None => status.into(),
    };
    o.filled_qty = filled;
    o.avg_price = if filled > 0.0 && value > 0.0 { Some(value / filled) } else { price };
    let fees = [(text("fee_currency").unwrap_or(quote), num_or0(v.get("fee"))), ("GT", num_or0(v.get("gt_fee"))), ("POINT", num_or0(v.get("point_fee")))];
    FeeSplit::fold(fees, base, quote).apply(&mut o);
    Ok(o)
}

/// The body of a new order that is no stop. `amount` is in coins for a limit
/// and for a sale, in dollars for a market buy, which is therefore refused.
fn order_body(pair: &str, req: &OrderRequest) -> Result<Value, ConnectorError> {
    let limit = (req.order_type == OrderType::Limit).then_some(req.limit_price).flatten();
    if req.side == Side::Buy && limit.is_none() {
        return Err(ConnectorError::Preflight("Gate counts a market buy in dollars, so Chartaurus sends none".into()));
    }
    let mut body = serde_json::json!({
        "currency_pair": pair,
        "side": req.side.as_str(),
        "type": if limit.is_some() { "limit" } else { "market" },
        "amount": price_text(req.qty),
        // A market order takes no `gtc`.
        "time_in_force": if req.ioc || limit.is_none() { "ioc" } else { "gtc" },
    });
    if let Some(p) = limit {
        body["price"] = price_text(p).into();
    }
    if let Some(id) = text_id(req.client_order_id.as_deref()) {
        body["text"] = id.into();
    }
    Ok(body)
}

/// A stop: sells at the market once the price is at or below its own. The call
/// wants a price for a market order too. It names one below the stop, so that
/// a sale still happens should Gate ever take it for a limit.
fn stop_body(pair: &str, req: &OrderRequest, stop: f64, low: f64, secs: i64) -> Value {
    serde_json::json!({
        "market": pair,
        "trigger": { "price": price_text(stop), "rule": "<=", "expiration": secs },
        "put": {
            "type": "market",
            "side": "sell",
            "price": price_text(low),
            "amount": price_text(req.qty),
            "account": "normal",
            "time_in_force": "ioc",
        },
    })
}

async fn submit_stop(c: &CexConnector, req: OrderRequest, stop: f64) -> Result<BrokerOrder, ConnectorError> {
    let pair = c.exchange.symbol(&req.symbol);
    let low = c.on_tick(&pair, stop * (1.0 - STOP_LIMIT_BAND)).await?;
    let mut last = None;
    for secs in STOP_SECS {
        match private(c, Method::POST, STOPS, "", Some(&stop_body(&pair, &req, stop, low, secs))).await {
            Ok(v) => {
                let id = id_of(&v, "id_string").or_else(|| id_of(&v, "id"));
                let id = id.ok_or_else(|| ConnectorError::Network("Gate took the stop but returned no id".into()))?;
                return Ok(BrokerOrder::acknowledged(format!("{STOP_ID}{id}"), req.client_order_id));
            }
            // A clear no to the time, and only to that, is asked once more.
            Err(ConnectorError::Rejected(m)) if m.to_lowercase().contains("expiration") => last = Some(ConnectorError::Rejected(m)),
            Err(e) => return Err(e),
        }
    }
    Err(last.unwrap_or_else(|| ConnectorError::Rejected("Gate took no stop".into())))
}

pub(super) async fn submit(c: &CexConnector, req: OrderRequest) -> Result<BrokerOrder, ConnectorError> {
    if let Some(stop) = req.stop_price {
        return submit_stop(c, req, stop).await;
    }
    let (base, quote) = c.exchange.assets(&req.symbol);
    let body = order_body(&c.exchange.symbol(&req.symbol), &req)?;
    let order = parse_order(&private(c, Method::POST, ORDERS, "", Some(&body)).await?, &base, &quote)?;
    Ok(BrokerOrder { client_order_id: req.client_order_id, ..order })
}

fn phase(status: &str) -> StopPhase {
    match status {
        "finish" | "finished" => StopPhase::Fired,
        "cancelled" | "canceled" => StopPhase::Canceled,
        "failed" => StopPhase::Failed,
        "expired" => StopPhase::Expired,
        _ => StopPhase::Waiting, // open
    }
}

async fn stop_status(c: &CexConnector, id: &str, pair: &str, base: &str, quote: &str) -> Result<BrokerOrder, ConnectorError> {
    let v = match private(c, Method::GET, &format!("{STOPS}/{}", sign::urlencode(id)), "", None).await {
        Err(e) if labelled(&e, &["NOT_FOUND"]) => return Err(ConnectorError::Rejected(format!("Gate has no stop {id}"))),
        other => other?,
    };
    let status = v.get("status").and_then(Value::as_str).unwrap_or("open");
    let children = match id_of(&v, "fired_order_id") {
        Some(child) => vec![Box::pin(self::status(c, &child, pair, base, quote)).await.map_err(|e| match e {
            // It was made a moment ago and is only not listed yet.
            ConnectorError::Rejected(m) => ConnectorError::Network(m),
            e => e,
        })?],
        None => Vec::new(),
    };
    let why = v.get("reason").and_then(Value::as_str).filter(|r| !r.is_empty()).map(|r| format!(", {r}")).unwrap_or_default();
    Ok(stop_order(format!("{STOP_ID}{id}"), None, phase(status), format!("{status}{why}"), &children))
}

pub(super) async fn status(c: &CexConnector, id: &str, pair: &str, base: &str, quote: &str) -> Result<BrokerOrder, ConnectorError> {
    if let Some(stop) = id.strip_prefix(STOP_ID) {
        return stop_status(c, stop, pair, base, quote).await;
    }
    match private(c, Method::GET, &format!("{ORDERS}/{}", sign::urlencode(id)), &format!("currency_pair={pair}"), None).await {
        Err(e) if unknown_order(&e) => Err(ConnectorError::Rejected(format!("Gate has no order {id}"))),
        other => parse_order(&other?, base, quote),
    }
}

/// How many orders one page of a list holds.
const PAGE: usize = 100;

/// Look an order up by the id it was sent under. Gate finds one by it only
/// while it is open; after that it stands in the list of those that are over.
pub(super) async fn by_client_id(c: &CexConnector, cid: &str, pair: &str, base: &str, quote: &str) -> Result<Option<BrokerOrder>, ConnectorError> {
    let Some(id) = text_id(Some(cid)) else { return Ok(None) };
    // The engine ends the id of a stop with an `s`. A stop carries no id of
    // ours here, so none of them can be told to be the one.
    if id.ends_with('s') {
        return lost_stop(c, pair).await.map(|_| None);
    }
    let ours = |v: &Value| v.get("text").and_then(Value::as_str) == Some(id.as_str());
    match private(c, Method::GET, &format!("{ORDERS}/{id}"), &format!("currency_pair={pair}"), None).await {
        Ok(v) if ours(&v) => return parse_order(&v, base, quote).map(Some),
        Ok(_) => return Err(ConnectorError::Network("Gate answered with another order".into())),
        Err(ConnectorError::Rejected(_)) => {}
        Err(e) => return Err(e),
    }
    let from = (sign::epoch_ms() - crate::engine::LOOKUP_REACH_MS) / 1000;
    let query = format!("currency_pair={pair}&status=finished&from={from}&limit={PAGE}");
    let v = private(c, Method::GET, ORDERS, &query, None).await?;
    let list = v.as_array().ok_or_else(|| ConnectorError::Network("Gate returned no list of orders".into()))?;
    match list.iter().find(|o| ours(o)) {
        Some(o) => parse_order(o, base, quote).map(Some),
        None if list.len() >= PAGE => Err(ConnectorError::Network("Gate lists too many orders to say that this one is not there".into())),
        None => Ok(None),
    }
}

/// `Ok` when no stop that sells this pair waits or was made lately, so that
/// the lost one cannot be there. Otherwise nobody can tell.
async fn lost_stop(c: &CexConnector, pair: &str) -> Result<(), ConnectorError> {
    let since = (sign::epoch_ms() - crate::engine::LOOKUP_REACH_MS) / 1000;
    for state in ["open", "finished"] {
        let v = private(c, Method::GET, STOPS, &format!("status={state}&market={pair}&limit={PAGE}"), None).await?;
        let list = v.as_array().ok_or_else(|| ConnectorError::Network("Gate returned no list of stops".into()))?;
        if list.len() >= PAGE || list.iter().any(|s| may_be_lost(s, since)) {
            return Err(ConnectorError::Network("Gate shows a stop for this pair and does not say whether it is ours".into()));
        }
    }
    Ok(())
}

fn may_be_lost(v: &Value, since: i64) -> bool {
    v.pointer("/put/side").and_then(Value::as_str) != Some("buy") && num(v.get("ctime")).is_none_or(|t| t as i64 >= since)
}

pub(super) async fn cancel(c: &CexConnector, id: &str, pair: &str) -> Result<(), ConnectorError> {
    let (path, query) = match id.strip_prefix(STOP_ID) {
        Some(stop) => (format!("{STOPS}/{}", sign::urlencode(stop)), String::new()),
        None => (format!("{ORDERS}/{}", sign::urlencode(id)), format!("currency_pair={pair}")),
    };
    match private(c, Method::DELETE, &path, &query, None).await {
        // Over already: the next look at the order says how it ended.
        Err(e) if !labelled(&e, &["NOT_FOUND", "ORDER_CLOSED", "ORDER_CANCELLED"]) => Err(e),
        _ => Ok(()),
    }
}

pub(super) async fn balances(c: &CexConnector) -> Result<Vec<Balance>, ConnectorError> {
    read_balances(&private(c, Method::GET, "/api/v4/spot/accounts", "", None).await?)
}

fn read_balances(v: &Value) -> Result<Vec<Balance>, ConnectorError> {
    let list = v.as_array().ok_or_else(|| ConnectorError::Network("Gate returned no balances".into()))?;
    let mut out: Vec<Balance> = list
        .iter()
        .filter_map(|b| {
            let asset = normalize_asset(b.get("currency")?.as_str()?);
            let free = num_or0(b.get("available"));
            let total = free + num_or0(b.get("locked"));
            let usd_value = is_dollar(&asset).then_some(total);
            (total > 0.0).then_some(Balance { asset, free, total, usd_value })
        })
        .collect();
    out.sort_by(|a, b| a.asset.cmp(&b.asset));
    Ok(out)
}

/// The account's fees on one spot pair.
pub(super) async fn fee(c: &CexConnector, pair: &str) -> Result<Value, ConnectorError> {
    private(c, Method::GET, "/api/v4/wallet/fee", &format!("currency_pair={pair}"), None).await
}

pub(super) fn quote_url(c: &CexConnector, pair: &str) -> String {
    format!("{}/api/v4/spot/tickers?currency_pair={pair}", c.base(BASE))
}

pub(super) fn instrument_url(c: &CexConnector, pair: &str) -> String {
    format!("{}/api/v4/spot/currency_pairs/{pair}", c.base(BASE))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The worked example of the documents.
    #[test]
    fn the_signature_is_the_one_from_the_documents() {
        let s = signature("secret", "GET", "/api/v4/futures/orders", "contract=BTC_USD&status=finished&limit=50", "", "1541993715");
        assert_eq!(
            s,
            "55f84ea195d6fe57ce62464daaa7c3c02fa9d1dde954e4c898289c9a2407a3d6fb3faf24deff16790d726b66ac9f74526668b13bd01029199cc4fcc522418b8a"
        );
    }

    #[test]
    fn a_market_buy_is_never_sent_because_it_would_be_counted_in_dollars() {
        let mut r = OrderRequest::market("BTC/USD", Side::Buy, 0.01);
        assert!(matches!(order_body("BTC_USDT", &r), Err(ConnectorError::Preflight(_))));
        r.order_type = OrderType::Limit;
        r.limit_price = Some(50_500.0);
        r.client_order_id = Some("pythia-ab12cd34-ord_7".into());
        let b = order_body("BTC_USDT", &r).unwrap();
        assert_eq!((&b["type"], &b["amount"], &b["price"], &b["time_in_force"]), (&"limit".into(), &"0.01".into(), &"50500".into(), &"gtc".into()));
        assert_eq!(b["text"], "t-pythiaab12cd34ord7");
        r.ioc = true;
        assert_eq!(order_body("BTC_USDT", &r).unwrap()["time_in_force"], "ioc");
        let b = order_body("BTC_USDT", &OrderRequest::market("BTC/USD", Side::Sell, 0.01)).unwrap();
        assert_eq!((&b["type"], &b["amount"], &b["time_in_force"]), (&"market".into(), &"0.01".into(), &"ioc".into()));
    }

    #[test]
    fn a_long_id_keeps_its_end() {
        let id = text_id(Some("pythia-ab12cd34-ord_12345678901234s")).unwrap();
        assert!(id.len() == 30 && id.ends_with("ord12345678901234s"), "{id}");
        assert_eq!(text_id(Some("--")), None);
    }

    #[test]
    fn a_stop_sells_coins_once_the_price_is_down_there() {
        let b = stop_body("BTC_USDT", &OrderRequest::market("BTC/USD", Side::Sell, 0.01), 42_000.0, 39_900.0, STOP_SECS[0]);
        assert_eq!((&b["trigger"]["price"], &b["trigger"]["rule"], &b["trigger"]["expiration"]), (&"42000".into(), &"<=".into(), &2_592_000.into()));
        assert_eq!((&b["put"]["type"], &b["put"]["side"], &b["put"]["amount"], &b["put"]["price"]), (&"market".into(), &"sell".into(), &"0.01".into(), &"39900".into()));
        assert_eq!((phase("open"), phase("finish"), phase("expired"), phase("failed")), (StopPhase::Waiting, StopPhase::Fired, StopPhase::Expired, StopPhase::Failed));
        // A lost stop: only what cannot be ours is ruled out.
        let s = |side: &str, t: i64| json!({"put": {"side": side}, "ctime": t});
        assert!(may_be_lost(&s("sell", 200), 100) && !may_be_lost(&s("sell", 50), 100) && !may_be_lost(&s("buy", 200), 100));
        assert!(may_be_lost(&json!({"put": {"side": "sell"}}), 100), "no time named: it may be");
    }

    #[test]
    fn an_order_is_read_from_what_it_did() {
        let v = |status: &str, how: &str, filled: &str, total: &str| {
            json!({"id": "62364648575", "text": "t-pythiaab12cd34ord7", "status": status, "finish_as": how, "currency_pair": "BTC_USDT", "side": "buy",
                "amount": "0.01", "left": "0", "filled_amount": filled, "filled_total": total, "avg_deal_price": "50000",
                "fee": "0.00001", "fee_currency": "BTC", "point_fee": "0", "gt_fee": "0"})
        };
        let p = |v: &Value| parse_order(v, "BTC", "USDT").unwrap();
        let o = p(&v("closed", "filled", "0.01", "500"));
        assert_eq!((o.status, o.filled_qty, o.avg_price, o.fee_base), (BrokerOrderStatus::Filled, 0.01, Some(50_000.0), 0.00001));
        assert!((o.fee - 0.5).abs() < 1e-9);
        let o = p(&v("cancelled", "ioc", "0.004", "200"));
        assert_eq!((o.status, o.filled_qty, o.raw_status.as_str()), (BrokerOrderStatus::Canceled, 0.004, "cancelled, ioc"));
        assert_eq!(p(&v("open", "open", "0", "0")).status, BrokerOrderStatus::Working);
        assert_eq!(p(&v("open", "open", "0.004", "200")).status, BrokerOrderStatus::PartiallyFilled);
        assert_eq!(p(&v("closed", "", "0", "0")).status, BrokerOrderStatus::Canceled, "over and nothing filled is no fill");
        let mut gt = v("closed", "filled", "0.01", "500");
        (gt["fee"], gt["gt_fee"]) = ("0".into(), "0.03".into());
        assert_eq!(p(&gt).fee_unpriced, vec![("GT".to_string(), 0.03)]);
        let mut old = v("open", "open", "0", "200");
        old.as_object_mut().unwrap().remove("filled_amount");
        old["left"] = "0.006".into();
        assert!((p(&old).filled_qty - 0.004).abs() < 1e-12);
        assert_eq!(id_of(&json!({"id": 12604556}), "id").as_deref(), Some("12604556"));
        assert_eq!(id_of(&json!({"fired_order_id": 0}), "fired_order_id"), None, "no order yet");
    }

    #[test]
    fn a_refusal_is_told_from_an_answer_that_knows_nothing() {
        let e = |label: &str| refused(400, &json!({"label": label, "message": "text"}));
        assert!(matches!(e("BALANCE_NOT_ENOUGH"), Some(ConnectorError::Rejected(m)) if m == "Gate: text (BALANCE_NOT_ENOUGH)"));
        for l in ["INVALID_KEY", "INVALID_SIGNATURE", "IP_FORBIDDEN", "READ_ONLY", "FORBIDDEN"] {
            assert!(matches!(e(l), Some(ConnectorError::Auth(_))), "{l}");
        }
        for l in ["REQUEST_EXPIRED", "TOO_MANY_REQUESTS"] {
            assert!(matches!(e(l), Some(ConnectorError::NotSent(_))), "{l}");
        }
        for l in ["TOO_BUSY", "ORDER_EXISTS", "DUPLICATE_REQUEST"] {
            assert!(matches!(e(l), Some(ConnectorError::Network(_))), "{l}: look the order up");
        }
        assert!(refused(500, &json!({"label": "SERVER_ERROR"})).is_none());
        assert!(unknown_order(&e("ORDER_NOT_FOUND").unwrap()) && !unknown_order(&e("BALANCE_NOT_ENOUGH").unwrap()));
    }

    #[test]
    fn money_that_is_held_is_not_free() {
        let b = read_balances(&json!([{"currency": "USDC", "available": "90", "locked": "10"}, {"currency": "EUR", "available": "5", "locked": "0"}])).unwrap();
        let all: Vec<_> = b.iter().map(|x| (x.asset.as_str(), x.free, x.total, x.usd_value)).collect();
        assert_eq!(all, [("EUR", 5.0, 5.0, None), ("USDC", 90.0, 100.0, Some(100.0))]);
        assert!(read_balances(&json!({"label": "x"})).is_err());
    }
}
