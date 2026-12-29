// The encrypted-export passphrase is kept only in this session's memory and cleared on app restart or page reload.
// Unlike persistent storage such as localStorage, the plaintext secret never sits on disk,
// and neither same-origin scripts nor WebView storage inspection can read it outside the session.
let rememberedExportPassphrase = "";

// Remember the passphrase used for this encrypted export, so the export dialog prefills it next time in the same session
export function rememberExportPassphrase(passphrase: string) {
  rememberedExportPassphrase = passphrase;
}

// Read the passphrase used by the last encrypted export in this session, or an empty string
export function getRememberedExportPassphrase(): string {
  return rememberedExportPassphrase;
}

// Clear the remembered passphrase; used by tests to reset session state
export function clearRememberedExportPassphrase() {
  rememberedExportPassphrase = "";
}
