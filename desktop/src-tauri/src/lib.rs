//! Brisbane Sentinel desktop shell.
//!
//! Runs the bundled Node API server (`sentinel-node` sidecar + `resources/server/server.mjs`) on localhost,
//! shows a splash until it's healthy, then loads the app from it. The tray menu toggles Wi-Fi sharing
//! (binds the server to 0.0.0.0 so phones on the same network can open it) and checks for updates.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

const PREFERRED_PORT: u16 = 8787;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(180);
const MAIN: &str = "main";

#[derive(Default, Clone, Serialize, Deserialize)]
struct Settings {
    #[serde(default)]
    share_on_wifi: bool,
}

#[derive(Default)]
struct Server {
    child: Option<Child>,
    port: u16,
}

struct Tray {
    share: CheckMenuItem<Wry>,
    wifi: MenuItem<Wry>,
}

#[derive(Default)]
struct AppState {
    server: Mutex<Server>,
    settings: Mutex<Settings>,
    tray: Mutex<Option<Tray>>,
}

// ---------- settings ----------

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> Settings {
    settings_path(app)
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, s: &Settings) {
    if let Some(p) = settings_path(app) {
        let _ = p.parent().map(fs::create_dir_all);
        let _ = fs::write(p, serde_json::to_string_pretty(s).unwrap_or_default());
    }
}

// ---------- server process ----------

fn host_for(share: bool) -> &'static str {
    if share { "0.0.0.0" } else { "127.0.0.1" }
}

/// Prefer a stable port (keeps the browser origin — and thus saved layers/cases — the same across runs).
/// A port counts as free only if nothing answers on it and it can be bound on both loopback and all
/// interfaces (BSD sockets let a specific-address bind shadow an existing wildcard listener).
fn port_free(p: u16) -> bool {
    let probe = SocketAddr::from(([127, 0, 0, 1], p));
    TcpStream::connect_timeout(&probe, Duration::from_millis(200)).is_err()
        && TcpListener::bind(("127.0.0.1", p)).is_ok()
        && TcpListener::bind(("0.0.0.0", p)).is_ok()
}

fn pick_port(current: u16) -> u16 {
    for p in [current, PREFERRED_PORT] {
        if p != 0 && port_free(p) {
            return p;
        }
    }
    TcpListener::bind(("0.0.0.0", 0)).and_then(|l| l.local_addr()).map(|a| a.port()).unwrap_or(PREFERRED_PORT)
}

/// Node and Windows tooling dislike `\\?\` verbatim paths.
fn plain(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => p,
    }
}

fn node_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("no exe dir")?;
    Ok(plain(dir.join(format!("sentinel-node{}", std::env::consts::EXE_SUFFIX))))
}

fn log_path(app: &AppHandle) -> PathBuf {
    let dir = app.path().app_log_dir().unwrap_or_else(|_| std::env::temp_dir());
    let _ = fs::create_dir_all(&dir);
    dir.join("server.log")
}

/// Appends a timestamped line to `<log dir>/shell.log` (desktop-shell diagnostics, e.g. update checks).
fn shell_log(app: &AppHandle, msg: &str) {
    let path = log_path(app).with_file_name("shell.log");
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "[{ts}] {msg}");
    }
    eprintln!("[shell] {msg}");
}

fn spawn_server(app: &AppHandle, port: u16, share: bool) -> Result<Child, String> {
    let res = plain(app.path().resource_dir().map_err(|e| e.to_string())?);
    let data = plain(app.path().app_data_dir().map_err(|e| e.to_string())?);
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let server_dir = res.join("server");
    let script = server_dir.join("server.mjs");
    if !script.exists() {
        return Err(format!("bundled server not found at {}", script.display()));
    }
    let log = File::create(log_path(app)).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(node_path()?);
    cmd.arg(&script)
        .current_dir(&data)
        .env("PORT", port.to_string())
        .env("HOST", host_for(share))
        .env("DATA_DIR", &data)
        .env("WEB_DIST", res.join("web"))
        .env("SENTINEL_ROOT", &server_dir)
        .env("GTFS_BUILD_SCRIPT", server_dir.join("gtfs-build.mjs"))
        .env("SENTINEL_PARENT_WATCH", "1")
        .env("LOG_LEVEL", "warn")
        .env("NODE_ENV", "production")
        .stdin(Stdio::piped())
        .stdout(log.try_clone().map_err(|e| e.to_string())?)
        .stderr(log);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn().map_err(|e| format!("failed to start server: {e}"))
}

fn healthy(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    if s.write_all(b"GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").is_err() {
        return false;
    }
    let mut buf = [0u8; 64];
    let n = s.read(&mut buf).unwrap_or(0);
    String::from_utf8_lossy(&buf[..n]).starts_with("HTTP/1.1 200")
}

