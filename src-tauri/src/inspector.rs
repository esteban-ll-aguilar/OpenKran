use super::*;

pub(super) fn run(dir: &Path, op: &str, args: &[&str]) -> GitResult {
    match (op, args) {
        // -z keeps whitespace literal. Renames carry both original and new paths.
        ("i:changes", [id]) => git(
            dir,
            &[
                "show",
                "--format=",
                "--no-show-signature",
                "--no-notes",
                "--root",
                "--diff-merges=first-parent",
                "--no-ext-diff",
                "--no-textconv",
                "--find-renames",
                "--name-status",
                "-z",
                hash(id)?,
                "--",
            ],
            None,
        ),
        ("i:tree", [id]) => git(
            dir,
            &[
                "ls-tree",
                "-rz",
                "--full-tree",
                "--name-only",
                hash(id)?,
                "--",
            ],
            None,
        ),
        _ => Err(format!("Invalid inspector operation or arguments for {op}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn rejects_options_and_extra_arguments() {
        let path = std::env::temp_dir();
        let dir = path.as_path();
        for op in ["i:changes", "i:tree"] {
            assert!(run(dir, op, &["--help"]).is_err());
            assert!(run(dir, op, &["abcd", "extra"]).is_err());
            assert!(run(dir, op, &[]).is_err());
        }
    }

    #[test]
    fn snapshots_and_first_parent_changes() {
        struct Fixture(std::path::PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let path = std::env::temp_dir().join(format!("openkran-inspector-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        let fixture = Fixture(path);
        let dir = &fixture.0;
        let exec = |args: &[&str]| git(dir, args, None).unwrap();
        exec(&["init", "-b", "main"]);
        exec(&["config", "user.name", "Inspector"]);
        exec(&["config", "user.email", "test@example.org"]);
        exec(&["config", "commit.gpgsign", "false"]);
        fs::write(dir.join("old name"), "original\n").unwrap();
        exec(&["add", "old name"]);
        exec(&["commit", "-m", "root"]);
        let root = exec(&["rev-parse", "HEAD"]);
        assert_eq!(
            run(dir, "i:changes", &[root.trim()]).unwrap(),
            "A\0old name\0"
        );

        exec(&["switch", "-c", "topic"]);
        exec(&["mv", "old name", "new name"]);
        exec(&["commit", "-m", "rename"]);
        exec(&["switch", "main"]);
        fs::write(dir.join("kept"), "other\n").unwrap();
        exec(&["add", "kept"]);
        exec(&["commit", "-m", "main"]);
        exec(&["merge", "--no-edit", "topic"]);
        let tip = exec(&["rev-parse", "HEAD"]);
        assert_eq!(
            run(dir, "i:changes", &[tip.trim()]).unwrap(),
            "R100\0old name\0new name\0"
        );
        assert_eq!(
            run(dir, "i:tree", &[tip.trim()]).unwrap(),
            "kept\0new name\0"
        );
        assert_eq!(run(dir, "i:tree", &[root.trim()]).unwrap(), "old name\0");
    }
}
