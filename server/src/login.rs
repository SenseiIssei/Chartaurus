//! An access key for the whole API, when the owner sets one (`PYTHIA_ACCESS_KEY`).
//! Without it nothing changes: everything that reaches the port is answered.
//!
//! - A program sends the key with every request: `Authorization: Bearer <key>`.
//! - A browser trades it once for a cookie that scripts cannot read and other
//!   sites cannot use. The cookie holds only a date and a signature made with the
//!   key, so nothing is stored here, a restart keeps everybody signed in, and a
//!   new key signs everybody out.
//! - Every route asks, except the few in `OPEN`. A new one is closed by itself.
//! - Wrong keys are answered one after the other, slowly.
//!
//! The key travels as it is: outside one machine it needs https (docs/SERVER.md).

use axum::{
    extract::{Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;

pub const KEY_ENV: &str = "PYTHIA_ACCESS_KEY";
const MIN_KEY: usize = 16;
const DAYS_30: u64 = 30 * 86_400;
/// What a wrong key costs, and how long others wait behind it at most.
const WRONG: Duration = Duration::from_millis(300);
const PATIENCE: Duration = Duration::from_secs(10);

/// Answered without the key. The two posts are for the lab's own jobs: they take
/// requests from this machine only and check that themselves (main.rs).
const OPEN: [&str; 3] = ["/api/health", "/api/alerts/event", "/api/ai/complete"];

pub struct Login {
    key: String,
    /// Cookies do not tell ports apart, and one machine can run several servers.
    cookie: String,
    wrong: Mutex<()>,
}

/// None: no key is set, so none is asked for.
pub type Door = Option<Arc<Login>>;

impl Login {
    /// An error for a key that is too short to keep anybody out.
    pub fn new(key: Option<&str>, port: u16) -> Result<Door, String> {
        let Some(key) = key.map(str::trim).filter(|k| !k.is_empty()) else { return Ok(None) };
        if key.len() < MIN_KEY || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(format!(
                "{KEY_ENV} needs at least {MIN_KEY} letters, numbers or signs without spaces. `chartaurus key` makes a good one."
            ));
        }
        Ok(Some(Arc::new(Login { key: key.to_string(), cookie: format!("chartaurus_{port}"), wrong: Mutex::new(()) })))
    }

    /// Hashes first, so that the time says nothing, not even the length.
    fn is_key(&self, given: &str) -> bool {
        super::guard::same_secret(&hex::encode(Sha256::digest(given.trim())), &hex::encode(Sha256::digest(&self.key)))
    }

    /// Ok(false) for a wrong key. Err when too many are being tried right now.
    async fn try_key(&self, given: &str) -> Result<bool, ()> {
        let _turn = tokio::time::timeout(PATIENCE, self.wrong.lock()).await.map_err(|_| ())?;
        let right = self.is_key(given);
        if !right {
            tokio::time::sleep(WRONG).await;
        }
        Ok(right)
    }

    fn sign(&self, until: u64) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(self.key.as_bytes()).expect("any length");
        mac.update(format!("chartaurus login until {until}").as_bytes());
        format!("{until}.{}", hex::encode(mac.finalize().into_bytes()))
    }

    fn signed_in(&self, headers: &HeaderMap, now: u64) -> bool {
        headers
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(';'))
            .filter_map(|c| c.trim().split_once('='))
            .filter(|(name, _)| *name == self.cookie)
            .any(|(_, value)| {
                let until = value.split('.').next().and_then(|u| u.parse().ok()).unwrap_or(0);
                until > now && super::guard::same_secret(value, &self.sign(until))
            })
    }

    fn set_cookie(&self, value: &str, age: u64, headers: &HeaderMap) -> String {
        // Only the proxy in front knows whether the browser came over https.
        let https = headers.get("x-forwarded-proto").is_some_and(|p| p.as_bytes().eq_ignore_ascii_case(b"https"));
        format!("{}={value}; Path=/; Max-Age={age}; HttpOnly; SameSite=Strict{}", self.cookie, if https { "; Secure" } else { "" })
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn no(code: StatusCode, why: &str) -> Response {
    (code, Json(serde_json::json!({ "error": why }))).into_response()
}

fn slow() -> Response {
    no(StatusCode::TOO_MANY_REQUESTS, "Too many wrong keys are being tried. Wait a moment.")
}

/// In front of every route of the API (`route_layer`).
pub async fn gate(State(door): State<Door>, req: Request, next: Next) -> Response {
    let Some(login) = door else { return next.run(req).await };
    if OPEN.contains(&req.uri().path()) || login.signed_in(req.headers(), now()) {
        return next.run(req).await;
    }
    let bearer = req.headers().get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "));
    match bearer {
        None => no(StatusCode::UNAUTHORIZED, "This server asks for its access key (PYTHIA_ACCESS_KEY)."),
        Some(k) => match login.try_key(k).await {
            Ok(true) => next.run(req).await,
            Ok(false) => no(StatusCode::UNAUTHORIZED, "The access key is wrong."),
            Err(()) => slow(),
        },
    }
}

#[derive(serde::Deserialize)]
struct Given {
    key: String,
}

/// Signing in and out. These stand beside the gate, not behind it.
pub fn routes<S: Clone + Send + Sync + 'static>(door: Door) -> Router<S> {
    Router::new().route("/api/login", get(look).post(sign_in)).route("/api/login/end", post(sign_out)).with_state(door)
}

async fn look(State(door): State<Door>, headers: HeaderMap) -> Response {
    let ok = door.as_ref().is_none_or(|l| l.signed_in(&headers, now()));
    ([(header::CACHE_CONTROL, "no-store")], Json(serde_json::json!({ "needed": door.is_some(), "ok": ok }))).into_response()
}

async fn sign_in(State(door): State<Door>, headers: HeaderMap, Json(given): Json<Given>) -> Response {
    let Some(login) = door else { return StatusCode::NO_CONTENT.into_response() };
    match login.try_key(&given.key).await {
        Ok(true) => (StatusCode::NO_CONTENT, [(header::SET_COOKIE, login.set_cookie(&login.sign(now() + DAYS_30), DAYS_30, &headers))]).into_response(),
        Ok(false) => no(StatusCode::UNAUTHORIZED, "The access key is wrong."),
        Err(()) => slow(),
    }
}

async fn sign_out(State(door): State<Door>, headers: HeaderMap) -> Response {
    match door {
        Some(l) => (StatusCode::NO_CONTENT, [(header::SET_COOKIE, l.set_cookie("", 0, &headers))]).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}
