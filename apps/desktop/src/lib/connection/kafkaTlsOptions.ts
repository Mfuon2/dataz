export interface KafkaTlsConfig {
  ca_cert_path: string;
  client_cert_path: string;
  client_key_path: string;
}

function stringField(value: unknown, key: string): string {
  if (!value || typeof value !== "object") return "";
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field : "";
}

export function kafkaTlsFromExternalConfig(value: unknown): KafkaTlsConfig {
  const tls = value && typeof value === "object" ? (value as Record<string, unknown>).tls : undefined;
  return {
    ca_cert_path: stringField(tls, "ca_cert_path"),
    client_cert_path: stringField(tls, "client_cert_path"),
    client_key_path: stringField(tls, "client_key_path"),
  };
}

// Discriminated union result: the dialog layer throws on ok:false; with ok:true tls may be omitted.
export type KafkaTlsSectionResult = { ok: true; tls?: KafkaTlsConfig } | { ok: false; messageKey: string };

export function buildKafkaTlsSection(tls: KafkaTlsConfig, options: { clientCertEnabled: boolean }): KafkaTlsSectionResult {
  const caCertPath = tls.ca_cert_path.trim();
  const clientCertPath = tls.client_cert_path.trim();
  const clientKeyPath = tls.client_key_path.trim();

  // Switch off: cert/key are always dropped (form values stay in the dialog's reactive state, unaffected); only the CA applies.
  if (!options.clientCertEnabled) {
    if (!caCertPath) return { ok: true };
    return { ok: true, tls: { ca_cert_path: caCertPath, client_cert_path: "", client_key_path: "" } };
  }

  // Switch on: cert/key must come as a pair or it's a hard block; the message allows "both empty" (equivalent to one-way TLS).
  if (!clientCertPath !== !clientKeyPath) {
    return { ok: false, messageKey: "connection.mqKafkaTlsClientCertPairRequired" };
  }
  if (!caCertPath && !clientCertPath) return { ok: true };
  return { ok: true, tls: { ca_cert_path: caCertPath, client_cert_path: clientCertPath, client_key_path: clientKeyPath } };
}
