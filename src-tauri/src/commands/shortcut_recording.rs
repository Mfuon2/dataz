//! #11787 Host-side support for shortcut recording mode (Windows / WebView2).
//!
//! On Windows, WebView2 first consumes a set of "browser accelerator keys": `F5`/`Ctrl+R` (reload),
//! `Ctrl+F`/`F3` (find in page), `Ctrl+P` (print), `Ctrl+±` (zoom), `Ctrl+Shift+C`/`F12`
//! (DevTools), and back/forward/search keys. They are handled before the page, so the page never receives them (they can't be recorded),
//! and the host shouldn't let them actually run while recording either; pressing F5 would reload the whole webview and lose the recording state.
//!
//! While recording, this setting is turned off so these keys reach the page as ordinary keys and are swallowed by the recording mode;
//! leaving recording restores WebView2's default behaviour at once, and behaviour outside recording is unchanged (including the existing
//! relationship between the grid's F5 refresh and WebView2's default behaviour).
//!
//! Non-Windows platforms have no such interception (WKWebView / WebKitGTK don't consume these keys), so the command is a no-op there.

/// Recording mode and "browser accelerator keys enabled" are mutually exclusive: off while recording, WebView2 default the rest of the time.
#[cfg(any(target_os = "windows", test))]
fn browser_accelerator_keys_enabled(recording: bool) -> bool {
    !recording
}

#[cfg(target_os = "windows")]
fn apply_browser_accelerator_keys(webview: &tauri::webview::PlatformWebview, enabled: bool) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    // Settings3 is obtained from Settings (v1) via QueryInterface; `cast` comes from windows-core's
    // Interface trait (same version as the vendored wry / webview2-com-sys, both 0.61).
    use windows_core::Interface;

    let controller = webview.controller();
    // SAFETY: WebView2's COM contract requires calls on its owning UI thread, and the `with_webview` closure
    // is exactly what gets posted to the main thread. Interface availability is covered by each step's Result: `ICoreWebView2Settings3` needs
    // a newer runtime (≥ 92.0.902.0); without it the result is Err, which the caller only logs, affecting no functionality.
    let settings3 = unsafe {
        let core = controller.CoreWebView2().map_err(|error| error.to_string())?;
        let settings = core.Settings().map_err(|error| error.to_string())?;
        settings.cast::<ICoreWebView2Settings3>().map_err(|error| error.to_string())?
    };
    // SAFETY: Settings3 obtained in the same main-thread call and never sent across threads.
    unsafe { settings3.SetAreBrowserAcceleratorKeysEnabled(enabled) }.map_err(|error| error.to_string())
}

/// Called when the frontend enters/leaves shortcut recording mode. `with_webview` posts the closure to the main thread; the result isn't awaited here
/// (failures are only logged): turning off accelerator keys is a best-effort enhancement, and on failure recording still works, only those browser
/// accelerator keys still can't be recorded.
#[tauri::command]
pub fn set_shortcut_recording(window: tauri::WebviewWindow, recording: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let enabled = browser_accelerator_keys_enabled(recording);
        window
            .with_webview(move |webview| {
                if let Err(error) = apply_browser_accelerator_keys(&webview, enabled) {
                    eprintln!("[WARN] failed to toggle WebView2 browser accelerator keys: {error}");
                }
            })
            .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, recording);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::browser_accelerator_keys_enabled;

    #[test]
    fn recording_turns_browser_accelerator_keys_off() {
        assert!(!browser_accelerator_keys_enabled(true));
        assert!(browser_accelerator_keys_enabled(false));
    }
}
