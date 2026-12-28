//! Private loopback adapter for the optional household web edition.
//! No browser IPC, arbitrary command dispatch, or independent source runtime.
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;
use std::time::Duration;

pub fn library_navigation_allowed(url: &url::Url) -> bool {
    let port = std::env::var("HGHUB_PORT").ok().and_then(|p| p.parse::<u16>().ok()).unwrap_or(17651);
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(port)
        && url.username().is_empty() && url.password().is_none()
}

pub fn start(app: tauri::AppHandle) {
    let Ok(token) = std::env::var("HGHUB_BRIDGE_TOKEN") else { return };
    if token.len() < 48 || !token.bytes().all(|b| b.is_ascii_hexdigit()) { return; }
    tauri::async_runtime::spawn(async move {
        let listener = match TcpListener::bind("127.0.0.1:17652").await {
            Ok(listener) => listener,
            Err(_) => { eprintln!("[hg] web bridge bind failed"); return; }
        };
        let slots = Arc::new(Semaphore::new(32));
        loop {
            let Ok(slot) = slots.clone().acquire_owned().await else { break };
            let Ok((stream, peer)) = listener.accept().await else { break };
            if !peer.ip().is_loopback() { continue; }
            let (app, token) = (app.clone(), token.clone());
            tokio::spawn(async move {
                let _slot = slot;
                let _ = serve(stream, app, &token).await;
            });
        }
    });
}

