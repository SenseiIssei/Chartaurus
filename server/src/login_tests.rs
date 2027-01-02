//! The access key: every route asks, browsers sign in once, pages are served.

use super::*;
use axum::body::{to_bytes, Body};
use axum::http::{HeaderMap, Method, Request, Uri};
use tower::ServiceExt;

const KEY: &str = "a-key-nobody-guesses-7";

fn door(key: &str) -> login::Door {
    login::Login::new(Some(key), 8787).unwrap()
}

async fn ask(door: login::Door, method: &str, uri: &str, headers: &[(&str, &str)], body: &str) -> (StatusCode, HeaderMap, String) {
    let peer: std::net::SocketAddr = "127.0.0.1:5000".parse().unwrap();
    let mut req = Request::builder().method(method).uri(uri).header("host", "192.168.1.5:8787").header("content-type", "application/json");
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let req = req.extension(axum::extract::ConnectInfo(peer)).body(Body::from(body.to_string())).unwrap();
    let r = app(guard_tests::state(), Arc::default(), door).oneshot(req).await.unwrap();
    let (code, headers) = (r.status(), r.headers().clone());
    (code, headers, String::from_utf8_lossy(&to_bytes(r.into_body(), 1 << 22).await.unwrap()).into_owned())
}

#[test]
fn a_short_key_is_refused_and_none_means_none() {
    for bad in ["short", "fifteen-letters", "sixteen letters with spaces"] {
        assert!(login::Login::new(Some(bad), 1).is_err(), "{bad}");
    }
    assert!(login::Login::new(None, 1).unwrap().is_none());
    assert!(login::Login::new(Some("  "), 1).unwrap().is_none());
}

