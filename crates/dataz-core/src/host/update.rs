pub use dataz_platform::version::{base_version, is_newer_version, normalize_version, parse_version};

use serde::{Deserialize, Serialize};

pub const RELEASE_DOWNLOAD_PREFIX: &str = "https://github.com/Mfuon2/dataz/releases/download/";
pub const STABLE_UPDATE_ENDPOINT: &str = "https://github.com/Mfuon2/dataz/releases/latest/download/latest.json";
const GITHUB_RELEASES_API: &str = "https://api.github.com/repos/Mfuon2/dataz/releases";

fn default_promoted() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct TauriRelease {
    pub version: String,
    #[serde(default)]
    pub channel: UpdateChannel,
    #[serde(default)]
    pub release_tag: Option<String>,
    #[serde(default = "default_promoted")]
    pub is_promoted: bool,
    /// Beta build version this stable release was promoted from. A promoted
    /// build is not rebuilt, so the installed binary still carries it.
    #[serde(default)]
    pub promoted_from: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub jdbc_plugin: Option<JdbcPluginLatest>,
    #[serde(skip)]
    pub github: Option<GithubReleaseMetadata>,
    // English release notes, filled from R2 latest-en.json (latest.json lacks this field).
    // build_update_info prefers it as release_notes.
    #[serde(skip)]
    pub notes_en: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct JdbcPluginLatest {
    pub version: String,
    pub protocol_version: u32,
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct GithubReleaseMetadata {
    pub name: Option<String>,
    pub html_url: Option<String>,
    pub body: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub portable_mode: bool,
    pub manual_update_only: bool,
    pub manifest_unavailable: bool,
    pub release_name: String,
    pub release_url: String,
    pub release_notes: String,
    pub channel: UpdateChannel,
    pub release_tag: String,
    pub is_promoted: bool,
    pub promoted_from: Option<String>,
}

pub async fn fetch_latest_release(locale: &str, source: crate::DownloadSource) -> Result<TauriRelease, String> {
    fetch_latest_release_for_channel(locale, source, UpdateChannel::Stable).await
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    #[default]
    Stable,
    Beta,
}

pub async fn fetch_latest_release_for_channel(
    _locale: &str,
    _source: crate::DownloadSource,
    channel: UpdateChannel,
) -> Result<TauriRelease, String> {
    let client = build_update_http_client()?;
    let beta_tag = match channel {
        UpdateChannel::Stable => None,
        UpdateChannel::Beta => Some(latest_beta_tag(&client).await?),
    };
    let endpoint = beta_tag.as_ref().map(|tag| format!("{RELEASE_DOWNLOAD_PREFIX}{tag}/latest.json"));
    let mut release = fetch_manifest(&client, endpoint.as_deref().unwrap_or(STABLE_UPDATE_ENDPOINT)).await?;
    if channel == UpdateChannel::Stable && !is_stable_manifest(&release) {
        // The latest redirect can lag publication. Retry only the stable tag
        // confirmed by GitHub. The installer still verifies its signed asset.
        let stable = latest_stable_release(&client).await?;
        let url = format!("{RELEASE_DOWNLOAD_PREFIX}{}/latest.json", stable.tag_name);
        release = fetch_manifest(&client, &url).await?;
        validate_stable_fallback(&release, &stable.tag_name)?;
    }
    if let Some(tag) = beta_tag {
        release.channel = UpdateChannel::Beta;
        release.is_promoted = false;
        release.release_tag = Some(tag);
    }
    if let Ok(github) = fetch_github_release_metadata(&client, release_identity_version(&release)).await {
        release.github = Some(github);
    }
    Ok(release)
}

/// The GitHub release listing can report a stable version when the updater
/// manifest is temporarily unavailable. Only the manifest authorizes an update
/// through the in-app installer.
pub async fn check_update_info(
    locale: &str,
    source: crate::DownloadSource,
    channel: UpdateChannel,
    current_version: &str,
) -> Result<UpdateInfo, String> {
    let manifest_error = match fetch_latest_release_for_channel(locale, source, channel).await {
        Ok(release) => return Ok(build_update_info(release, current_version)),
        Err(error) if error.starts_with(RATE_LIMIT) => return Err(error),
        Err(error) if channel == UpdateChannel::Stable => error,
        Err(error) => return Err(error),
    };

    let result = fetch_manual_stable_update_info(current_version).await;
    result.map_err(|error| format!("{manifest_error}. GitHub release lookup also failed: {error}"))
}

const RATE_LIMIT: &str = "GitHub has rate-limited the Dataz update check";

fn check_response(response: reqwest::Response) -> Result<reqwest::Response, String> {
    let headers = response.headers();
    let retry = headers.get("retry-after").and_then(|h| h.to_str().ok());
    let exhausted = headers.get("x-ratelimit-remaining").is_some_and(|h| h == "0");
    if response.status() == 429 || (response.status() == 403 && (exhausted || retry.is_some())) {
        let advice = match retry.and_then(|s| s.parse::<u64>().ok()) {
            Some(seconds) => format!("Try again in {seconds} seconds."),
            None => "Try again later.".to_owned(),
        };
        return Err(format!("{RATE_LIMIT}. {advice}"));
    }
    response.error_for_status().map_err(|e| e.to_string())
}

async fn fetch_manifest(client: &reqwest::Client, endpoint: &str) -> Result<TauriRelease, String> {
    check_response(
        client.get(endpoint).send().await.map_err(|error| format!("Failed to check for Dataz updates: {error}"))?,
    )?
    .json()
    .await
    .map_err(|error| format!("Failed to parse update response: {error}"))
}

fn is_stable_manifest(release: &TauriRelease) -> bool {
    // A promotion can retain the original beta tag. Build metadata may contain hyphens.
    release.channel == UpdateChannel::Stable && dataz_platform::version::is_stable_version(&release.version)
}

fn validate_stable_fallback(release: &TauriRelease, tag: &str) -> Result<(), String> {
    if !is_stable_manifest(release) || normalize_version(&release.version) != normalize_version(tag) {
        return Err("No matching stable Dataz update manifest is available.".to_string());
    }
    Ok(())
}

#[derive(Deserialize)]
struct StableRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    name: Option<String>,
    body: Option<String>,
}

async fn latest_stable_release(client: &reqwest::Client) -> Result<StableRelease, String> {
    let release: StableRelease = check_response(
        client
            .get(format!("{GITHUB_RELEASES_API}/latest"))
            .timeout(std::time::Duration::from_secs(8))
            .send()
            .await
            .map_err(|error| error.to_string())?,
    )?
    .json()
    .await
    .map_err(|error| error.to_string())?;
    let stable_tag = regex::Regex::new(r"^v[0-9]+\.[0-9]+\.[0-9]+$").unwrap();
    if release.draft || release.prerelease || !stable_tag.is_match(&release.tag_name) {
        return Err("GitHub did not return a stable Dataz version".to_string());
    }

    Ok(release)
}

async fn fetch_manual_stable_update_info(current_version: &str) -> Result<UpdateInfo, String> {
    let release = latest_stable_release(&build_update_http_client()?).await?;
    let version = normalize_version(&release.tag_name);
    Ok(UpdateInfo {
        current_version: current_version.to_string(),
        update_available: is_channel_update_available(UpdateChannel::Stable, &version, current_version),
        latest_version: version,
        portable_mode: false,
        manual_update_only: true,
        manifest_unavailable: true,
        release_name: release.name.unwrap_or_else(|| release.tag_name.clone()),
        release_url: format!("https://github.com/Mfuon2/dataz/releases/tag/{}", release.tag_name),
        release_notes: release.body.unwrap_or_default(),
        channel: UpdateChannel::Stable,
        release_tag: release.tag_name,
        is_promoted: true,
        promoted_from: None,
    })
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    prerelease: bool,
    draft: bool,
}

async fn latest_beta_tag(client: &reqwest::Client) -> Result<String, String> {
    let response = client
        .get(GITHUB_RELEASES_API)
        .query(&[("per_page", "100")])
        .send()
        .await
        .map_err(|error| format!("Failed to find Dataz beta releases: {error}"))?;
    let response = check_response(response)?;
    let releases = response.json::<Vec<GithubRelease>>().await.map_err(|error| error.to_string())?;
    let beta_tag = regex::Regex::new(r"^v[0-9]+\.[0-9]+\.[0-9]+-beta\.[0-9]{8}\.[0-9]+$").unwrap();
    releases
        .into_iter()
        .filter(|release| release.prerelease && !release.draft && beta_tag.is_match(&release.tag_name))
        .map(|release| release.tag_name)
        .reduce(|latest, tag| if is_newer_version(&tag, &latest) { tag } else { latest })
        .ok_or_else(|| "No dataz beta release is available.".to_string())
}

/// Manifests promoted before the Release moved to its stable tag publish the
/// stable base version in `version` but keep the beta tag in `release_tag`;
/// GitHub metadata and R2 release notes are both keyed by that tag.
fn release_identity_version(release: &TauriRelease) -> &str {
    release.release_tag.as_deref().unwrap_or(&release.version)
}

fn build_update_http_client() -> Result<reqwest::Client, String> {
    let mut builder =
        reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).user_agent("dataz-update-checker");

    if let Some(proxy_url) = system_proxy_url() {
        let proxy = reqwest::Proxy::all(&proxy_url).map_err(|e| format!("Invalid system proxy URL: {e}"))?;
        builder = builder.proxy(proxy);
    }

    builder.build().map_err(|e| format!("Failed to create HTTP client: {e}"))
}

