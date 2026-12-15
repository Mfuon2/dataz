//! Native-dialog messages for Windows startup failures, centralized for i18n.
//!
//! Startup-failure dialogs are shown before the webview exists (a missing or
//! damaged or outdated WebView2 runtime, or a window that never appears), so they cannot use
//! the frontend i18n resources. Native startup dialogs use English unless
//! the requested locale is French.
//!
//! Placeholders in templates:
//! - `{{log}}`  — full path of `startup.log`
//! - `{{url}}`  — download page for the appropriate installer
//! - `{{version}}` / `{{minimum}}` — current and minimum versions in the outdated-runtime dialog

/// Messages for one language. Templates contain `{{log}}` / `{{url}}` placeholders.
pub(crate) struct StartupMessages {
    pub title: &'static str,
    /// Repository releases page. A page rather than a file link:
    /// the dialog is built into the binary, which cannot know which release
    /// directory its package was published under, and it must still work after
    /// newer versions replace this one.
    pub download_page_url: &'static str,
    pub missing_runtime: &'static str,
    pub damaged_runtime: &'static str,
    pub outdated_runtime: &'static str,
    pub compatibility_failed: &'static str,
    pub recovery_disabled: &'static str,
}

impl StartupMessages {
    pub(crate) fn render_outdated_runtime(&self, version: &str, minimum_major: u32, log_path: &str) -> String {
        let template =
            self.outdated_runtime.replace("{{version}}", version).replace("{{minimum}}", &minimum_major.to_string());
        render_template(&template, log_path, self.download_page_url)
    }

    /// Fills the template placeholders. Unknown placeholders are left untouched
    /// so a translation mistake is visible instead of silently producing an empty
    /// dialog.
    pub(crate) fn render(&self, template: &'static str, log_path: &str, download_url: &str) -> String {
        render_template(template, log_path, download_url)
    }
}

fn render_template(template: &str, log_path: &str, download_url: &str) -> String {
    template.replace("{{log}}", log_path).replace("{{url}}", download_url)
}

const EN: StartupMessages = StartupMessages {
    title: "dataz could not start",
    download_page_url: "https://github.com/Mfuon2/dataz/releases",
    missing_runtime: "【dataz could not start】\nWebView2 is missing, so dataz cannot show its window.\n\nDownload the Windows 10 offline package from the dataz website and install it (the offline package bundles WebView2, no internet required). Click Yes to open the download page:\n{{url}}\n\nIf it still fails, send this log to the maintainer:\n{{log}}",
    damaged_runtime: "【dataz could not start】\nThe WebView2 runtime is damaged, so dataz cannot show its window.\n\nDownload the Windows 10 offline package from the dataz website and install it (it bundles WebView2 and repairs it during setup). Click Yes to open the download page:\n{{url}}\n\nIf it still fails, send this log to the maintainer:\n{{log}}",
    outdated_runtime: "Your WebView2 Runtime version is too old to start dataz.\n\nDetected version: {{version}}\nRequired version: {{minimum}} or later\n\nOpen the dataz website and choose the Windows 10 intranet installer. It includes WebView2, so you do not need a separate installer. On Windows 7, choose the Windows 7 dedicated installer. Click Yes to open the download page.\n{{url}}\n\nIf dataz still fails to start, send this log to the maintainer.\n{{log}}",
    compatibility_failed: "dataz tried several startup compatibility methods, but the main window still did not appear.\n\nIf the system WebView2 Runtime cannot start, for example because security software is blocking it, try the dedicated Windows 7 installer for x64 from the dataz website. It runs with the included WebView2 Runtime.\n{{url}}\n\nClick Yes to find the startup log and send it to the maintainer.\n{{log}}",
    recovery_disabled: "【dataz could not start】\nThe main window did not appear and automatic compatibility retries are disabled in this environment.\n\nSend this log to the maintainer for diagnosis. Click Yes to open the log folder:\n{{log}}",
};

const FR: StartupMessages = StartupMessages {
    title: "dataz n'a pas pu démarrer",
    download_page_url: "https://github.com/Mfuon2/dataz/releases",
    missing_runtime: "【dataz n'a pas pu démarrer】\nWebView2 est manquant, dataz ne peut donc pas afficher sa fenêtre.\n\nTéléchargez le paquet hors ligne Windows 10 depuis le site de dataz et installez-le (le paquet hors ligne inclut WebView2, aucune connexion Internet requise). Cliquez sur Oui pour ouvrir la page de téléchargement :\n{{url}}\n\nSi le problème persiste, envoyez ce journal au mainteneur :\n{{log}}",
    damaged_runtime: "【dataz n'a pas pu démarrer】\nLe runtime WebView2 est endommagé, dataz ne peut donc pas afficher sa fenêtre.\n\nTéléchargez le paquet hors ligne Windows 10 depuis le site de dataz et installez-le (il inclut WebView2 et le répare pendant l'installation). Cliquez sur Oui pour ouvrir la page de téléchargement :\n{{url}}\n\nSi le problème persiste, envoyez ce journal au mainteneur :\n{{log}}",
    outdated_runtime: "Votre version de WebView2 Runtime est trop ancienne pour démarrer dataz.\n\nVersion détectée : {{version}}\nVersion requise : {{minimum}} ou ultérieure\n\nOuvrez le site de dataz et choisissez l'installeur intranet Windows 10. Il inclut WebView2, vous n'avez donc pas besoin d'un installeur séparé. Sous Windows 7, choisissez l'installeur dédié Windows 7. Cliquez sur Oui pour ouvrir la page de téléchargement.\n{{url}}\n\nSi dataz ne démarre toujours pas, envoyez ce journal au mainteneur.\n{{log}}",
    compatibility_failed: "dataz a essayé plusieurs méthodes de compatibilité au démarrage, mais la fenêtre principale ne s'est toujours pas affichée.\n\nSi le WebView2 Runtime du système ne peut pas démarrer, par exemple parce qu'un logiciel de sécurité le bloque, essayez l'installeur dédié Windows 7 pour x64 depuis le site de dataz. Il fonctionne avec le WebView2 Runtime inclus.\n{{url}}\n\nCliquez sur Oui pour trouver le journal de démarrage et l'envoyer au mainteneur.\n{{log}}",
    recovery_disabled: "【dataz n'a pas pu démarrer】\nLa fenêtre principale ne s'est pas affichée et les nouvelles tentatives automatiques de compatibilité sont désactivées dans cet environnement.\n\nEnvoyez ce journal au mainteneur pour diagnostic. Cliquez sur Oui pour ouvrir le dossier du journal :\n{{log}}",
};

