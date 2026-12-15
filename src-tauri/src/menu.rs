use super::*;

fn reference(dir: &Path, kind: &str, name: &str) -> GitResult {
    if name.starts_with('-') || matches!(name, "" | "HEAD" | "@") {
        return Err("Invalid reference name".into());
    }
    let full = format!("refs/{kind}/{name}");
    git(dir, &["check-ref-format", &full], None)?;
    Ok(full)
}

fn on_remote(dir: &Path, id: &str) -> Result<bool, String> {
    Ok(!git(dir, &["branch", "-r", "--contains", id], None)?.trim().is_empty())
}

pub(super) fn clean(dir: &Path) -> Result<(), String> {
    if !git(
        dir,
        &["status", "--porcelain", "--untracked-files=no"],
        None,
    )?
    .is_empty()
    {
        return Err("Commit or stash tracked changes first.".into());
    }
    let meta = git(dir, &["rev-parse", "--absolute-git-dir"], None)?;
    if [
        "MERGE_HEAD",
        "REVERT_HEAD",
        "CHERRY_PICK_HEAD",
        "rebase-apply",
        "rebase-merge",
        "sequencer",
        "BISECT_LOG",
    ]
    .iter()
    .any(|p| Path::new(meta.trim_end()).join(p).exists())
    {
        return Err("Finish the current Git operation first.".into());
    }
    Ok(())
}

