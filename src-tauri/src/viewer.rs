use super::*;
use std::{fs, io::Write, path::PathBuf};

const STALE: &str = "File or index changed. Refresh and review the changes again.";

fn work_path(dir: &Path, f: &str) -> Result<PathBuf, String> {
    let mut path = dir.canonicalize().map_err(|e| e.to_string())?;
    for part in Path::new(file(f)?).components() {
        if part.as_os_str().eq_ignore_ascii_case(".git") {
            return Err("Repository metadata is protected".into());
        }
        path.push(part);
        if fs::symlink_metadata(&path)
            .map_err(|e| e.to_string())?
            .is_symlink()
        {
            return Err("Cannot open symbolic links".into());
        }
    }
    if !path.is_file() {
        return Err("Expected a regular file".into());
    }
    Ok(path)
}

fn contents(dir: &Path, mode: &str, id: &str, f: &str) -> GitResult {
    let text = match (mode, id) {
        ("patch" | "blob", _) if !id.is_empty() => git(
            dir,
            &["cat-file", "blob", &format!("{}:{f}", hash(id)?)],
            None,
        )?,
        ("cached", "") => git(dir, &["cat-file", "blob", &format!(":0:{f}")], None)?,
        ("diff" | "untracked" | "blob", "") => {
            fs::read_to_string(work_path(dir, f)?).map_err(|e| e.to_string())?
        }
        _ => return Err("Invalid file source".into()),
    };
    if text.contains(['\0', '\u{fffd}']) {
        return Err("Binary or unsupported text encoding".into());
    }
    Ok(text)
}

fn patch(dir: &Path, mode: &str, id: &str, f: &str) -> GitResult {
    let relative = format!("./{f}");
    let mut cmd = match (mode, id) {
        ("patch" | "blob", _) if !id.is_empty() => vec![
            "show",
            "--format=",
            "--no-show-signature",
            "--diff-merges=first-parent",
            hash(id)?,
        ],
        ("cached", "") => vec!["diff", "--cached"],
        ("diff" | "blob", "") => vec!["diff"],
        ("untracked", "") => {
            work_path(dir, f)?;
            if !git(dir, &["ls-files", "-z", "--", f], None)?.is_empty() {
                return Err(STALE.into());
            }
            vec!["diff", "--no-index"]
        }
        _ => return Err("Invalid diff source".into()),
    };
    cmd.extend([
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--full-index",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--unified=3",
        "--",
    ]);
    if mode == "untracked" {
        cmd.extend(["/dev/null", &relative]);
        git(dir, &cmd, Some(1))
    } else {
        cmd.push(f);
        git(dir, &cmd, None)
    }
}

// Only use Git's own current output. Never pass a client-supplied patch to apply.
fn one_hunk(diff: &str, number: usize) -> GitResult {
    if diff.contains(['\u{fffd}', '\0'])
        || !diff.starts_with("diff --git ")
        || diff.contains("\ndiff --git ")
    {
        return Err("Expected a single UTF-8 file diff".into());
    }
    let mut starts = diff.match_indices("\n@@ -").map(|(i, _)| i + 1).peekable();
    let header = *starts.peek().ok_or("No text hunks")?;
    let start = starts.nth(number).ok_or("Unknown hunk")?;
    let end = starts.next().unwrap_or(diff.len());
    let mut result: String = diff[..header]
        .split_inclusive('\n')
        .filter(|l| !l.starts_with("old mode ") && !l.starts_with("new mode "))
        .collect();
    result.push_str(&diff[start..end]);
    Ok(result)
}

// The parent helper has no stdin channel. Use a pipe for apply and index blame.
fn pipe(dir: &Path, args: &[&str], text: &str) -> GitResult {
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x08000000);
    let mut child = cmd
        .current_dir(dir)
        .args(["--no-pager", "--literal-pathspecs"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "file:git:http:https:ssh")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let written = child.stdin.take().unwrap().write_all(text.as_bytes());
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    written.map_err(|e| e.to_string())?;
    String::from_utf8(output.stdout).map_err(|e| e.to_string())
}

