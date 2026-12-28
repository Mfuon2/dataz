#!/bin/sh
set -eu

fail() { printf 'dataz-mcp: %s\n' "$*" >&2; exit 1; }
fetch() { curl -qfsSL --connect-timeout 10 --max-time 120 --proto '=https' --proto-redir '=https' "$1" -o "$2" 2>/dev/null; }
valid_version() {
  case "$1" in ''|*[!0-9.]*) return 1 ;; esac
  printf '%s\n' "$1" | LC_ALL=C grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'
}
newer_version() {
  awk -v current="$1" -v latest="$2" 'BEGIN {
    split(current, currentParts, "."); split(latest, latestParts, ".")
    for (part = 1; part <= 3; part++) {
      if (currentParts[part] + 0 > latestParts[part] + 0) exit 0
      if (currentParts[part] + 0 < latestParts[part] + 0) exit 1
    }
    exit 1
  }'
}
json_field() {
  LC_ALL=C awk -v wanted="$1" '
    { text = text $0 }
    END {
      while (match(text, /"([^"\\]|\\.)*"|[{}:,]/)) {
        token = substr(text, RSTART, RLENGTH); text = substr(text, RSTART + RLENGTH)
        if (token == "{") { depth++; key[depth] = "" }
        else if (token == "}") { delete key[depth]; depth-- }
        else if (substr(token, 1, 1) == "\"") {
          value = substr(token, 2, length(token) - 2)
          if (previous == "{" || previous == ",") key[depth] = value
          else if (previous == ":" && ((depth == 1 && key[depth] == wanted) ||
                   (depth == 2 && key[1] == "dist" && wanted == "integrity" && key[depth] == wanted))) print value
        }
        previous = token
      }
    }'
}
json_quote() {
  LC_ALL=C awk 'BEGIN { printf "\"" } {
    if (NR > 1) printf "\\n"
    for (position = 1; position <= length($0); position++) {
      character = substr($0, position, 1)
      if (character == "\\" || character == "\"") printf "\\%s", character
      else if (character == "\t") printf "\\t"
      else if (character == "\r") printf "\\r"
      else printf "%s", character
    }
  } END { printf "\"" }'
}
verify_macos_signature() {
  command -v codesign >/dev/null 2>&1 || fail 'macOS signature verification failed: codesign is unavailable; existing installation unchanged.'
  requirement='identifier "com.dataz.app.mcp" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "TVDM965TDL"'
  codesign --verify --strict --all-architectures -R "=$requirement" "$1" >/dev/null 2>&1 ||
    fail 'macOS signature verification failed: expected the configured Developer ID signature; existing installation unchanged.'
  signature=$(codesign --display --verbose=4 --requirements - "$1" 2>&1) ||
    fail 'macOS signature verification failed: cannot inspect signing identity; existing installation unchanged.'
  printf '%s\n' "$signature" | grep -Fxq 'Identifier=com.dataz.app.mcp' &&
    printf '%s\n' "$signature" | grep -Fxq 'TeamIdentifier=TVDM965TDL' &&
    printf '%s\n' "$signature" | grep -Eq '^Timestamp=.+$' &&
    ! printf '%s\n' "$signature" | grep -Eq '^Timestamp=none$|^Signature=adhoc$' ||
    fail 'macOS signature verification failed: missing release signing identity or timestamp; existing installation unchanged.'
  # A valid signature with a hash-bound requirement would lose Keychain consent on the next upgrade.
  designated=$(printf '%s\n' "$signature" | sed -n 's/^designated => //p' | sed 's|/\* *exists *\*/|exists|g' | tr -d '[:space:]"')
  stable=$(printf '%s\n' "$requirement" | tr -d '[:space:]"')
  [ "$designated" = "$stable" ] ||
    fail 'macOS signature verification failed: unstable designated requirement; existing installation unchanged.'
}
print_configs() {
  quoted_binary=$(printf '%s' "$binary" | json_quote)
  printf '\nClaude Code (.mcp.json), Cursor (.cursor/mcp.json), ZCode config, generic JSON:\n'
  printf '{"mcpServers":{"dataz":{"command":%s}}}\n' "$quoted_binary"
  printf '\nCodex (~/.codex/config.toml):\n[mcp_servers.dataz]\ncommand = %s\n' "$quoted_binary"
  if command -v dataz-mcp-server >/dev/null 2>&1; then
    printf '\nExisting npm launcher: %s\n' "$(command -v dataz-mcp-server)"
    printf 'Replace its command with %s and remove Node/npx arguments; preserve env.\n' "$quoted_binary"
    printf 'Optional cleanup: npm rm -g @dataz-app/mcp-server\n'
  fi
}
configure_path() {
  case ":${PATH:-}:" in *":$install_dir:"*) return ;; esac
  case "${SHELL:-}" in
    */zsh) rc_file="${ZDOTDIR:-$HOME}/.zshrc" ;;
    */bash)
      if [ "$operating_system" = Darwin ]; then rc_file="$HOME/.bash_profile"; else rc_file="$HOME/.bashrc"; fi
      ;;
    *) printf '\nAdd %s to PATH for terminal use. Client configs already use the absolute path.\n' "$install_dir"; return ;;
  esac
  if ! grep -Fq '# added by Dataz installer' "$rc_file" 2>/dev/null; then
    printf '\n# added by Dataz installer\nexport PATH="$HOME/.dataz/bin:$PATH"\n' >> "$rc_file" ||
      printf 'Could not update %s; add %s to PATH manually.\n' "$rc_file" "$install_dir" >&2
  fi
}

