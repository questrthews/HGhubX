//! Read a small installed-source catalog sample without activating that source.
use serde_json::{json, Value};

pub async fn inspect(id: &str) -> Result<Value, String> {
    let store = super::store_arc();
    let pkg = store.get_package(id).ok_or_else(|| crate::i18n_err::key("error.sourceNotFound"))?;
    let method = if pkg.manifest.capabilities.home { "home" } else { "search" };
    let result = super::runtime::invoke_source_for_check(
        store, pkg, method, json!({ "page": 1, "size": 6, "q": "", "kind": "video" }),
    ).await;
    if super::active_source_id_opt().as_deref() != Some(id) {
        super::browser_fetch::clear_if_touched(None, id);
    }
    match result {
        Ok(value) => {
            let titles: Vec<String> = value.get("items").and_then(Value::as_array).into_iter().flatten()
                .take(6).filter_map(|item| item.get("title").or_else(|| item.get("name")))
                .filter_map(Value::as_str).map(|s| s.chars().take(200).collect()).collect();
            let categories: Vec<String> = value.get("items").and_then(Value::as_array).into_iter().flatten()
                .take(6).filter_map(|item| item.get("cate_name").or_else(|| item.get("category_name")))
                .filter_map(Value::as_str).map(|s| s.chars().take(100).collect()).collect();
            Ok(json!({ "ok": !titles.is_empty(), "titles": titles, "categories": categories }))
        }
        Err(_) => Ok(json!({ "ok": false, "titles": [], "categories": [] })),
    }
}

#[tauri::command]
pub fn source_profiles() -> Value {
    let dir = std::env::var_os("HGHUB_DATA").map(std::path::PathBuf::from).or_else(|| {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
            .map(|home| std::path::PathBuf::from(home).join("HGhubX-Library"))
    });
    let Some(dir) = dir else { return json!({}) };
    let path = dir.join("source-profiles.json");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 2 * 1024 * 1024) { return json!({}); }
    std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .filter(Value::is_object).unwrap_or_else(|| json!({}))
}
