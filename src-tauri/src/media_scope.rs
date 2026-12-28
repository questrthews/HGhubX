//! Ties background downloads to the source they came from.
//!
//! Media requests normally follow the active source: its line supplies the
//! default `Referer`, its manifest the HLS unwrap rule, and its playback headers
//! and inline playlists are dropped when another source is activated. A download
//! outlives that switch, so the web bridge runs its playback lookup and media
//! requests inside a scope that names the source explicitly.
use crate::source::manifest::HlsUnwrapSpec;
use once_cell::sync::Lazy;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Cannot appear in a source id, URL or host, so scoped keys never match unscoped ones.
const OWNER_PREFIX: &str = "\u{1}dl:";
/// Playback headers and keys must last as long as a slow download.
const SCOPED_TTL: Duration = Duration::from_secs(6 * 3600);

#[derive(Debug)]
pub(crate) struct MediaScope {
    owner: String,
    base: String,
    hls_unwrap: Option<HlsUnwrapSpec>,
}

tokio::task_local! {
    static CURRENT: Arc<MediaScope>;
}
static KNOWN: Lazy<Mutex<HashMap<String, Arc<MediaScope>>>> = Lazy::new(|| Mutex::new(HashMap::new()));

fn current() -> Option<Arc<MediaScope>> {
    CURRENT.try_with(Arc::clone).ok()
}

/// Remember the line a source used for its latest background playback lookup.
pub(crate) fn remember(source_id: &str, base: String) -> Option<Arc<MediaScope>> {
    let pkg = crate::source::store_arc().get_package(source_id)?;
    let hls_unwrap = pkg.manifest.media.as_ref()
        .and_then(|media| media.hls_unwrap.as_ref())
        .and_then(|cfg| crate::source::manifest::parse_hls_unwrap(cfg).ok());
    let scope = Arc::new(MediaScope { owner: owner_of(source_id), base, hls_unwrap });
    KNOWN.lock().unwrap_or_else(|e| e.into_inner()).insert(source_id.to_string(), Arc::clone(&scope));
    Some(scope)
}

/// The scope named by a media request's `dl=<source id>` parameter.
pub(crate) fn from_query(query: &str) -> Option<Arc<MediaScope>> {
    let (_, id) = url::form_urlencoded::parse(query.as_bytes()).find(|(key, _)| key == "dl")?;
    let known = KNOWN.lock().unwrap_or_else(|e| e.into_inner()).get(id.as_ref()).cloned();
    known.or_else(|| {
        let base = crate::source::source_media_policy(&id)?.default_origin.clone();
        remember(&id, base)
    })
}

/// Run `work` for the given source, or for the active one when there is no scope.
pub(crate) async fn run<F: Future>(scope: Option<Arc<MediaScope>>, work: F) -> F::Output {
    match scope {
        Some(scope) => CURRENT.scope(scope, work).await,
        None => work.await,
    }
}

pub(crate) fn run_sync<R>(scope: Arc<MediaScope>, work: impl FnOnce() -> R) -> R {
    CURRENT.sync_scope(scope, work)
}

/// Carry the current scope into a spawned task, which would otherwise lose it.
pub(crate) fn inherit<F: Future>(work: F) -> impl Future<Output = F::Output> {
    run(current(), work)
}

pub(crate) fn active() -> bool {
    CURRENT.try_with(|_| ()).is_ok()
}

pub(crate) fn owner_of(source_id: &str) -> String {
    format!("{OWNER_PREFIX}{source_id}")
}

/// The usual request generation follows the active line, which a download must outlive.
pub(crate) fn request_scope() -> crate::net::RequestScope {
    crate::net::RequestScope { strict: crate::network_policy::strict_security(), generation: u64::MAX }
}

/// Who owns media state registered now: the scoped download, or the active source.
pub(crate) fn owner() -> Option<String> {
    current().map(|scope| scope.owner.clone()).or_else(crate::source::active_source_id_opt)
}

pub(crate) fn key(raw: String) -> String {
    match current() {
        Some(scope) if !raw.is_empty() => format!("{}\u{1}{raw}", scope.owner),
        _ => raw,
    }
}

/// Whether a cache key or owner belongs to a download rather than the active source.
pub(crate) fn is_scoped(key: &str) -> bool {
    key.starts_with(OWNER_PREFIX)
}

pub(crate) fn ttl(default: Duration) -> Duration {
    if active() { SCOPED_TTL } else { default }
}

pub(crate) fn base() -> String {
    current().map_or_else(crate::net::base, |scope| scope.base.clone())
}

pub(crate) fn hls_unwrap() -> Option<HlsUnwrapSpec> {
    match current() {
        Some(scope) => scope.hls_unwrap,
        None => crate::source::active_hls_unwrap(),
    }
}

#[cfg(test)]
pub(crate) fn for_test(source_id: &str, base: &str) -> Arc<MediaScope> {
    Arc::new(MediaScope { owner: owner_of(source_id), base: base.into(), hls_unwrap: None })
}
