mod git;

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
        .invoke_handler(tauri::generate_handler![run, folder])
        .run(tauri::generate_context!())
        .expect("Error al abrir OpenKran");
}
