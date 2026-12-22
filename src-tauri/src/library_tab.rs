//! The household English library as a tab of the main window.
//!
//! The library is a remote page served by the local web edition, so it lives in its own WebView
//! ("english-library", no IPC, navigation pinned to its loopback origin) placed over the native
//! page and below the shared title bar. The title bar stays in the `"main"` WebView and draws
//! the tab buttons from the `hg:library-tab` event.
//!
//! Windows only: GTK packs child WebViews into a box, so other desktops keep a second window.

use serde_json::{json, Value};

pub(crate) const LABEL: &str = "english-library";

#[cfg(target_os = "windows")]
pub(crate) use imp::{hold, on_window_event, open, reveal_native};

#[cfg(target_os = "windows")]
mod imp {
    use super::*;
    use std::sync::Mutex;
    use tauri::{Emitter, Manager};

    /// Keep in step with `.win-titlebar` in `src/index.css`.
    const TITLEBAR_HEIGHT: f64 = 44.0;

    #[derive(Clone, Copy, Default)]
    struct Tab {
        /// The library covers the native page.
        active: bool,
        /// Hidden for a native prompt; comes back when the prompt closes.
        held: bool,
    }

    static TAB: Mutex<Tab> = Mutex::new(Tab { active: false, held: false });

    fn update(change: impl FnOnce(&mut Tab)) -> Tab {
        let mut tab = TAB.lock().unwrap_or_else(|e| e.into_inner());
        change(&mut tab);
        *tab
    }

    pub(super) fn state(app: &tauri::AppHandle) -> Value {
        json!({ "available": app.get_webview(LABEL).is_some(), "active": update(|_| {}).active })
    }

    fn layout(window: &tauri::Window) {
        let Some(webview) = window.app_handle().get_webview(LABEL) else { return };
        let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else { return };
        // A video that goes full screen also makes the window full screen: give it everything.
        let top = if window.is_fullscreen().unwrap_or(false) {
            0
        } else {
            (TITLEBAR_HEIGHT * scale).round() as u32
        };
        if size.width == 0 || size.height <= top {
            return;
        }
        let _ = webview.set_bounds(tauri::Rect {
            position: tauri::PhysicalPosition::new(0, top as i32).into(),
            size: tauri::PhysicalSize::new(size.width, size.height - top).into(),
        });
        notify_moved(&webview);
    }

    /// WebView2 places dropdowns and tooltips from the last position it was told about.
    fn notify_moved(webview: &tauri::Webview) {
        let _ = webview.with_webview(|platform| {
            let _ = unsafe { platform.controller().NotifyParentWindowPositionChanged() };
        });
    }

    /// Shows whatever `TAB` says now, so late calls settle on the latest choice.
    fn apply(app: &tauri::AppHandle, focus_native: bool) {
        let active = update(|_| {}).active;
        let Some(webview) = app.get_webview(LABEL) else { return };
        if active {
            if let Some(window) = app.get_window("main") {
                layout(&window);
            }
            let _ = webview.show();
            let _ = webview.set_focus();
        } else {
            let _ = webview.eval("document.querySelectorAll('video,audio').forEach(m => m.pause())");
            let _ = webview.hide();
            if focus_native {
                if let Some(main) = app.get_webview("main") {
                    let _ = main.set_focus();
                }
            }
        }
        let _ = app.emit_to("main", "hg:library-tab", state(app));
    }

    pub(super) fn select(app: &tauri::AppHandle, active: bool) {
        update(|tab| *tab = Tab { active, held: false });
        apply(app, true);
    }

    /// Step aside while a native prompt (site verification) needs the page underneath.
    pub(crate) fn hold(app: &tauri::AppHandle, prompt_open: bool) {
        let mut changed = false;
        update(|tab| {
            if prompt_open && tab.active {
                *tab = Tab { active: false, held: true };
                changed = true;
            } else if !prompt_open && tab.held {
                *tab = Tab { active: true, held: false };
                changed = true;
            }
        });
        if changed {
            // Callers may hold the verification registry; `apply` waits on the main thread.
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || apply(&app, false));
        }
    }

    /// Bring the native page forward for something it has to show, such as a source import.
    pub(crate) fn reveal_native(app: &tauri::AppHandle) {
        if update(|_| {}).active {
            select(app, false);
        }
    }

    pub(crate) fn on_window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
        match event {
            tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => {
                if !window.is_minimized().unwrap_or(false) {
                    layout(window);
                }
            }
            tauri::WindowEvent::Moved(_) => {
                if let Some(webview) = window.app_handle().get_webview(LABEL) {
                    notify_moved(&webview);
                }
            }
            _ => {}
        }
    }

    pub(crate) fn open(app: &tauri::AppHandle, url: url::Url) -> tauri::Result<()> {
        let window = app.get_window("main").ok_or(tauri::Error::WindowNotFound)?;
        if app.get_webview(LABEL).is_none() {
            let opener = app.clone();
            let builder = tauri::WebviewBuilder::new(LABEL, tauri::WebviewUrl::External(url))
                .background_color(tauri::window::Color(7, 18, 24, 255))
                // Links to other sites belong in the browser, not in another app window.
                .on_new_window(move |url, _features| {
                    use tauri_plugin_opener::OpenerExt;
                    if matches!(url.scheme(), "http" | "https") {
                        let _ = opener.opener().open_url(url.as_str(), None::<&str>);
                    }
                    tauri::webview::NewWindowResponse::Deny
                });
            window.add_child(
                builder,
                tauri::LogicalPosition::new(0.0, TITLEBAR_HEIGHT),
                window.inner_size()?,
            )?;
        }
        select(app, true);
        let _ = window.unminimize();
        let _ = window.set_focus();
        Ok(())
    }
}

/// Tab state for the title bar; `select` switches between the library and the native page.
#[tauri::command]
pub(crate) async fn library_tab(app: tauri::AppHandle, select: Option<bool>) -> Value {
    #[cfg(target_os = "windows")]
    {
        if let Some(active) = select {
            imp::select(&app, active);
        }
        imp::state(&app)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, select);
        json!({ "available": false, "active": false })
    }
}
