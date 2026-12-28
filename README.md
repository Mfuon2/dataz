# Install Dataz

Dataz is a database IDE for exploring schemas, running SQL and editing results. Choose one installation method.

| Platform | Where to start |
| --- | --- |
| macOS | [Homebrew](#homebrew) or [disk image](#macos-disk-image) |
| Linux | [AppImage, DEB or RPM](#linux) |
| Windows | [Windows x64 and ARM64](#windows) |
| Browser | [Connect to a server or use Docker](#docker) |
| Terminal | [Dataz CLI](#command-line) |

[Latest stable release](https://github.com/Mfuon2/dataz/releases/latest) · [First connection](docs/content/docs/getting-started.mdx) · [Troubleshooting](docs/content/docs/faq.mdx)

## Homebrew

Dataz is distributed through the [Dataz tap](https://github.com/Mfuon2/homebrew-tap) outside Homebrew’s default repositories. Register the tap once per Mac before installing the cask.

```sh
brew tap mf/tap https://github.com/Mfuon2/homebrew-tap.git
brew install --cask mf/tap/dataz
dataz
```

If Homebrew asks for confirmation, review the cask and run `brew trust --cask mf/tap/dataz` before retrying the install. See [Packaging](PACKAGING.md) for beta installation.

The `dataz` command opens the desktop app. If your shell cannot find it, run `open -a dataz` and check that `$(brew --prefix)/bin` is on your PATH. To update, run `brew upgrade --cask mf/tap/dataz`.

## macOS disk image

1. Open **Apple menu → About This Mac**. For an Apple chip, choose the file ending in `arm64-macOS-apple-silicon.dmg`. For Intel, choose `x64-macOS-intel.dmg`.
2. Download that file from [Releases](https://github.com/Mfuon2/dataz/releases/latest). Files ending in `.sig` are signatures.
3. Open the disk image, drag **dataz** into **Applications**, then eject the image.
4. Open **Applications → dataz**.

## Linux

Download the package for your processor from [Releases](https://github.com/Mfuon2/dataz/releases/latest). Run `uname -m` to check. Choose amd64 or x86_64 for Intel and AMD, or arm64 for aarch64.

- **Debian or Ubuntu** — open the DEB in your software installer.
- **Fedora** — open the RPM in Software.
- **AppImage** — enable **Allow executing file as program** in the file properties, then open the file.

## Windows

Open **Settings → System → About** and check **System type**. In [release assets](https://github.com/Mfuon2/dataz/releases/latest), choose `x64-windows-setup.exe` for Intel or AMD, or `arm64-windows-setup.exe` for Windows on ARM. Run the installer and follow the prompts. Versions through 0.6.80 may lack Windows installers.

## Docker

For a self-hosted browser workspace, follow the [Docker installation guide](deploy/dockerhub/README.md). It includes an image availability check, a persistent volume and a local-only port mapping.

## Command line

The [CLI installation guide](packages/cli/README.md) explains how to check package availability and verify your installation. The Homebrew desktop launcher opens a window and does not run CLI queries.

## First connection

Select **New Connection**, choose the database engine and enter the connection details. Select **Test** before **Save & Connect**. For a first SQL query, open a query tab and run `SELECT 1;` on SQLite, PostgreSQL or MySQL.
