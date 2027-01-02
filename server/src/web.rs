//! The pages of Chartaurus, when they lie beside this program: a folder `web`
//! next to it, or where `PYTHIA_WEB` says (`off` for none). `npm run web` builds it.
//!
//! The names are read once at the start and only those are answered, so no path
//! leads out of the folder. The files are read when somebody asks for them.

use axum::{
    body::Body,
    http::{header, HeaderValue, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    Router,
};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::guard::{guard, GuardConfig};

pub struct Web {
    /// `/assets/x.js` to the file. Large texts lie there packed only (`.gz`).
    files: HashMap<String, PathBuf>,
    policy: HeaderValue,
}

/// What the desktop app may load too (src-tauri/tauri.conf.json).
const APP: &str = include_str!("../../src-tauri/tauri.conf.json");

fn policy() -> String {
    let conf: serde_json::Value = serde_json::from_str(APP).unwrap_or_default();
    let app = conf["app"]["security"]["csp"].as_str().unwrap_or("default-src 'self'");
    // No app around it here; the chart patterns are WebAssembly in a browser.
    let app = app.replace(" ipc: http://ipc.localhost", "").replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'");
    format!("{app}; frame-ancestors 'none'; form-action 'self'")
}

impl Web {
    pub fn find(asked: Option<&str>) -> Option<Self> {
        let dir = match asked.map(str::trim).filter(|s| !s.is_empty()) {
            Some("off") => return None,
            Some(dir) => PathBuf::from(dir),
            None => std::env::current_exe().ok()?.parent()?.join("web"),
        };
        let mut files = HashMap::new();
        read(&dir, "", &mut files);
        files.contains_key("/index.html").then(|| Web { files, policy: HeaderValue::from_str(&policy()).expect("plain text") })
    }

    pub async fn answer(&self, method: &Method, uri: &Uri) -> Response {
        if !matches!(*method, Method::GET | Method::HEAD) {
            return StatusCode::METHOD_NOT_ALLOWED.into_response();
        }
        let path = if uri.path() == "/" { "/index.html" } else { uri.path() };
        let Some(file) = self.files.get(path) else { return StatusCode::NOT_FOUND.into_response() };
        let Ok(bytes) = tokio::fs::read(file).await else { return StatusCode::NOT_FOUND.into_response() };
        let mut r = Response::new(if method == Method::HEAD { Body::empty() } else { Body::from(bytes) });
        let h = r.headers_mut();
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind(path)));
        // The names in there change with what is in them.
        let keep = if path.starts_with("/assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static(keep));
        if file.extension().is_some_and(|e| e == "gz") {
            h.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
        }
        h.insert(header::CONTENT_SECURITY_POLICY, self.policy.clone());
        h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
        h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
        r
    }
}

/// Everything that is no route of the API. Behind the guard too: a name that is
/// not allowed gets its plain answer instead of pages without any data.
pub fn pages(web: Arc<Web>, cfg: Arc<GuardConfig>) -> Router {
    let answer = move |method: Method, uri: Uri| {
        let web = web.clone();
        async move { web.answer(&method, &uri).await }
    };
    Router::new().fallback(answer).layer(axum::middleware::from_fn_with_state(cfg, guard))
}

fn read(dir: &Path, at: &str, files: &mut HashMap<String, PathBuf>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(name) = e.file_name().into_string() else { continue };
        // A link could lead out of the folder.
        match e.file_type() {
            Ok(t) if t.is_dir() => read(&e.path(), &format!("{at}/{name}"), files),
            Ok(t) if t.is_file() => {
                files.insert(format!("{at}/{}", name.strip_suffix(".gz").unwrap_or(&name)), e.path());
            }
            _ => {}
        }
    }
}

fn kind(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}
