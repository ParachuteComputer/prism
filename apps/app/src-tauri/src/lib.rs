//! Prism's direct client in a window of its own (apps/web/src/direct). The page talks to the hub and the vault itself, as it does in a
//! browser; this program adds the three things a window can't do: the sign-in in the person's own browser (sign_in.rs), links that open
//! there, and a file kept in Downloads.

mod files;
mod sign_in;

use tauri::{Builder, Url, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

/// The page asks for this name before any of its own script runs. To Prism's shared code it means "a window of an app, not a browser":
/// no second browser tab is offered, ⌘N and ⌘P are the app's, and no other site is shown inside a page (the CSP refuses it too).
const HERE: &str = "window.__PRISM_HOST__ = { frameOrigins: [] };";

/// The kinds of address that belong in the person's browser. Anything else a page names is not opened at all.
fn is_link(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http" | "mailto") && url.username().is_empty() && url.password().is_none()
}
/// Whether the window itself may go there: only to its own page. Linux serves it from tauri://localhost, Android from https://tauri.localhost.
fn is_own(url: &Url) -> bool {
    url.origin().ascii_serialization() == "https://tauri.localhost" || (url.scheme() == "tauri" && url.host_str() == Some("localhost")) || matches!(url.scheme(), "blob" | "about")
}

fn open<R: tauri::Runtime>(app: &tauri::AppHandle<R>, url: &Url) {
    if is_link(url) {
        if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
            eprintln!("a link didn't open: {e}");
        }
    }
}

pub(crate) fn come_forward<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    #[cfg(desktop)]
    if let Some(window) = tauri::Manager::get_webview_window(app, "main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    #[cfg(mobile)]
    let _ = app;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = Builder::default();
    // One copy at a time: two would renew one key behind each other's back, and the hub ends a key that is used twice. This plugin has to be the first.
    #[cfg(target_os = "linux")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _folder| come_forward(app)));
    builder
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .plugin(files::init())
        .manage(sign_in::Waiting::default())
        .invoke_handler(tauri::generate_handler![sign_in::way_back, sign_in::through_browser, sign_in::stop_waiting, files::save_file])
        .setup(|app| {
            // The web view keeps the key here (localStorage): nobody else on this machine is to read it.
            #[cfg(target_os = "linux")]
            {
                use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
                let kept = tauri::Manager::path(app).app_local_data_dir()?;
                std::fs::DirBuilder::new().recursive(true).mode(0o700).create(&kept)?;
                std::fs::set_permissions(&kept, std::fs::Permissions::from_mode(0o700))?;
            }
            let window = app.config().app.windows[0].clone();
            let handle = app.handle().clone();
            let window = WebviewWindowBuilder::from_config(app, &window)?.initialization_script(HERE).on_navigation(move |url| {
                if !is_own(url) {
                    open(&handle, url);
                }
                is_own(url)
            });
            #[cfg(desktop)]
            let window = {
                let handle = app.handle().clone();
                window.on_new_window(move |url, _| {
                    open(&handle, &url);
                    tauri::webview::NewWindowResponse::Deny
                })
            };
            window.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Prism couldn't start");
}

#[cfg(test)]
mod tests {
    use super::*;
    fn url(a: &str) -> Url {
        Url::parse(a).unwrap()
    }

    #[test]
    fn the_window_stays_on_its_own_page_and_only_web_links_leave_it() {
        for own in ["tauri://localhost/direct.html#page=1", "https://tauri.localhost/direct.html", "about:blank", "blob:tauri://localhost/1"] {
            assert!(is_own(&url(own)), "{own}");
        }
        for other in ["https://tauri.localhost.example/", "http://tauri.localhost/", "https://tauri.localhost:1/", "tauri://elsewhere/", "https://example.org/", "file:///etc/passwd", "data:text/html,x"] {
            assert!(!is_own(&url(other)), "{other}");
        }
        for link in ["https://example.org/a?b#c", "http://example.org/", "mailto:ana@example.org"] {
            assert!(is_link(&url(link)), "{link}");
        }
        for no in ["file:///etc/passwd", "javascript:alert(1)", "intent://x#Intent;end", "https://me:pw@example.org/", "content://x/1", "data:text/html,x"] {
            assert!(!is_link(&url(no)), "{no}");
        }
    }
}
