#!/usr/bin/env bash
# Installs the newest Android development (debug) APK onto a connected Android
# phone via adb and prints step-by-step instructions for what to do on the phone.
#
# Usage:
#   scripts/install-android.sh [--no-launch] [--serial <id>] [apk-path]
#
# Environment:
#   ANDROID_HOME    Android SDK directory (default: $HOME/Android/Sdk)
#   ANDROID_SERIAL  Target device serial when multiple devices are connected
set -euo pipefail

cd "$(dirname "$0")/.."

pkg="app.action0.mail"
activity="$pkg/.MainActivity"
launch=1
serial="${ANDROID_SERIAL:-}"
fixed_serial="$serial"
apk_override=""

while [ $# -gt 0 ]; do
  case "$1" in
    --no-launch)
      launch=0
      shift
      ;;
    --serial)
      serial="${2:?--serial erwartet eine Geräte-ID}"
      fixed_serial="$serial"
      shift 2
      ;;
    -h | --help)
      sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    -*)
      echo "Unbekannte Option: $1 (siehe --help)" >&2
      exit 2
      ;;
    *)
      if [ -n "$apk_override" ]; then
        echo "Fehler: Nur ein APK-Pfad erlaubt." >&2
        exit 2
      fi
      apk_override="$1"
      shift
      ;;
  esac
done

# Find adb (PATH first, then standard SDK location from scripts/android-env.sh).
if command -v adb >/dev/null 2>&1; then
  adb_bin="$(command -v adb)"
else
  android_home="${ANDROID_HOME:-$HOME/Android/Sdk}"
  adb_bin="$android_home/platform-tools/adb"
fi

if [ ! -x "$adb_bin" ]; then
  echo "Fehler: 'adb' wurde nicht gefunden (geprüft: PATH und $adb_bin)." >&2
  echo "Installiere die Android-Tools mit: scripts/android-setup.sh" >&2
  exit 1
fi

adb_cmd=("$adb_bin")

print_phone_prep() {
  cat <<'EOF'
=== Vorbereitung am Android-Telefon ===
1. Entwickleroptionen aktivieren (einmalig):
   Einstellungen -> Über das Telefon -> 7x auf "Build-Nummer" tippen
   (Bei Samsung: Softwareinformationen -> Buildnummer;
    bei Xiaomi/HyperOS: 7x auf Betriebssystem-/MIUI-Version.)
2. USB-Debugging aktivieren:
   Einstellungen -> System -> Entwickleroptionen -> "USB-Debugging" einschalten.
3. Telefon mit einem USB-Datenkabel (kein reines Ladekabel) anstecken
   und den Bildschirm entsperren.
4. Falls nötig, in der USB-Benachrichtigung am Telefon den Modus
   "Dateiübertragung" (MTP) wählen.
5. Wenn der Dialog "USB-Debugging zulassen?" erscheint:
   Fingerabdruck prüfen, optional "Immer zulassen" anhaken -> "Zulassen" tippen.

EOF
}

is_abi_compatible() {
  local file="$1"
  local abi="$2"
  local base
  base="$(basename "$file" | tr '[:upper:]' '[:lower:]')"

  case "$base" in
    *universal*) return 0 ;;
  esac

  case "$abi" in
    arm64-v8a)
      case "$base" in
        *arm64* | *aarch64*) return 0 ;;
        *x86_64* | *x86* | *armeabi* | *armv7*) return 1 ;;
        *) return 0 ;;
      esac
      ;;
    armeabi-v7a)
      case "$base" in
        *armeabi* | *armv7*) return 0 ;;
        *arm64* | *aarch64* | *x86_64* | *x86*) return 1 ;;
        *) return 0 ;;
      esac
      ;;
    x86_64)
      case "$base" in
        *x86_64*) return 0 ;;
        *arm64* | *aarch64* | *armeabi* | *armv7* | *x86*) return 1 ;;
        *) return 0 ;;
      esac
      ;;
    x86)
      case "$base" in
        *x86_64* | *arm64* | *aarch64* | *armeabi* | *armv7*) return 1 ;;
        *x86*) return 0 ;;
        *) return 0 ;;
      esac
      ;;
    *)
      return 0
      ;;
  esac
}

find_newest_debug_apk() {
  local abi="$1"
  local search_dirs=()
  [ -d "out/android" ] && search_dirs+=("out/android")
  [ -d "src-tauri/gen/android/app/build/outputs/apk" ] && search_dirs+=("src-tauri/gen/android/app/build/outputs/apk")

  if [ "${#search_dirs[@]}" -eq 0 ]; then
    return 1
  fi

  local line path
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    path="${line#* }"
    if is_abi_compatible "$path" "$abi"; then
      printf '%s\n' "$path"
      return 0
    fi
  done < <(
    find "${search_dirs[@]}" -type f -name '*debug*.apk' -printf '%T@ %p\n' 2>/dev/null \
      | sort -rn
  )
  return 1
}

