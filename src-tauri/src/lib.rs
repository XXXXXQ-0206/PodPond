use std::io::{BufRead, Write};
use std::thread;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

fn emit(message: &'static str) {
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{message}");
    let _ = stdout.flush();
}

fn is_host_shutdown_message(line: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(line)
        .is_ok_and(|message| message["type"] == "host.shutdown")
}

fn tray_menu_event_payload(menu_id: &str) -> Option<&'static str> {
    match menu_id {
        "show" => Some(r#"{"type":"tray.show"}"#),
        "quit" => Some(r#"{"type":"tray.quit"}"#),
        _ => None,
    }
}

fn listen_for_host_shutdown(app: AppHandle) {
    thread::Builder::new()
        .name("host-shutdown-listener".into())
        .spawn(move || {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines() {
                let Ok(line) = line else {
                    break;
                };

                if is_host_shutdown_message(&line) {
                    app.exit(0);
                    return;
                }
            }

            // EOF means the Electron parent exited or closed the protocol pipe.
            app.exit(0);
        })
        .expect("failed to start host shutdown listener");
}

fn install_tray(app: &mut tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "打开 PodPond", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &separator, &quit])?;

    let icon = tauri::image::Image::from_app_icon_resource(32)?;
    let tray = TrayIconBuilder::with_id("podpond-tray")
        .tooltip("PodPond")
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            if let Some(payload) = tray_menu_event_payload(event.id().as_ref()) {
                emit(payload);
                if event.id().as_ref() == "quit" {
                    app.exit(0);
                }
            }
        })
        .on_tray_icon_event(|_, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                emit(r#"{"type":"tray.toggle"}"#);
            }
        })
        .build(app)?;

    // Keep the handle alive for the full process lifetime. Dropping a tray icon
    // removes it from the notification area.
    app.manage(tray);
    emit(r#"{"type":"tray.ready"}"#);
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            listen_for_host_shutdown(app.handle().clone());
            install_tray(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run PodPond tray sidecar");
}

#[cfg(test)]
mod tests {
    use super::{is_host_shutdown_message, tray_menu_event_payload};

    #[test]
    fn detects_valid_host_shutdown_messages() {
        assert!(is_host_shutdown_message(r#"{"type":"host.shutdown"}"#));
        assert!(is_host_shutdown_message(r#" {"type": "host.shutdown", "ts": 123} "#));
        assert!(!is_host_shutdown_message(r#"{"type":"tray.ready"}"#));
        assert!(!is_host_shutdown_message("not json"));
    }

    #[test]
    fn maps_tray_menu_events_safely() {
        assert_eq!(tray_menu_event_payload("show"), Some(r#"{"type":"tray.show"}"#));
        assert_eq!(tray_menu_event_payload("quit"), Some(r#"{"type":"tray.quit"}"#));
        assert_eq!(tray_menu_event_payload("unknown"), None);
    }
}