fn save(dir: &Path, f: &str, before: &str, after: &str) -> GitResult {
    let path = work_path(dir, f)?;
    let meta = path.metadata().map_err(|e| e.to_string())?;
    if meta.permissions().readonly() || before.contains('\0') || after.contains('\0') {
        return Err("Cannot edit this file".into());
    }
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
        return Err("Cannot replace hard links".into());
    }
    if contents(dir, "diff", "", f)? != before {
        return Err(STALE.into());
    }
    let tmp = path.with_file_name(format!(".openkran-{}.tmp", std::process::id()));
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut out = options
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| e.to_string())?;
    let result = (|| -> GitResult {
        out.write_all(after.as_bytes())
            .and_then(|_| out.set_permissions(meta.permissions()))
            .and_then(|_| out.sync_all())
            .map_err(|e| e.to_string())?;
        drop(out);
        if contents(dir, "diff", "", f)? != before {
            return Err(STALE.into());
        }
        fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
        Ok(String::new())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

pub(super) fn run(dir: &Path, op: &str, args: &[&str]) -> GitResult {
    let f = file(args.first().copied().ok_or("Missing file")?)?;
    match (op, args) {
        ("v:external", [_]) => {
            let target = work_path(dir, f)?;
            #[cfg(target_os = "macos")]
            let mut cmd = {
                let mut c = Command::new("/usr/bin/open");
                c.args(["-a", "Visual Studio Code"]);
                c
            };
            #[cfg(windows)]
            let mut cmd = {
                let base = std::env::var_os("LOCALAPPDATA")
                    .ok_or("Missing local application directory")?;
                let installed = PathBuf::from(base).join("Programs/Microsoft VS Code/Code.exe");
                Command::new(if installed.is_file() {
                    installed
                } else {
                    PathBuf::from(
                        std::env::var_os("ProgramFiles").ok_or("Missing program directory")?,
                    )
                    .join("Microsoft VS Code/Code.exe")
                })
            };
            #[cfg(not(any(target_os = "macos", windows)))]
            let mut cmd = Command::new("code");
            let mut child = cmd
                .arg(target)
                .spawn()
                .map_err(|e| format!("Could not open VS Code: {e}"))?;
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            Ok(String::new())
        }
        ("v:diff", [_, mode, id]) => patch(dir, mode, id, f),
        ("v:file", [_, mode, id]) => contents(dir, mode, id, f),
        ("v:save", [_, before, after]) => save(dir, f, before, after),
        ("v:resolve", [_, before, after]) => {
            if git(dir, &["ls-files", "-u", "--", f], None)?.is_empty() {
                return Err(STALE.into());
            }
            if after
                .lines()
                .any(|l| l.starts_with("<<<<<<< ") || l.starts_with(">>>>>>> "))
            {
                return Err("Remove remaining conflict markers before staging.".into());
            }
            save(dir, f, before, after)?;
            git(dir, &["add", "--", f], None)
        }
        ("v:history", [_, id]) => {
            let mut cmd = vec![
                "log",
                "--follow",
                "--no-show-signature",
                "--no-decorate",
                "--format=%H%x00%an%x00%as%x00%s",
            ];
            if !id.is_empty() {
                cmd.push(hash(id)?)
            }
            cmd.extend(["--", f]);
            git(dir, &cmd, None)
        }
        ("v:blame", [_, mode, id]) => {
            let mut cmd = vec!["blame", "--line-porcelain", "--no-textconv"];
            if !id.is_empty() {
                cmd.push(hash(id)?)
            } else if *mode == "cached" {
                let text = contents(dir, mode, id, f)?;
                cmd.extend(["--contents", "-", "--", f]);
                return pipe(dir, &cmd, &text);
            } else {
                work_path(dir, f)?;
            }
            cmd.extend(["--", f]);
            git(dir, &cmd, None)
        }
        ("v:revert", [_, "patch", id, n, seen]) => {
            let current = patch(dir, "patch", id, f)?;
            let index = current.lines().nth(1).unwrap_or_default();
            if current != *seen
                || !index.starts_with("index ")
                || !(index.ends_with(" 100644") || index.ends_with(" 100755"))
            {
                return Err("Expected an unchanged patch for a modified regular file".into());
            }
            let part = one_hunk(&current, n.parse().map_err(|_| "Invalid hunk number")?)?;
            let committed = contents(dir, "patch", id, f)?;
            if !git(
                dir,
                &[
                    "--no-optional-locks",
                    "status",
                    "--porcelain",
                    "-z",
                    "--",
                    f,
                ],
                None,
            )?
            .is_empty()
                || contents(dir, "diff", "", f)? != committed
            {
                return Err("Revert requires a clean file matching the selected commit".into());
            }
            pipe(dir, &["apply", "--whitespace=nowarn", "--reverse"], &part)
        }
        ("v:stage" | "v:unstage" | "v:revert", [_, mode, n, seen]) => {
            let mut cmd = vec!["apply", "--whitespace=nowarn"];
            match (op, *mode) {
                ("v:stage", "diff" | "untracked") => cmd.push("--cached"),
                ("v:unstage", "cached") => cmd.extend(["--cached", "--reverse"]),
                ("v:revert", "diff") => cmd.push("--reverse"),
                _ => return Err("Invalid hunk action".into()),
            }
            let current = patch(dir, mode, "", f)?;
            if current != *seen {
                return Err(STALE.into());
            }
            let part = one_hunk(&current, n.parse().map_err(|_| "Invalid hunk number")?)?;
            pipe(dir, &cmd, &part)
        }
        _ => Err("Invalid viewer request".into()),
    }
}