for dependency in curl tar openssl awk sed grep sort tr; do
  command -v "$dependency" >/dev/null 2>&1 || fail "Required command not found: $dependency"
done
operating_system=$(uname -s)
case "$operating_system" in Darwin) platform=darwin ;; Linux) platform=linux ;; *) fail 'Use install-mcp.ps1 on Windows.' ;; esac
case "$(uname -m)" in arm64|aarch64) architecture=arm64 ;; x86_64|amd64) architecture=x64 ;; *) fail 'Unsupported CPU architecture.' ;; esac
platform="$platform-$architecture"
case "$platform" in linux-*) platform="$platform-gnu" ;; esac
: "${HOME:?HOME must be set}"
mkdir -p "$HOME/.dataz/bin"
install_dir=$(cd "$HOME/.dataz/bin" && pwd -P)
binary="$install_dir/dataz-mcp"
marker="$install_dir/.dataz-mcp-version"
work_dir=$(mktemp -d "$install_dir/.dataz-mcp-install.XXXXXX")
trap 'rm -rf "$work_dir"' EXIT
trap 'exit 1' HUP INT TERM
umask 077

version=''
for registry in https://registry.npmjs.org https://registry.npmmirror.com; do
  if fetch "$registry/@dataz-app/mcp-server/latest" "$work_dir/latest.json"; then
    candidate=$(json_field version < "$work_dir/latest.json")
    if valid_version "$candidate"; then version=$candidate; break; fi
  fi
done
if [ -z "$version" ] && fetch 'https://api.github.com/repos/Mfuon2/dataz/git/matching-refs/tags/packages-v' "$work_dir/refs.json"; then
  version=$(json_field ref < "$work_dir/refs.json" | sed -n 's|^refs/tags/packages-v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$|\1|p' | sort -t . -k1,1n -k2,2n -k3,3n | tail -n 1)
