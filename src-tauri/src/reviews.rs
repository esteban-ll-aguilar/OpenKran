use reqwest::{redirect::Policy, Client};
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;

static TOKENS: OnceLock<[Option<String>; 2]> = OnceLock::new();
// Run before Tauri creates worker threads. Do not pass review credentials
// down to child tools, editors or repository hooks.
pub fn initialize() {
    TOKENS.get_or_init(|| {
        [["GH_TOKEN", "GITHUB_TOKEN"], ["GITLAB_TOKEN", "GLAB_TOKEN"]].map(|names| {
            let token = names
                .iter()
                .find_map(|key| std::env::var(key).ok().filter(|v| !v.trim().is_empty()));
            for name in names {
                std::env::remove_var(name)
            }
            token
        })
    });
}

#[derive(Debug)]
struct Project {
    lab: bool,
    slug: String,
}
impl Project {
    fn parse(raw: &str) -> Result<Self, String> {
        let raw = raw.trim();
        for (host, lab) in [("github.com", false), ("gitlab.com", true)] {
            for prefix in [
                format!("git@{host}:"),
                format!("https://{host}/"),
                format!("ssh://git@{host}/"),
                format!("ssh://git@{host}:22/"),
            ] {
                let Some(path) = raw.strip_prefix(&prefix) else {
                    continue;
                };
                let path = path.trim_end_matches('/');
                let slug = path.strip_suffix(".git").unwrap_or(path);
                let parts = slug.split('/').collect::<Vec<_>>();
                if parts.len() < 2
                    || (!lab && parts.len() != 2)
                    || parts.iter().any(|s| {
                        matches!(*s, "" | "." | "..")
                            || !s
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
                    })
                {
                    break;
                }
                return Ok(Self {
                    lab,
                    slug: slug.into(),
                });
            }
        }
        Err("Select a github.com or gitlab.com remote using HTTPS or SSH.".into())
    }
    fn provider(&self) -> &'static str {
        if self.lab {
            "GitLab"
        } else {
            "GitHub"
        }
    }
    fn api(&self) -> String {
        if self.lab {
            format!(
                "https://gitlab.com/api/v4/projects/{}",
                self.slug.replace('/', "%2F")
            )
        } else {
            format!("https://api.github.com/repos/{}", self.slug)
        }
    }
    fn web(&self, kind: &str, n: u64) -> Result<String, String> {
        let action = match (self.lab, kind, n) {
            (false, "requests", 0) => "compare".into(),
            (true, "requests", 0) => "merge_requests/new".into(),
            (_, "issues", 0) => "issues/new".into(),
            (false, "requests", _) => format!("pull/{n}"),
            (true, "requests", _) => format!("merge_requests/{n}"),
            (_, "issues", _) => format!("issues/{n}"),
            _ => return Err("Unknown remote view".into()),
        };
        Ok(format!(
            "https://{}/{}/{}{action}",
            if self.lab { "gitlab.com" } else { "github.com" },
            self.slug,
            if self.lab { "-/" } else { "" }
        ))
    }
    fn token(&self) -> Option<String> {
        TOKENS
            .get()
            .and_then(|tokens| tokens[self.lab as usize].clone())
    }
    fn list_url(&self, kind: &str, page: u32) -> Result<String, String> {
        let endpoint = match (self.lab, kind) {
            (true, "requests") => "merge_requests",
            (false, "requests") => "pulls",
            (_, "issues") => "issues",
            _ => return Err("Unknown list".into()),
        };
        let filter = if self.lab {
            "state=opened&scope=all&order_by=updated_at"
        } else {
            "state=open&sort=updated&direction=desc"
        };
        Ok(format!(
            "{}/{endpoint}?{filter}&per_page=50&page={page}",
            self.api()
        ))
    }
    fn row(&self, r: &Value, kind: &str) -> Option<Value> {
        if kind == "issues" && r.get("pull_request").is_some() {
            return None;
        }
        let author = if self.lab { "author" } else { "user" };
        let login = if self.lab { "username" } else { "login" };
        let names = |key: &str| {
            r[key]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|u| u[login].as_str())
                .collect::<Vec<_>>()
        };
        let labels = r["labels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().or(v["name"].as_str()))
            .collect::<Vec<_>>();
        Some(json!({
            "number":r[if self.lab{"iid"}else{"number"}].as_u64()?,
            "title":r["title"].as_str()?,
            "author":r[author][login],"updated":r["updated_at"],
            "body":r[if self.lab{"description"}else{"body"}].as_str().unwrap_or("").chars().take(30000).collect::<String>(),
            "assignees":names("assignees"),"reviewers":names(if self.lab{"reviewers"}else{"requested_reviewers"}),"labels":labels,
            "draft":r["draft"].as_bool().unwrap_or(false),
            "head":if self.lab{&r["sha"]}else{&r["head"]["sha"]},
            "source":if self.lab{&r["source_branch"]}else{&r["head"]["ref"]},
            "target":if self.lab{&r["target_branch"]}else{&r["base"]["ref"]}
        }))
    }
    async fn list(&self, kind: &str, page: u32, token: Option<String>) -> Result<Value, String> {
        let raw = self
            .get(self.list_url(kind, page)?, token.as_deref())
            .await?;
        let rows = raw
            .iter()
            .filter_map(|r| self.row(r, kind))
            .collect::<Vec<_>>();
        Ok(
            json!({"provider":self.provider(),"project":self.slug,"authenticated":token.is_some(),"more":raw.len()==50,"rows":rows}),
        )
    }
    async fn discussion(
        &self,
        kind: &str,
        part: &str,
        n: u64,
        page: u32,
        token: Option<String>,
    ) -> Result<Value, String> {
        let route = match (self.lab, kind, part) {
            (true, "requests", "files") => format!("merge_requests/{n}/diffs"),
            (false, "requests", "files") => format!("pulls/{n}/files"),
            (true, "requests", "comments") => format!("merge_requests/{n}/notes"),
            (true, "issues", "comments") => format!("issues/{n}/notes"),
            (false, "requests" | "issues", "comments") => format!("issues/{n}/comments"),
            _ => return Err("Invalid review type".into()),
        };
        let raw = self
            .get(
                format!("{}/{route}?per_page=50&page={page}", self.api()),
                token.as_deref(),
            )
            .await?;
        let rows=raw.iter().map(|r|if part=="files"{
        json!({"file":r[if self.lab{"new_path"}else{"filename"}],"patch":r[if self.lab{"diff"}else{"patch"}]})
    }else{
        json!({"author":if self.lab{&r["author"]["username"]}else{&r["user"]["login"]},"body":r["body"],"date":r["created_at"]})
    }).collect::<Vec<_>>();
        Ok(json!({"rows":rows,"more":raw.len()==50}))
    }
    async fn get(&self, url: String, token: Option<&str>) -> Result<Vec<Value>, String> {
        let client = Client::builder()
            .user_agent("OpenKran/0.1")
            .redirect(Policy::none())
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| e.to_string())?;
        let mut req = client.get(url);
        if let Some(v) = token {
            req = if self.lab {
                req.header("PRIVATE-TOKEN", v)
            } else {
                req.bearer_auth(v)
            }
        }
        let mut resp = req.send().await.map_err(|e| e.without_url().to_string())?;
        let status = resp.status();
        if !status.is_success() {
            return Err(format!(
                "{} · {}. {}",
                self.provider(),
                status,
                match status.as_u16() {
                    401 | 404 => "Check repository access and your API token.",
                    403 | 429 => "Check permissions and API rate limits.",
                    _ => "Could not load data.",
                }
            ));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| e.without_url().to_string())?
        {
            if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
                return Err("Remote response exceeds 16 MiB".into());
            }
            bytes.extend_from_slice(&chunk)
        }
        let raw: Vec<Value> = serde_json::from_slice(&bytes).map_err(|_| "Invalid API response")?;
        Ok(raw)
    }
}

