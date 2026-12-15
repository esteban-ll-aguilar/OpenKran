use super::*;
use std::sync::atomic::{AtomicU32, Ordering};

struct Scratch(std::path::PathBuf);
impl Scratch {
    fn create() -> Result<Self, String> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        for _ in 0..32 {
            let p = std::env::temp_dir().join(format!(
                "openkran-compare-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let mut builder = std::fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.create(&p) {
                Ok(()) => return Ok(Self(p)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.to_string()),
            }
        }
        Err("Could not create temporary Git object directory".into())
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) fn compare(dir: &Path, source: &str, target: &str) -> GitResult {
    let (source, target) = (hash(source)?, hash(target)?);
    let range = format!("{target}...{source}");
    let counts = git(dir, &["rev-list", "--left-right", "--count", &range], None)?;
    let mut parts = counts
        .split_ascii_whitespace()
        .filter_map(|v| v.parse::<u64>().ok());
    let behind = parts.next().ok_or("Could not read target history")?;
    let ahead = parts.next().ok_or("Could not read source history")?;
    let result = if ahead == 0 {
        "included"
    } else if behind == 0 {
        "clean"
    } else {
        // A preview must not invoke a repository's custom merge programs.
        let drivers = git(
            dir,
            &[
                "config",
                "--name-only",
                "--get-regexp",
                r"^merge\..*\.driver$",
            ],
            Some(1),
        )?;
        if !drivers.is_empty() {
            "custom-driver"
        } else {
            preview(dir, source, target)?
        }
    };
    Ok(format!("{result}\t{ahead}\t{behind}"))
}

fn preview(dir: &Path, source: &str, target: &str) -> Result<&'static str, String> {
    let original = git(
        dir,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "objects",
        ],
        None,
    )?;
    let objects = original.trim_end_matches(['\r', '\n']);
    if objects.contains(['\r', '\n']) {
        return Err("Unsupported Git objects path".into());
    }
    let tmp = Scratch::create()?;
    std::fs::create_dir(tmp.0.join("info")).map_err(|e| e.to_string())?;
    std::fs::write(tmp.0.join("info/alternates"), [objects, "\n"].concat())
        .map_err(|e| e.to_string())?;
    // merge-tree may write trees/blobs. Keep those outside the real repository.
    let status = Command::new("git")
        .current_dir(dir)
        .args([
            "--no-optional-locks",
            "merge-tree",
            "--write-tree",
            "--quiet",
            target,
            source,
        ])
        .env("GIT_OBJECT_DIRECTORY", &tmp.0)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| e.to_string())?;
    Ok(match status.code() {
        Some(0) => "clean",
        Some(1) => "conflict",
        _ => "unknown",
    })
}
