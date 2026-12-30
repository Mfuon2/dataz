# UI preview

`.github/workflows/ui-preview.yml` shows reviewers what a pull request does to the UI, the way
[yetone/magpie](https://github.com/yetone/magpie) does for its own — this is a port of that
pipeline, adapted to dbx's Tauri/frontend split. When a PR touches `apps/desktop/src/` (or
carries the `ui-preview` label), the workflow does this:

1. **publish.mjs detect** decides whether the PR is a UI change, and which lane it is:
   a diff that reaches `crates/`, `plugins/` or `src-tauri/` is a *rust* lane, anything else
   is a *web* lane. It puts a "recording…" note in a fixed block at the foot of the PR
   description, between `<!-- dbx-ui-preview:begin -->` and `<!-- dbx-ui-preview:end -->`.
2. **The record job** builds the PR's frontend (`pnpm build`) and runs it against a backend:
   the released dataz-web static binary (web lane — no Rust is built; the PR's `dist/` replaces
   the embedded frontend via `DATAZ_STATIC_DIR`), or dataz-web built from the PR (rust lane).
   **run.sh** starts it headless (`DATAZ_DISABLE_PASSWORD=1`, an isolated home), then
   **seed.mjs** fills it with made-up data, so a change that only shows with data can be seen:
   - two SQLite databases with fixed, deterministic content (orders/products/customers with
     a view, a trigger and foreign keys; an events table that pages), saved as two
     connections and really connected and queried through the app;
   - a saved-SQL folder with three files, and three days of query history (real executions
     plus seeded entries, a few failures among them).
3. The **plan job** sends the PR title, description and diff to DeepSeek on a
   separate runner. The record job consumes the resulting plan and walks it in
   Chromium, producing screenshots and, for interactive scenes, an MP4. It
   records failed steps in the manifest. A missing plan falls back to a screenshot.
4. **publish.mjs publish** puts the files under `pr-<n>/<sha>/` on the `ui-previews` branch,
   which GitHub Pages serves, and rewrites the block in the description: the video's poster
   links to the player page (GitHub won't embed a video it didn't host), the screenshots are
   shown inline, and the plan's summary / mismatch (what the description claims but the diff
   doesn't do) / unseen (what this sandbox can't show) notes go on top.

The plan job holds `PLAN_API_KEY` in the `ui-preview` environment and reads only
PR metadata and the diff. The record job runs the PR frontend and, for Rust
changes, its backend, with read-only repository permissions and no secrets.
The publish job uses the default branch scripts and consumes the preview artifacts.
For local use, the planner accepts `PLAN_API_URL` and `PLAN_MODEL`.

Known limits: the recording is of the web build, so desktop-shell behaviour (detached tabs,
OS dialogs) is not covered; in the web lane the backend is the released dataz-web, so a PR
whose frontend calls an endpoint newer than the release records that call failing — the
honest-notes fields are the place that shows up.

To run it locally against a dataz-web that already runs somewhere (all of record.mjs, none of
the starting):

```sh
cd .github/ui-preview && pnpm install --frozen-lockfile && pnpm exec playwright install chromium
DBX_URL=http://127.0.0.1:4280 PLAN_API_KEY=… DIFF_FILE=pr.diff PR_TITLE=… \
  OUT_DIR=/tmp/out SRC_DIR=../.. node record.mjs          # a plan from DeepSeek
PLAN_FILE=plan.json DBX_URL=… … node record.mjs           # or a hand-written plan
```

`seed.mjs dbs <dir>` writes the databases; `seed.mjs api <url> <dir> [--as <server path>]`
seeds a running instance (pass `--as` when the databases live where dataz-web runs, not where
you run the script — testing over an SSH tunnel).

To re-run it for a PR, use `gh workflow run ui-preview.yml -f pr=<n>`.
