//! KuCoin spot (`https://api.kucoin.com`, accounts of KuCoin EU
//! `https://api.kucoin.eu`), read from <https://www.kucoin.com/docs-new> on
//! 2027-01-02.
//!
//! Signature: `base64(HMAC-SHA256(secret, timestamp + METHOD + path with query + body))`.
//! The passphrase is not sent as it is but signed with the secret as well.
//!
//! Only the trading account can trade; money in the funding account counts as
//! owned and not as free.
//!
//! **No stops here.** KuCoin takes them, but its documents do not say what
//! becomes of one that went off: whether the sale keeps its id, and what the
//! question for a stop answers then. A sale Chartaurus cannot find would leave
//! its books wrong, so it watches stops itself on this exchange.

use super::super::{num_or0, sign, Balance, BrokerOrder, BrokerOrderStatus, ConnectorError, KeyRights, OrderRequest, OrderType, Side};
use super::{is_dollar, normalize_asset, plain_id, price_text, CexConnector, FeeSplit};
use reqwest::Method;
use serde_json::Value;

pub(super) const BASE: &str = "https://api.kucoin.com";
pub(super) const BASE_EU: &str = "https://api.kucoin.eu";

async fn private(c: &CexConnector, method: Method, path: &str, body: Option<&Value>) -> Result<Value, ConnectorError> {
    let ts = sign::epoch_ms().to_string();
    let raw = body.map(Value::to_string).unwrap_or_default();
    let secret = c.secret.trim();
    let mut rb = c
        .http
        .request(method.clone(), format!("{}{path}", c.base(BASE)))
        .header("KC-API-KEY", c.key.trim())
        .header("KC-API-SIGN", sign::hmac_sha256_b64(secret, &format!("{ts}{method}{path}{raw}")))
        .header("KC-API-TIMESTAMP", &ts)
        .header("KC-API-PASSPHRASE", sign::hmac_sha256_b64(secret, c.passphrase.trim()))
        // What KuCoin's own program sends with every call.
        .header("KC-API-KEY-VERSION", "3")
        .header("Content-Type", "application/json");
    if body.is_some() {
        rb = rb.body(raw);
    }
    let v = c.send(rb, path.split('?').next().unwrap_or(path)).await?;
    match refused(200, &v) {
        Some(e) => Err(e),
        None => Ok(v.get("data").cloned().unwrap_or(Value::Null)),
    }
}

/// What an answer with a code other than `200000` means. `None`: it is no
/// error, or the HTTP status says more.
pub(super) fn refused(http: u16, v: &Value) -> Option<ConnectorError> {
    let code = v.get("code").and_then(Value::as_str)?;
    if code == "200000" || http >= 500 {
        return None;
    }
    let text = v.get("msg").and_then(Value::as_str).filter(|m| !m.is_empty()).unwrap_or("no reason given");
    Some(match code {
        "400002" => ConnectorError::NotSent("KuCoin refused the time of the request. Let this computer set its clock by itself".into()),
        "429000" | "400305" => ConnectorError::NotSent("KuCoin rate limited the call".into()),
        "400003" => ConnectorError::Auth("KuCoin does not know this key. Keys of KuCoin EU and of the global site only work on their own site".into()),
        "400004" => ConnectorError::Auth("KuCoin: the passphrase does not belong to this key".into()),
        "400006" => ConnectorError::Auth("KuCoin: the internet address of this computer is not on the list of this key".into()),
        "400007" => ConnectorError::Auth("KuCoin: this key lacks the right \"Spot\"".into()),
        "400001" | "400005" | "400401" => ConnectorError::Auth(format!("KuCoin: {text} ({code})")),
        _ if code.starts_with("500") => ConnectorError::Network(format!("KuCoin: {text} ({code})")),
        _ => ConnectorError::Rejected(format!("KuCoin: {text} ({code})")),
    })
}

/// "order_not_exist", "order_not_exist_or_not_allow_to_cancel" and the same
/// with spaces.
fn unknown_order(e: &ConnectorError) -> bool {
    matches!(e, ConnectorError::Rejected(m) if {
        let m = m.to_lowercase().replace('_', " ");
        m.contains("order not exist") || m.contains("order does not exist")
    })
}