wait_for_retry() {
  if [ -t 0 ]; then
    echo
    read -r -p "Drücke [Enter], um erneut zu prüfen (oder Strg+C zum Abbrechen)..." _
    echo
    return 0
  fi
  return 1
}

print_phone_prep

echo "==> Starte adb und suche angestecktes Android-Telefon..."
"$adb_bin" start-server >/dev/null

while true; do
  devices_raw="$("$adb_bin" devices | tail -n +2 | sed '/^[[:space:]]*$/d')"
  serial="$fixed_serial"

  if [ -n "$serial" ]; then
    state="$(printf '%s\n' "$devices_raw" | awk -v s="$serial" '$1 == s { print $2 }')"
    if [ -z "$state" ]; then
      echo "Gerät '$serial' nicht gefunden."
      wait_for_retry || exit 1
      continue
    fi
  else
    count="$(printf '%s\n' "$devices_raw" | sed '/^[[:space:]]*$/d' | wc -l)"
    if [ "$count" -eq 0 ]; then
      echo "Kein Android-Gerät erkannt."
      echo "-> Bitte am Telefon prüfen: Bildschirm entsperrt, Datenkabel eingesteckt,"
      echo "   USB-Debugging aktiviert und USB-Modus auf 'Dateiübertragung' gestellt."
      wait_for_retry || exit 1
      continue
    fi
    if [ "$count" -gt 1 ]; then
      echo "Mehrere Android-Geräte erkannt:" >&2
      printf '%s\n' "$devices_raw" >&2
      echo "Bitte mit --serial <id> oder ANDROID_SERIAL=<id> auswählen." >&2
      exit 1
    fi
    serial="$(printf '%s\n' "$devices_raw" | awk '{ print $1 }')"
    state="$(printf '%s\n' "$devices_raw" | awk '{ print $2 }')"
  fi

  case "$state" in
    device)
      break
      ;;
    unauthorized)
      echo "Gerät '$serial' ist noch nicht autorisiert (unauthorized)."
      echo "-> Bitte das Telefon entsperren und im Dialog 'USB-Debugging zulassen?'"
      echo "   auf 'Zulassen' tippen (falls kein Dialog erscheint: USB-Debugging"
      echo "   kurz aus- und wieder einschalten oder Kabel neu anstecken)."
      wait_for_retry || exit 1
      ;;
    offline)
      echo "Gerät '$serial' ist offline."
      echo "-> Bitte USB-Kabel kurz ab- und wieder anstecken (oder USB-Debugging"
      echo "   aus- und wieder einschalten)."
      wait_for_retry || exit 1
      ;;
    *)
      echo "Gerät '$serial' hat Status '$state'."
      wait_for_retry || exit 1
      ;;
  esac
done

adb_cmd=("$adb_bin" -s "$serial")
model="$("${adb_cmd[@]}" shell getprop ro.product.model 2>/dev/null | tr -d '\r' || true)"
android_ver="$("${adb_cmd[@]}" shell getprop ro.build.version.release 2>/dev/null | tr -d '\r' || true)"
device_abi="$("${adb_cmd[@]}" shell getprop ro.product.cpu.abi 2>/dev/null | tr -d '\r' || true)"

echo "==> Verbunden: ${model:-Android} ($serial), Android ${android_ver:-?}, ABI ${device_abi:-?}"

if [ -n "$apk_override" ]; then
  if [ ! -f "$apk_override" ]; then
    echo "Fehler: Angegebene APK nicht gefunden: $apk_override" >&2
    exit 1
  fi
  apk="$apk_override"
else
  if ! apk="$(find_newest_debug_apk "$device_abi")"; then
    echo "Fehler: Keine kompatible Debug-APK (ABI: ${device_abi:-unbekannt}) gefunden." >&2
    echo "Gesucht in:" >&2
    echo "  - out/android/" >&2
    echo "  - src-tauri/gen/android/app/build/outputs/apk/*/debug/" >&2
    echo "Erstelle zuerst einen Development-Build mit:" >&2
    echo "  npm run android:build -- --debug --apk --target aarch64" >&2
    echo "oder im Container mit:" >&2
    echo "  npm run container:android" >&2
    exit 1
  fi
fi

