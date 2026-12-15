use std::path::{Component, Path};
use std::process::{Command, Stdio};
#[path = "inspector.rs"]
mod inspector;
#[path = "menu.rs"]
mod menu;
#[path = "merge_preview.rs"]
mod merge_preview;
#[path = "rebase.rs"]
pub(crate) mod rebase;
#[path = "viewer.rs"]
mod viewer;

type GitResult = Result<String, String>;

fn git(dir: &Path, args: &[&str], allowed_exit: Option<i32>) -> GitResult {
    let mut command = Command::new("git");
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x08000000);
    let output = command
        .current_dir(dir)
        .args(["--no-pager", "--literal-pathspecs"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "file:git:http:https:ssh")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Cannot run git {}: {e}", args[0]))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    if output.status.success()
        || allowed_exit.is_some_and(|code| output.status.code() == Some(code))
    {
        return Ok(stdout.into_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let message = format!("{stdout}{stderr}");
    if message.trim().is_empty() {
        Err(format!("git {} failed ({})", args[0], output.status))
    } else {
        Err(message.trim().to_owned())
    }
}

fn hash(value: &str) -> Result<&str, String> {
    if (4..=64).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(value)
    } else {
        Err("Expected a hexadecimal Git object ID".into())
    }
}

fn file(value: &str) -> Result<&str, String> {
    let path = Path::new(value);
    if value.is_empty()
        || path
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("Expected a repository-relative file path".into());
    }
    Ok(value)
}

fn url(value: &str) -> Result<&str, String> {
    if value.trim().is_empty()
        || value.starts_with('-')
        || value.chars().any(char::is_control)
        || value.split_once("::").is_some_and(|(prefix, _)| {
            prefix
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err("Invalid Git URL".into());
    }
    Ok(value)
}

fn append_metadata(out: &mut String, path: &Path) {
    use std::fmt::Write;
    // Deletions and files disappearing during a poll have no metadata.
    match std::fs::symlink_metadata(path) {
        Ok(m) => write!(out, "{}:{:?}\0", m.len(), m.modified().ok()).unwrap(),
        Err(_) => out.push('\0'),
    }
}

fn operation(meta: &Path) -> &'static str {
    for (file, name) in [
        ("rebase-merge", "rebase"),
        ("rebase-apply/rebasing", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ] {
        if meta.join(file).exists() {
            return name;
        }
    }
    ""
}
fn current_op(dir: &Path) -> GitResult {
    let meta = git(dir, &["rev-parse", "--absolute-git-dir"], None)?;
    Ok(operation(Path::new(meta.trim_end_matches(['\r', '\n']))).into())
}
fn watch(dir: &Path) -> GitResult {
    // Avoid refreshing the index on disk while polling it.
    let status = git(
        dir,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
        ],
        None,
    )?;
    let refs = git(
        dir,
        &["for-each-ref", "--format=%(refname)%09%(objectname)"],
        None,
    )?;
    let mut fingerprint = String::with_capacity(status.len() + refs.len());
    fingerprint.push_str(&status);
    fingerprint.push_str(&refs);

    let index = if dir.join(".git").is_dir() && std::env::var_os("GIT_INDEX_FILE").is_none() {
        dir.join(".git/index")
    } else {
        // Linked worktrees and submodules can keep the index outside the root.
        let path = git(dir, &["rev-parse", "--git-path", "index"], None)?;
        dir.join(path.trim_end_matches('\n'))
    };
    append_metadata(&mut fingerprint, &index);
    fingerprint.push_str(operation(index.parent().unwrap_or(dir)));

    // Porcelain v2 has fixed fields followed by a path that may contain spaces.
    let mut records = status.split('\0');
    while let Some(record) = records.next() {
        let fields = match record.as_bytes().first() {
            Some(b'?') => 1,
            Some(b'1') => 8,
            Some(b'2') => {
                records.next(); // Original path of a rename or copy.
                9
            }
            Some(b'u') => 10,
            _ => continue,
        };
        if let Some(path) = record.splitn(fields + 1, ' ').nth(fields) {
            append_metadata(&mut fingerprint, &dir.join(path));
        }
    }
    Ok(fingerprint)
}

