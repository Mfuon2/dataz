use serde::{Deserialize, Serialize};

const RELEASES_API: &str = "https://api.github.com/repos/Mfuon2/dataz/releases";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangelogItem {
    pub title: String,
    #[serde(default)]
    pub desc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangelogSection {
    #[serde(default)]
    pub r#type: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub items: Vec<ChangelogItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangelogRelease {
    pub tag: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub sections: Vec<ChangelogSection>,
}

/// One row of the changelog index: everything a version list needs and nothing
/// from the release body, so opening the list never downloads every release.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangelogReleaseSummary {
    pub tag: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangelogIndex {
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub releases: Vec<ChangelogReleaseSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangelogData {
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub releases: Vec<ChangelogRelease>,
}

/// Normalize UI locale / short lang into `cn` or `en` (matches R2 file naming).
pub fn normalize_changelog_lang(lang: &str) -> &'static str {
    let trimmed = lang.trim();
    if trimmed.eq_ignore_ascii_case("cn")
        || trimmed.eq_ignore_ascii_case("zh")
        || trimmed.eq_ignore_ascii_case("zh-CN")
        || trimmed.eq_ignore_ascii_case("zh-TW")
    {
        "cn"
    } else {
        "en"
    }
}

fn is_app_release_tag(tag: &str) -> bool {
    let Some(version) = tag.strip_prefix('v') else {
        return false;
    };
    let mut parts = version.splitn(3, '.');
    let Some(major) = parts.next() else {
        return false;
    };
    let Some(minor) = parts.next() else {
        return false;
    };
    let Some(patch_and_suffix) = parts.next() else {
        return false;
    };
    if major.is_empty()
        || minor.is_empty()
        || !major.bytes().all(|byte| byte.is_ascii_digit())
        || !minor.bytes().all(|byte| byte.is_ascii_digit())
    {
        return false;
    }

    let patch_len = patch_and_suffix.bytes().take_while(u8::is_ascii_digit).count();
    if patch_len == 0 {
        return false;
    }
    let suffix = &patch_and_suffix[patch_len..];
    suffix.is_empty()
        || ((suffix.starts_with('.') || suffix.starts_with('-'))
            && suffix.len() > 1
            && suffix[1..].bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-'))
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    name: Option<String>,
    published_at: Option<String>,
    body: Option<String>,
    draft: bool,
}

impl GithubRelease {
    fn app_release(&self) -> bool {
        !self.draft && is_app_release_tag(&self.tag_name)
    }

    fn summary(&self) -> ChangelogReleaseSummary {
        ChangelogReleaseSummary {
            tag: self.tag_name.clone(),
            name: self.name.as_ref().filter(|name| !name.is_empty()).cloned().unwrap_or_else(|| self.tag_name.clone()),
            date: self.published_at.as_deref().unwrap_or("").split('T').next().unwrap_or("").to_string(),
        }
    }

    fn into_changelog(self) -> ChangelogRelease {
        let summary = self.summary();
        let items: Vec<_> = self
            .body
            .as_deref()
            .unwrap_or("")
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(|line| ChangelogItem {
                title: line.trim_start_matches(['#', '-', '*', ' ']).trim().to_string(),
                desc: String::new(),
            })
            .filter(|item| !item.title.is_empty())
            .collect();
        ChangelogRelease {
            tag: summary.tag,
            name: summary.name,
            date: summary.date,
            sections: if items.is_empty() {
                Vec::new()
            } else {
                vec![ChangelogSection { r#type: "changed".into(), title: "Release notes".into(), items }]
            },
        }
    }
}

async fn fetch_github_json<T: serde::de::DeserializeOwned>(url: &str) -> Result<T, String> {
    build_changelog_http_client()?
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| format!("Failed to load Dataz releases from GitHub: {e}"))?
        .json::<T>()
        .await
        .map_err(|e| format!("Failed to read Dataz releases: {e}"))
}

async fn fetch_app_releases() -> Result<Vec<GithubRelease>, String> {
    let releases: Vec<GithubRelease> = fetch_github_json(&format!("{RELEASES_API}?per_page=100")).await?;
    Ok(releases.into_iter().filter(GithubRelease::app_release).collect())
}

pub async fn fetch_changelog_index(_lang: &str) -> Result<ChangelogIndex, String> {
    let releases = fetch_app_releases().await?;
    Ok(ChangelogIndex {
        updated_at: releases.first().and_then(|release| release.published_at.clone()).unwrap_or_default(),
        releases: releases.iter().map(GithubRelease::summary).collect(),
    })
}

pub async fn fetch_changelog_release(_lang: &str, tag: &str) -> Result<ChangelogRelease, String> {
    let tag = tag.trim();
    if !is_app_release_tag(tag) {
        return Err(format!("Invalid changelog release tag: {tag}"));
    }
    let release: GithubRelease = fetch_github_json(&format!("{RELEASES_API}/tags/{tag}")).await?;
    if !release.app_release() || release.tag_name != tag {
        return Err(format!("GitHub did not return the requested app release {tag}"));
    }
    Ok(release.into_changelog())
}

pub async fn fetch_changelog(_lang: &str) -> Result<ChangelogData, String> {
    let releases = fetch_app_releases().await?;
    Ok(ChangelogData {
        updated_at: releases.first().and_then(|release| release.published_at.clone()).unwrap_or_default(),
        releases: releases.into_iter().map(GithubRelease::into_changelog).collect(),
    })
}

fn build_changelog_http_client() -> Result<reqwest::Client, String> {
    let mut builder =
        reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).user_agent("dataz-changelog");

    if let Some(proxy_url) = crate::update::system_proxy_url() {
        let proxy = reqwest::Proxy::all(&proxy_url).map_err(|e| format!("Invalid system proxy URL: {e}"))?;
        builder = builder.proxy(proxy);
    }

    builder.build().map_err(|e| format!("Failed to create HTTP client: {e}"))
}

#[cfg(test)]
mod tests {
    use super::{is_app_release_tag, normalize_changelog_lang, GithubRelease};

    #[test]
    fn normalizes_changelog_lang() {
        assert_eq!(normalize_changelog_lang("cn"), "cn");
        assert_eq!(normalize_changelog_lang("zh-CN"), "cn");
        assert_eq!(normalize_changelog_lang("zh-TW"), "cn");
        assert_eq!(normalize_changelog_lang("en"), "en");
        assert_eq!(normalize_changelog_lang("ja"), "en");
    }

    #[test]
    fn recognizes_only_app_release_tags() {
        assert!(is_app_release_tag("v0.5.66"));
        assert!(is_app_release_tag("v1.2.3-hotfix.1"));
        assert!(!is_app_release_tag("packages-v0.4.42"));
        assert!(!is_app_release_tag("agents-v0.2.64"));
        assert!(!is_app_release_tag("v0.5"));
        assert!(!is_app_release_tag("v0.5.x"));
    }

    #[test]
    fn parses_published_github_release_notes() {
        let release: GithubRelease = serde_json::from_value(serde_json::json!({
            "tag_name": "v0.6.79",
            "name": null,
            "published_at": "2026-12-15T20:50:17Z",
            "body": "- Fixed driver installation",
            "draft": false
        }))
        .unwrap();
        assert!(release.app_release());
        let release = release.into_changelog();
        assert_eq!(release.name, "v0.6.79");
        assert_eq!(release.date, "2026-12-15");
        assert_eq!(release.sections[0].items[0].title, "Fixed driver installation");
    }

    #[test]
    fn rejects_tags_that_could_escape_the_release_directory() {
        assert!(!is_app_release_tag("v0.6.62/../../latest"));
        assert!(!is_app_release_tag("v0.6.62?x=1"));
        assert!(!is_app_release_tag("../releases-cn"));
    }
}