apk_size="$(du -h "$apk" | cut -f1)"
apk_date="$(date -r "$apk" '+%Y-%m-%d %H:%M:%S')"
echo
echo "==> Gewählte Development-APK:"
echo "  Datei: $apk"
echo "  Größe: $apk_size"
echo "  Stand: $apk_date"
echo
cat <<'EOF'
=== Während der Installation am Telefon ===
- Lass das Telefon entsperrt.
- Bei manchen Geräten (z. B. Xiaomi/HyperOS, Oppo/Realme) erscheint:
  "Installation über USB erlauben?" -> mit "Installieren" / "Zulassen" bestätigen.
- Falls Google Play Protect warnt: "Weitere Details" -> "Trotzdem installieren".
- Hinweis: Die Debug-APK ist groß (~280 MB), daher kann die Übertragung
  einen Moment dauern.

EOF

echo "==> Installiere APK auf $serial..."
install_log="$(mktemp)"
trap 'rm -f "$install_log"' EXIT

if ! "${adb_cmd[@]}" install -r "$apk" 2>&1 | tee "$install_log"; then
  echo >&2
  echo "Installation fehlgeschlagen." >&2
  if grep -q "INSTALL_FAILED_UPDATE_INCOMPATIBLE" "$install_log"; then
    cat >&2 <<EOF
Ursache: Die auf dem Telefon installierte Version hat eine andere Signatur
         (z. B. Release-APK vs. Debug-APK oder anderer Debug-Key).
Schritte am Telefon:
  1. action0 deinstallieren (Achtung: lokal verbundene Konten werden gelöscht).
  2. Dieses Script erneut starten.
Alternativ per Befehl: $adb_bin -s $serial uninstall $pkg
EOF
  elif grep -q "INSTALL_FAILED_VERSION_DOWNGRADE" "$install_log"; then
    cat >&2 <<EOF
Ursache: Die installierte App hat eine höhere Versionsnummer als diese APK.
Schritte am Telefon:
  1. action0 deinstallieren (oder eine neuere APK bauen).
  2. Dieses Script erneut starten.
EOF
  elif grep -q "INSTALL_FAILED_NO_MATCHING_ABIS" "$install_log"; then
    cat >&2 <<EOF
Ursache: Die APK passt nicht zur CPU-Architektur des Telefons (${device_abi:-?}).
Lösung: Eine universelle oder passende ARM64-Debug-APK bauen:
  npm run android:build -- --debug --apk --target aarch64
EOF
  elif grep -q "INSTALL_FAILED_USER_RESTRICTED" "$install_log"; then
    cat >&2 <<EOF
Ursache: Installation über USB wurde am Telefon blockiert.
Schritte am Telefon:
  1. Entwickleroptionen öffnen.
  2. "Über USB installieren" (Xiaomi/HyperOS: zusätzlich SIM/Mi-Konto nötig)
     aktivieren und die Installation am Display bestätigen.
EOF
  elif grep -q "INSTALL_FAILED_INSUFFICIENT_STORAGE" "$install_log"; then
    cat >&2 <<EOF
Ursache: Zu wenig freier Speicherplatz auf dem Telefon.
Schritte am Telefon: Speicher freigeben (Debug-APK benötigt ca. 500 MB frei)
und das Script erneut starten.
EOF
  fi
  exit 1
fi

if [ "$launch" -eq 1 ]; then
  echo
  echo "==> Starte action0 auf dem Telefon..."
  "${adb_cmd[@]}" shell am start -n "$activity" >/dev/null || true
fi

cat <<EOF

=== Nächste Schritte am Telefon ===
1. Falls action0 nicht automatisch gestartet ist: App "action0" öffnen.
2. Konten / Sign-In (Debug-Build):
   - Debug-APKs nutzen den lokalen Debug-Signaturschlüssel (nicht den Release-Key).
   - Wenn Google-Anmeldung "Error 10 (DEVELOPER_ERROR)" zeigt, fehlt der SHA-1
     dieses Debug-Keys im Android-OAuth-Client in Google Cloud.
3. Benachrichtigungen (Android 13+):
   - In action0 unter Einstellungen -> Benachrichtigungen aktivieren und die
     Systemabfrage am Telefon mit "Zulassen" bestätigen.
4. Nach dem Testen kannst du das USB-Kabel abziehen (und USB-Debugging in den
   Entwickleroptionen optional wieder ausschalten).

Debug-Tipps (am Computer):
  Logcat:   $adb_bin -s $serial logcat | grep -iE "action0|Tauri"
  DevTools: $adb_bin -s $serial forward tcp:9333 localabstract:webview_devtools_remote_\$($adb_bin -s $serial shell pidof $pkg)
            (danach chrome://inspect oder http://localhost:9333 öffnen)
EOF