/// One order as `GET /api/v1/hf/orders/{id}` shows it. The fee is charged in
/// the money of the pair, on a buy too, unless the account pays it in KCS.
fn parse_order(v: &Value, base: &str, quote: &str) -> Result<BrokerOrder, ConnectorError> {
    let text = |k: &str| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
    let flag = |k: &str| v.get(k).and_then(Value::as_bool);
    let id = text("id").ok_or_else(|| ConnectorError::Network("KuCoin's answer has no id".into()))?;
    let active = flag("active").ok_or_else(|| ConnectorError::Network("KuCoin did not say whether the order is over".into()))?;
    let (filled, value) = (num_or0(v.get("dealSize")), num_or0(v.get("dealFunds")));
    let cut = flag("cancelExist") == Some(true) || num_or0(v.get("cancelledSize")) > 0.0;
    let mut o = BrokerOrder::acknowledged(id, text("clientOid").map(str::to_string));
    o.status = match (active, filled > 0.0) {
        (true, false) => BrokerOrderStatus::Working,
        (true, true) => BrokerOrderStatus::PartiallyFilled,
        (false, true) if !cut => BrokerOrderStatus::Filled,
        (false, _) => BrokerOrderStatus::Canceled,
    };
    o.raw_status = match (active, cut) {
        (true, _) => "active",
        (false, true) => "done, cancelled",
        (false, false) => "done",
    }
    .into();
    o.filled_qty = filled;
    o.avg_price = (filled > 0.0 && value > 0.0).then(|| value / filled);
    FeeSplit::fold([(text("feeCurrency").unwrap_or(quote), num_or0(v.get("fee")))], base, quote).apply(&mut o);
    Ok(o)
}

/// The body of a new order. `size` is always in coins; `funds`, the amount in
/// dollars, is never sent.
fn order_body(symbol: &str, req: &OrderRequest) -> Value {
    let limit = (req.order_type == OrderType::Limit).then_some(req.limit_price).flatten();
    let mut body = serde_json::json!({
        "symbol": symbol,
        "side": req.side.as_str(),
        "type": if limit.is_some() { "limit" } else { "market" },
        "size": price_text(req.qty),
        // Against an own order a buy gives way, and for a sale the older one.
        "stp": if req.side == Side::Buy { "CN" } else { "CO" },
    });
    if let Some(p) = limit {
        body["price"] = price_text(p).into();
        body["timeInForce"] = if req.ioc { "IOC" } else { "GTC" }.into();
    }
    if let Some(id) = plain_id(req.client_order_id.as_deref()) {
        body["clientOid"] = id.into();
    }
    body
}

