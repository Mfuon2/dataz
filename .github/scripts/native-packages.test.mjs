import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

function manifest(name) {
  return JSON.parse(readFileSync(new URL(`../../packages/${name}/package.json`, import.meta.url), "utf8"));
}

for (const [wrapper, binary] of [["cli", "dataz"], ["mcp-server", "dataz-mcp"], ["plugin-cli", "dataz-plugin"]]) {
  test(`${wrapper} ships matching Dataz executables on every platform`, () => {
    const { optionalDependencies } = manifest(wrapper);
    const platforms = [];
    for (const [name, version] of Object.entries(optionalDependencies)) {
      assert.ok(name.startsWith("@dataz-app/"));
      const pkg = manifest(name.split("/")[1]);
      assert.equal(pkg.name, name);
      assert.equal(pkg.version, version);
      const platform = pkg.os[0];
      platforms.push(`${platform}-${pkg.cpu[0]}`);
      assert.deepEqual(pkg.bin, { [`${binary}-native`]: `bin/${binary}${platform === "win32" ? ".exe" : ""}` }, name);
      assert.ok(pkg.files.includes("bin"));
    }
    assert.deepEqual(platforms.sort(), ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"]);
  });
}