#[tauri::command]
pub async fn open_compare(
    path: String, remote: String, source: String, target: String,
) -> Result<(), String> {
    // Resolve through the repository, not a URL supplied by the webview.
    if [&source, &target].iter().any(|s| s.is_empty() || s.len() > 1024 || s.chars().any(char::is_control)) {
        return Err("Invalid comparison branch.".into());
    }
    let raw = tauri::async_runtime::spawn_blocking(move || crate::git::run(&path, "m:url", &[remote]))
        .await.map_err(|e| e.to_string())??;
    let project = Project::parse(&raw)?;
    let mut url = reqwest::Url::parse(&project.web("requests", 0)?).map_err(|e| e.to_string())?;
    if project.lab {
        url.query_pairs_mut().append_pair("merge_request[source_branch]", &source)
            .append_pair("merge_request[target_branch]", &target);
    } else {
        url.path_segments_mut().map_err(|_| "Invalid compare URL")?
            .push(&format!("{target}...{source}"));
        url.query_pairs_mut().append_pair("expand", "1");
    }
    open::that_detached(url.as_str()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn reviews(
    path: String,
    remote: String,
    kind: String,
    page: u32,
    number: Option<u64>,
    part: Option<String>,
) -> Result<Value, String> {
    let url =
        tauri::async_runtime::spawn_blocking(move || crate::git::run(&path, "m:url", &[remote]))
            .await
            .map_err(|e| e.to_string())??;
    let project = Project::parse(&url)?;
    if let Some(n) = number {
        if let Some(part) = part {
            return project
                .discussion(&kind, &part, n, page, project.token())
                .await;
        }
        open::that_detached(project.web(&kind, n)?).map_err(|e| e.to_string())?;
        return Ok(Value::Null);
    }
    if page == 0 || page > 10000 {
        return Err("Invalid page".into());
    }
    project.list(&kind, page, project.token()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_origin() {
        for s in [
            "https://github.com.evil.invalid/owner/repo",
            "git@github.com:../repo",
            "https://github.com/owner/repo?token",
            "https://user@github.com/x/y",
            "https://gitlab.com/owner/%2e%2e/project",
            "ssh://other.invalid/foo/bar",
        ] {
            assert!(Project::parse(s).is_err())
        }
        let p = Project::parse("git@gitlab.com:group/team/repo.git").unwrap();
        assert!(p
            .list_url("requests", 1)
            .unwrap()
            .contains("/group%2Fteam%2Frepo/merge_requests?"));
        assert_eq!(
            p.web("requests", 5).unwrap(),
            "https://gitlab.com/group/team/repo/-/merge_requests/5"
        );
    }
    #[test]
    fn github_issues_exclude_pulls() {
        let p = Project::parse("https://github.com/org/repo.git").unwrap();
        let raw = json!({"number":7,"title":"Patch","pull_request":{},"user":{"login":"dev"},"head":{"sha":"abc"},"requested_reviewers":[{"login":"reviewer"}]});
        assert!(p.row(&raw, "issues").is_none());
        let row = p.row(&raw, "requests").unwrap();
        assert_eq!(row["head"], "abc");
        assert_eq!(row["reviewers"][0], "reviewer");
    }
    #[test]
    fn gitlab_issue_numbers_are_project_local() {
        let p = Project::parse("ssh://git@gitlab.com/group/repo").unwrap();
        let row=p.row(&json!({"id":100,"iid":3,"title":"Bug","labels":["ui"],"author":{"username":"dev"}}),"issues").unwrap();
        assert_eq!(row["number"], 3);
        assert_eq!(row["labels"][0], "ui");
        assert_eq!(row["author"], "dev");
    }
    #[test]
    #[ignore = "Calls public hosts without authentication"]
    fn public_read() {
        let mut errors = Vec::new();
        for url in [
            "https://github.com/rust-lang/cargo",
            "https://gitlab.com/gitlab-org/gitlab",
        ] {
            let p = Project::parse(url).unwrap();
            for kind in ["requests", "issues"] {
                match tauri::async_runtime::block_on(p.list(kind, 1, None)) {
                    Ok(result) => {
                        let n = result["rows"].as_array().unwrap().len();
                        println!("{} {kind}: {n}", p.provider());
                        assert!(n > 0);
                        let number = result["rows"][0]["number"].as_u64().unwrap();
                        let part = if kind == "requests" {
                            "files"
                        } else {
                            "comments"
                        };
                        match tauri::async_runtime::block_on(p.discussion(kind,part,number,1,None)){
                Ok(rows)=>println!("{} {part}: {}",p.provider(),rows["rows"].as_array().unwrap().len()),
                Err(e) if p.lab && part=="comments" && e.contains("401 Unauthorized")=>println!("GitLab comments: authentication required; private read remains unverified"),
                Err(e)=>errors.push(e)
            }
                    }
                    Err(e) => errors.push(e),
                }
            }
        }
        assert!(errors.is_empty(), "{errors:?}");
    }
}
