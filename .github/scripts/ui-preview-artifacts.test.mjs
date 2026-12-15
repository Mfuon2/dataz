import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readPreview } from "../ui-preview/publish.mjs";

test("only preview media with safe names and matching file signatures can be published", async (context) => {
  const dir = await mkdtemp(join(tmpdir(), "dbx-preview-test-"));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const pngHeader = Buffer.from("89504e470d0a1a0a", "hex");
  await writeFile(join(dir, "01-app.png"), pngHeader);
  await writeFile(join(dir, "02-invalid.png"), "This is no PNG.");
  await symlink("01-app.png", join(dir, "03-link.png"));
  await writeFile(join(dir, "manifest.json"), JSON.stringify({
    video: "preview.mp4",
    poster: "external.png",
    scenes: [{
      shots: ["01-app.png", "02-invalid.png", "03-link.png", "../04-outside.png", "script.html"].map((file) => ({ file })),
    }],
  }));
  const manifest = await readPreview(dir);
  assert.deepEqual(manifest.scenes[0].shots.map((shot) => shot.file), ["01-app.png"]);
  assert.equal(manifest.video, null);
  assert.equal(manifest.poster, null);
});