pub use dataz_platform::proxy::system_proxy_url;

async fn fetch_github_release_metadata(
    client: &reqwest::Client,
    version: &str,
) -> Result<GithubReleaseMetadata, String> {
    let url = format!("{GITHUB_RELEASES_API}/tags/v{}", normalize_version(version));
    client
        .get(url)
        .header(reqwest::header::USER_AGENT, "dataz-update-checker")
        .timeout(std::time::Duration::from_secs(3))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("{e}"))?
        .json::<GithubReleaseMetadata>()
        .await
        .map_err(|e| format!("Failed to parse GitHub release response: {e}"))
}

pub fn build_update_info(release: TauriRelease, current_version: &str) -> UpdateInfo {
    let latest_version = normalize_version(&release.version);
    let update_available = is_channel_update_available(release.channel, &latest_version, current_version)
        && stable_release_advances_installed_build(&release, current_version);
    let github = release.github.as_ref();
    let release_notes = non_empty(release.notes_en.as_deref())
        .map(ToOwned::to_owned)
        .or_else(|| canonical_release_notes(release.notes.as_deref()))
        .or_else(|| github.and_then(|metadata| non_empty(metadata.body.as_deref())).map(ToOwned::to_owned))
        .unwrap_or_default();
    let release_name = github
        .and_then(|metadata| non_empty(metadata.name.as_deref()))
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("dataz v{latest_version}"));
    let release_tag = release.release_tag.unwrap_or_else(|| format!("v{latest_version}"));
    let release_url = github
        .and_then(|metadata| non_empty(metadata.html_url.as_deref()))
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("https://github.com/Mfuon2/dataz/releases/tag/{release_tag}"));
    UpdateInfo {
        update_available,
        portable_mode: false,
        manual_update_only: false,
        manifest_unavailable: false,
        current_version: current_version.to_string(),
        release_name,
        release_url,
        release_notes,
        latest_version,
        channel: release.channel,
        release_tag,
        is_promoted: release.is_promoted,
        promoted_from: release.promoted_from,
    }
}

