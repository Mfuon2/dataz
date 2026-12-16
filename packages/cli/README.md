# Install the Dataz CLI

The CLI runs database commands in a terminal. The macOS desktop cask also uses the name `dataz`. If you have the cask, use the isolated installation below to keep both commands available.

## Check availability

Install Node.js with npm, then check the [Dataz CLI package](https://www.npmjs.com/package/@dataz-app/cli).

```sh
npm view @dataz-app/cli version
```

The public package was unavailable when this guide was verified. If npm returns E404, stop here and check [Dataz Releases](https://github.com/Mfuon2/dataz/releases) for a CLI distribution. Avoid similarly named packages.

## Install after publication

For a machine without the desktop launcher, install the package globally.

```sh
npm install --global @dataz-app/cli
dataz --help
dataz doctor --json
```

For an isolated installation, open a folder where you want to keep the CLI and run the following commands there.

```sh
npm install --no-save @dataz-app/cli
npm exec -- dataz --help
npm exec -- dataz doctor --json
```

The help command should print a list of commands. If a desktop window opens, your shell found the desktop launcher. Use the isolated installation from its own folder.