fn stop_server(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut srv = state.server.lock().unwrap();
    if let Some(mut child) = srv.child.take() {
        drop(child.stdin.take()); // parent-watch: server exits gracefully when its stdin closes
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn splash_status(app: &AppHandle, text: &str, error: bool) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.eval(format!("window.__status && window.__status({}, {error})", serde_json::to_string(text).unwrap()));
    }
}

/// (Re)start the server and point the main window at it. Runs on a background thread.
fn start_and_load(app: AppHandle) {
    thread::spawn(move || {
        stop_server(&app);
        let share = app.state::<AppState>().settings.lock().unwrap().share_on_wifi;
        let prev = app.state::<AppState>().server.lock().unwrap().port;
        let port = pick_port(prev);
        let child = match spawn_server(&app, port, share) {
            Ok(c) => c,
            Err(e) => return splash_status(&app, &e, true),
        };
        {
            let state = app.state::<AppState>();
            let mut srv = state.server.lock().unwrap();
            srv.child = Some(child);
            srv.port = port;
        }
        update_tray(&app);
        splash_status(&app, "Starting local server…", false);
        let started = Instant::now();
        loop {
            if healthy(port) {
                break;
            }
            let exited = app.state::<AppState>().server.lock().unwrap().child.as_mut().map(|c| matches!(c.try_wait(), Ok(Some(_))));
            if exited != Some(false) || started.elapsed() > STARTUP_TIMEOUT {
                let msg = format!("The local server failed to start.\nLog: {}", log_path(&app).display());
                return splash_status(&app, &msg, true);
            }
            thread::sleep(Duration::from_millis(250));
        }
        if let (Some(w), Ok(url)) = (app.get_webview_window(MAIN), Url::parse(&format!("http://127.0.0.1:{port}/"))) {
            let _ = w.navigate(url);
        }
    });
}

// ---------- tray ----------

fn lan_url(port: u16) -> Option<String> {
    local_ip_address::local_ip().ok().map(|ip| format!("http://{ip}:{port}"))
}

fn update_tray(app: &AppHandle) {
    let state = app.state::<AppState>();
    let share = state.settings.lock().unwrap().share_on_wifi;
    let port = state.server.lock().unwrap().port;
    let tray = state.tray.lock().unwrap();
    if let Some(t) = tray.as_ref() {
        let _ = t.share.set_checked(share);
        let text = match (share, lan_url(port)) {
            (true, Some(u)) => format!("Wi-Fi address: {u}"),
            (true, None) => "Wi-Fi address: no network".into(),
            (false, _) => "Wi-Fi sharing is off".into(),
        };
        let _ = t.wifi.set_text(text);
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Brisbane Sentinel", true, None::<&str>)?;
    let share = CheckMenuItem::with_id(app, "share", "Share on Wi-Fi", true, false, None::<&str>)?;
    let wifi = MenuItem::with_id(app, "wifi", "Wi-Fi sharing is off", false, None::<&str>)?;
    let browser = MenuItem::with_id(app, "browser", "Open in Web Browser", true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "updates", "Check for Updates…", true, None::<&str>)?;
    let logs = MenuItem::with_id(app, "logs", "Show Server Log", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Brisbane Sentinel", true, None::<&str>)?;
    let sep = || PredefinedMenuItem::separator(app);
    let menu = Menu::with_items(app, &[&open, &sep()?, &share, &wifi, &browser, &sep()?, &updates, &logs, &sep()?, &quit])?;
    *app.state::<AppState>().tray.lock().unwrap() = Some(Tray { share, wifi });

    let mut tray = TrayIconBuilder::with_id("main").tooltip("Brisbane Sentinel").menu(&menu).show_menu_on_left_click(true);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.on_menu_event(|app, event| match event.id().as_ref() {
        "open" => show_main(app),
        "share" => toggle_share(app),
        "browser" => {
            let port = app.state::<AppState>().server.lock().unwrap().port;
            let _ = app.opener().open_url(format!("http://127.0.0.1:{port}/"), None::<&str>);
        }
        "updates" => check_updates(app.clone(), true),
        "logs" => {
            let _ = app.opener().reveal_item_in_dir(log_path(app));
        }
        "quit" => app.exit(0),
        _ => {}
    })
    .build(app)?;
    Ok(())
}

fn toggle_share(app: &AppHandle) {
    let share = {
        let state = app.state::<AppState>();
        let mut s = state.settings.lock().unwrap();
        s.share_on_wifi = !s.share_on_wifi;
        save_settings(app, &s);
        s.share_on_wifi
    };
    update_tray(app);
    splash_status(app, "Restarting local server…", false);
    start_and_load(app.clone());
    if share {
        let port = app.state::<AppState>().server.lock().unwrap().port;
        let msg = match lan_url(port) {
            Some(u) => format!("Other devices on your Wi-Fi can now open:\n\n{u}\n\nThe app keeps running in the tray while sharing, even if you close the window."),
            None => "Sharing is on, but this computer doesn't seem to be on a network.".into(),
        };
        app.dialog().message(msg).title("Sharing on Wi-Fi").kind(MessageDialogKind::Info).show(|_| {});
    }
}

// ---------- updates ----------

fn check_updates(app: AppHandle, interactive: bool) {
    tauri::async_runtime::spawn(async move {
        let result = async {
            let Some(update) = app.updater()?.check().await? else { return Ok::<_, tauri_plugin_updater::Error>(None) };
            Ok(Some(update))
        }
        .await;
        match &result {
            Ok(Some(u)) => shell_log(&app, &format!("update check: {} available (current {})", u.version, u.current_version)),
            Ok(None) => shell_log(&app, "update check: up to date"),
            Err(e) => shell_log(&app, &format!("update check failed: {e}")),
        }
        match result {
            Ok(Some(update)) => {
                let body = update.body.clone().unwrap_or_default();
                let msg = format!(
                    "Brisbane Sentinel {} is available (you have {}).\n\n{}",
                    update.version,
                    update.current_version,
                    body.chars().take(600).collect::<String>()
                );
                let app2 = app.clone();
                let install = tauri::async_runtime::spawn_blocking(move || {
                    app2.dialog()
                        .message(msg)
                        .title("Update available")
                        .buttons(MessageDialogButtons::OkCancelCustom("Install and Restart".into(), "Later".into()))
                        .blocking_show()
                })
                .await
                .unwrap_or(false);
                shell_log(&app, &format!("update prompt answered: install={install}"));
                if !install {
                    return;
                }
                match update.download(|_, _| {}, || {}).await {
                    Ok(bytes) => {
                        stop_server(&app); // Windows can't replace sentinel-node.exe while it's running
                        if let Err(e) = update.install(bytes) {
                            error_dialog(&app, &format!("Couldn't install the update: {e}"));
                            start_and_load(app.clone());
                            return;
                        }
                        app.restart();
                    }
                    Err(e) => error_dialog(&app, &format!("Couldn't download the update: {e}")),
                }
            }
            Ok(None) if interactive => {
                let v = app.package_info().version.to_string();
                app.dialog().message(format!("You're on the latest version ({v}).")).title("No updates").show(|_| {});
            }
            Err(e) if interactive => error_dialog(&app, &format!("Couldn't check for updates: {e}")),
            _ => {}
        }
    });
}

fn error_dialog(app: &AppHandle, msg: &str) {
    app.dialog().message(msg).title("Brisbane Sentinel").kind(MessageDialogKind::Error).show(|_| {});
}

// ---------- window ----------

fn is_internal(url: &Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "blob" | "data" => true,
        "http" | "https" => matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "tauri.localhost")),
        _ => false,
    }
}

