# Publish Dataz desktop releases

The default branch is **stable**. Day-to-day development starts on **dev**. If your Apple and updater secrets are already configured, go to section 5. Sections 1–4 cover initial setup and credential renewal.

| Branch | How changes enter | Result |
| --- | --- | --- |
| dev | Direct push or a feature pull request | CI only. No desktop release. |
| beta | Merge a pull request from dev | Automatically publish a public GitHub prerelease. |
| stable | Merge a pull request from beta | Automatically publish a public production GitHub release. |
| main | Legacy branch outside the promotion path | No Dataz desktop release. |

The branch selects the channel. No repository variable, manual version bump, hand-created tag, workflow button or release draft is required. The release workflow builds Apple Silicon and Intel Mac packages, Linux x64 and ARM64 packages and JDBC. It verifies Apple signing and notarization, signs updater assets and publishes release notes and files to [Dataz releases](https://github.com/Mfuon2/dataz/releases).

Both channels are **public**. Beta is marked as a prerelease. Stable is a regular release that can reach existing users. Microsoft handles Windows signing after Store certification. This workflow does not publish to the Mac App Store, npm, the plugin marketplace or the agent registry.

## Where users download Dataz

The [Releases page](https://github.com/Mfuon2/dataz/releases) lists installers after the build, signing and upload jobs finish. A tag can appear several hours earlier. Choose the release matching your channel and processor.

| Platform | Download |
| --- | --- |
| Apple Silicon or Intel Mac | arm64 or x64 DMG |
| Linux ARM64 or x86-64 | AppImage, DEB or RPM for the matching architecture |
| Windows 10 (build 19041+) and 11 on ARM64 or x64 | GitHub setup EXE or Microsoft Store after certification. Requires WebView2. |

Linux compatibility depends on the processor, libc, WebKitGTK and distribution. Use DEB on compatible Debian-based systems, RPM on compatible RPM systems, or try AppImage with FUSE. Dataz Web in Docker is another option on hosts with a compatible container engine. Desktop releases target Windows 10 and later. Windows 7 compatibility checks for individual agents are separate from desktop releases.

## Set up Microsoft Store distribution

1. Start at [Microsoft Store developer registration](https://storedeveloper.microsoft.com/). Choose the free individual flow if eligible, sign in and complete identity verification privately.
2. In [Partner Center](https://partner.microsoft.com/dashboard), create an MSIX app, reserve **Dataz** and open **Product identity**.
3. Open [Actions variables](https://github.com/Mfuon2/dataz/settings/variables/actions) and create four repository variables. Copy the exact identity name into `STORE_NAME`, the complete publisher string including `CN=` into `STORE_PUBLISHER`, the publisher display name into `STORE_DISPLAY` and the Store ID into `STORE_PRODUCT_ID`. Leave `STORE_SUBMIT` unset.
4. After the workflow reaches stable, open **Actions → Release → the stable run → Artifacts → dataz-store-submission**. Extract `dataz.msixbundle`. The build combines x64 and ARM64. Store versions add one to the major number and reserve the fourth component for Microsoft, so 0.6.79 maps to 1.6.79.0. Beta bundles are for validation only.
5. In Partner Center start the first submission. Upload the stable bundle, complete the listing, screenshots, pricing, availability, privacy and age ratings. Explain that the full-trust desktop IDE accesses local files and connects to user-selected database servers. Submit for certification. Distribute the certified app through its Store page. Store builds disable Dataz self-updates.
6. Once the first publication succeeds, [configure the submission API](https://learn.microsoft.com/en-us/windows/uwp/monetize/create-and-manage-submissions-using-windows-store-services) with an authorized Microsoft Entra application. Create the GitHub environment `dataz-store` and add `PARTNER_CENTER_TENANT_ID`, `PARTNER_CENTER_SELLER_ID`, `PARTNER_CENTER_CLIENT_ID` and `PARTNER_CENTER_CLIENT_SECRET` as environment secrets. Set repository variable `STORE_SUBMIT` to `true`. Future stable releases submit automatically for Microsoft review. Monitor certification in Partner Center.

## Configure Docker Hub and Homebrew

1. Create the public [Docker Hub repository](https://hub.docker.com/repository/create) named `dataz` under `mfuon2`. GitHub and Docker Hub have separate visibility settings.
2. Create a [Docker Hub personal access token](https://app.docker.com/settings/personal-access-tokens) with Read & Write access. From the Dataz checkout, run `python3 scripts/setup-dockerhub.py` in Terminal. Paste the token at the hidden prompt. Run the same command to rotate it.
3. The helper checks the GitHub account and tag restrictions, sets the repository variable `DOCKERHUB_USERNAME` to `mfuon2` and writes `DOCKERHUB_TOKEN` to the `dataz-dockerhub` environment. Only release tags matching `v*` can use this environment. The Docker Hub job mirrors the verified GHCR digest for both architectures. Without a token, the job warns and skips mirroring.
4. The [Homebrew tap](https://github.com/Mfuon2/homebrew-tap) checks public Dataz releases twice an hour. Its own workflow verifies both Mac disk images and updates the stable and beta casks separately. No cross-repository token is needed.

### Install Dataz with Homebrew

Dataz is distributed through the [Dataz tap](https://github.com/Mfuon2/homebrew-tap) outside Homebrew’s default repositories. Register the tap once per Mac before installing the cask. Choose one channel.

#### Stable

```sh
brew tap mf/tap https://github.com/Mfuon2/homebrew-tap.git
brew install --cask mf/tap/dataz
```

If Homebrew asks for confirmation, review the cask and run `brew trust --cask mf/tap/dataz` before retrying the install.

#### Beta

```sh
brew tap mf/tap https://github.com/Mfuon2/homebrew-tap.git
brew install --cask mf/tap/dataz@beta
```

If prompted, review the beta cask and run `brew trust --cask mf/tap/dataz@beta` before retrying.

Update the stable app with `brew upgrade --cask mf/tap/dataz`.

Run `dataz` to open the IDE from the same terminal or `dataz ./query.sql` to open a file. The launcher returns immediately. If the app was installed before the launcher was added, run `brew update` and then `brew reinstall --cask mf/tap/dataz` once. Substitute `mf/tap/dataz@beta` for the beta channel.

The standalone database CLI also uses the command `dataz`. To preserve an existing CLI command, install the cask with `--no-binaries` and launch the IDE with `open -a dataz`.

See [Homebrew tap trust](https://docs.brew.sh/Tap-Trust) for how Homebrew resolves third-party names.

## Run Dataz Web from GitHub Packages

After desktop publication the same workflow builds `ghcr.io/mfuon2/dataz` for Linux amd64 and arm64. It publishes the exact version tag, checks both architectures, then updates `beta` for prereleases or `stable` and `latest` for production. For the first publication, open the package settings and verify public visibility before sharing the pull command. A private package requires an owner to change visibility.

To run the stable image locally, set a strong login password in your shell's `DATAZ_PASSWORD` environment variable and run the following command. It publishes the container on host port 4225, because the Dataz desktop app already uses 4224.

```sh
docker run --rm -p 127.0.0.1:4225:4224 -e DATAZ_PASSWORD -v dataz-data:/app/data ghcr.io/mfuon2/dataz:stable
```

Open [Dataz Web](http://127.0.0.1:4225). The full Docker guide, including Docker Desktop and troubleshooting, is in [`deploy/dockerhub/README.md`](../deploy/dockerhub/README.md). Use a separate volume when testing beta. If the web job fails after desktop publication, rerun the failed job to retry only the package.

## 1. Check your Mac and accounts

1. Open [Apple Developer](https://developer.apple.com/account/). Sign in with the Apple Account that owns the developer membership. Select the correct team. If you have no active membership, [enroll](https://developer.apple.com/programs/enroll/) and wait for activation. The Account Holder creates the Developer ID certificate.
2. On the Mac press Command + Space, type Terminal and press Return. Copy each line below into Terminal and press Return.

```sh
cd "$HOME/Projects/dataz/dataz"
git remote get-url origin
gh api user --jq .login
security find-identity -v -p codesigning
```

3. Confirm the first two outputs are https://github.com/Mfuon2/dataz and Mfuon2. If GitHub asks for login, run `gh auth login --hostname github.com --web`, complete the browser sign-in as Mfuon2, then repeat the checks. If a different saved account is active, run `gh auth switch --hostname github.com --user Mfuon2`.
4. If a valid **Developer ID Application** identity for your team already appears, skip to section 3. Otherwise continue below.

## 2. Create your Apple signing identity

1. Press Command + Space, type Keychain Access and open it. If prompted, choose Open Keychain Access.
2. In the Mac menu bar choose **Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority**.
3. Enter your Apple Account email and your name. Leave CA Email Address blank. Select **Saved to disk**, click Continue and save the request in Downloads. Its filename ends in .certSigningRequest. Keep using this Mac because it holds the matching private key.
4. Open [Apple Developer Certificates](https://developer.apple.com/account/resources/certificates/list). Click **+**, select **Developer ID Application** and Continue. Avoid Developer ID Installer, Apple Development and Apple Distribution. If asked for a profile, use the current G2 profile on a modern Mac.
5. Click Choose File, select the request you just saved, then Continue. Download the issued .cer file. Double-click it and add it to your login keychain.
6. Open Keychain Access, select **login → My Certificates**, and search for Developer ID Application. Expand the certificate. A private key should appear beneath it. If it is missing, return to the Mac where you made the request.

## 3. Export the identity and create the notarization password

1. In My Certificates, select the Developer ID Application certificate with its attached private key. Choose **File → Export Items**. Select **Personal Information Exchange (.p12)**. Save it in Downloads as **DatazSigning.p12**. If .p12 is unavailable, check the private key in section 2.
2. Choose a strong export password and store it in your password manager. If macOS requests keychain access, authenticate with your Mac login password.
3. Visit [Apple Account](https://account.apple.com/), sign in and choose **Sign-In and Security → App-Specific Passwords → Generate an app-specific password** or **+**. Two-factor authentication must be on. Name it Dataz GitHub Actions and store the generated password securely.
4. Keep the .p12, its export password and the app-specific password outside Git and chat. The helper never needs your normal Apple Account password.

## 4. Send the credentials to GitHub once

In Terminal run both lines. If your export has another name, type the command through the space after .py and drag the .p12 from Finder into Terminal to insert its path.

```sh
cd "$HOME/Projects/dataz/dataz"
python3 scripts/setup-apple-signing.py "$HOME/Downloads/DatazSigning.p12"
```

1. At **Certificate export password** enter the password you chose in section 3. Press Return. Passwords stay invisible as you type.
2. Verify the printed signing identity, team and repository. Press Control + C if they are wrong.
3. At **Apple Account email** enter your Apple email. At **Apple app-specific password** paste the password generated for Dataz. Press Return after each input.
4. Wait for **Apple signing secrets saved**. The helper derives the team ID and identity and uploads the six secrets. No manual Base64 conversion or personal GitHub release token is needed.
5. Run these checks. They show names and timestamps only.

```sh
gh secret list --repo Mfuon2/dataz --env dataz-apple
gh secret list --repo Mfuon2/dataz --env dataz-updater
```

The Apple list should contain APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD, APPLE_SIGNING_IDENTITY, APPLE_TEAM_ID, APPLE_ID and APPLE_PASSWORD. The updater list should already contain TAURI_SIGNING_PRIVATE_KEY_BASE64 and TAURI_SIGNING_PRIVATE_KEY_PASSWORD. Both environments are restricted to v* tags.

Back up the .p12 and ~/.tauri/dataz/ securely in encrypted storage outside Git. Keep the updater key that matches the public key in src-tauri/tauri.conf.json. Replacing it can prevent installed clients from accepting updates. Repeat section 4 after renewing the certificate or replacing the app-specific password.

## 5. Get the release automation into dev

The branch rules and promotion check are already on GitHub. The application and its release workflows must be committed before the first promotion. The initial working branch is security/supply-chain-hardening.

1. In Terminal, check your branch, remote, new files and changes. Press q to close long Git listings.

```sh
cd "$HOME/Projects/dataz/dataz"
git fetch origin
git branch --show-current
git remote get-url origin
git status --short
git diff
```

2. Confirm the branch is security/supply-chain-hardening and the remote is https://github.com/Mfuon2/dataz. Review untracked files too. Keep private keys, passwords, database exports, personal settings and build products out of the commit.
3. If all changes belong in this update, stage them, then review what Git will upload.

```sh
git add -A
git diff --cached --stat
git diff --cached
```

4. Unstage anything unwanted with `git restore --staged -- "path/to/file"`. Include the renamed crates, desktop sources, .github/workflows/start-release.yml, .github/workflows/release.yml and their scripts. Once satisfied, run the following commands.

```sh
git commit -m "Prepare Dataz desktop and branch-based signed releases"
git push -u origin security/supply-chain-hardening
gh pr create --repo Mfuon2/dataz --base dev --head security/supply-chain-hardening --fill
```

5. Open the printed URL. Check that **base** is dev. Review Files changed, wait for CI, then select Merge pull request and Confirm merge. This step does not publish a desktop release.
6. For future work, start branches from dev. On GitHub, explicitly set dev as the base for feature pull requests because the default is stable.

## 6. Publish a public beta

1. Open [Compare dev into beta](https://github.com/Mfuon2/dataz/compare/beta...dev). Verify **base: beta** and **compare: dev**.
2. Click Create pull request, enter a title and click Create pull request again. Wait for the **Dataz promotion** check and review CI. Resolve any open review threads. The required promotion check validates the source repository and branch, not application correctness.
3. Select **Merge pull request → Confirm merge**. Keep dev. This merge starts publication automatically.
4. Check [Start Dataz release](https://github.com/Mfuon2/dataz/actions/workflows/start-release.yml) for the generated tag. Then open [Release](https://github.com/Mfuon2/dataz/actions/workflows/release.yml) and follow the matching tag until **publish** succeeds. The first workflow only starts the build.
5. Open [Releases](https://github.com/Mfuon2/dataz/releases). Verify the Prerelease badge. Choose Apple menu → About This Mac and download the arm64 DMG for Apple Silicon or x64 for Intel. Open the DMG, drag Dataz to Applications, launch it and test with a non-production database.

## 7. Publish production

1. Verify beta still has the commit you tested. If it changed, test the latest beta first. The promotion check enforces branch order only.
2. Open [Compare beta into stable](https://github.com/Mfuon2/dataz/compare/stable...beta). Verify **base: stable** and **compare: beta**.
3. Create the pull request, review the changes and checks, then click **Merge pull request → Confirm merge**. Keep beta. This merge requests a public stable release.
4. Follow the two workflows as in section 6. Confirm the new release appears without the Prerelease badge. Stable is built and signed again from the stable merge commit.

All three branches block deletion and force pushes. Beta and stable require same-repository promotion pull requests, resolved conversations and merge commits. No second reviewer is required. Keep these branches permanently. The first version uses src-tauri/tauri.conf.json. Stable tags advance the next patch automatically. Beta versions append -beta.YYYYMMDD.N in UTC.

## If something fails

- **Promotion check fails** — verify both branches are in Mfuon2/dataz and the direction is dev into beta or beta into stable. Open a corrected pull request if needed.
- **No release started** — confirm start-release.yml is present on the merged branch. A dev push or an open pull request cannot publish.
- **Missing Apple credentials** — repeat section 4. Check the environment and secret names. Use an app-specific password for notarization.
- **Tag created but dispatch failed** — open the failed Start Dataz release run and select Re-run failed jobs. The retry reuses the tag.
- **Build or signing failed** — open the failed Release run and expand the first red step. Correct credentials or runner problems and choose Re-run failed jobs. For code fixes, start in dev and promote again.
- **Branch advanced** — follow the newest run. An older build is blocked when its commit no longer matches its release branch at publication checks.
- **Draft contains files** — inspect the draft before changing it. The workflow refuses to overwrite an existing publication or partially uploaded draft.

Official references include [Apple certificate requests](https://developer.apple.com/help/account/certificates/create-a-certificate-signing-request/), [Developer ID](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/), [app-specific passwords](https://support.apple.com/en-us/102654), [Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/), [updater signing](https://v2.tauri.app/plugin/updater/) and [GitHub workflow triggers](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).

## Driver catalog release

Desktop releases and driver releases run separately. The Driver Manager reads the signed catalog from the `agents-latest` release and downloads each package from the referenced versioned release.

1. Promote the reviewed Agents Release workflow to `stable`. Choose an unused tag such as `agents-v0.6.79`.
2. In **Settings → Environments → dataz-updater**, permit that exact tag under the deployment tag policies. The agent workflow uses the signing key already configured for the desktop updater. Restrict who can create driver release tags before adding a wildcard policy.
3. Tag the reviewed commit on `stable` with the new tag and push it. The workflow publishes packages to GitHub Releases, checks each catalog artifact's size and SHA-256, then signs and publishes the catalog.
4. Check the Agents Release workflow result and confirm that `agents-latest` contains `agent-registry.signed.json`. In a clean Dataz profile, install Oracle and check a Java-backed driver and a managed JRE download for your platform.


## Build cache reuse

GitHub Actions keys the pnpm store on `pnpm-lock.yaml` and the Rust cache on the toolchain, target, and Cargo dependency files. Cargo and sccache validate build inputs when restoring compiled work. Standalone agent packages have their own Cargo locks, and the JDBC cache includes the approved artifact manifest and Gradle build inputs.

Release Docker builds store BuildKit layers in GHCR under separate beta and stable cache tags. BuildKit can reuse the toolchain and dependency layers across version tags. The version metadata enters after dependency preparation, so it does not invalidate those layers on every release.

The runner still verifies current inputs and runs its tests. Each version has its own signing and publication steps. GitHub restricts cache access across branches and tags, so a desktop tag may start cold unless the shared sccache backend is configured.