/// Every path in `app` and the routers it merges, read from the source: one that
/// somebody adds without a thought must be closed too.
#[tokio::test]
async fn every_route_asks_for_the_key() {
    let sources = [include_str!("main.rs"), include_str!("mcp.rs"), include_str!("ticket.rs"), include_str!("stocks.rs"), include_str!("world.rs"), include_str!("alarms.rs")];
    let mut paths: Vec<&str> = sources.iter().flat_map(|s| s.split('"')).filter(|p| p.starts_with("/api/") && !p.contains([' ', ':', '{', '?'])).collect();
    paths.sort_unstable();
    paths.dedup();
    assert!(paths.len() > 50, "{}", paths.len());
    for p in paths {
        let open = ["/api/health", "/api/alerts/event", "/api/ai/complete"].contains(&p);
        for m in ["GET", "POST"] {
            let (code, _, _) = ask(door(KEY), m, p, &[], "").await;
            assert!(open || matches!(code, StatusCode::UNAUTHORIZED | StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED), "{m} {p}: {code}");
        }
    }
    assert_eq!(ask(door(KEY), "GET", "/api/state", &[], "").await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(ask(door(KEY), "GET", "/api/health", &[], "").await.0, StatusCode::OK);
    assert_eq!(ask(None, "GET", "/api/state", &[], "").await.0, StatusCode::OK);
}

#[tokio::test]
async fn a_program_sends_the_key_each_time() {
    let with = |k: &str| format!("Bearer {k}");
    assert_eq!(ask(door(KEY), "GET", "/api/state", &[("authorization", &with(KEY))], "").await.0, StatusCode::OK);
    for bad in ["", "a-key-nobody-guesses-8", "a-key"] {
        assert_eq!(ask(door(KEY), "GET", "/api/state", &[("authorization", &with(bad))], "").await.0, StatusCode::UNAUTHORIZED, "{bad}");
    }
}

#[tokio::test]
async fn a_browser_signs_in_once_and_a_new_key_signs_it_out() {
    let (code, h, _) = ask(door(KEY), "POST", "/api/login", &[], r#"{"key":"wrong"}"#).await;
    assert_eq!((code, h.get("set-cookie")), (StatusCode::UNAUTHORIZED, None));

    let (code, h, _) = ask(door(KEY), "POST", "/api/login", &[], &format!(r#"{{"key":" {KEY} "}}"#)).await;
    assert_eq!(code, StatusCode::NO_CONTENT);
    let set = h["set-cookie"].to_str().unwrap();
    assert!(set.starts_with("chartaurus_8787=") && set.contains("HttpOnly") && set.contains("SameSite=Strict") && !set.contains("Secure"), "{set}");
    assert!(!set.contains(KEY));
    let cookie = set.split(';').next().unwrap().to_string();

    let as_me: &[(&str, &str)] = &[("cookie", &format!("other=1; {cookie}"))];
    assert_eq!(ask(door(KEY), "GET", "/api/state", as_me, "").await.0, StatusCode::OK);
    assert_eq!(ask(door(KEY), "GET", "/api/login", as_me, "").await.2, r#"{"needed":true,"ok":true}"#);
    assert_eq!(ask(door(KEY), "GET", "/api/login", &[], "").await.2, r#"{"needed":true,"ok":false}"#);
    assert_eq!(ask(None, "GET", "/api/login", &[], "").await.2, r#"{"needed":false,"ok":true}"#);
    assert_eq!(ask(door("another-key-entirely-9"), "GET", "/api/state", as_me, "").await.0, StatusCode::UNAUTHORIZED);

    // A later date, or an old one, does not fit the signature.
    let (until, sign) = cookie.split_once('=').unwrap().1.split_once('.').unwrap();
    for forged in [format!("{}.{sign}", until.parse::<u64>().unwrap() + 1), format!("1.{sign}"), "9999999999.".into(), String::new()] {
        assert_eq!(ask(door(KEY), "GET", "/api/state", &[("cookie", &format!("chartaurus_8787={forged}"))], "").await.0, StatusCode::UNAUTHORIZED, "{forged}");
    }

    let (_, h, _) = ask(door(KEY), "POST", "/api/login", &[("x-forwarded-proto", "https")], &format!(r#"{{"key":"{KEY}"}}"#)).await;
    assert!(h["set-cookie"].to_str().unwrap().contains("; Secure"));
    let (_, h, _) = ask(door(KEY), "POST", "/api/login/end", as_me, "").await;
    assert!(h["set-cookie"].to_str().unwrap().contains("Max-Age=0"));
}

#[tokio::test]
async fn its_own_pages_may_ask_and_other_sites_may_not() {
    let own = ask(None, "POST", "/api/login/end", &[("origin", "http://192.168.1.5:8787")], "").await.0;
    assert_eq!(own, StatusCode::NO_CONTENT);
    for other in ["http://192.168.1.5:9000", "http://192.168.1.6:8787", "https://evil.example"] {
        assert_eq!(ask(None, "POST", "/api/login/end", &[("origin", other)], "").await.0, StatusCode::FORBIDDEN, "{other}");
    }
    // A name of somebody else that points here: its Host is refused first.
    // With that check off the Origin has to be a listed one, as before.
    for cfg in [guard::GuardConfig::default(), guard::GuardConfig::from_vars(None, Some("*"))] {
        let req = Request::builder().method("POST").uri("/api/login/end").header("host", "evil.example").header("origin", "http://evil.example");
        let r = app(guard_tests::state(), Arc::new(cfg), None).oneshot(req.body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
    }
}

#[tokio::test]
async fn only_the_files_of_the_folder_are_served() {
    let dir = std::env::temp_dir().join(format!("chartaurus-web-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("web/assets")).unwrap();
    std::fs::write(dir.join("secret.env"), "no").unwrap();
    assert!(web::Web::find(dir.join("web").to_str()).is_none(), "no pages in it");
    std::fs::write(dir.join("web/index.html"), "<p>hi").unwrap();
    std::fs::write(dir.join("web/assets/a.js.gz"), "packed").unwrap();
    let w = web::Web::find(dir.join("web").to_str()).unwrap();
    let get = async |p: &str| w.answer(&Method::GET, &p.parse::<Uri>().unwrap()).await;

    let page = get("/?page=settings").await;
    assert_eq!(page.headers()["content-type"], "text/html; charset=utf-8");
    let policy = page.headers()["content-security-policy"].to_str().unwrap();
    assert!(policy.contains("frame-ancestors 'none'") && policy.contains("api.kraken.com") && !policy.contains("ipc"), "{policy}");
    let js = get("/assets/a.js").await;
    assert_eq!((&js.headers()["content-encoding"], &js.headers()["content-type"]), (&"gzip".parse().unwrap(), &"text/javascript; charset=utf-8".parse().unwrap()));
    for no in ["/secret.env", "/../secret.env", "/..%2fsecret.env", "/assets/../../secret.env", "/assets", "/api/nothing"] {
        assert_eq!(get(no).await.status(), StatusCode::NOT_FOUND, "{no}");
    }
    assert_eq!(w.answer(&Method::POST, &"/".parse().unwrap()).await.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert!(web::Web::find(Some("off")).is_none());

    // Beside the API: its routes stay its own, and a foreign name gets no pages.
    let all = app(guard_tests::state(), Arc::default(), door(KEY)).merge(web::pages(Arc::new(w), Arc::default()));
    let ask = async |host: &str, uri: &str| {
        let req = Request::builder().uri(uri).header("host", host).body(Body::empty()).unwrap();
        all.clone().oneshot(req).await.unwrap().status()
    };
    assert_eq!(ask("127.0.0.1:8787", "/").await, StatusCode::OK);
    assert_eq!(ask("127.0.0.1:8787", "/api/state").await, StatusCode::UNAUTHORIZED);
    assert_eq!(ask("other.example", "/").await, StatusCode::FORBIDDEN);
    std::fs::remove_dir_all(&dir).unwrap();
}