fi
valid_version "$version" || fail 'Unable to resolve a release (offline or registries unavailable); existing installation unchanged.'
current=''
if [ -x "$binary" ]; then
  current=$("$binary" --version </dev/null 2>/dev/null) || current=''
  current=${current#dataz-mcp }
  if ! valid_version "$current" && [ -f "$marker" ]; then current=$(cat "$marker"); fi
fi
if [ "$current" = "$version" ]; then
  printf 'dataz-mcp %s already up to date\n' "$version"
  configure_path
  print_configs
  exit 0
fi
if valid_version "$current" && newer_version "$current" "$version"; then
  printf 'dataz-mcp %s is newer than available %s; keeping current installation\n' "$current" "$version"
  configure_path
  print_configs
  exit 0
fi

downloaded=false
if [ "$operating_system" = Darwin ]; then
  for registry in https://registry.npmjs.org https://registry.npmmirror.com; do
    if ! fetch "$registry/@dataz-app/mcp-$platform/$version" "$work_dir/package.json"; then continue; fi
    integrity=$(json_field integrity < "$work_dir/package.json")
    if ! printf '%s\n' "$integrity" | grep -Eq '^sha512-[A-Za-z0-9+/]{86}==$'; then continue; fi
    if ! fetch "$registry/@dataz-app/mcp-$platform/-/mcp-$platform-$version.tgz" "$work_dir/archive"; then continue; fi
    actual="sha512-$(openssl dgst -sha512 -binary "$work_dir/archive" | openssl base64 -A)"
    [ "$actual" = "$integrity" ] || fail "Integrity verification failed for $registry; refusing to install."
    tar -xOzf "$work_dir/archive" package/bin/dataz-mcp > "$work_dir/dataz-mcp" || fail 'Binary missing from npm archive.'
    downloaded=true
    break
  done
fi
if [ "$downloaded" = false ]; then
  asset="dataz-mcp-$platform.tar.gz"
  release="https://github.com/Mfuon2/dataz/releases/download/packages-v$version"
  fetch "$release/SHA256SUMS" "$work_dir/SHA256SUMS" && fetch "$release/$asset" "$work_dir/archive" || fail 'All download sources unavailable; existing installation unchanged.'
  expected=$(awk -v asset="$asset" '$2 == asset { print $1 }' "$work_dir/SHA256SUMS")
  actual=$(openssl dgst -sha256 "$work_dir/archive" | sed 's/^.*= //')
  printf '%s\n' "$expected" | grep -Eq '^[a-fA-F0-9]{64}$' && [ "$actual" = "$expected" ] || fail 'SHA256 verification failed; refusing to install.'
  if [ "$operating_system" = Linux ]; then
    command -v gh >/dev/null 2>&1 || fail 'Install GitHub CLI and sign in with gh auth login to verify the Linux release.'
    gh attestation verify "$work_dir/archive" --repo Mfuon2/dataz --deny-self-hosted-runners \
      --cert-identity 'https://github.com/Mfuon2/dataz/.github/workflows/mcp-release.yml@refs/heads/stable' >/dev/null 2>&1 ||
      fail 'GitHub release attestation verification failed; existing installation unchanged.'
  fi
  tar -xOzf "$work_dir/archive" dataz-mcp > "$work_dir/dataz-mcp" || fail 'Binary missing from Release archive.'
fi
[ -s "$work_dir/dataz-mcp" ] || fail 'Downloaded binary is empty.'
chmod 755 "$work_dir/dataz-mcp"
if [ "$operating_system" = Darwin ]; then
  verify_macos_signature "$work_dir/dataz-mcp"
else
  reported=$("$work_dir/dataz-mcp" --version </dev/null 2>/dev/null) || fail 'Cannot read the verified binary version.'
  [ "${reported#dataz-mcp }" = "$version" ] || fail 'Verified binary version does not match the selected release.'
fi
printf '%s\n' "$version" > "$work_dir/version"
mv -f "$work_dir/dataz-mcp" "$binary"
mv -f "$work_dir/version" "$marker"
configure_path
printf 'Installed dataz-mcp %s at %s\n' "$version" "$binary"
print_configs
if [ "$operating_system" = Darwin ]; then
  printf '\nmacOS: authorize Keychain access once, or MCP clients cannot read the dataz encryption key.\n'
  printf '  1. Unlock your login keychain.\n'
  printf '  2. Run: %s --authorize-keychain\n' "$binary"
  printf '  3. When macOS asks, choose "Always Allow" (not "Allow"), then restart your MCP client.\n'
  printf 'dataz Desktop can do this for you: Settings > MCP.\n'
fi
