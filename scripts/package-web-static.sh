#!/usr/bin/env bash
set -euo pipefail

# Package a fully static musl-linked dataz-web binary together with the built
# frontend into a portable tarball that runs on any Linux (no glibc needed).

target="${DATAZ_STATIC_TARGET:-aarch64-unknown-linux-musl}"
dist_dir="${DBX_FRONTEND_DIST:-dist}"
output_dir="${DATAZ_STATIC_OUTPUT_DIR:-dist-web-static}"

case "$target" in
  x86_64-unknown-linux-musl*)
    arch_label="x64"
    ;;
  aarch64-unknown-linux-musl*)
    arch_label="arm64"
    ;;
  *)
    echo "unsupported static web target: $target" >&2
    exit 2
    ;;
esac

binary="${DATAZ_WEB_BINARY:-target/${target}/release/dataz-web}"
package_name="${DATAZ_STATIC_PACKAGE_NAME:-dataz-linux-${arch_label}-browser-static}"
package_dir="${output_dir}/${package_name}"
tarball="${output_dir}/${package_name}.tar.gz"

if [ ! -x "$binary" ]; then
  echo "missing static dataz-web binary: $binary" >&2
  exit 1
fi


if readelf -l "$binary" | grep -q 'Requesting program interpreter'; then
  readelf -l "$binary" | grep 'Requesting program interpreter' >&2 || true
  echo "dataz-web is not fully static: ELF has a program interpreter" >&2
  exit 1
fi

if readelf -d "$binary" 2>/dev/null | grep -q 'Shared library:'; then
  readelf -d "$binary" | grep 'Shared library:' >&2 || true
  echo "dataz-web is not fully static: ELF has dynamic shared library dependencies" >&2
  exit 1
fi

rm -rf "$output_dir"
mkdir -p \
  "$package_dir/bin" \
  "$package_dir/data"

cp "$binary" "$package_dir/bin/dataz-web-bin"
chmod +x "$package_dir/bin/dataz-web-bin"
#cp -a "${dist_dir}/." "$package_dir/dist/"

cat > "${package_dir}/dataz" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

for arg in "$@"; do
  if [[ "$arg" != "-h" && "$arg" != "--help" && "$arg" != "/help" ]]; then
    continue
  fi
  cat <<'HELP'
Usage: ./dataz [OPTION]

Start the DBX Web browser service.

Options:
  -h, --help, /help  Show this help message and exit.

Environment variables:
  DATAZ_PORT              Listen port (default: 4224)
  DATAZ_DATA_DIR          Data directory (default: package-dir/data)
  DATAZ_PUBLIC_BASE_PATH  URL path prefix (default: /)
  DATAZ_PASSWORD          Set the Web login password
  DATAZ_DISABLE_PASSWORD  Set to 1 to disable login protection
  RUST_LOG              Configure backend log filtering
  RUST_BACKTRACE        Set to 1 to include Rust backtraces

Examples:
  DATAZ_PORT=8080 ./dataz
  RUST_LOG=dataz_web=debug,tower_http=info ./dataz
  RUST_BACKTRACE=1 RUST_LOG=dataz_web=debug ./dataz
HELP
  exit 0
done

SOURCE="${BASH_SOURCE[0]}"
while [ -h "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
ROOT="$(cd -P "$(dirname "$SOURCE")" && pwd)"
export DBX_PACKAGE_ROOT="$ROOT"
#export DATAZ_STATIC_DIR="${DATAZ_STATIC_DIR:-$ROOT/dist}"
export DATAZ_DATA_DIR="${DATAZ_DATA_DIR:-$ROOT/data}"
port="${DATAZ_PORT:-4224}"
base_path="${DATAZ_PUBLIC_BASE_PATH:-/}"
case "$base_path" in
  "") base_path="/" ;;
  /*) ;;
  *) base_path="/$base_path" ;;
esac
printf 'DBX browser UI: http://127.0.0.1:%s%s\n' "$port" "$base_path"
cd "$ROOT"
exec "$ROOT/bin/dataz-web-bin" "$@"
EOF
chmod +x "${package_dir}/dataz"
ln -sfn dataz "$package_dir/dataz-web"

cat > "$package_dir/README.txt" <<EOF
DBX ${arch_label} static browser package

Run:
  ./dataz

Then open:
  http://127.0.0.1:4224

This package runs a musl-linked static dataz-web binary and serves the bundled
frontend from ./dist. The backend binary has no ELF interpreter and no DT_NEEDED
shared library entries, so it runs on any Linux distribution regardless of the
system glibc version (verified down to Ubuntu 14.04).

Useful environment variables:
  DATAZ_PORT=4224
  DATAZ_DATA_DIR=/path/to/data
  DATAZ_PUBLIC_BASE_PATH=/dbx
  DATAZ_PASSWORD=your-password
  DATAZ_DISABLE_PASSWORD=1
  RUST_LOG=dataz_web=debug,tower_http=info
  RUST_BACKTRACE=1

Show the available options without starting the server:
  ./dataz --help
  ./dataz /help

For troubleshooting, start DBX with a targeted debug filter:
  RUST_LOG=dataz_web=debug,tower_http=info ./dataz
EOF

tar -C "$output_dir" -czf "$tarball" "$package_name"
sha256sum "$tarball" | tee "${tarball}.sha256"
file "$package_dir/bin/dataz-web-bin"
du -sh "$package_dir" "$tarball"
