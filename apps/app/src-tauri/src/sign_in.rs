//! Signing in happens in the person's own browser, where their password manager and their Nostr signer are, and Prism never sees a password.
//! The hub sends that browser back to this device: `http://127.0.0.1:<port>/callback`, the one kind of address every hub takes from an app
//! (RFC 8252 §7.3; the hub refuses schemes of an app's own). It is listened to only while a sign-in is open. The code it carries is of no use to
//! another program without the page's PKCE verifier, and an answer with another `state` is not this sign-in's.

use std::{sync::Mutex, time::Duration};

use tauri::{AppHandle, Runtime, State, Url};
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
};

const LONGEST: Duration = Duration::from_secs(15 * 60);

/// The one sign-in that may be open: its way back, and then what ends the waiting.
#[derive(Default)]
pub struct Waiting(Mutex<Option<Open>>);
enum Open {
    Bound(TcpListener),
    Asked(#[allow(dead_code)] oneshot::Sender<()>), // dropped: stop
}
impl Waiting {
    fn put(&self, now: Option<Open>) -> Option<Open> {
        std::mem::replace(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()), now)
    }
    /// The way back this page names, and word of when to stop. None, and nothing changes, if it is not the one that is open.
    fn ask(&self, page: &Url) -> Option<(TcpListener, oneshot::Receiver<()>)> {
        let port = page.query_pairs().find(|(k, _)| k == "redirect_uri").and_then(|(_, to)| Url::parse(&to).ok()?.port())?;
        let mut now = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !matches!(&*now, Some(Open::Bound(door)) if door.local_addr().is_ok_and(|at| at.port() == port)) {
            return None;
        }
        let (stop, stopped) = oneshot::channel();
        match now.replace(Open::Asked(stop)) {
            Some(Open::Bound(door)) => Some((door, stopped)),
            _ => None,
        }
    }
}

/// Where the hub is to send the browser back to. An earlier sign-in still waiting is over.
#[tauri::command]
pub async fn way_back(waiting: State<'_, Waiting>) -> Result<String, String> {
    let no = |e: std::io::Error| format!("This device has no way back from the browser ({e}).");
    let door = TcpListener::bind(("127.0.0.1", 0)).await.map_err(no)?;
    let port = door.local_addr().map_err(no)?.port();
    waiting.put(Some(Open::Bound(door)));
    Ok(format!("http://127.0.0.1:{port}/callback"))
}

#[tauri::command]
pub fn stop_waiting(waiting: State<'_, Waiting>) {
    waiting.put(None);
}

/// Open the hub's page in the browser and wait for its answer: the query it came back with, or nothing if the person stopped waiting.
#[tauri::command]
pub async fn through_browser<R: Runtime>(app: AppHandle<R>, waiting: State<'_, Waiting>, url: String, state: String) -> Result<Option<String>, String> {
    let page = Url::parse(&url).ok().filter(may_open).ok_or("Prism opens a hub over https only, or one on this device.")?;
    let Some((door, stopped)) = waiting.ask(&page) else { return Ok(None) }; // stopped, or another sign-in begun, before the browser was opened
    app.opener().open_url(page.as_str(), None::<&str>).map_err(|e| format!("Your browser did not open ({e})."))?;
    let back = tokio::select! {
        back = answered(door, &state) => Some(back),
        _ = stopped => None,
        _ = tokio::time::sleep(LONGEST) => return Err("The hub did not send your browser back. Try again.".into()),
    };
    if back.is_some() {
        crate::come_forward(&app);
    }
    Ok(back)
}

fn may_open(url: &Url) -> bool {
    let here = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    url.username().is_empty() && url.password().is_none() && (url.scheme() == "https" || (url.scheme() == "http" && here))
}

/// The first visit to `/callback` that carries this sign-in's state. Each visitor has a task of their own: a browser may open a connection early and
/// say nothing on it.
async fn answered(door: TcpListener, state: &str) -> String {
    let (tell, mut told) = tokio::sync::mpsc::channel(1);
    let mut visits = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            came = door.accept() => match came {
                Ok((stream, _)) => { visits.spawn(visit(stream, state.to_owned(), tell.clone())); }
                Err(_) => tokio::time::sleep(Duration::from_millis(200)).await, // out of files, say: not a loop that burns
            },
            Some(query) = told.recv() => {
                visits.detach_all(); // whoever is being answered still gets their page
                return query;
            }
            Some(_) = visits.join_next() => {}
        }
    }
}

async fn visit(mut stream: TcpStream, state: String, tell: tokio::sync::mpsc::Sender<String>) {
    let mut asked = Vec::new();
    let read = async {
        let mut part = [0; 2048];
        while !asked.windows(4).any(|w| w == b"\r\n\r\n") {
            match stream.read(&mut part).await {
                Ok(n) if n > 0 && asked.len() < 16_384 => asked.extend_from_slice(&part[..n]),
                _ => return false,
            }
        }
        true
    };
    if !tokio::time::timeout(Duration::from_secs(10), read).await.unwrap_or(false) {
        return;
    }
    let (status, words, query) = answer(&String::from_utf8_lossy(&asked), &state);
    let page = format!("<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content=\"width=device-width\"><title>Prism</title><body style=\"font:18px/1.5 system-ui,sans-serif;margin:3em auto;max-width:28em;padding:0 1em\"><p>{words}</p>");
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n", page.len());
    // Told first: the page in the browser is only a courtesy, and may never be fetched to its end.
    if let Some(query) = query {
        let _ = tell.send(query).await;
    }
    let _ = stream.write_all([head, page].concat().as_bytes()).await;
    let _ = stream.shutdown().await;
}

