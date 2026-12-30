#!/bin/sh
# lark-use (formerly lark-cli-ext) installer — downloads a prebuilt binary from GitHub Releases.
# No npm, no tokens required.
#
#   curl -fsSL https://raw.githubusercontent.com/leeguooooo/lark-use/main/install.sh | sh
#
# Env overrides:
#   LARK_EXT_VERSION=v0.1.0      install a specific tag (default: latest release)
#   LARK_EXT_INSTALL_DIR=...     install dir (default: ~/.local/bin)
#   LARK_EXT_NO_LARKCLI=1        don't auto-install lark-cli when it's missing
#   LARK_EXT_NO_SHIM=1           don't install the lark-cli shim (external-send auto-fallback)
#   LARK_EXT_INSECURE=1          install even without a .sha256 sidecar / sha256 tool
set -eu

INSTALL_DIR="${LARK_EXT_INSTALL_DIR:-$HOME/.local/bin}"
VERSION="${LARK_EXT_VERSION:-}"
err() { printf 'lark-use-install: %s\n' "$1" >&2; exit 1; }

os="$(uname -s)"; arch="$(uname -m)"
case "$os" in
  Darwin)
    case "$arch" in
      arm64|aarch64) target="darwin-arm64" ;;
      x86_64)        target="darwin-x64" ;;
      *) err "unsupported macOS arch: $arch" ;;
    esac ;;
  *) err "目前仅支持 macOS（要读本机 Chrome 的飞书登录态）。os=$os" ;;
esac

command -v curl >/dev/null 2>&1 || err "curl is required"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
# Releases before 0.6.0 only have the old asset name, and the old repository name answers where the new one does not.
url=""
for repo in leeguooooo/lark-use leeguooooo/lark-cli-ext; do
  if [ -n "$VERSION" ]; then base="https://github.com/$repo/releases/download/$VERSION";
  else base="https://github.com/$repo/releases/latest/download"; fi
  for name in lark-use lark-cli-ext; do
    asset="$name-${target}.tar.gz"
    if curl -fsIL --retry 3 -o /dev/null "$base/$asset" 2>/dev/null; then url="$base/$asset"; break 2; fi
  done
done
[ -n "$url" ] || err "no download for ${target}${VERSION:+ in $VERSION} (network down, or no such release)"
printf 'lark-use-install: downloading %s\n' "$url"
curl -fSL --retry 3 -o "$tmp/$asset" "$url" || err "download failed: $url"

# checksum (required unless LARK_EXT_INSECURE=1)
if curl -fsSL --retry 2 -o "$tmp/$asset.sha256" "${url}.sha256"; then
  expected="$(awk 'NR==1{print $1}' "$tmp/$asset.sha256")"
  if command -v shasum >/dev/null 2>&1; then actual="$(shasum -a 256 "$tmp/$asset" | awk '{print $1}')";
  elif command -v sha256sum >/dev/null 2>&1; then actual="$(sha256sum "$tmp/$asset" | awk '{print $1}')";
  else actual=""; [ "${LARK_EXT_INSECURE:-}" = "1" ] || err "no sha256 tool (LARK_EXT_INSECURE=1 overrides)"; fi
  if [ -n "$actual" ]; then [ "$expected" = "$actual" ] || err "checksum mismatch (expected $expected, got $actual)"; printf 'lark-use-install: checksum ok\n'; fi
else
  [ "${LARK_EXT_INSECURE:-}" = "1" ] || err "checksum download failed (LARK_EXT_INSECURE=1 overrides)"
fi

tar -xzf "$tmp/$asset" -C "$tmp"
[ -f "$tmp/$name" ] || err "archive did not contain a '$name' binary"
mkdir -p "$INSTALL_DIR"
staged="$INSTALL_DIR/.lark-use.install.$$"
install -m 0755 "$tmp/$name" "$staged" || { rm -f "$staged"; err "could not write to $INSTALL_DIR"; }
mv -f "$staged" "$INSTALL_DIR/lark-use" || { rm -f "$staged"; err "could not replace $INSTALL_DIR/lark-use"; }
# The old command stays, as a link to the same program: scripts and installed lark-cli shims call it by that name.
ln -s lark-use "$staged" && mv -f "$staged" "$INSTALL_DIR/lark-cli-ext" || { rm -f "$staged"; err "could not replace $INSTALL_DIR/lark-cli-ext"; }
printf 'lark-use-install: installed to %s/lark-use (lark-cli-ext still works)\n' "$INSTALL_DIR"

# --- ensure lark-cli (the thing we extend) is present ------------------------
if [ -z "${LARK_EXT_NO_LARKCLI:-}" ] && ! command -v lark-cli >/dev/null 2>&1 && [ ! -x "$INSTALL_DIR/lark-cli" ]; then
  printf 'lark-use-install: 没检测到 lark-cli，正在自动安装整套（lark-cli + 技能）...\n'
  if command -v npx >/dev/null 2>&1; then npx -y @larksuite/cli@latest install || printf 'lark-use-install: lark-cli 自动安装失败，请手动：npx @larksuite/cli@latest install\n' >&2;
  else printf 'lark-use-install: 没有 npx，请先装 Node，再 npx @larksuite/cli@latest install\n' >&2; fi
fi

# --- install the transparent shim (external-send auto-fallback) --------------
if [ -z "${LARK_EXT_NO_SHIM:-}" ]; then
  "$INSTALL_DIR/lark-use" shim install || printf 'lark-use-install: 外壳安装跳过（见上）\n' >&2
fi

case ":$PATH:" in *":$INSTALL_DIR:"*) ;; *) printf 'lark-use-install: 注意：%s 不在 PATH 里，请加上（并排在真实 lark-cli 之前）\n' "$INSTALL_DIR" >&2 ;; esac
printf 'lark-use-install: done. 试试：lark-use doctor\n'
