#!/usr/bin/env bash
set -euo pipefail

REPO="${AGY_PET_REPO:-devilzhang0/agy-pet}"
VERSION="${AGY_PET_VERSION:-latest}"
PLUGIN_DIR="${HOME}/.gemini/config/plugins/agy-pet"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: install.sh currently supports macOS only. On Windows, use install.ps1." >&2
  exit 1
fi

ARCH="$(uname -m)"
case "${ARCH}" in
  arm64|aarch64) PLATFORM="darwin-arm64" ;;
  x86_64)        PLATFORM="darwin-x64" ;;
  *)
    echo "Error: Unsupported macOS architecture: ${ARCH}" >&2
    exit 1
    ;;
esac

ARCHIVE="agy-pet-${PLATFORM}.tar.gz"
if [[ "${VERSION}" == "latest" ]]; then
  URL="https://github.com/${REPO}/releases/latest/download/${ARCHIVE}"
else
  URL="https://github.com/${REPO}/releases/download/${VERSION}/${ARCHIVE}"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

echo "Downloading ${ARCHIVE} from ${REPO} (${VERSION})..."
curl -fL --retry 3 --connect-timeout 15 -o "${TMP_DIR}/${ARCHIVE}" "${URL}"

if [[ -x "${PLUGIN_DIR}/bin/agy-pet-desktop" ]]; then
  "${PLUGIN_DIR}/bin/agy-pet-desktop" --close-existing >/dev/null 2>&1 || true
  sleep 0.5
fi
pkill -TERM -x agy-pet-desktop >/dev/null 2>&1 || true

mkdir -p "${PLUGIN_DIR}"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "${PLUGIN_DIR}"

if [[ -f "${PLUGIN_DIR}/bin/agy-pet-desktop" ]]; then
  chmod +x "${PLUGIN_DIR}/bin/agy-pet-desktop"
  xattr -dr com.apple.quarantine "${PLUGIN_DIR}/bin/agy-pet-desktop" >/dev/null 2>&1 || true
fi

echo "Installed Antigravity Desktop Pet to: ${PLUGIN_DIR}"
echo "Restart Antigravity (or refresh MCP servers) to wake up your desktop pet!"