pub(super) async fn submit(c: &CexConnector, req: OrderRequest) -> Result<BrokerOrder, ConnectorError> {
    if req.stop_price.is_some() {
        return Err(ConnectorError::Preflight("Chartaurus puts no stops at KuCoin".into()));
    }
    let body = order_body(&c.exchange.symbol(&req.symbol), &req);
    let data = private(c, Method::POST, "/api/v1/hf/orders", Some(&body)).await?;
    let id = data
        .get("orderId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ConnectorError::Network("KuCoin took the order but returned no orderId".into()))?;
    Ok(BrokerOrder::acknowledged(id, req.client_order_id))
}

/// One order. KuCoin shows a cancelled one for two days and a filled one for
/// seven. Nothing in `data` means that there is none.
async fn find(c: &CexConnector, path: &str, base: &str, quote: &str) -> Result<Option<BrokerOrder>, ConnectorError> {
    match private(c, Method::GET, path, None).await {
        Ok(v) if v.is_null() => Ok(None),
        Ok(v) => parse_order(&v, base, quote).map(Some),
        Err(e) if unknown_order(&e) => Ok(None),
        Err(e) => Err(e),
    }
}

pub(super) async fn status(c: &CexConnector, id: &str, symbol: &str, base: &str, quote: &str) -> Result<BrokerOrder, ConnectorError> {
    find(c, &format!("/api/v1/hf/orders/{}?symbol={symbol}", sign::urlencode(id)), base, quote)
        .await?
        .ok_or_else(|| ConnectorError::Rejected(format!("KuCoin has no order {id}")))
}

pub(super) async fn by_client_id(c: &CexConnector, cid: &str, symbol: &str, base: &str, quote: &str) -> Result<Option<BrokerOrder>, ConnectorError> {
    let Some(id) = plain_id(Some(cid)) else { return Ok(None) };
    match find(c, &format!("/api/v1/hf/orders/client-order/{id}?symbol={symbol}"), base, quote).await? {
        Some(o) if o.client_order_id.as_deref() != Some(&id) => Err(ConnectorError::Network("KuCoin answered with another order".into())),
        o => Ok(o),
    }
}

pub(super) async fn cancel(c: &CexConnector, id: &str, symbol: &str) -> Result<(), ConnectorError> {
    match private(c, Method::DELETE, &format!("/api/v1/hf/orders/{}?symbol={symbol}", sign::urlencode(id)), None).await {
        // Over already: the next look at the order says how it ended.
        Err(e) if !unknown_order(&e) => Err(e),
        _ => Ok(()),
    }
}

pub(super) async fn balances(c: &CexConnector) -> Result<Vec<Balance>, ConnectorError> {
    read_balances(&private(c, Method::GET, "/api/v1/accounts", None).await?)
}

fn read_balances(v: &Value) -> Result<Vec<Balance>, ConnectorError> {
    let list = v.as_array().ok_or_else(|| ConnectorError::Network("KuCoin returned no balances".into()))?;
    let mut out: Vec<Balance> = Vec::new();
    for b in list {
        let kind = b.get("type").and_then(Value::as_str).unwrap_or_default();
        let Some(asset) = b.get("currency").and_then(Value::as_str).map(normalize_asset) else { continue };
        let total = num_or0(b.get("balance"));
        if total <= 0.0 || !matches!(kind, "trade" | "main") {
            continue;
        }
        let free = if kind == "trade" { num_or0(b.get("available")) } else { 0.0 };
        match out.iter_mut().find(|o| o.asset == asset) {
            Some(o) => (o.free, o.total) = (o.free + free, o.total + total),
            None => out.push(Balance { asset, free, total, usd_value: None }),
        }
    }
    for b in &mut out {
        b.usd_value = is_dollar(&b.asset).then_some(b.total);
    }
    out.sort_by(|a, b| a.asset.cmp(&b.asset));
    Ok(out)
}

/// What the key may do and from where (`permission`, `ipWhitelist`).
pub(super) async fn key_rights(c: &CexConnector) -> Result<KeyRights, ConnectorError> {
    Ok(super::rights::kucoin(&private(c, Method::GET, "/api/v1/user/api-key", None).await?))
}

/// The account's fees on one spot pair.
pub(super) async fn trade_fees(c: &CexConnector, symbol: &str) -> Result<Value, ConnectorError> {
    private(c, Method::GET, &format!("/api/v1/trade-fees?symbols={symbol}"), None).await
}

pub(super) fn quote_url(c: &CexConnector, symbol: &str) -> String {
    format!("{}/api/v1/market/orderbook/level1?symbol={symbol}", c.base(BASE))
}

pub(super) fn instrument_url(c: &CexConnector, symbol: &str) -> String {
    format!("{}/api/v2/symbols/{symbol}", c.base(BASE))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn order(active: bool, cut: bool, filled: &str, value: &str) -> Value {
        json!({"id": "67120bbef094e200070976f6", "clientOid": "pythiaab12cd34ord7", "symbol": "BTC-USDT", "side": "buy", "size": "0.01",
            "dealSize": filled, "dealFunds": value, "fee": "0.5", "feeCurrency": "USDT", "active": active, "cancelExist": cut})
    }

    #[test]
    fn a_market_buy_says_its_size_in_coins() {
        let mut r = OrderRequest::market("BTC/USD", Side::Buy, 0.01);
        r.client_order_id = Some("pythia-ab12cd34-ord_7".into());
        let b = order_body("BTC-USDT", &r);
        assert_eq!((&b["type"], &b["size"], &b["side"]), (&"market".into(), &"0.01".into(), &"buy".into()));
        assert!(b.get("funds").is_none() && b.get("price").is_none() && b.get("timeInForce").is_none());
        assert_eq!((&b["clientOid"], &b["stp"]), (&"pythiaab12cd34ord7".into(), &"CN".into()));
        r.order_type = OrderType::Limit;
        r.limit_price = Some(0.000_012_345_67);
        let b = order_body("PEPE-USDT", &r);
        assert_eq!((&b["type"], &b["price"], &b["timeInForce"]), (&"limit".into(), &"0.00001234567".into(), &"GTC".into()));
    }

    #[test]
    fn an_order_is_read_from_what_it_did() {
        let p = |v: &Value| parse_order(v, "BTC", "USDT").unwrap();
        let o = p(&order(false, false, "0.01", "500"));
        assert_eq!((o.status, o.filled_qty, o.avg_price, o.fee, o.fee_base), (BrokerOrderStatus::Filled, 0.01, Some(50_000.0), 0.5, 0.0));
        assert_eq!(p(&order(true, false, "0", "0")).status, BrokerOrderStatus::Working);
        assert_eq!(p(&order(true, false, "0.004", "200")).status, BrokerOrderStatus::PartiallyFilled);
        let cut = p(&order(false, true, "0.004", "200"));
        assert_eq!((cut.status, cut.filled_qty), (BrokerOrderStatus::Canceled, 0.004), "what was bought before is kept");
        assert_eq!(p(&order(false, false, "0", "0")).status, BrokerOrderStatus::Canceled, "over and nothing filled is no fill");
        let mut v = order(false, false, "0.01", "500");
        v.as_object_mut().unwrap().remove("active");
        assert!(parse_order(&v, "BTC", "USDT").is_err(), "never guessed");
    }

    #[test]
    fn a_refusal_is_told_from_an_answer_that_knows_nothing() {
        let e = |code: &str, msg: &str| refused(400, &json!({"code": code, "msg": msg}));
        assert!(e("200000", "").is_none());
        assert!(matches!(e("200004", "Balance insufficient!"), Some(ConnectorError::Rejected(m)) if m.contains("Balance insufficient! (200004)")));
        for code in ["400001", "400003", "400004", "400005", "400006", "400007"] {
            assert!(matches!(e(code, "x"), Some(ConnectorError::Auth(_))), "{code}");
        }
        assert!(matches!(e("400002", "x"), Some(ConnectorError::NotSent(m)) if m.contains("clock")));
        assert!(matches!(e("429000", "x"), Some(ConnectorError::NotSent(_))));
        assert!(matches!(e("500000", "x"), Some(ConnectorError::Network(_))));
        assert!(refused(502, &json!({"code": "400100"})).is_none());
        for m in ["order_not_exist", "order_not_exist_or_not_allow_to_cancel", "The order does not exist."] {
            assert!(unknown_order(&e("400100", m).unwrap()), "{m}");
        }
        assert!(!unknown_order(&e("400100", "Order size below the minimum requirement.").unwrap()));
    }

    #[test]
    fn only_the_trading_account_is_free_to_trade() {
        let v = json!([{"currency": "USDT", "type": "main", "balance": "100", "available": "100", "holds": "0"},
            {"currency": "USDT", "type": "trade", "balance": "50", "available": "40", "holds": "10"},
            {"currency": "BTC", "type": "margin", "balance": "1", "available": "1"}, {"currency": "ETH", "type": "trade", "balance": "0", "available": "0"}]);
        let b = read_balances(&v).unwrap();
        assert_eq!(b.len(), 1);
        assert_eq!((b[0].asset.as_str(), b[0].free, b[0].total, b[0].usd_value), ("USDT", 40.0, 150.0, Some(150.0)));
        assert!(read_balances(&Value::Null).is_err());
    }
}