pub fn run(path: &str, op: &str, args: &[String]) -> Result<String, String> {
    if path.is_empty() || path.contains('\0') || args.iter().any(|s| s.contains('\0')) {
        return Err("Invalid path or argument".into());
    }
    let dir = Path::new(path);
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    let exec = |cmd: &[&str]| git(dir, cmd, None);
    let name = |kind: &str, value: &str| -> Result<(), String> {
        if value.starts_with('-') || matches!(value, "HEAD" | "@" | "") || value.contains(':') {
            return Err(format!("Invalid {kind} name"));
        }
        exec(&["check-ref-format", &format!("refs/{kind}/{value}")])?;
        Ok(())
    };
    match (op, args.as_slice()) {
        ("plan"|"replay",_)=>rebase::run(dir,op,&args),
        _ if op.starts_with("v:") => viewer::run(dir,op,&args),
        _ if op.starts_with("m:") => menu::run(dir,op,&args),
        _ if op.starts_with("i:") => inspector::run(dir,op,&args),
        ("root", []) => exec(&["rev-parse", "--show-toplevel"]),
        ("init", []) => git(Path::new("."), &["init", "--", path], None),
        ("clone", [source]) => {
            let source = url(source)?;
            if dir.try_exists().map_err(|e| e.to_string())?
                && dir.read_dir().map_err(|e| e.to_string())?.next().is_some()
            {
                return Err("Clone destination must be empty".into());
            }
            git(Path::new("."), &["clone", "--", source, path], None)
        }
        ("branch", []) => exec(&["branch", "--show-current"]),
        ("compare-target", [source, target]) => merge_preview::compare(dir, source, target),
        ("head", []) => git(dir, &["rev-parse", "--verify", "--quiet", "HEAD"], Some(1)),
        ("position",[id]) => {
            hash(id)?;
            let mut cmd=vec!["rev-list","--all","--topo-order"];
            if !git(dir,&["rev-parse","--verify","--quiet","HEAD"],Some(1))?.is_empty(){cmd.push("HEAD");}
            exec(&cmd)?.lines().position(|h| h==*id).map(|n|(n+1).to_string()).ok_or_else(||"Commit unavailable".to_string())
        }
        ("refs", []) => exec(&["for-each-ref", "--format=%(refname)%09%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)%09%(upstream)%09%(upstream:track)%09%(symref)%09%(upstream:remotename)%09%(upstream:remoteref)"]),
        ("log", [] | [_]) => {
            let mut cmd = vec!["log", "--all", "--topo-order", "--no-decorate", "--no-show-signature", "--format=%H%x00%P%x00%an%x00%at%x00%s"];
            let count;
            if let Some(limit) = args.first() {
                let limit = limit.parse::<u32>().map_err(|_| "Invalid log limit")?;
                count = format!("--max-count={limit}");
                cmd.push(&count);
            }
            // Unborn branches have no HEAD. Detached commits may be absent from --all.
            if !git(dir, &["rev-parse", "--verify", "--quiet", "HEAD"], Some(1))?.is_empty() {
                cmd.push("HEAD");
            }
            cmd.push("--");
            exec(&cmd)
        }
        ("status", []) => exec(&["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
        ("watch", []) => watch(dir),
        ("operation",[])=>current_op(dir),
        ("finish"|"abort",[expected,head])=>{
            let active=current_op(dir)?;
            if active.is_empty() || active!=*expected || exec(&["rev-parse","HEAD"])?.trim()!=*head {
                return Err("Operation changed. Refresh first.".into())
            }
            if op=="finish" && !exec(&["ls-files","--unmerged","-z"])?.is_empty(){
                return Err("Resolve and stage conflicted files before continuing.".into())
            }
            if op=="finish"&&active=="rebase"{
                if let Some(output)=rebase::resume(dir)?{return Ok(output)}
            }
            exec(&["-c","core.editor=true",&active,if op=="finish"{"--continue"}else{"--abort"}])
        }
        ("identity", []) => exec(&["var", "GIT_AUTHOR_IDENT"]),
        ("undo" | "redo", [branch,old,new]) => {
            name("heads",branch)?;
            hash(old)?;
            hash(new)?;
            if exec(&["branch","--show-current"])?.trim()!=*branch {
                return Err("Branch changed. Refresh before continuing.".into());
            }
            let (child,parent)=if op=="undo"{(old,new)}else{(new,old)};
            if exec(&["show","--no-patch","--format=%P",child,"--"])?.trim()!=*parent {
                return Err("Only a single-parent commit can be undone.".into());
            }
            if op=="undo" && !exec(&["branch","-r","--contains",child])?.trim().is_empty() {
                return Err("This commit is on a remote branch. Use Revert instead.".into());
            }
            let gitdir=exec(&["rev-parse","--absolute-git-dir"])?;
            if ["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-apply","rebase-merge","sequencer"].iter().any(|p|Path::new(gitdir.trim_end()).join(p).exists()) {
                return Err("Finish the ongoing Git operation first.".into())
            }
            // Compare and swap the local branch. The index and files are untouched.
            exec(&["update-ref","-m",&format!("OpenKran {op}"),&format!("refs/heads/{branch}"),new,old])
        }
        ("message", []) => exec(&["log", "-1", "--format=%B"]),
        ("show", [id]) => exec(&["show", "--no-patch", "--no-show-signature", "--format=%ae%x00%b", hash(id)?, "--"]),
        ("files", [id]) => exec(&["show", "--format=", "--diff-merges=first-parent", "--no-renames", "--name-only", "-z", hash(id)?, "--"]),
        ("patch", [id, f]) => exec(&["show", "--format=", "--diff-merges=first-parent", "--no-ext-diff", hash(id)?, "--", file(f)?]),
        ("diff", [f]) => exec(&["diff", "--no-ext-diff", "--", file(f)?]),
        ("cached", [f]) => exec(&["diff", "--cached", "--no-ext-diff", "--", file(f)?]),
        // diff --no-index returns 1 for a successful comparison with differences.
        ("untracked", [f]) => {
            // Unlike a pathspec, a bare dash here would mean standard input.
            let relative = format!("./{}", file(f)?);
            let parent = dir.join(&relative);
            let parent = parent.parent().ok_or("Missing parent directory")?;
            let root = dir.canonicalize().map_err(|e| e.to_string())?;
            if !parent.canonicalize().map_err(|e| e.to_string())?.starts_with(root) {
                return Err("File is outside the repository".into());
            }
            git(dir, &["diff", "--no-index", "--no-ext-diff", "--", "/dev/null", &relative], Some(1))
        }
        ("stage", [f]) => exec(&["add", "--", file(f)?]),
        ("stageAll", []) => exec(&["add", "--all"]),
        ("unstage", [f]) => exec(&["reset", "--", file(f)?]),
        // Path reset preserves worktree files and uses an empty tree before the first commit.
        ("unstageAll", []) => exec(&["reset", "--", "."]),
        ("commit", [message]) if !message.trim().is_empty() => exec(&["commit", "-m", message]),
        ("amend", [message]) if !message.trim().is_empty() => exec(&["commit", "--amend", "-m", message]),
        ("switch", [branch]) => {
            name("heads", branch)?;
            exec(&["switch", "--", branch])
        }
        ("create", [branch] | [branch, _]) => {
            name("heads", branch)?;
            let mut cmd = vec!["switch", "-c", branch];
            if let Some(id) = args.get(1) {
                cmd.push(hash(id)?);
            }
            exec(&cmd)
        }
        ("tag", [tag, id]) => {
            name("tags", tag)?;
            exec(&["tag", tag, hash(id)?])
        }
        ("merge", [branch]) => {
            name("heads", branch)?;
            exec(&["merge", "--no-edit", "--", branch])
        }
        ("cherry", [id]) => exec(&["cherry-pick", hash(id)?]),
        ("revert", [id]) => exec(&["revert", "--no-edit", hash(id)?]),
        ("stash", []) => exec(&["stash", "push", "--include-untracked"]),
        ("pop", []) => exec(&["stash", "pop"]),
        ("stashes", []) => exec(&["stash", "list"]),
        ("fetch", []) => exec(&["fetch"]),
        ("fetch-all", []) => exec(&["fetch", "--all"]),
        ("staged-summary", []) => exec(&["diff", "--cached", "--name-status", "-z", "--find-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--"]),
        ("pull", []) => exec(&["pull", "--no-rebase", "--ff-only", "--no-autostash"]),
        ("pull-mode", [mode, branch, head]) => {
            name("heads", branch)?;
            hash(head)?;
            if exec(&["branch", "--show-current"])?.trim() != *branch
                || exec(&["rev-parse", "--verify", "HEAD"])?.trim() != *head
                || !current_op(dir)?.is_empty()
            {
                return Err("The checked-out branch changed or a Git operation is in progress. Refresh before pulling.".into());
            }
            match *mode {
                "ff-only" => exec(&["pull", "--no-rebase", "--ff-only", "--no-autostash"]),
                "merge" => exec(&["pull", "--no-rebase", "--ff", "--no-edit", "--no-autostash"]),
                "rebase" => exec(&["pull", "--rebase", "--no-autostash"]),
                _ => Err("Unknown pull mode".into()),
            }
        }
        ("push", []) => exec(&["push"]),
        ("push-tracked", [local, head, remote, target]) => {
            name("heads", local)?;
            name("remotes", remote)?;
            hash(head)?;
            let dst = target.strip_prefix("refs/heads/").ok_or("An upstream branch is required")?;
            name("heads", dst)?;
            let local_ref = format!("refs/heads/{local}");
            let tracking = exec(&["for-each-ref",
                "--format=%(refname)%09%(upstream:remotename)%09%(upstream:remoteref)", &local_ref])?;
            if exec(&["branch", "--show-current"])?.trim() != *local
                || exec(&["rev-parse", "--verify", "HEAD"])?.trim() != *head
                || !tracking.lines().any(|line| line == format!("{local_ref}\t{remote}\t{target}"))
                || !current_op(dir)?.is_empty()
            {
                return Err("The branch or push destination changed. Refresh before pushing.".into());
            }
            exec(&["remote", "get-url", "--push", remote])?;
            // Send only the reviewed commit to its explicit tracking branch.
            let mirror = format!("remote.{remote}.mirror=false");
            let refspec = format!("{head}:{target}");
            exec(&["-c", &mirror, "push", "--no-follow-tags", "--recurse-submodules=no", "--", remote, &refspec])
        }
        ("remote", [remote, source]) => {
            name("remotes", remote)?;
            exec(&["remote", "add", remote, url(source)?])
        }
        ("remotes", []) => exec(&["remote"]),
        ("publish", [remote, branch]) => {
            name("remotes", remote)?;
            name("heads", branch)?;
            exec(&["remote", "get-url", remote])?;
            exec(&["push", "--set-upstream", remote, &format!("refs/heads/{branch}")])
        }
        _ => Err(format!("Unsupported Git operation or invalid arguments for {op}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Repo(std::path::PathBuf);
    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    impl Repo {
        fn empty() -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let path = std::env::temp_dir().join(format!(
                "openkran-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn path(&self) -> &str {
            self.0.to_str().unwrap()
        }
        fn call(&self, op: &str, args: &[&str]) -> GitResult {
            run(
                self.path(),
                op,
                &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            )
        }
        fn ok(&self, op: &str, args: &[&str]) -> String {
            self.call(op, args).unwrap_or_else(|e| panic!("{op}: {e}"))
        }
        fn setup(&self, args: &[&str]) {
            git(&self.0, args, None).unwrap();
        }
        fn new() -> Self {
            let r = Self::empty();
            r.ok("init", &[]);
            r.setup(&["symbolic-ref", "HEAD", "refs/heads/main"]);
            r.setup(&["config", "user.name", "Test Author"]);
            r.setup(&["config", "user.email", "test@example.org"]);
            r.setup(&["config", "commit.gpgsign", "false"]);
            r
        }
        fn commit(&self, f: &str) -> String {
            fs::write(self.0.join(f), "hello\n").unwrap();
            self.ok("stage", &[f]);
            self.ok("commit", &[f]);
            self.ok("head", &[]).trim().to_owned()
        }
    }

    #[test]
    fn review_hunks_preserve_unselected_edits() {
        let r = Repo::new();
        let f = "file name";
        let lines = (1..=22).map(|n| format!("Line {n}\n")).collect::<String>();
        let write = |s: &str| fs::write(r.0.join(f), s).unwrap();
        write(&lines);
        r.ok("stage", &[f]);
        r.ok("commit", &["initial"]);
        let edits = lines
            .replace("Line 2\n", "Two\n")
            .replace("Line 21\n", "Twenty-one\n");
        write(&edits);
        let diff = r.ok("v:diff", &[f, "diff", ""]);
        assert_eq!(diff.matches("\n@@ -").count(), 2);
        r.ok("v:stage", &[f, "diff", "1", &diff]);
        assert!(r.call("v:stage", &[f, "diff", "0", &diff]).is_err());
        let staged = r.ok("v:diff", &[f, "cached", ""]);
        assert!(staged.contains("+Twenty-one") && !staged.contains("+Two"));
        r.ok("v:unstage", &[f, "cached", "0", &staged]);
        r.ok("v:revert", &[f, "diff", "0", &diff]);
        assert_eq!(
            fs::read_to_string(r.0.join(f)).unwrap(),
            lines.replace("Line 21\n", "Twenty-one\n")
        );
        r.ok("stage", &[f]);
        r.ok("commit", &["edit"]);
        let head = r.ok("head", &[]);
        let patch = r.ok("v:diff", &[f, "patch", head.trim()]);
        r.ok("v:revert", &[f, "patch", head.trim(), "0", &patch]);
        assert_eq!(fs::read_to_string(r.0.join(f)).unwrap(), lines);
        assert!(r
            .call("v:revert", &[f, "patch", head.trim(), "0", &patch])
            .is_err());
        assert!(r.call("v:save", &[f, "obsolete", "new"]).is_err());
        assert!(r.call("v:save", &[".git/config", "", "bad"]).is_err());
        r.ok("v:save", &[f, &lines, "new"]);
        assert_eq!(r.ok("v:file", &[f, "diff", ""]), "new");
    }

    #[test]
    fn menu_targets_clicked_revision_and_rejects_stale_head() {
        let r = Repo::new();
        let first = r.commit("a");
        let last = r.commit("b");
        r.ok("m:annotate", &[&first, "", &last, "main", "v1", "release"]);
        assert_eq!(
            git(&r.0, &["rev-parse", "v1^{}"], None).unwrap().trim(),
            first
        );
        r.ok("m:create", &[&first, "", &last, "main", "topic"]);
        assert_eq!(r.ok("head", &[]).trim(), first);
        assert!(r
            .call("m:reword", &[&last, "main", &last, "main", "changed"])
            .is_err());
        r.ok("m:rename", &[&first, "topic", &first, "topic", "new-topic"]);
        r.ok("m:checkout", &[&last, "main", &first, "new-topic"]);
        r.ok("m:delete", &[&first, "new-topic", &last, "main"]);
        assert_eq!(r.ok("branch", &[]).trim(), "main");
        assert!(r
            .call("m:reset", &[&first, "", &last, "main", "hard"])
            .is_err());
        r.ok("m:reset", &[&first, "", &last, "main", "soft"]);
        assert_eq!(r.ok("status", &[]), "A  b\0");
    }

    #[test]
    fn guarded_undo_redo() {
        let r = Repo::new();
        let base = r.commit("first");
        let tip = r.commit("second");
        assert!(r.call("undo", &["wrong", &tip, &base]).is_err());
        r.ok("undo", &["main", &tip, &base]);
        assert_eq!(r.ok("status", &[]), "A  second\0");
        assert!(r.call("undo", &["main", &tip, &base]).is_err());
        r.ok("redo", &["main", &base, &tip]);
        assert_eq!(r.ok("status", &[]), "");
        r.setup(&["update-ref", "refs/remotes/origin/main", &tip]);
        assert!(r.call("undo", &["main", &tip, &base]).is_err());
    }

    #[test]
    fn index_and_history() {
        let r = Repo::new();
        assert_eq!(
            fs::canonicalize(r.ok("root", &[]).trim()).unwrap(),
            fs::canonicalize(r.path()).unwrap()
        );
        assert_eq!(r.ok("log", &[]), "");
        let f = if cfg!(windows) {
            "[glob] file.txt"
        } else {
            ":(glob)*"
        };
        fs::write(r.0.join(f), "hello\n").unwrap();
        assert!(r.ok("untracked", &[f]).contains("+hello"));
        r.ok("stage", &[f]);
        assert!(r.ok("cached", &[f]).contains("+hello"));
        r.ok("unstage", &[f]);
        assert_eq!(r.ok("status", &[]), format!("?? {f}\0"));
        r.ok("stage", &[f]);
        r.ok("commit", &["first\n\nbody"]);
        let id = r.ok("head", &[]);
        let id = id.trim();
        let log = r.ok("log", &["1"]);
        assert!(log.starts_with(&format!("{id}\0\0Test Author\0")));
        assert!(log.ends_with("\0first\n"));
        assert_eq!(r.ok("files", &[id]), format!("{f}\0"));
        assert!(r.ok("patch", &[id, f]).contains("+hello"));
        let show = r.ok("show", &[id]);
        assert!(show.contains("body") && !show.contains("+hello"));
        fs::write(r.0.join(f), "changed\n").unwrap();
        assert!(r.ok("diff", &[f]).contains("+changed"));
        r.ok("stash", &[]);
        assert!(!r.ok("stashes", &[]).is_empty());
        r.ok("pop", &[]);
        assert_eq!(r.ok("status", &[]), format!(" M {f}\0"));
    }

    #[test]
    fn bulk_index_before_and_after_first_commit() {
        let r = Repo::new();
        fs::write(r.0.join("a"), "one").unwrap();
        fs::write(r.0.join("b"), "two").unwrap();
        r.ok("stageAll", &[]);
        assert_eq!(r.ok("status", &[]), "A  a\0A  b\0");
        r.ok("unstageAll", &[]);
        assert_eq!(r.ok("status", &[]), "?? a\0?? b\0");
        r.ok("stageAll", &[]);
        r.ok("commit", &["base"]);
        fs::remove_file(r.0.join("a")).unwrap();
        fs::write(r.0.join("b"), "changed").unwrap();
        fs::write(r.0.join("c"), "three").unwrap();
        r.ok("stageAll", &[]);
        assert_eq!(r.ok("status", &[]), "D  a\0M  b\0A  c\0");
        r.ok("unstageAll", &[]);
        assert_eq!(r.ok("status", &[]), " D a\0 M b\0?? c\0");
        assert_eq!(fs::read_to_string(r.0.join("b")).unwrap(), "changed");
    }

    #[test]
    fn amend_and_read_full_message() {
        let r = Repo::new();
        assert!(r.call("amend", &["missing head"]).is_err());
        let original = r.commit("a");
        fs::write(r.0.join("b"), "new").unwrap();
        r.ok("stageAll", &[]);
        r.ok("amend", &["replacement\n\nbody\nsecond line"]);
        assert_ne!(r.ok("head", &[]).trim(), original);
        assert_eq!(r.ok("log", &[]).lines().count(), 1);
        assert_eq!(r.ok("status", &[]), "");
        assert_eq!(r.ok("message", &[]), "replacement\n\nbody\nsecond line\n\n");
        r.ok("amend", &["message only"]);
        assert_eq!(r.ok("message", &[]), "message only\n\n");
    }

    #[test]
    fn watch_external_changes() {
        let r = Repo::new();
        let mut previous = r.ok("watch", &[]);
        let mut changed = || {
            let next = r.ok("watch", &[]);
            assert_ne!(next, previous);
            assert_eq!(next, r.ok("watch", &[]));
            previous = next;
        };
        let path = r.0.join("file name");
        fs::write(&path, "one").unwrap();
        changed();
        fs::write(&path, "one two").unwrap();
        changed();
        r.setup(&["add", "file name"]);
        changed();
        // An index-only timestamp change leaves porcelain and refs unchanged.
        fs::File::options()
            .write(true)
            .open(r.0.join(".git/index"))
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH)
            .unwrap();
        changed();
        r.setup(&["commit", "-m", "external"]);
        changed();
        r.setup(&["branch", "topic"]);
        changed();
        fs::write(&path, "first").unwrap();
        changed();
        fs::write(&path, "other").unwrap();
        // Force a distinct timestamp even on coarse filesystems.
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(std::time::UNIX_EPOCH)
            .unwrap();
        changed();
        r.setup(&["add", "file name"]);
        changed();
        r.setup(&["commit", "-m", "second"]);
        changed();
        r.setup(&["branch", "-f", "topic", "HEAD"]);
        changed();
        let snapshot = r.ok("watch", &[]);
        assert!(snapshot.starts_with("# branch.oid "));
        assert!(snapshot.contains(&format!("refs/heads/topic\t{}", r.ok("head", &[]))));
    }

    #[test]
    fn watch_renamed_destination() {
        let r = Repo::new();
        r.commit("old name");
        r.setup(&["mv", "old name", "new name"]);
        let renamed = r.ok("watch", &[]);
        assert!(renamed.contains(" new name\0old name\0"));
        fs::write(r.0.join("new name"), "first edit").unwrap();
        let edited = r.ok("watch", &[]);
        assert_ne!(renamed, edited);
        fs::write(r.0.join("new name"), "another edit").unwrap();
        assert_ne!(edited, r.ok("watch", &[]));
    }

    #[test]
    fn merge_and_detached_history() {
        let r = Repo::new();
        let base = r.commit("base");
        r.ok("create", &["topic", &base]);
        let topic = r.commit("feature");
        r.ok("switch", &["main"]);
        let main = r.commit("other");
        r.ok("merge", &["topic"]);
        let log = r.ok("log", &["1"]);
        assert_eq!(log.lines().count(), 1);
        assert_eq!(log.split('\0').nth(1).unwrap(), format!("{main} {topic}"));
        r.ok("tag", &["v1", &base]);
        r.setup(&["tag", "-a", "annotated", "-m", "tag", &topic]);
        let refs = r.ok("refs", &[]);
        assert!(refs.contains(&format!("refs/tags/v1\t{base}\t\t\t\t\t\n")));
        assert!(refs.contains(&format!("refs/tags/annotated\t{topic}\t\t\t\t\t\n")));
        r.setup(&["switch", "--detach", &base]);
        let detached = r.commit("isolated");
        assert!(r.ok("log", &[]).contains(&detached));
        r.ok("create", &["another"]);
        r.ok("cherry", &[&topic]);
        let picked = r.ok("head", &[]);
        r.ok("revert", &[picked.trim()]);
        assert!(!r.0.join("feature").exists());
    }

    #[test]
    fn compare_target_is_read_only_and_distinguishes_clean_conflicting_and_included() {
        let r = Repo::new();
        let base = r.commit("shared");
        r.setup(&["branch", "other"]);
        r.setup(&["branch", "separate"]);
        std::fs::write(r.0.join("shared"), "main version\n").unwrap();
        r.ok("stage", &["shared"]);
        r.ok("commit", &["main edit"]);
        let main = r.ok("head", &[]).trim().to_owned();
        r.ok("switch", &["other"]);
        std::fs::write(r.0.join("shared"), "other version\n").unwrap();
        r.ok("stage", &["shared"]);
        r.ok("commit", &["other edit"]);
        let other = r.ok("head", &[]).trim().to_owned();
        r.ok("switch", &["separate"]);
        let separate = r.commit("another-file");
        let object_count = git(&r.0, &["count-objects", "-v"], None).unwrap();
        let snapshot = r.ok("watch", &[]);
        assert_eq!(r.ok("compare-target", &[&main, &base]), "clean\t1\t0");
        assert_eq!(r.ok("compare-target", &[&base, &main]), "included\t0\t1");
        assert_eq!(r.ok("compare-target", &[&main, &other]), "conflict\t1\t1");
        assert_eq!(r.ok("compare-target", &[&main, &separate]), "clean\t1\t1");
        assert_eq!(r.ok("watch", &[]), snapshot);
        assert_eq!(git(&r.0, &["count-objects", "-v"], None).unwrap(), object_count);
        r.setup(&["config", "merge.example.driver", "false"]);
        assert_eq!(r.ok("compare-target", &[&main, &other]), "custom-driver\t1\t1");
    }

    #[test]
    fn local_sync() {
        let remote = Repo::empty();
        remote.setup(&["init", "--bare", "-b", "main"]);
        let r = Repo::new();
        r.commit("one");
        r.ok("remote", &["origin", remote.path()]);
        assert_eq!(r.ok("remotes", &[]), "origin\n");
        r.ok("publish", &["origin", "main"]);
        let copy = Repo::empty();
        copy.ok("clone", &[remote.path()]);
        assert!(copy.call("clone", &[remote.path()]).is_err());
        assert_eq!(copy.ok("branch", &[]), "main\n");
        let id = r.commit("two");
        assert!(r.call("push-tracked", &["main", &id, "origin", "refs/heads/other"]).is_err());
        r.ok("push-tracked", &["main", &id, "origin", "refs/heads/main"]);
        copy.ok("fetch", &[]);
        copy.ok("pull", &[]);
        assert_eq!(copy.ok("head", &[]).trim(), id);
    }

    #[test]
    fn pull_modes_follow_the_explicit_strategy() {
        let remote = Repo::empty();
        remote.setup(&["init", "--bare", "-b", "main"]);
        let source = Repo::new();
        source.commit("base");
        source.ok("remote", &["origin", remote.path()]);
        source.ok("publish", &["origin", "main"]);
        let merge = Repo::empty();
        let rebase = Repo::empty();
        for repo in [&merge, &rebase] {
            repo.ok("clone", &[remote.path()]);
            repo.setup(&["config", "user.name", "OpenKran"]);
            repo.setup(&["config", "user.email", "openkran@example.com"]);
        }
        let merge_tip = merge.commit("merge-local");
        let rebase_tip = rebase.commit("rebase-local");
        let new_remote = source.commit("upstream");
        source.ok("push", &[]);
        assert!(merge.call("pull-mode", &["merge", "other", &merge_tip]).is_err());
        assert!(merge.call("pull-mode", &["ff-only", "main", &merge_tip]).is_err());
        assert_eq!(merge.ok("head", &[]).trim(), merge_tip);
        merge.ok("pull-mode", &["merge", "main", &merge_tip]);
        assert_eq!(git(&merge.0, &["show", "-s", "--format=%P"], None).unwrap().trim(), format!("{merge_tip} {new_remote}"));
        rebase.ok("pull-mode", &["rebase", "main", &rebase_tip]);
        assert_ne!(rebase.ok("head", &[]).trim(), rebase_tip);
        assert_eq!(git(&rebase.0, &["rev-parse", "HEAD^"], None).unwrap().trim(), new_remote);
    }

    #[test]
    fn staged_summary_excludes_worktree_only_changes() {
        let r = Repo::new();
        std::fs::write(r.0.join("prepared"), "staged").unwrap();
        std::fs::write(r.0.join("not staged"), "unstaged").unwrap();
        r.setup(&["add", "--", "prepared"]);
        assert_eq!(r.ok("staged-summary", &[]), "A\0prepared\0");
    }

    #[test]
    fn reset_menu_preserves_soft_mixed_changes_and_blocks_untracked_hard_collisions() {
        let r = Repo::new();
        r.commit("shared");
        let target = r.commit("target-file");
        r.setup(&["rm", "--", "target-file"]);
        r.ok("commit", &["remove fixture"]);
        let head = r.ok("head", &[]).trim().to_owned();
        fs::write(r.0.join("shared"), "local edit\n").unwrap();
        r.ok("stage", &["shared"]);
        assert!(r.call("m:reset", &[&target, "", &head, "main", "hard", "wrong"]).is_err());
        fs::write(r.0.join("target-file"), "untracked work\n").unwrap();
        assert!(r.call("m:reset", &[&target, "", &head, "main", "hard", "main"]).unwrap_err().contains("untracked"));
        assert_eq!(fs::read_to_string(r.0.join("target-file")).unwrap(), "untracked work\n");
        fs::remove_file(r.0.join("target-file")).unwrap();
        r.ok("m:reset", &[&target, "", &head, "main", "soft"]);
        assert!(git(&r.0, &["diff", "--cached", "--name-only"], None).unwrap().contains("shared"));
        r.ok("m:reset", &[&head, "", &target, "main", "mixed"]);
        assert!(git(&r.0, &["diff", "--cached", "--name-only"], None).unwrap().is_empty());
        assert_eq!(fs::read_to_string(r.0.join("shared")).unwrap(), "local edit\n");
        r.ok("m:reset", &[&target, "", &head, "main", "hard", "main"]);
        assert_eq!(fs::read_to_string(r.0.join("shared")).unwrap(), "hello\n");
    }

    #[test]
    fn remote_menu_worktree_and_checkout_create_explicit_tracking_branches() {
        let remote = Repo::empty();
        remote.setup(&["init", "--bare", "-b", "main"]);
        let r = Repo::new();
        let base = r.commit("base");
        r.ok("remote", &["origin", remote.path()]);
        r.ok("publish", &["origin", "main"]);
        let head = r.commit("head");
        let worktree = Repo::empty();
        assert!(r.call("m:checkoutRemote", &[&head, "", &head, "main", "origin/main", &head, "wrong"]).is_err());
        r.ok("m:worktreeRemote", &[&head, "", &head, "main", worktree.path(), "origin/main", &base, "tree-tracking"]);
        assert_eq!(worktree.ok("head", &[]).trim(), base);
        assert_eq!(git(&worktree.0, &["rev-parse", "--abbrev-ref", "@{upstream}"], None).unwrap().trim(), "origin/main");
        r.ok("m:checkoutRemote", &[&head, "", &head, "main", "origin/main", &base, "remote-tracking"]);
        assert_eq!(r.ok("branch", &[]).trim(), "remote-tracking");
        assert_eq!(r.ok("head", &[]).trim(), base);
    }

    #[test]
    fn invalid_input() {
        let r = Repo::new();
        for (op, arg) in [
            ("clean", "-f"),
            ("commit", " "),
            ("amend", " "),
            ("stageAll", "extra"),
            ("unstageAll", "extra"),
            ("message", "extra"),
            ("watch", "extra"),
            ("log", "-1"),
            ("show", "--help"),
            ("stage", "../outside"),
            ("diff", "/outside"),
            ("create", "bad..ref"),
            ("switch", "--detach"),
            ("merge", "-s"),
            ("clone", "ext::bad"),
            ("head", "extra"),
        ] {
            assert!(r.call(op, &[arg]).is_err(), "{op}");
        }
        assert!(r.call("patch", &[]).is_err());
    }
}