async fn serve(mut stream: TcpStream, app: tauri::AppHandle, token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut bytes = Vec::new();
    let head_end = loop {
        let mut part = [0u8; 4096];
        let n = tokio::time::timeout(Duration::from_secs(20), stream.read(&mut part)).await??;
        if n == 0 { return Ok(()); }
        bytes.extend_from_slice(&part[..n]);
        if let Some(pos) = bytes.windows(4).position(|b| b == b"\r\n\r\n") { break pos + 4; }
        if bytes.len() > 16384 { return Ok(()); }
    };
    if head_end > 16384 { return Ok(()); }
    let head = std::str::from_utf8(&bytes[..head_end])?.to_owned();
    let mut lines = head.split("\r\n");
    let first: Vec<_> = lines.next().unwrap_or("").split(' ').collect();
    if first.len() != 3 || first[2] != "HTTP/1.1" { return Ok(()); }
    let (method, target) = (first[0], first[1]);
    let mut headers = std::collections::HashMap::new();
    for line in lines.filter(|line| !line.is_empty()) {
        let Some((key, value)) = line.split_once(':') else { return Ok(()); };
        if headers.insert(key.to_ascii_lowercase(), value.trim()).is_some() { return Ok(()); }
    }
    if headers.contains_key("origin") || headers.contains_key("transfer-encoding")
        || headers.get("host") != Some(&"127.0.0.1:17652")
        || headers.get("authorization").copied() != Some(format!("Bearer {token}").as_str()) {
        stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await?;
        return Ok(());
    }
    let len = headers.get("content-length").unwrap_or(&"0").parse::<usize>()?;
    if len > 8 * 1024 * 1024 { return Ok(()); }
    while bytes.len() < head_end + len {
        let mut part = [0u8; 8192];
        let n = tokio::time::timeout(Duration::from_secs(20), stream.read(&mut part)).await??;
        if n == 0 { return Ok(()); }
        bytes.extend_from_slice(&part[..n]);
    }
    if method == "POST" && target == "/catalog" {
        let input: Value = serde_json::from_slice(&bytes[head_end..head_end + len])?;
        let result = dispatch(&app, input).await;
        let (status, value) = match result {
            Ok(value) => (200, value), Err(error) => (502, json!({"error": error})),
        };
        let body = serde_json::to_vec(&value)?;
        stream.write_all(format!("HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes()).await?;
        stream.write_all(&body).await?;
    } else if matches!(method, "GET" | "HEAD") {
        let query = target.split_once('?').map_or("", |(_, query)| query);
        // Downloads name their source; everything else follows the active one.
        let scope = crate::media_scope::from_query(query);
        crate::media_scope::run(scope, serve_media(&mut stream, method, target, headers.get("range").copied())).await?;
    }
    stream.shutdown().await?;
    Ok(())
}

async fn serve_media(stream: &mut TcpStream, method: &str, target: &str, range: Option<&str>) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if !matches!(path, "/img" | "/hls" | "/seg") { return Ok(()); }
    let response = if path == "/seg" {
        match crate::media_range::open_stream_segment(query, range, method == "HEAD").await {
            crate::media_range::StreamDecision::Stream(segment) => {
            let mut response_head = format!("HTTP/1.1 {} OK\r\nConnection: close\r\nContent-Type: {}\r\n", segment.status.as_u16(), segment.mime);
            if let Some(len) = segment.content_length { response_head.push_str(&format!("Content-Length: {len}\r\n")); }
            if let Some(range) = &segment.content_range { response_head.push_str(&format!("Content-Range: {range}\r\n")); }
            if segment.accept_ranges { response_head.push_str("Accept-Ranges: bytes\r\n"); }
            response_head.push_str("\r\n");
            crate::media_range::pump_stream_segment(stream, response_head.as_bytes(), segment, method == "HEAD", false).await?;
            return Ok(());
            }
            crate::media_range::StreamDecision::Buffered(response) => response,
            crate::media_range::StreamDecision::FallbackToBuffered => crate::media::handle_body(path, query, "/upstream", range).await,
        }
    } else {
        crate::media::handle_body(path, query, "/upstream", range).await
    };
    let (parts, body) = response.into_parts();
    let mut response_head = format!("HTTP/1.1 {} OK\r\nConnection: close\r\n", parts.status.as_u16());
    for (name, value) in &parts.headers {
        if !matches!(name.as_str(), "content-length" | "connection" | "transfer-encoding" | "access-control-allow-origin") {
            response_head.push_str(&format!("{}: {}\r\n", name, value.to_str()?));
        }
    }
    response_head.push_str(&format!("Content-Length: {}\r\n\r\n", body.len()));
    stream.write_all(response_head.as_bytes()).await?;
    if method != "HEAD" { stream.write_all(body.as_slice()).await?; }
    Ok(())
}

async fn dispatch(app: &tauri::AppHandle, input: Value) -> Result<Value, String> {
    let action = input["action"].as_str().unwrap_or("");
    if action == "openLibrary" {
        let port = std::env::var("HGHUB_PORT").ok().and_then(|p| p.parse::<u16>().ok()).unwrap_or(17651);
        let url: url::Url = format!("http://127.0.0.1:{port}/").parse().map_err(|_| crate::i18n_err::key("error.webBridgeFailed"))?;
        #[cfg(target_os = "windows")]
        crate::library_tab::open(app, url).map_err(|_| crate::i18n_err::key("error.webBridgeFailed"))?;
        #[cfg(not(target_os = "windows"))]
        if let Some(window) = app.get_webview_window(crate::library_tab::LABEL) {
            let _ = window.set_focus();
        } else {
            tauri::WebviewWindowBuilder::new(app, crate::library_tab::LABEL, tauri::WebviewUrl::External(url))
                .title("HGhubX").inner_size(1180.0, 800.0).build()
                .map_err(|_| crate::i18n_err::key("error.webBridgeFailed"))?;
        }
        return Ok(json!({ "ok": true }));
    }
    if action == "sourceOverview" {
        return crate::source::overview::inspect(input["id"].as_str().unwrap_or("")).await;
    }
    if action == "sources" {
        let mut state = serde_json::to_value(crate::source::commands::source_state().await?).map_err(|_| crate::i18n_err::key("error.webBridgeFailed"))?;
        // Tells the web server that downloads can keep running after a source change.
        state["backgroundDownloads"] = json!(true);
        return Ok(state);
    }
    if action == "sourceImport" {
        return serde_json::to_value(crate::source::commands::source_import(input["input"].as_str().unwrap_or("").to_string(), Some(false)).await?).map_err(|_| crate::i18n_err::key("error.webBridgeFailed"));
    }
    if action == "sourceActivate" {
        return serde_json::to_value(crate::source::commands::source_activate(app.clone(), input["id"].as_str().map(str::to_owned)).await?).map_err(|_| crate::i18n_err::key("error.webBridgeFailed"));
    }
    if input["background"] == json!(true) { return read_for_download(app, action, &input).await; }
    let source = crate::source::active_source_id();
    if input["sourceId"].as_str() != Some(source.as_str()) { return Err(crate::i18n_err::key("error.accountOrLineChanged")); }
    let method = match action {
        "feed" => "home", "search" => "search", "category" => "category", "categories" => "categories",
        "tags" => "tags", "tag" => "tagVideos", "rank" => "rank", "detail" => "detail", "related" => "related", "play" => "playback",
        _ => return Err(crate::i18n_err::key("error.webCommandUnsupported")),
    };
    let mut args = input.clone();
    args["kind"] = input.get("kind").cloned().unwrap_or(json!("video"));
    let state = app.state::<crate::api::Api>();
    // Playback goes through the media session so cookies the source just issued reach its media.
    let mut result = if action == "play" {
        crate::media_session::playback(&state.session, state.source_call(method, args)).await?
    } else {
        state.source_call(method, args).await?
    };
    if source != crate::source::active_source_id() { return Err(crate::i18n_err::key("error.accountOrLineChanged")); }
    if action == "play" {
        crate::source::commands::normalize_play_info(&mut result);
        crate::media_referer::register_play_info_media(&mut result);
    }
    Ok(result)
}

/// Playback and episode lists for downloads, which may belong to a source that is not active.
async fn read_for_download(app: &tauri::AppHandle, action: &str, input: &Value) -> Result<Value, String> {
    let method = match action {
        "detail" => "detail", "play" => "playback",
        _ => return Err(crate::i18n_err::key("error.webCommandUnsupported")),
    };
    let source_id = input["sourceId"].as_str().unwrap_or("");
    let mut args = input.clone();
    args["kind"] = input.get("kind").cloned().unwrap_or(json!("video"));
    let session = Arc::clone(&app.state::<crate::api::Api>().session);
    let mut base = String::new();
    let read = async {
        let (value, line) = crate::source::commands::read_source_for_download(&session, source_id, method, args).await?;
        base = line;
        Ok(value)
    };
    let mut result = if action == "play" {
        crate::media_session::download_playback(&session, source_id, read).await?
    } else {
        read.await?
    };
    if action == "play" {
        let scope = crate::media_scope::remember(source_id, base).ok_or_else(|| crate::i18n_err::key("error.sourceNotFound"))?;
        crate::source::commands::normalize_play_info(&mut result);
        crate::media_scope::run_sync(scope, || crate::media_referer::register_play_info_media(&mut result));
    }
    Ok(result)
}