/// Normalize a BCP-47-ish locale tag and pick a catalog. Unknown locales fall
/// back to English, matching the existing native-UI behaviour.
pub(crate) fn messages_for_locale(locale: &str) -> &'static StartupMessages {
    let normalized = locale.trim().to_ascii_lowercase().replace('_', "-");
    if normalized == "fr" || normalized.starts_with("fr-") {
        return &FR;
    }
    &EN
}

/// Default recovery language before the frontend has loaded user preferences.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn current() -> &'static StartupMessages {
    messages_for_locale("en")
}

#[cfg(test)]
mod tests {
    use super::messages_for_locale;

    #[test]
    fn legacy_chinese_locales_use_english() {
        assert_eq!(messages_for_locale("zh-CN").title, "dataz could not start");
        assert_eq!(messages_for_locale("zh_CN").title, "dataz could not start");
        assert_eq!(messages_for_locale("zh-TW").title, "dataz could not start");
        assert_eq!(messages_for_locale("zh-HK").title, "dataz could not start");
        assert_eq!(messages_for_locale("zh-Hant").title, "dataz could not start");
    }

    #[test]
    fn french_locales_are_translated() {
        assert_eq!(messages_for_locale("fr-FR").title, "dataz n'a pas pu démarrer");
        assert_eq!(messages_for_locale("fr_FR").title, "dataz n'a pas pu démarrer");
        assert_eq!(messages_for_locale("fr").title, "dataz n'a pas pu démarrer");
    }

    #[test]
    fn unsupported_locales_fall_back_to_english() {
        assert_eq!(messages_for_locale("ja").title, "dataz could not start");
        assert_eq!(messages_for_locale("").title, "dataz could not start");
        assert_eq!(messages_for_locale("de-DE").title, "dataz could not start");
    }

    #[test]
    fn templates_render_both_placeholders() {
        let messages = messages_for_locale("zh-CN");
        let rendered =
            messages.render(messages.missing_runtime, r"C:\logs\startup.log", "https://example.test/setup.exe");
        assert!(rendered.contains(r"C:\logs\startup.log"));
        assert!(rendered.contains("https://example.test/setup.exe"));
        assert!(!rendered.contains("{{log}}"));
        assert!(!rendered.contains("{{url}}"));
    }

    #[test]
    fn outdated_runtime_dialog_shows_versions_and_dataz_download() {
        for (locale, offline_package, win7_package) in [
            ("fr-FR", "installeur intranet Windows 10", "installeur dédié Windows 7"),
            ("en-US", "Windows 10 intranet installer", "Windows 7 dedicated installer"),
        ] {
            let messages = messages_for_locale(locale);
            let rendered = messages.render_outdated_runtime("90.0.818.66", 99, r"C:\logs\startup.log");
            for expected in
                ["90.0.818.66", "99", messages.download_page_url, r"C:\logs\startup.log", offline_package, win7_package]
            {
                assert!(rendered.contains(expected), "{locale}: missing {expected}");
            }
            assert!(!rendered.contains("{{"), "{locale}: unresolved placeholder");
        }
    }

    #[test]
    fn compatibility_failure_shows_dataz_download_and_keeps_log_instructions() {
        for (locale, package) in [("fr-FR", "installeur dédié Windows 7"), ("en-US", "dedicated Windows 7 installer")]
        {
            let messages = messages_for_locale(locale);
            let log_path = r"C:\logs\startup.log";
            let rendered = messages.render(messages.compatibility_failed, log_path, messages.download_page_url);
            for expected in [package, log_path, messages.download_page_url] {
                assert!(rendered.contains(expected), "{locale}: missing {expected}");
            }
            assert!(!rendered.contains("{{"), "{locale}: unresolved placeholder");
        }
    }

    #[test]
    fn every_language_points_to_dataz_releases() {
        assert_eq!(messages_for_locale("zh-CN").download_page_url, "https://github.com/Mfuon2/dataz/releases");
        assert_eq!(messages_for_locale("zh-TW").download_page_url, "https://github.com/Mfuon2/dataz/releases");
        assert_eq!(messages_for_locale("fr-FR").download_page_url, "https://github.com/Mfuon2/dataz/releases");
        assert_eq!(messages_for_locale("en-US").download_page_url, "https://github.com/Mfuon2/dataz/releases");
        assert_eq!(messages_for_locale("").download_page_url, "https://github.com/Mfuon2/dataz/releases");
    }

    #[test]
    fn every_catalog_has_no_untranslated_placeholders_missing() {
        for messages in [&super::EN, &super::FR] {
            for template in [
                messages.missing_runtime,
                messages.damaged_runtime,
                messages.compatibility_failed,
                messages.recovery_disabled,
            ] {
                assert!(template.contains("{{log}}"));
                assert!(!messages.title.is_empty());
            }
        }
    }
}
