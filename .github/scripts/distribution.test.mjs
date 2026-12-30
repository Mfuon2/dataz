import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { manifest, storeVersion } from "./store-package.mjs";

test("Store maps pre-1.0 releases monotonically and reserves the last component", () => {
  assert.equal(storeVersion("v0.6.79"), "1.6.79.0");
  assert.equal(storeVersion("v1.0.0"), "2.0.0.0");
  assert.equal(storeVersion("v0.6.79-beta.20261215.2"), "1.6.79.0");
  for (const version of ["dev", "v65535.0.0", "v0.65536.0", "v0.1.65536"]) assert.throws(() => storeVersion(version));
});

test("Store packages validate identity and escape publisher values", () => {
  const env = { STORE_NAME: "Example.Dataz", STORE_PUBLISHER: "CN=A&B", STORE_DISPLAY: "A <B>", RELEASE_TAG: "v0.6.79" };
  for (const arch of ["arm64", "x64"]) {
    const xml = manifest(env, arch);
    assert.ok(xml.includes(`ProcessorArchitecture="${arch}"`));
    assert.match(xml, /CN=A&amp;B/);
    assert.match(xml, /A &lt;B&gt;/);
  }
  assert.throws(() => manifest({}, "x64"));
  assert.throws(() => manifest(env, "x86"));
});

test("stable cask pins both disk images and rejects missing assets and beta tags", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "dataz-cask-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (tag) => execFileSync(process.execPath, [fileURLToPath(new URL("./homebrew-cask.mjs", import.meta.url)), tag, dir], { stdio: "pipe" });
  assert.throws(() => run("v1.0.0"));
  writeFileSync(join(dir, "dataz_1.0.0_arm64-macOS-apple-silicon.dmg"), "arm64");
  writeFileSync(join(dir, "dataz_1.0.0_x64-macOS-intel.dmg"), "x64");
  run("v1.0.0");
  const cask = readFileSync(join(dir, "dataz.rb"), "utf8");
  assert.ok(cask.includes('arch arm: "arm64-macOS-apple-silicon", intel: "x64-macOS-intel"'));
  assert.ok(cask.includes("dataz_#{version}_#{arch}.dmg"));
  assert.ok(cask.includes(`arm:   "${createHash("sha256").update("arm64").digest("hex")}"`));
  assert.ok(cask.includes(`intel: "${createHash("sha256").update("x64").digest("hex")}"`));
  assert.ok(cask.includes('command_wrapper "dataz", executable: "/usr/bin/open", args: ["-a", "#{appdir}/dataz.app"]'));
  assert.throws(() => run("v1.0.0-beta.20261215.2"));
});

test("release channels isolate production destinations", () => {
  const workflow = readFileSync(new URL("../workflows/release.yml", import.meta.url), "utf8");
  const store = workflow.split("\n  store-submit:\n")[1].split("runs-on:")[0];
  assert.ok(store.includes("!contains(github.ref_name, '-beta.')"));
  assert.match(workflow, /Generate Homebrew cask from signed disk images\n +if: "!contains\(github.ref_name, '-beta.'\)"/);
  assert.ok(!workflow.includes("HOMEBREW_TAP_TOKEN"));
  assert.ok(workflow.includes('channels=(beta)'));
  assert.ok(workflow.includes('channels=(stable latest)'));
  assert.ok(workflow.includes("skopeo copy --all --preserve-digests"));
});

test("Docker Hub credentials stay in the dedicated release environment", () => {
  const workflow = readFileSync(new URL("../workflows/release.yml", import.meta.url), "utf8");
  const hub = workflow.split("\n  docker-hub:\n")[1];
  assert.match(hub, /environment: dataz-dockerhub/);
  assert.match(hub, /vars\.DOCKERHUB_USERNAME/);
  assert.match(hub, /secrets\.DOCKERHUB_TOKEN/);
  assert.ok(hub.includes('skopeo login docker.io -u "$DOCKERHUB_USERNAME" --password-stdin'));
});

test("stable releases refresh the Docker Hub overview without risking the release", () => {
  const workflow = readFileSync(new URL("../workflows/release.yml", import.meta.url), "utf8");
  const hub = workflow.split("\n  docker-hub:\n")[1];
  assert.match(hub, /sparse-checkout: \|\n +\.github\/scripts\n +deploy\/dockerhub\n/);
  const step = hub.split("- name: Publish the Docker Hub overview\n")[1];
  assert.ok(step, "overview step exists");
  assert.match(step, /^ +if: steps\.login\.outputs\.ready == 'true' && !contains\(github\.ref_name, '-beta\.'\)\n +continue-on-error: true\n/);
  assert.match(step, /peter-evans\/dockerhub-description@[a-f0-9]{40} # v5/);
  assert.match(step, /repository: mfuon2\/dataz\n/);
  assert.match(step, /readme-filepath: \.\/deploy\/dockerhub\/README\.md/);
  // The old standalone workflow could never reach the tag-only token.
  assert.equal(existsSync(new URL("../workflows/dockerhub-description.yml", import.meta.url)), false);
});