/// What a visitor is told, and the query if it is this sign-in's answer.
fn answer(request: &str, state: &str) -> (&'static str, &'static str, Option<String>) {
    let target = request.lines().next().and_then(|l| l.strip_prefix("GET ")).and_then(|l| l.split(' ').next()).unwrap_or_default();
    let Some(url) = target.starts_with("/callback").then(|| Url::parse(&format!("http://127.0.0.1{target}")).ok()).flatten().filter(|u| u.path() == "/callback") else {
        return ("404 Not Found", "Nothing is here.", None);
    };
    let has = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if state.is_empty() || has("state").as_deref() != Some(state) || !(has("code").is_some() || has("error").is_some()) {
        return ("400 Bad Request", "This is not the sign-in Prism is waiting for. Go back to Prism and connect again.", None);
    }
    let words = if has("error").is_some() { "Prism was not connected. You can close this page and go back to Prism." } else { "Done here. You can close this page and go back to Prism." };
    ("200 OK", words, url.query().map(str::to_owned))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_this_sign_in_s_answer_counts() {
        let get = |target: &str| answer(&format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"), "mine");
        assert_eq!(get("/callback?code=a%20b&state=mine").2.as_deref(), Some("code=a%20b&state=mine"));
        assert_eq!(get("/callback?error=access_denied&state=mine").2.as_deref(), Some("error=access_denied&state=mine"));
        for no in ["/callback?code=x&state=other", "/callback?code=x", "/callback?state=mine", "/callback", "/", "/callbacks?code=x&state=mine", "/favicon.ico"] {
            assert_eq!(get(no).2, None, "{no}");
        }
        assert_eq!(answer("POST /callback?code=x&state=mine HTTP/1.1\r\n\r\n", "mine").2, None);
        assert_eq!(answer("GET /callback?code=x&state= HTTP/1.1\r\n\r\n", "").2, None);
        assert_eq!(answer("", "mine").2, None);
    }

    #[test]
    fn only_a_hub_over_https_or_on_this_device_is_opened() {
        let may = |a: &str| may_open(&Url::parse(a).unwrap());
        assert!(may("https://hub.example/oauth/authorize?a=b") && may("http://127.0.0.1:1939/oauth/authorize"));
        for no in ["http://hub.example/", "file:///etc/passwd", "https://me:pw@hub.example/", "javascript:alert(1)", "http://localhost.example/"] {
            assert!(!may(no), "{no}");
        }
    }

    /// Two presses: the first one's page doesn't get the second one's way back, nor end it.
    #[tokio::test]
    async fn a_page_gets_its_own_way_back() {
        let door = || async { TcpListener::bind(("127.0.0.1", 0)).await.unwrap() };
        let page = |d: &TcpListener| Url::parse(&format!("https://hub.example/a?redirect_uri=http%3A%2F%2F127.0.0.1%3A{}%2Fcallback", d.local_addr().unwrap().port())).unwrap();
        let (waiting, first, second) = (Waiting::default(), door().await, door().await);
        let (one, two) = (page(&first), page(&second));
        waiting.put(Some(Open::Bound(first)));
        waiting.put(Some(Open::Bound(second)));
        assert!(waiting.ask(&one).is_none());
        let (_door, mut stopped) = waiting.ask(&two).expect("the second is open");
        assert!(waiting.ask(&two).is_none(), "once");
        assert!(stopped.try_recv() == Err(oneshot::error::TryRecvError::Empty), "and it still waits");
    }

    /// Over a real socket: a silent connection and a stranger's answer hold up nothing, and the right one ends the waiting.
    #[tokio::test]
    async fn the_browser_comes_back() {
        let door = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let at = door.local_addr().unwrap();
        let waiting = tokio::spawn(async move { answered(door, "mine").await });
        let _silent = TcpStream::connect(at).await.unwrap();
        let ask = |target: &'static str| async move {
            let mut s = TcpStream::connect(at).await.unwrap();
            s.write_all(format!("GET {target} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes()).await.unwrap();
            let mut said = String::new();
            s.read_to_string(&mut said).await.unwrap();
            said
        };
        assert!(ask("/callback?code=x&state=other").await.starts_with("HTTP/1.1 400"));
        assert!(!waiting.is_finished());
        assert!(ask("/callback?code=x&state=mine").await.contains("go back to Prism"));
        assert_eq!(waiting.await.unwrap(), "code=x&state=mine");
        assert!(TcpStream::connect(at).await.is_err(), "nobody listens any more");
    }
}
