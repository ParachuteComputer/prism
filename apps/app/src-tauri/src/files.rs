//! A file the page hands to the person (an attachment, an export) goes to Downloads: a web view has no downloads of its own.

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Manager, Runtime,
};

#[cfg(target_os = "android")]
struct Downloads<R: Runtime>(tauri::plugin::PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("files")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _app.manage(Downloads(_api.register_android_plugin("computer.parachute.prism", "Downloads")?));
            Ok(())
        })
        .build()
}

/// `data`: the file, base64. Answers the name it was kept under.
#[tauri::command(async)]
pub fn save_file<R: Runtime>(app: AppHandle<R>, name: String, mime: String, data: String) -> Result<String, String> {
    let name = plain(&name);
    let bytes = STANDARD.decode(data).map_err(|_| "That file did not arrive whole.")?;
    keep(&app, name, mime, bytes)
}

#[cfg(desktop)]
fn keep<R: Runtime>(app: &AppHandle<R>, name: String, _mime: String, bytes: Vec<u8>) -> Result<String, String> {
    let folder = app.path().download_dir().or_else(|_| app.path().home_dir().map(|h| h.join("Downloads"))).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&folder).map_err(|e| format!("{} can't be written to ({e}).", folder.display()))?;
    into(&folder, &name, &bytes)
}

#[cfg(target_os = "android")]
fn keep<R: Runtime>(app: &AppHandle<R>, name: String, mime: String, bytes: Vec<u8>) -> Result<String, String> {
    #[derive(serde::Deserialize)]
    struct Kept {
        name: String,
    }
    let args = serde_json::json!({ "name": name, "mime": mime, "data": STANDARD.encode(bytes) });
    app.state::<Downloads<R>>().0.run_mobile_plugin::<Kept>("save", args).map(|k| k.name).map_err(|e| e.to_string())
}

/// Never over a file that is there: "a (2).pdf" instead.
#[cfg(any(desktop, test))]
fn into(folder: &std::path::Path, name: &str, bytes: &[u8]) -> Result<String, String> {
    use std::io::{ErrorKind, Write};
    let (stem, end) = name.rfind('.').filter(|at| *at > 0).map_or((name, ""), |at| name.split_at(at));
    for n in 1..1000 {
        let name = if n == 1 { name.to_owned() } else { format!("{stem} ({n}){end}") };
        let path = folder.join(&name);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                return file.write_all(bytes).map(|()| name).map_err(|e| {
                    let _ = std::fs::remove_file(&path); // half a file is no file
                    format!("The file couldn't be saved ({e}).")
                })
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("The file couldn't be saved ({e}).")),
        }
    }
    Err("There are too many files of that name.".into())
}

/// A name, never a path, that any system takes.
fn plain(asked: &str) -> String {
    let clean: String = asked.chars().map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '-' } else { c }).collect();
    let clean = clean.trim().trim_start_matches('.');
    // 255 bytes is the most a file's name may have. The ending stays.
    let (stem, end) = clean.rfind('.').filter(|at| clean.len() - at <= 16).map_or((clean, ""), |at| clean.split_at(at));
    let mut most = stem.len().min(200);
    while !stem.is_char_boundary(most) {
        most -= 1;
    }
    let name = format!("{}{end}", &stem[..most]);
    if stem.is_empty() { format!("download{end}") } else { name }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_gets_a_plain_name() {
        for (asked, name) in [("Plan.pdf", "Plan.pdf"), ("../../x", "-..-x"), ("a/b\\c.txt", "a-b-c.txt"), ("", "download"), (".bashrc", "bashrc"), ("Zoë\n.csv", "Zoë-.csv"), ("...", "download")] {
            assert_eq!(plain(asked), name, "{asked}");
        }
        assert!(plain(&format!("{}.pdf", "é".repeat(300))).len() <= 204 && plain(&"é".repeat(300)).len() <= 200);
    }

    #[test]
    fn nothing_there_is_written_over() {
        let folder = std::env::temp_dir().join(format!("prism-files-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let names: Vec<_> = (0..3).map(|n| into(&folder, "a.txt", &[n]).unwrap()).collect();
        let first = std::fs::read(folder.join("a.txt")).unwrap();
        std::fs::remove_dir_all(&folder).unwrap();
        assert_eq!((names, first), (vec!["a.txt".to_string(), "a (2).txt".into(), "a (3).txt".into()], vec![0]));
    }
}
