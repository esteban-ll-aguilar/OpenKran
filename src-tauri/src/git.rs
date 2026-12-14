use std::path::{Component, Path};
use std::process::{Command, Stdio};

type GitResult = Result<String, String>;

fn git(dir: &Path, args: &[&str], allowed_exit: Option<i32>) -> GitResult {
    let output = Command::new("git")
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
        ("head", []) => git(dir, &["rev-parse", "--verify", "--quiet", "HEAD"], Some(1)),
        ("refs", []) => exec(&["for-each-ref", "--format=%(refname)%09%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)"]),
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
        ("unstage", [f]) => exec(&["reset", "--", file(f)?]),
        ("commit", [message]) if !message.trim().is_empty() => exec(&["commit", "-m", message]),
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
        ("pull", []) => exec(&["pull", "--ff-only"]),
        ("push", []) => exec(&["push"]),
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
    fn index_and_history() {
        let r = Repo::new();
        assert_eq!(r.ok("root", &[]).trim(), r.path());
        assert_eq!(r.ok("log", &[]), "");
        let f = ":(glob)*";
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
        assert!(refs.contains(&format!("refs/tags/v1\t{base}\n")));
        assert!(refs.contains(&format!("refs/tags/annotated\t{topic}\n")));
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
        r.ok("push", &[]);
        copy.ok("fetch", &[]);
        copy.ok("pull", &[]);
        assert_eq!(copy.ok("head", &[]).trim(), id);
    }

    #[test]
    fn invalid_input() {
        let r = Repo::new();
        for (op, arg) in [
            ("clean", "-f"),
            ("commit", " "),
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