/// Whether downloading this stable release would actually move the user forward.
///
/// A promoted stable release is not rebuilt, so the installed binary keeps the
/// beta version it was published with while the stable manifest exposes the base
/// version. Downloading it is a no-op for that build and a downgrade for a
/// *later* beta of the same base. Someone running an older beta build still
/// needs the stable download (#15341), so the comparison is by version, not by
/// base version.
fn stable_release_advances_installed_build(release: &TauriRelease, current_version: &str) -> bool {
    if !release.is_promoted || release.channel != UpdateChannel::Stable {
        return true;
    }
    let Some(shipped) = shipped_beta_build(release) else {
        return true;
    };
    is_newer_version(&shipped, &normalize_version(current_version))
}

/// The prerelease build a promoted stable manifest says it ships.
///
/// Modern manifests name it in `promoted_from`; before a promotion moved to the
/// stable tag the beta tag sat in `release_tag` while `version` carried the base
/// version. Entries that belong to another base version cannot describe this
/// release — `release_tag_for_version` in `src-tauri` rejects that shape when it
/// creates tags — so they are ignored instead of suppressing an update. That
/// also means a manifest whose `version` moved to the next base while
/// `promoted_from` still names the previous one is treated as a fresh artifact:
/// re-offering it is the safe direction, and the alternative would hide a real
/// update behind a stale field.
fn shipped_beta_build(release: &TauriRelease) -> Option<String> {
    let advertised_base = base_version(&release.version);
    [release.promoted_from.as_deref(), release.release_tag.as_deref()]
        .into_iter()
        .flatten()
        .map(normalize_version)
        .find(|candidate| {
            !candidate.is_empty() && candidate.contains('-') && base_version(candidate) == advertised_base
        })
}

