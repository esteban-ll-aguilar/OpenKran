use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

#[derive(Default)]
pub struct Monitor(Mutex<Option<(String, RecommendedWatcher, Arc<AtomicBool>)>>);

fn subscribe(path: &str, flag: Arc<AtomicBool>) -> notify::Result<RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if let Ok(e) = event {
            if e.kind.is_access() || e.paths.iter().all(|p| p.ends_with(".git/index.lock")) {
                return;
            }
        }
        flag.store(true, Ordering::Release);
    })?;
    watcher.watch(path.as_ref(), RecursiveMode::Recursive)?;
    Ok(watcher)
}

#[tauri::command]
pub async fn dirty(path: String, state: tauri::State<'_, Monitor>) -> Result<bool, String> {
    {
        let mut current = state.0.lock().unwrap();
        if path.is_empty() {
            *current = None;
            return Ok(false);
        }
        if let Some((root, _, flag)) = current.as_ref() {
            if *root == path {
                return Ok(flag.swap(false, Ordering::AcqRel));
            }
        }
    }
    let entry = tauri::async_runtime::spawn_blocking(move || {
        let flag = Arc::new(AtomicBool::new(false));
        subscribe(&path, flag.clone()).map(|w| (path, w, flag))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    *state.0.lock().unwrap() = Some(entry);
    Ok(true)
}

#[test]
fn observes_external_write() {
    let dir = std::env::temp_dir().join(format!("openkran-monitor-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let flag = Arc::new(AtomicBool::new(false));
    let _watcher = subscribe(dir.to_str().unwrap(), flag.clone()).unwrap();
    let file = dir.join("example.txt");
    std::fs::write(&file, "test").unwrap();
    for _ in 0..500 {
        if flag.load(Ordering::Acquire) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    drop(_watcher);
    std::fs::remove_file(file).unwrap();
    std::fs::remove_dir(dir).unwrap();
    assert!(flag.load(Ordering::Acquire));
}
