import { describe, expect, it } from "vitest";
import { parsePluginInstallDeepLink } from "../pluginInstallDeepLink";

const PACKAGE_URL = "https://downloads.example.com/plugins/io.dbx.ssh/0.4.73/io.dbx.ssh-0.4.73-darwin-arm64.dbxp";

describe("parsePluginInstallDeepLink", () => {
  it("extracts the encoded package url", () => {
    const draft = parsePluginInstallDeepLink(`dataz://plugins/install?url=${encodeURIComponent(PACKAGE_URL)}`);
    expect(draft).toEqual({ url: PACKAGE_URL });
  });

  it("returns null for non-plugin links and junk", () => {
    expect(parsePluginInstallDeepLink("dataz://connection/new?type=mysql")).toBeNull();
    expect(parsePluginInstallDeepLink("dataz://plugins/installed?url=https://example.com/a.datazp")).toBeNull();
    expect(parsePluginInstallDeepLink("dataz://plugins/installation?url=https://example.com/a.datazp")).toBeNull();
    expect(parsePluginInstallDeepLink("")).toBeNull();
    expect(parsePluginInstallDeepLink("not a url")).toBeNull();
  });

  it("throws for matching links without a usable url param", () => {
    expect(() => parsePluginInstallDeepLink("dataz://plugins/install")).toThrow(/Missing url/);
    expect(() => parsePluginInstallDeepLink("dataz://plugins/install?url=")).toThrow(/Missing url/);
    expect(() => parsePluginInstallDeepLink(`dataz://plugins/install?url=${encodeURIComponent("ftp://example.com/a.datazp")}`)).toThrow(/http/);
    expect(() => parsePluginInstallDeepLink(`dataz://plugins/install?url=${encodeURIComponent(`https://example.com/${"a".repeat(2100)}`)}`)).toThrow(/too long/);
  });
});
