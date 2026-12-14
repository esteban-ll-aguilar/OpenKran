use super::*;
use std::{fs, io, path::PathBuf};

fn metadata(dir: &Path) -> Result<PathBuf, String> {
    let path = git(dir, &["rev-parse", "--absolute-git-dir"], None)?;
    Ok(PathBuf::from(path.trim_end_matches(['\n', '\r'])))
}

// Called by Git in a fresh process. The only command strings configured below
// are fixed. Neither commit subjects nor user messages become shell input.
pub(crate) fn editor_entry() {
    let mut args = std::env::args_os().skip(1);
    let Some(kind) = args.next() else { return };
    if kind != "--openkran-todo" && kind != "--openkran-message" {
        return;
    }
    let result = (|| -> io::Result<()> {
        let target =
            PathBuf::from(args.next().ok_or(io::ErrorKind::InvalidInput)?).canonicalize()?;
        let meta =
            PathBuf::from(std::env::var_os("OPENKRAN_RB_DIR").ok_or(io::ErrorKind::InvalidInput)?)
                .canonicalize()?;
        let active = meta.join("rebase-merge");
        let plan = active.join("openkran-plan");
        if kind == "--openkran-todo" {
            if target != active.join("git-rebase-todo") {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let source = PathBuf::from(
                std::env::var_os("OPENKRAN_RB_PLAN").ok_or(io::ErrorKind::InvalidInput)?,
            );
            let todo = fs::read(source.join("todo"))?;
            fs::rename(source, &plan)?;
            fs::write(target, todo)?;
        } else {
            if target != meta.join("COMMIT_EDITMSG") {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let done = fs::read_to_string(active.join("done"))?;
            let mut fields = done.lines().last().unwrap_or("").split_ascii_whitespace();
            if matches!(fields.next(), Some("reword" | "r")) {
                let id = fields.next().ok_or(io::ErrorKind::InvalidInput)?;
                if id.len() < 4 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(io::ErrorKind::InvalidInput.into());
                }
                let message = fs::read(plan.join(id))?;
                fs::write(target, message)?;
            }
        }
        Ok(())
    })();
    if let Err(e) = result {
        eprintln!("OpenKran editor: {e}");
        std::process::exit(1)
    }
    std::process::exit(0)
}

fn execute(dir: &Path, meta: &Path, args: &[&str], plan: Option<&Path>) -> GitResult {
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x08000000);
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    cmd.current_dir(dir)
        .args([
            "--no-pager",
            "-c",
            "rebase.abbreviateCommands=false",
            "-c",
            "commit.cleanup=strip",
            "rebase",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("OPENKRAN_RB_DIR", meta)
        .env("OPENKRAN_RB_EXE", exe)
        .env("GIT_EDITOR", r#""$OPENKRAN_RB_EXE" --openkran-message"#)
        .stdin(Stdio::null());
    if let Some(plan) = plan {
        cmd.env("OPENKRAN_RB_PLAN", plan).env(
            "GIT_SEQUENCE_EDITOR",
            r#""$OPENKRAN_RB_EXE" --openkran-todo"#,
        );
    }
    let output = cmd.output().map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        Err(format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        ))
    }
}
pub(super) fn resume(dir: &Path) -> Result<Option<String>, String> {
    let meta = metadata(dir)?;
    if meta.join("rebase-merge/openkran-plan").is_dir() {
        return execute(dir, &meta, &["--continue"], None).map(Some);
    }
    Ok(None)
}

fn validate(ids: &[&str], params: &[&str]) -> Result<String, String> {
    let mut remaining = ids
        .iter()
        .copied()
        .collect::<std::collections::HashSet<_>>();
    if params.len() != 3 * ids.len() {
        return Err("The plan is missing commits.".into());
    }
    let mut todo = String::new();
    let mut kept = false;
    for triple in params.chunks_exact(3) {
        let (action, id, message) = (triple[0], triple[1], triple[2]);
        if !remaining.remove(id) {
            return Err("Unknown or duplicate commit.".into());
        }
        match action{
            "drop"=>{},
            "pick"=>kept=true,
            "reword" if !message.trim().is_empty()=>kept=true,
            "squash" if kept=>{},
            _=>return Err("Choose a valid action. Squash requires a preceding commit and Reword requires a message.".into())
        }
        todo.push_str(&format!("{action} {id}\n"));
    }
    if !kept {
        return Err("Keep at least one commit.".into());
    }
    Ok(todo)
}

pub(super) fn run(dir: &Path, op: &str, args: &[&str]) -> GitResult {
    let [base, head, branch, rest @ ..] = args else {
        return Err("Missing rebase parameters".into());
    };
    let base = hash(base)?;
    let head = hash(head)?;
    let cmd = |a: &[&str]| git(dir, a, None);
    if branch.is_empty()
        || cmd(&["branch", "--show-current"])?.trim() != *branch
        || cmd(&["rev-parse", "HEAD"])?.trim() != head
        || cmd(&["rev-parse", "--verify", &format!("{base}^{{commit}}")])?.trim() != base
    {
        return Err("Checkout changed. Reopen Interactive Rebase.".into());
    }
    menu::clean(dir)?;
    if !cmd(&["status", "--porcelain", "--untracked-files=normal"])?.is_empty() {
        return Err("Stash untracked files before rebasing.".into());
    }
    cmd(&["merge-base", head, base]).map_err(|_| "The branches have no common ancestor.")?;
    let range = format!("{base}..{head}");
    if !cmd(&["rev-list", "--merges", "-1", &range])?.is_empty() {
        return Err("Interactive rebase requires a linear source range.".into());
    }
    let list = cmd(&["rev-list", "--reverse", &range])?;
    let ids = list.lines().collect::<Vec<_>>();
    if ids.is_empty() {
        return Err("No commits to replay above this base.".into());
    }
    if cmd(&["rev-list", "--count", &range, "--not", "--remotes"])?.trim() != ids.len().to_string()
    {
        return Err("This range contains published commits. Select a local range.".into());
    }
    if op == "plan" && rest.is_empty() {
        return cmd(&[
            "log",
            "--reverse",
            "--no-decorate",
            "--no-show-signature",
            "--format=%H%x00%an%x00%B%x00",
            &range,
            "--",
        ]);
    }
    let todo = validate(&ids, rest)?;
    let meta = metadata(dir)?;
    let plan = meta.join(format!("openkran-sequence-{}", std::process::id()));
    fs::create_dir(&plan).map_err(|e| e.to_string())?;
    let result = (|| -> GitResult {
        fs::write(plan.join("todo"), todo).map_err(|e| e.to_string())?;
        for entry in rest.chunks_exact(3) {
            if entry[0] == "reword" {
                fs::write(plan.join(entry[1]), entry[2]).map_err(|e| e.to_string())?
            }
        }
        execute(
            dir,
            &meta,
            &[
                "-i",
                "--no-autostash",
                "--no-autosquash",
                "--no-update-refs",
                "--no-rebase-merges",
                "--reapply-cherry-picks",
                "--empty=keep",
                base,
            ],
            Some(&plan),
        )
    })();
    if plan.exists() {
        let _ = fs::remove_dir_all(plan);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_plans() {
        let ids = ["a", "b"];
        for plan in [
            ["drop", "a", "", "squash", "b", ""],
            ["pick", "a", "", "pick", "a", ""],
            ["exec", "a", "", "pick", "b", ""],
            ["reword", "a", " ", "pick", "b", ""],
            ["drop", "a", "", "drop", "b", ""],
        ] {
            assert!(validate(&ids, &plan).is_err())
        }
        assert_eq!(
            validate(&ids, &["reword", "b", "hello\nexec bad", "pick", "a", ""]).unwrap(),
            "reword b\npick a\n"
        );
    }
}
