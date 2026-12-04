//! The desktop shell only hosts the web app; all diagram logic lives in TypeScript. File access
//! goes through the dialog and fs plugins, limited to files the user picks in a dialog and files
//! the app was asked to open (double-click on a `.mmd`, "Open with", drag onto the dock icon).

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, RunEvent, Runtime, State};
use tauri_plugin_fs::FsExt;

/// Files the app was asked to open before the page could listen for them. `handed_over` turns
/// true once the page has asked; later files are sent as `open-files` events instead.
#[derive(Default)]
struct LaunchFiles {
    paths: Vec<PathBuf>,
    handed_over: bool,
}

/// The page calls this once it is ready. An event emitted at startup would be lost, as the
/// webview has no listeners yet. Returns the files once; a second call gets an empty list.
#[tauri::command]
fn launch_files(state: State<'_, Mutex<LaunchFiles>>) -> Vec<String> {
    let mut launch = state.lock().unwrap();
    launch.handed_over = true;
    std::mem::take(&mut launch.paths)
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// Existing files named on the command line (Windows and Linux pass associated files this way).
/// `std::path::absolute` resolves paths typed in a shell without the `\?\` prefix that
/// `canonicalize` adds on Windows.
fn files_from_args() -> Vec<PathBuf> {
    std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .filter_map(|p| std::path::absolute(p).ok())
        .collect()
}

/// Lets the fs plugin read and write these files, as the dialog plugin does for picked files.
fn allow_files<R: Runtime>(app: &impl Manager<R>, paths: &[PathBuf]) {
    let scope = app.fs_scope();
    for path in paths {
        if let Err(e) = scope.allow_file(path) {
            eprintln!("cannot allow {}: {e}", path.display());
        }
    }
}

/// macOS delivers files to open as `file:` URLs, both at launch and while the app runs.
#[cfg(target_os = "macos")]
fn on_run_event(app: &AppHandle, event: RunEvent) {
    use tauri::Emitter;

    let RunEvent::Opened { urls } = event else {
        return;
    };
    let paths: Vec<PathBuf> = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
    if paths.is_empty() {
        return;
    }
    allow_files(app, &paths);
    let state = app.state::<Mutex<LaunchFiles>>();
    let mut launch = state.lock().unwrap();
    if launch.handed_over {
        let paths: Vec<String> = paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        if let Err(e) = app.emit("open-files", paths) {
            eprintln!("cannot send open-files: {e}");
        }
    } else {
        launch.paths.extend(paths);
    }
}

#[cfg(not(target_os = "macos"))]
fn on_run_event(_app: &AppHandle, _event: RunEvent) {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launch = LaunchFiles {
        paths: files_from_args(),
        ..Default::default()
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(Mutex::new(launch))
        .setup(|app| {
            let paths = app
                .state::<Mutex<LaunchFiles>>()
                .lock()
                .unwrap()
                .paths
                .clone();
            allow_files(app, &paths);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![launch_files])
        .build(tauri::generate_context!())
        .expect("error while building OpsDraw")
        .run(on_run_event);
}