// Mutations carry both the clicked ref and the checkout shown at confirmation.
pub(super) fn run(dir: &Path, op: &str, args: &[&str]) -> GitResult {
    let exec = |cmd: &[&str]| git(dir, cmd, None);
    let remote = |name: &str| -> GitResult {
        reference(dir, "remotes", name)?;
        exec(&["remote", "get-url", name])
    };
    if let ("m:url", [name]) = (op, args) {
        return remote(name);
    }
    let Some((&id, rest)) = args.split_first() else {
        return Err("Missing revision".into());
    };
    hash(id)?;
    let resolve = |rev: &str| exec(&["rev-parse", "--verify", &format!("{rev}^{{commit}}")]);
    if resolve(id)?.trim() != id {
        return Err("Select a full commit ID.".into());
    }
    match (op, rest) {
        ("m:contains-remote", []) => return Ok(on_remote(dir, id)?.to_string()),
        ("m:message", []) => {
            return exec(&["show", "-s", "--no-show-signature", "--format=%B", id, "--"])
        }
        ("m:patch", []) => {
            return exec(&[
                "show",
                "--root",
                "--format=",
                "--binary",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--diff-merges=first-parent",
                id,
                "--",
            ])
        }
        _ => {}
    }
    let [branch, head, current, params @ ..] = rest else {
        return Err("Missing checkout state".into());
    };
    let branch = *branch;
    let head = *head;
    let current = *current;
    let local = if branch.is_empty() {
        String::new()
    } else {
        reference(dir, "heads", branch)?
    };
    if exec(&["branch", "--show-current"])?.trim() != current
        || git(dir, &["rev-parse", "--verify", "--quiet", "HEAD"], Some(1))?.trim() != head
        || (!local.is_empty() && resolve(&local)?.trim() != id)
    {
        return Err("Repository changed. Reopen the menu.".into());
    }
    let on_branch = !local.is_empty();
    let tip = !current.is_empty() && id == head;
    match (op, params) {
        ("m:rebase", []) if !current.is_empty() && head != id => {
            clean(dir)?;
            if exec(&["rev-list", "--count", head, "--not", id])?
                != exec(&["rev-list", "--count", head, "--not", id, "--remotes"])?
            {
                return Err("This range contains published commits. Merge instead.".into());
            }
            exec(&["rebase", "--no-autostash", "--no-update-refs", id])
        }
        ("m:checkout", []) if on_branch => exec(&["switch", "--no-guess", "--", branch]),
        ("m:detach", []) => exec(&["switch", "--detach", id]),
        ("m:create", [name]) => {
            reference(dir, "heads", name)?;
            exec(&["switch", "-c", name, id])
        }
        ("m:worktree", [folder, source]) if Path::new(folder).is_absolute() => match *source {
            "branch" if on_branch => exec(&["worktree", "add", "--", folder, branch]),
            "detach" => exec(&["worktree", "add", "--detach", "--", folder, id]),
            _ => Err("Invalid worktree source".into()),
        },
        ("m:rename", [name]) if on_branch => {
            reference(dir, "heads", name)?;
            exec(&["branch", "-m", "--", branch, name])
        }
        ("m:upstream", [target]) if on_branch => {
            let upstream = reference(dir, "remotes", target)?;
            exec(&[
                "branch",
                &format!("--set-upstream-to={upstream}"),
                "--",
                branch,
            ])
        }
        ("m:pull", []) if on_branch && current == branch => {
            clean(dir)?;
            exec(&["pull", "--ff-only", "--no-rebase"])
        }
        ("m:push", [name]) if on_branch => {
            remote(name)?;
            exec(&["push", "--set-upstream", name, &format!("{local}:{local}")])
        }
        ("m:delete" | "m:deleteBoth" | "m:deleteRemote", extra) if on_branch => {
            let delete_local = op != "m:deleteRemote";
            if delete_local
                && (current == branch
                    || !exec(&["for-each-ref", "--format=%(worktreepath)", &local])?
                        .trim()
                        .is_empty())
            {
                return Err("Switch away from this branch in all worktrees first.".into());
            }
            if exec(&["merge-base", "--is-ancestor", id, "HEAD"]).is_err() {
                return Err("Only branches merged into HEAD can be deleted.".into());
            }
            let mut deleted_remote = false;
            match (op, extra) {
                ("m:delete", []) => {}
                ("m:deleteBoth" | "m:deleteRemote", [name]) => {
                    remote(name)?;
                    let tracking = reference(dir, "remotes", &format!("{name}/{branch}"))?;
                    if resolve(&tracking)?.trim() != id
                        || exec(&["ls-remote", "--exit-code", name, &local])?.trim()
                            != format!("{id}\t{local}")
                    {
                        return Err("Remote tip differs. Fetch and review first.".into());
                    }
                    exec(&["push", name, "--delete", &local])?;
                    deleted_remote = true;
                }
                _ => return Err("Invalid deletion target".into()),
            }
            if !delete_local {
                return Ok(String::new());
            }
            exec(&["branch", "-d", "--", branch]).map_err(|e| {
                if deleted_remote {
                    format!("Remote deleted. Local deletion failed: {e}")
                } else {
                    e
                }
            })
        }
        ("m:reset", [mode]) if !current.is_empty() && matches!(*mode, "soft" | "mixed") => {
            clean(dir)?;
            exec(&["reset", &format!("--{mode}"), id, "--"])
        }
        ("m:drop", []) | ("m:reword", [_]) if tip => {
            clean(dir)?;
            if on_remote(dir, id)? {
                return Err("This commit is on a remote branch. Use Revert instead.".into());
            }
            if let [message] = params {
                if message.trim().is_empty() {
                    return Err("Enter a commit message.".into());
                }
                return exec(&["commit", "--amend", "--only", "-m", message]);
            }
            let parents = exec(&["show", "-s", "--no-show-signature", "--format=%P", id, "--"])?;
            let parent = hash(parents.trim()).map_err(|_| "Drop requires exactly one parent.")?;
            exec(&[
                "update-ref",
                "-m",
                "OpenKran drop",
                &reference(dir, "heads", current)?,
                parent,
                id,
            ])
        }
        ("m:tag", [name]) => {
            reference(dir, "tags", name)?;
            exec(&["tag", name, id])
        }
        ("m:annotate", [name, message]) if !message.trim().is_empty() => {
            reference(dir, "tags", name)?;
            exec(&["tag", "-a", name, "-m", message, id])
        }
        ("m:merge" | "m:cherry" | "m:revert", []) => {
            clean(dir)?;
            if op == "m:merge" {
                if on_branch && !current.is_empty() {
                    let message = format!("Merge branch '{branch}' into {current}");
                    return exec(&["merge", "--no-ff", "--no-edit", "-m", &message, id]);
                }
                return exec(&["merge", "--no-ff", "--no-edit", id]);
            }
            let parents = exec(&["show", "-s", "--no-show-signature", "--format=%P", id, "--"])?;
            let mut cmd = vec![
                if op == "m:cherry" {
                    "cherry-pick"
                } else {
                    "revert"
                },
                "--no-edit",
            ];
            if parents.split_whitespace().count() > 1 {
                cmd.extend(["-m", "1"]);
            }
            cmd.push(id);
            exec(&cmd)
        }
        ("m:apply", [file]) if Path::new(file).is_absolute() && Path::new(file).is_file() => {
            exec(&["apply", "--check", "--", file])?;
            exec(&["apply", "--", file])
        }
        _ => Err(format!("Invalid or unavailable menu operation: {op}")),
    }
}
