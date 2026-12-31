use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;

mod backup;
mod batch;
mod commands;
mod file_actions;
mod page_info;
mod secrets;

// ── Deep Links ────────────────────────────────────────────────────────────────

/// In `syncrohws://entity/task/1`, "entity" is the host of the URL, not part of
/// its path. The UI routes on both together: `/entity/task/1`.
fn deep_link_path(url: &tauri::Url) -> String {
    match url.host_str() {
        Some(host) if !host.is_empty() => format!("/{host}{}", url.path()),
        _ => url.path().to_string(),
    }
}

pub fn setup_deep_links(app: &AppHandle) {
    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            let path = deep_link_path(&url);
            let params: std::collections::HashMap<String, String> = url
                .query_pairs()
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();

            // Emit to all frontend windows
            if let Err(e) = handle.emit("deeplink://received", serde_json::json!({ "path": path, "params": params })) {
                eprintln!("[deep-link] failed to emit event: {e}");
            }

            println!("[deep-link] received: path={path}");
        }
    });
}

// ── App Setup ─────────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            // Before the UI can open a database: setup blocks its commands.
            let app_data = app.path().app_data_dir()?;
            backup::apply_pending_restore(&app_data, &app.package_info().version.to_string());

            // Register the custom URI scheme handler
            setup_deep_links(&app.handle().clone());

            #[cfg(debug_assertions)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    window.open_devtools();
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_active_window,
            page_info::fetch_page_info,
            file_actions::open_file,
            file_actions::save_file_as,
            commands::create_profile_folder,
            commands::get_profile_path,
            commands::create_workspace_folder,
            commands::get_workspace_path,
            commands::copy_workspace_data,
            commands::clear_profile_data,
            commands::delete_profile_folder,
            secrets::secret_set,
            secrets::secret_get,
            secrets::secret_delete,
            commands::stream_file_to_sqlite,
            batch::execute_batch,
            backup::create_backup,
            backup::list_backups,
            backup::restore_backup,
            backup::take_restore_result,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SyncroLWS");
}

#[cfg(test)]
mod tests {
    use super::deep_link_path;

    #[test]
    fn every_link_type_keeps_its_first_part() {
        for (link, path) in [
            ("syncrohws://entity/task/abc", "/entity/task/abc"),
            ("syncrohws://workspace/abc", "/workspace/abc"),
            ("syncrohws://share/token?x=1", "/share/token"),
            ("syncrohws:/entity/note/abc", "/entity/note/abc"),
        ] {
            assert_eq!(deep_link_path(&tauri::Url::parse(link).unwrap()), path);
        }
    }
}
