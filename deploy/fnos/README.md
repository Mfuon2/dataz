# Dataz for fnOS

This directory packages the existing Dataz Web container as a native fnOS
application package. The FPK contains the application metadata and Docker
Compose integration; the Dataz image is pulled from GitHub Container Registry
(`ghcr.io/mfuon2/dataz`) when the application is installed.

## Build

Run from the repository root:

```bash
./deploy/fnos/build.sh
```

The script reads the version from `crates/dataz-web/Cargo.toml`, downloads and
verifies the official `fnpack` binary when one is not already available, and
writes these artifacts to `dist/fnos/`:

- `DBX_<version>_fnos.fpk`
- `DBX_<version>_fnos.fpk.sha256`

Optional overrides:

```bash
DATAZ_FNOS_VERSION=0.6.25 \
DATAZ_FNOS_IMAGE=ghcr.io/mfuon2/dataz:v0.6.81 \
DATAZ_FNOS_CHANGELOG='Upgrade to DBX 0.6.25.' \
FNPACK_BIN=/path/to/fnpack \
./deploy/fnos/build.sh
```

Release builds must use an immutable version tag. The build rejects `latest`
and verifies that the package version matches the image tag by default.

## Runtime layout

- Host port: `4224`
- Container port: `4224`
- Persistent application data: `${TRIM_PKGVAR}` -> `/app/data`
- Persistent backups: `${TRIM_PKGVAR}/backups` -> `/app/backups`
- Container name: `dbx-fnos`
- Desktop entry: opens DBX in a browser tab

DBX password protection remains enabled. Users set the initial password from
the DBX Web interface; the package never enables `DATAZ_DISABLE_PASSWORD`.

The draft application-center copy, support details, and privacy disclosure are
maintained in `store-listing.zh-CN.md`.

## Device validation still required

Before submitting a release to the fnOS application center, validate on a
clean fnOS device:

1. Install the generated FPK.
2. Confirm the versioned Dataz image is pulled for the device architecture.
3. Open Dataz from the desktop and set the initial password.
4. Create and reconnect to a database connection.
5. Restart DBX and confirm connections persist.
6. Upgrade from the previous FPK and confirm data remains intact.
7. Stop and start the application from the application center.
8. Uninstall and confirm the displayed data-removal behavior matches fnOS.