fn downloads_target(app: &AppHandle, url: &Url, proposed: &Path) -> PathBuf {
    let dir = app.path().download_dir().unwrap_or_else(|_| std::env::temp_dir());
    let name = proposed
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .or_else(|| url.path_segments().and_then(|mut s| s.next_back().map(str::to_owned)).filter(|n| !n.is_empty()))
        .unwrap_or_else(|| "download".into());
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) => (s.to_owned(), format!(".{e}")),
        None => (name.clone(), String::new()),
    };
    let mut path = dir.join(&name);
    let mut i = 1;
    while path.exists() {
        path = dir.join(format!("{stem} ({i}){ext}"));
        i += 1;
    }
    path
}

fn create_main_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let nav = app.clone();
    let popup = app.clone();
    let dl = app.clone();
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Brisbane Sentinel")
        .inner_size(1440.0, 900.0)
        .min_inner_size(1024.0, 640.0)
        .background_color(tauri::window::Color(7, 10, 14, 255))
        .on_navigation(move |url| {
            if is_internal(url) {
                return true;
            }
            let _ = nav.opener().open_url(url.as_str(), None::<&str>);
            false
        })
        .on_new_window(move |url, _| {
            if !matches!(url.scheme(), "about" | "blob") {
                let _ = popup.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| {
            if let DownloadEvent::Requested { url, destination } = event {
                *destination = downloads_target(&dl, &url, destination);
            }
            true
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            *app.state::<AppState>().settings.lock().unwrap() = load_settings(&handle);
            create_main_window(&handle)?;
            build_tray(&handle)?;
            start_and_load(handle.clone());
            // Quietly check for updates shortly after launch.
            let h = handle.clone();
            thread::spawn(move || {
                thread::sleep(Duration::from_secs(15));
                check_updates(h, false);
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // While sharing on Wi-Fi, closing the window keeps the server running in the tray.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if app.state::<AppState>().settings.lock().unwrap().share_on_wifi {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Brisbane Sentinel");

    app.run(|app, event| match event {
        RunEvent::Exit => stop_server(app),
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        _ => {}
    });
}