/// Whether `latest_version` is worth offering on `channel` compared to `current_version`.
///
/// This is pure channel arithmetic, so the Tauri updater's version comparator
/// can call it with nothing but two version strings. Suppressing the build that
/// a promoted stable release already ships needs `promoted_from`, so it lives in
/// [`build_update_info`]; that is also the gate the UI reads before it offers a
/// download. Ranking a base release above its own prerelease therefore stays
/// true here - a user on a *different* beta build of the same base version must
/// still get the stable build (#15341).
pub fn is_channel_update_available(channel: UpdateChannel, latest_version: &str, current_version: &str) -> bool {
    if is_newer_version(latest_version, current_version) {
        return true;
    }
    if matches!(channel, UpdateChannel::Beta) {
        // SemVer ranks `0.6.60-beta.N` below `0.6.60`. A user who explicitly
        // opts into beta must still be able to move from the stable build of
        // that base version to its beta builds.
        let latest = normalize_version(latest_version);
        let current = normalize_version(current_version);
        let latest_base = latest.split(['-', '+']).next().unwrap_or_default();
        let current_base = current.split(['-', '+']).next().unwrap_or_default();
        return latest.contains('-') && latest_base == current_base && !current.contains('-');
    }
    false
}

fn canonical_release_notes(notes: Option<&str>) -> Option<String> {
    let notes = non_empty(notes)?;
    // Tauri's generated updater notes are a transport fallback, not the curated release notes.
    if notes.starts_with("## What's Changed") || notes == "See the assets below to download and install." {
        return None;
    }
    Some(notes.to_owned())
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.and_then(|value| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(value)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::{
        build_update_info, normalize_version, release_identity_version, GithubReleaseMetadata, TauriRelease,
        UpdateChannel,
    };

    #[test]
    fn stable_feed_skips_prereleases_and_checks_fallback_identity() {
        let manifest = |json: &str| serde_json::from_str::<TauriRelease>(json).unwrap();
        for beta in [
            manifest(r#"{"version":"1.2.3-beta.1"}"#),
            manifest(r#"{"version":"1.2.3","channel":"beta"}"#),
            manifest(r#"{"version":"1.2.3-rc.1+build"}"#),
        ] {
            assert!(!super::is_stable_manifest(&beta));
            assert!(super::validate_stable_fallback(&beta, "v1.2.3").is_err());
        }
        let promoted = manifest(r#"{"version":"1.2.3","release_tag":"v1.2.3-beta.1"}"#);
        assert!(super::validate_stable_fallback(&promoted, "v1.2.3").is_ok());
        assert!(super::validate_stable_fallback(&promoted, "v1.2.4").is_err());
        assert!(super::is_stable_manifest(&manifest(r#"{"version":"1.2.3+build-one"}"#)));
    }

    #[test]
    fn parses_jdbc_plugin_metadata_from_latest_json() {
        let release: TauriRelease = serde_json::from_str(
            r#"{
              "version": "0.5.12",
              "jdbc_plugin": {
                "version": "0.1.3",
                "protocol_version": 1,
                "url": "https://github.com/Mfuon2/dataz/releases/latest/download/dataz-jdbc-plugin-latest.zip"
              },
              "platforms": {}
            }"#,
        )
        .unwrap();

        let jdbc = release.jdbc_plugin.unwrap();

        assert_eq!(jdbc.version, "0.1.3");
        assert_eq!(jdbc.protocol_version, 1);
        assert_eq!(jdbc.url, "https://github.com/Mfuon2/dataz/releases/latest/download/dataz-jdbc-plugin-latest.zip");
        assert_eq!(release.channel, UpdateChannel::Stable);
        assert!(release.is_promoted);
    }

    #[test]
    fn promoted_from_is_read_from_the_manifest_and_exposed_in_update_info() {
        let promoted: TauriRelease = serde_json::from_str(
            r#"{
              "version": "0.6.60",
              "channel": "stable",
              "release_tag": "v0.6.60",
              "is_promoted": true,
              "promoted_from": "0.6.60-beta.20261028.1",
              "platforms": {}
            }"#,
        )
        .unwrap();
        assert_eq!(
            build_update_info(promoted, "0.6.60-beta.20261028.1").promoted_from.as_deref(),
            Some("0.6.60-beta.20261028.1")
        );

        // Manifests written before promotions recorded their source stay valid.
        let legacy: TauriRelease = serde_json::from_str(r#"{ "version": "0.6.59", "platforms": {} }"#).unwrap();
        assert_eq!(build_update_info(legacy, "0.6.59").promoted_from, None);
    }

    #[test]
    fn update_info_prefers_github_release_metadata() {
        let release = TauriRelease {
            version: "0.5.3".to_string(),
            channel: UpdateChannel::Stable,
            release_tag: None,
            is_promoted: false,
            promoted_from: None,
            notes: Some("See the assets below to download and install.".to_string()),
            jdbc_plugin: None,
            github: Some(GithubReleaseMetadata {
                name: Some("Dataz v0.5.3".to_string()),
                html_url: Some("https://github.com/Mfuon2/dataz/releases/tag/v0.5.3".to_string()),
                body: Some("### 新功能\n\n真实发布说明".to_string()),
            }),
            notes_en: None,
        };

        let info = build_update_info(release, "0.5.2");

        assert_eq!(info.release_name, "Dataz v0.5.3");
        assert_eq!(info.release_url, "https://github.com/Mfuon2/dataz/releases/tag/v0.5.3");
        assert_eq!(info.release_notes, "### 新功能\n\n真实发布说明");
        assert!(!info.portable_mode);
    }

    #[test]
    fn update_info_prefers_english_notes_when_present() {
        // When notes_en is present it takes precedence over the GitHub release body, so the in-app update prompt shows English
        let release = TauriRelease {
            version: "0.5.3".to_string(),
            channel: UpdateChannel::Stable,
            release_tag: None,
            is_promoted: false,
            promoted_from: None,
            notes: Some("See the assets below to download and install.".to_string()),
            jdbc_plugin: None,
            github: Some(GithubReleaseMetadata {
                name: Some("Dataz v0.5.3".to_string()),
                html_url: Some("https://github.com/Mfuon2/dataz/releases/tag/v0.5.3".to_string()),
                body: Some("### 新功能\n\n真实发布说明".to_string()),
            }),
            notes_en: Some("### New Features\n\nReal release notes".to_string()),
        };

        let info = build_update_info(release, "0.5.2");

        assert_eq!(info.release_notes, "### New Features\n\nReal release notes");
    }

    #[test]
    fn update_info_ignores_generated_notes_when_curated_notes_are_unavailable() {
        let release = TauriRelease {
            version: "0.5.3".to_string(),
            channel: UpdateChannel::Stable,
            release_tag: None,
            is_promoted: false,
            promoted_from: None,
            notes: Some("## What's Changed\n* generated item".to_string()),
            jdbc_plugin: None,
            github: None,
            notes_en: None,
        };

        let info = build_update_info(release, "0.5.2");

        assert_eq!(info.release_notes, "");
    }

    #[test]
    fn beta_release_url_uses_the_prerelease_tag_without_github_metadata() {
        let release = TauriRelease {
            version: "0.6.60-beta.20261028.1".to_string(),
            channel: UpdateChannel::Beta,
            release_tag: Some("v0.6.60-beta.20261028.1".to_string()),
            is_promoted: false,
            promoted_from: None,
            notes: None,
            jdbc_plugin: None,
            github: None,
            notes_en: None,
        };

        let info = build_update_info(release, "0.6.59");

        assert_eq!(info.release_url, "https://github.com/Mfuon2/dataz/releases/tag/v0.6.60-beta.20261028.1");
    }

    #[test]
    fn release_identity_follows_the_tag_of_a_promoted_beta() {
        let promoted = TauriRelease {
            version: "0.6.60".to_string(),
            channel: UpdateChannel::Stable,
            release_tag: Some("v0.6.60-beta.20261028.1".to_string()),
            is_promoted: true,
            promoted_from: None,
            notes: None,
            jdbc_plugin: None,
            github: None,
            notes_en: None,
        };
        // latest-en.json is keyed by the tag, so a promoted beta must not be matched by its base version.
        assert_eq!(normalize_version(release_identity_version(&promoted)), "0.6.60-beta.20261028.1");

        let legacy = TauriRelease { release_tag: None, ..promoted };
        assert_eq!(release_identity_version(&legacy), "0.6.60");
    }

    #[test]
    fn stable_channel_does_not_reoffer_the_promoted_beta_build() {
        let release = TauriRelease {
            version: "0.6.60".to_string(),
            channel: UpdateChannel::Stable,
            release_tag: Some("v0.6.60-beta.20261028.1".to_string()),
            is_promoted: true,
            promoted_from: None,
            notes: None,
            jdbc_plugin: None,
            github: None,
            notes_en: None,
        };

        let info = build_update_info(release, "0.6.60-beta.20261028.1");

        assert!(!info.update_available);
    }

    #[test]
    fn stable_channel_reoffers_the_release_to_a_different_beta_build_of_the_same_base() {
        // #15341: the user runs 0.6.72-beta.20261119.1 while the stable release
        // was promoted from 0.6.72-beta.20261119.2. Their build is not the
        // shipped artifact, so "no update" is wrong.
        let promoted_release = |promoted_from: Option<&str>| TauriRelease {
            version: "0.6.72".to_string(),
            channel: UpdateChannel::Stable,
            release_tag: Some("v0.6.72".to_string()),
            is_promoted: true,
            promoted_from: promoted_from.map(ToOwned::to_owned),
            notes: None,
            jdbc_plugin: None,
            github: None,
            notes_en: None,
        };

        assert!(
            build_update_info(promoted_release(Some("0.6.72-beta.20261119.2")), "0.6.72-beta.20261119.1")
                .update_available
        );
        assert!(build_update_info(promoted_release(None), "0.6.72-beta.20261119.1").update_available);
        assert!(build_update_info(promoted_release(Some("0.6.72-beta.20261119.2")), "0.6.71").update_available);
        // The promoted build itself already is the stable artifact.
        assert!(
            !build_update_info(promoted_release(Some("0.6.72-beta.20261119.2")), "0.6.72-beta.20261119.2")
                .update_available
        );
        assert!(
            !build_update_info(promoted_release(Some("v0.6.72-beta.20261119.2")), "0.6.72-beta.20261119.2")
                .update_available
        );
        // A later beta of the same base must not be "updated" down to the
        // promoted build, and build metadata is not a different build.
        assert!(
            !build_update_info(promoted_release(Some("0.6.72-beta.20261119.2")), "0.6.72-beta.20261120.1")
                .update_available
        );
        assert!(
            !build_update_info(promoted_release(Some("0.6.72-beta.20261119.2")), "0.6.72-beta.20261119.2+local.7")
                .update_available
        );
        // An empty `promoted_from` names no build, so the base release is offered.
        assert!(build_update_info(promoted_release(Some("")), "0.6.72-beta.20261119.1").update_available);
    }

    #[test]
    fn a_release_tag_from_another_base_does_not_suppress_the_update() {
        // #15341 review: a lagging/incorrect tag must not hide a newer stable
        // release from the build that tag happens to name.
        let release = TauriRelease {
            version: "0.6.73".to_string(),
            channel: UpdateChannel::Stable,
            release_tag: Some("v0.6.72-beta.20261119.2".to_string()),
            is_promoted: true,
            promoted_from: None,
            notes: None,
            jdbc_plugin: None,
            github: None,
            notes_en: None,
        };

        assert!(build_update_info(release, "0.6.72-beta.20261119.2").update_available);
    }

    #[test]
    fn an_unpromoted_stable_release_still_updates_beta_builds_of_its_base() {
        let release = TauriRelease {
            version: "0.6.72".to_string(),
            channel: UpdateChannel::Stable,
            release_tag: Some("v0.6.72".to_string()),
            is_promoted: false,
            promoted_from: None,
            notes: None,
            jdbc_plugin: None,
            github: None,
            notes_en: None,
        };

        assert!(build_update_info(release, "0.6.72-beta.20261119.1").update_available);
    }

    #[test]
    fn beta_channel_offers_same_base_prerelease_from_stable_build() {
        assert!(super::is_channel_update_available(UpdateChannel::Beta, "0.6.60-beta.20261028.1", "0.6.60"));
        assert!(super::is_channel_update_available(
            UpdateChannel::Beta,
            "0.6.60-beta.20261028.2",
            "0.6.60-beta.20261028.1"
        ));
        // Channel arithmetic ranks the base release above its prerelease; the
        // promoted-build suppression belongs to build_update_info, which knows
        // which build the release actually ships.
        assert!(super::is_channel_update_available(UpdateChannel::Stable, "0.6.60", "0.6.60-beta.20261028.1"));
        assert!(!super::is_channel_update_available(UpdateChannel::Stable, "0.6.60", "0.6.60"));
    }
}

#[cfg(test)]
#[tokio::test]
async fn throttled_manifest_reports_delay_without_repeating_request() {
    use std::io::{Read, Write};
    let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/latest.json", socket.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut stream, _) = socket.accept().unwrap();
        let mut request = [0; 4096];
        assert!(stream.read(&mut request).unwrap() > 0);
        stream
            .write_all(
                b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 90\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .unwrap();
    });
    let client = reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(3)).build().unwrap();
    let error = fetch_manifest(&client, &endpoint).await.err().unwrap();
    server.join().unwrap();
    assert!(error.starts_with(RATE_LIMIT) && error.contains("90 seconds"));
}
