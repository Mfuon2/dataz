# Pull request checks

1. Run the checks for the area you changed. For documentation, run `pnpm content:check` and `pnpm build` from `docs/`.
2. Review your staged changes with `git diff --cached --check`.
3. Open the pull request against `dev` and check its status with `gh pr checks`.
4. If a check fails, open the failing job log and fix the first actionable error. Confirm the check passed on the latest commit.
