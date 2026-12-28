# Dataz packaging

## Homebrew on macOS

Dataz is distributed through the [Dataz tap](https://github.com/Mfuon2/homebrew-tap) outside Homebrew’s default repositories. Register the tap once per Mac before installing the cask. Choose one channel.

### Stable

```sh
brew tap mf/tap https://github.com/Mfuon2/homebrew-tap.git
brew install --cask mf/tap/dataz
```

If Homebrew asks for confirmation, review the cask and run `brew trust --cask mf/tap/dataz` before retrying the install.

### Beta

```sh
brew tap mf/tap https://github.com/Mfuon2/homebrew-tap.git
brew install --cask mf/tap/dataz@beta
```

If prompted, review the beta cask and run `brew trust --cask mf/tap/dataz@beta` before retrying.

Both channels install `/Applications/dataz.app`. Uninstall the current cask before switching channels.

Run `dataz` to open the app. Use `brew upgrade --cask mf/tap/dataz` for stable updates or `brew upgrade --cask mf/tap/dataz@beta` for beta updates.

See the [installation guide](README.md) for other platforms and the [release guide](docs/releasing-dataz.md) for publishing packages.
