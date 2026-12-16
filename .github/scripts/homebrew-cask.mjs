import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [tag, assets] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error("Homebrew requires a stable version");
const version = tag.slice(1);
function digest(arch) {
  const dmg = readFileSync(join(assets, `dataz_${version}_${arch}.dmg`));
  if (!dmg.length) throw new Error("Empty DMG");
  return createHash("sha256").update(dmg).digest("hex");
}
writeFileSync(join(assets, "dataz.rb"), `cask "dataz" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${digest("arm64")}",
         intel: "${digest("x64")}"

  url "https://github.com/Mfuon2/dataz/releases/download/v#{version}/dataz_#{version}_#{arch}.dmg"
  name "Dataz"
  desc "Database IDE and SQL editor"
  homepage "https://github.com/Mfuon2/dataz"

  app "dataz.app"
  command_wrapper "dataz", executable: "/usr/bin/open", args: ["-a", "#{appdir}/dataz.app"]
end
`);
