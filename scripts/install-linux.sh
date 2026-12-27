#!/usr/bin/env bash
# Builds the Linux desktop app (release binary, without AppImage/deb/rpm
# bundles) and installs it into $HOME/Applications/action0-mail.
#
# Usage:
#   scripts/install-linux.sh [--no-desktop]
#
# Environment:
#   INSTALL_DIR  Override install location (default: $HOME/Applications/action0-mail)
set -euo pipefail

cd "$(dirname "$0")/.."

install_desktop=1
while [ $# -gt 0 ]; do
  case "$1" in
    --no-desktop)
      install_desktop=0
      shift
      ;;
    -h | --help)
      sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unbekannte Option: $1 (siehe --help)" >&2
      exit 2
      ;;
  esac
done

install_dir="${INSTALL_DIR:-$HOME/Applications/action0-mail}"
cargo_bin="${CARGO_HOME:-$HOME/.cargo}/bin"
if ! command -v cargo >/dev/null 2>&1 && [ -x "$cargo_bin/cargo" ]; then
  export PATH="$cargo_bin:$PATH"
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "Fehler: 'npm' wurde nicht gefunden. Bitte Node.js (>= 22.12) installieren." >&2
  exit 1
fi
if ! command -v cargo >/dev/null 2>&1; then
  echo "Fehler: 'cargo' wurde nicht gefunden. Bitte Rust (>= 1.98) installieren." >&2
  exit 1
fi

echo "==> Baue action0 Desktop-App (Release, --no-bundle)..."
npm run app:build -- --no-bundle

target_dir="${CARGO_TARGET_DIR:-src-tauri/target}"
binary="$target_dir/release/action0"
if [ ! -f "$binary" ]; then
  echo "Fehler: Gebautes Binary nicht gefunden unter: $binary" >&2
  exit 1
fi

echo "==> Installiere nach $install_dir..."
mkdir -p "$install_dir"

# Replace via temp file + mv so updating works even while action0 is running.
cp "$binary" "$install_dir/action0.new"
chmod +x "$install_dir/action0.new"
mv -f "$install_dir/action0.new" "$install_dir/action0"

icon_src="src-tauri/icons/128x128.png"
if [ -f "$icon_src" ]; then
  cp "$icon_src" "$install_dir/action0.png"
fi

if [ "$install_desktop" -eq 1 ]; then
  desktop_dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  desktop_file="$desktop_dir/action0.desktop"
  mkdir -p "$desktop_dir"

  # Escape characters that have special meaning inside a Desktop Entry Exec= arg.
  exec_path="$install_dir/action0"
  exec_path="${exec_path//\\/\\\\}"
  exec_path="${exec_path//\"/\\\"}"
  exec_path="${exec_path//\`/\\\`}"
  exec_path="${exec_path//\$/\\\$}"

  cat >"$desktop_file" <<EOF
[Desktop Entry]
Type=Application
Name=action0
Comment=A keyboard-first mail and calendar client
Exec="$exec_path" %u
Icon=$install_dir/action0.png
Terminal=false
Categories=Network;Email;
MimeType=x-scheme-handler/mailto;
StartupWMClass=action0
EOF

  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$desktop_dir" >/dev/null 2>&1 || true
  fi
  echo "==> Desktop-Eintrag erstellt: $desktop_file"
fi

echo
echo "Fertig! action0 wurde installiert:"
echo "  Binary: $install_dir/action0"
[ -f "$install_dir/action0.png" ] && echo "  Icon:   $install_dir/action0.png"
echo "  Größe:  $(du -h "$install_dir/action0" | cut -f1)"

if command -v pgrep >/dev/null 2>&1 && pgrep -x action0 >/dev/null 2>&1; then
  echo
  echo "Hinweis: action0 läuft gerade noch. Starte die App neu, um die neue Version zu nutzen."
fi
