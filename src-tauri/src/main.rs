#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
mod git;
mod monitor;

#[tauri::command]
fn terminal(path: String) -> Result<(), String> {
    let root = git::run(&path, "root", &[])?;
    let root = root.trim_end_matches(['\r', '\n']);
    #[cfg(target_os = "macos")]
    let choices: &[(&str, &[&str])] = &[("/usr/bin/open", &["-a", "Terminal", root])];
    #[cfg(windows)]
    let choices: &[(&str, &[&str])] = &[("wt.exe", &["-d", root]), ("cmd.exe", &["/D"])];
    #[cfg(not(any(windows, target_os = "macos")))]
    let choices: &[(&str, &[&str])] = &[
        ("xdg-terminal-exec", &[]),
        ("kitty", &[]),
        ("alacritty", &[]),
        ("konsole", &[]),
        ("gnome-terminal", &[]),
        ("xterm", &[]),
    ];
    for (program, args) in choices {
        let mut cmd = std::process::Command::new(program);
        #[cfg(windows)]
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x10);
        if let Ok(mut child) = cmd.args(*args).current_dir(root).spawn() {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(());
        }
    }
    Err("No compatible terminal found".into())
}

#[tauri::command]
async fn run(path: String, op: String, args: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git::run(&path, &op, &args))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn folder() -> Option<String> {
    rfd::AsyncFileDialog::new()
        .pick_folder()
        .await?
        .path()
        .to_str()
        .map(String::from)
}

fn main() {
    tauri::Builder::default()
        .manage(monitor::Monitor::default())
        .invoke_handler(tauri::generate_handler![
            run,
            folder,
            terminal,
            monitor::dirty
        ])
        .run(tauri::generate_context!())
        .expect("Error al abrir OpenKran");
}
