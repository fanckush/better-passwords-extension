#!/bin/sh
# One-time setup for Better Passwords on macOS.
#
# What it does: writes one small file per installed browser, and nothing else.
#
#   Where: ~/Library/Application Support/<browser>/NativeMessagingHosts/
#          io.github.fanckush.betterpasswords.bridge.json
#   What:  {
#            "name": "io.github.fanckush.betterpasswords.bridge",
#            "description": "Better Passwords: connects the extension to Apple's password helper",
#            "path": "/System/Cryptexes/App/System/Library/CoreServices/PasswordManagerBrowserExtensionHelper.app/Contents/MacOS/PasswordManagerBrowserExtensionHelper",
#            "type": "stdio",
#            "allowed_origins": ["chrome-extension://ocongmkplhijgajnipnhhggfcjfdilgj/"]
#          }
#          (Firefox and Zen: the same file in Mozilla's folder, with "allowed_extensions".)
#
# Why: browsers let an extension start only a program such a file names. macOS ships one for
# Apple's own extension; this is the same kind of file for ours. It points at Apple's unmodified
# helper, so passwords still go through Apple's pairing and encryption. No admin rights, no
# downloads, nothing left running.
#
#   See first:  curl -fsSL https://github.com/fanckush/better-passwords-extension/raw/main/scripts/setup-mac.sh | sh -s -- --dry-run
#   Undo:       curl -fsSL https://github.com/fanckush/better-passwords-extension/raw/main/scripts/setup-mac.sh | sh -s -- --uninstall
#
# Usage: setup-mac.sh [--uninstall] [--extension-id ID] [--user-data-dir DIR] [--dry-run]
#   --dry-run lists the files it would write or remove, with their content, and changes nothing.
#   --user-data-dir targets one Chromium profile directory (e.g. a test profile) instead of
#   every installed browser.

set -eu

HOST="io.github.fanckush.betterpasswords.bridge"
HELPER="/System/Cryptexes/App/System/Library/CoreServices/PasswordManagerBrowserExtensionHelper.app/Contents/MacOS/PasswordManagerBrowserExtensionHelper"
CHROMIUM_IDS="ocongmkplhijgajnipnhhggfcjfdilgj"
FIREFOX_ID="better-passwords@fanckush.github.io"
SUPPORT="$HOME/Library/Application Support"

# Chromium-based browsers: the path of their user data directory under Application Support, their
# name, and the directory whose NativeMessagingHosts they read when it isn't their own (Search and
# Orion, WebKit browsers, have none and read Chromium's or Chrome's among others; Brave, Arc, Dia,
# ego lite and Comet read Chrome's; ChatGPT keeps its data in Codex but reads OpenAI/Codex), and
# "own" for a browser that reads its own instead when it can't create that one (Brave, when the
# Google folder is locked). Keep in sync with HostManifests.browsers in the companion app.
BROWSERS="Google/Chrome|Google Chrome
Google/Chrome Beta|Google Chrome Beta
Google/Chrome Dev|Google Chrome Dev
Google/Chrome Canary|Google Chrome Canary
Chromium|Chromium
BraveSoftware/Brave-Browser|Brave|Google/Chrome|own
BraveSoftware/Brave-Browser-Beta|Brave Beta|Google/Chrome|own
BraveSoftware/Brave-Origin|Brave Origin|Google/Chrome|own
Microsoft Edge|Microsoft Edge
Vivaldi|Vivaldi
Arc/User Data|Arc|Google/Chrome|own
Dia/User Data|Dia|Google/Chrome|own
net.imput.helium|Helium
Crest/Chromium|Crest
com.ardia.browser/Chromium|Ardia
Yab/Chromium|Yab
Stedding|Stedding
Cra/Chromium|Cra
Citro Labs/ego lite|ego lite|Google/Chrome|own
com.phibrowser.Mac|Phi
com.phibrowser.canary.Mac|Phi Canary
Comet|Comet|Google/Chrome
Aside|Aside
Codex|ChatGPT|OpenAI/Codex
Search|Search|Chromium
Orion|Orion|Google/Chrome"
REQUEST_URL="https://github.com/fanckush/better-passwords-extension/issues/new?template=browser.yml"

uninstall=0
user_data_dir=""
dry_run=0
while [ $# -gt 0 ]; do
    case "$1" in
        --uninstall) uninstall=1 ;;
        --dry-run) dry_run=1 ;;
        --extension-id)
            [ $# -ge 2 ] || { echo "--extension-id needs a value" >&2; exit 2; }
            CHROMIUM_IDS="$CHROMIUM_IDS $2"
            shift
            ;;
        --user-data-dir)
            [ $# -ge 2 ] || { echo "--user-data-dir needs a value" >&2; exit 2; }
            user_data_dir="$2"
            shift
            ;;
        -h | --help)
            sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *) echo "unknown option: $1" >&2; exit 2 ;;
    esac
    shift
done

if [ "$(uname -s)" != "Darwin" ]; then
    echo "This setup is for macOS only." >&2
    exit 1
fi
if [ "$uninstall" -eq 0 ] && [ ! -x "$HELPER" ]; then
    echo "Apple's password helper was not found. It ships with macOS 14 (Sonoma) or later." >&2
    exit 1
fi

origins=""
for id in $CHROMIUM_IDS; do
    case "$id" in
        *[!a-p]* | "") echo "invalid extension id: $id" >&2; exit 2 ;;
    esac
    origins="$origins${origins:+, }\"chrome-extension://$id/\""
done

# write_manifest DIR KEY VALUE: KEY is allowed_origins (Chromium) or allowed_extensions (Firefox)
manifest() {
    cat <<EOF
{
  "name": "$HOST",
  "description": "Better Passwords: connects the extension to Apple's password helper",
  "path": "$HELPER",
  "type": "stdio",
  "$1": [$2]
}
EOF
}

# The dry run shows each kind of file's content once (they're the same for every browser)
shown=""
write_manifest() {
    file="$1/$HOST.json"
    if [ "$dry_run" -eq 1 ]; then
        echo "would write $file"
        case " $shown " in
            *" $2 "*) ;;
            *)
                manifest "$2" "$3" | sed 's/^/    /'
                shown="$shown $2"
                ;;
        esac
        return
    fi
    mkdir -p "$1"
    manifest "$2" "$3" >"$file"
    echo "  wrote $file"
}

remove_manifest() {
    file="$1/$HOST.json"
    [ -f "$file" ] || return 0
    if [ "$dry_run" -eq 1 ]; then echo "would remove $file"; else rm -f "$file" && echo "  removed $file"; fi
}

if [ -n "$user_data_dir" ]; then
    dir="$user_data_dir/NativeMessagingHosts"
    if [ "$uninstall" -eq 1 ]; then remove_manifest "$dir"; else write_manifest "$dir" allowed_origins "$origins"; fi
    exit 0
fi

# Names of the browsers set up below, separated by ", "
connected=""
add_connected() { connected="$connected${connected:+, }$1"; }

# browser_installed DIR: the data directory exists and holds more than a NativeMessagingHosts
# folder. One with only that was made for manifests (ours for Search or Orion, or another app's).
browser_installed() {
    [ -d "$1" ] || return 1
    for entry in "$1"/* "$1"/.[!.]*; do
        [ -e "$entry" ] || continue
        case "${entry##*/}" in
            NativeMessagingHosts | .DS_Store) ;;
            *) return 0 ;;
        esac
    done
    [ ! -d "$1/NativeMessagingHosts" ]
}

while IFS='|' read -r browser name manifests fallback; do
    browser_installed "$SUPPORT/$browser" || continue
    dir="$SUPPORT/${manifests:-$browser}/NativeMessagingHosts"
    own="$SUPPORT/$browser/NativeMessagingHosts"
    if [ "$uninstall" -eq 1 ]; then
        remove_manifest "$dir"
        if [ -n "$fallback" ]; then remove_manifest "$own"; fi
    else
        if [ -n "$fallback" ] && [ "$dry_run" -eq 0 ] && ! mkdir -p "$dir" 2>/dev/null; then dir="$own"; fi
        write_manifest "$dir" allowed_origins "$origins"
    fi
    add_connected "$name"
done <<EOF
$BROWSERS
EOF
# Firefox and its fork Zen both read manifests from Mozilla's shared folder
if [ -d "$SUPPORT/Firefox" ] || [ -d "$SUPPORT/zen" ]; then
    dir="$SUPPORT/Mozilla/NativeMessagingHosts"
    if [ "$uninstall" -eq 1 ]; then remove_manifest "$dir"; else write_manifest "$dir" allowed_extensions "\"$FIREFOX_ID\""; fi
    [ -d "$SUPPORT/Firefox" ] && add_connected "Firefox"
    [ -d "$SUPPORT/zen" ] && add_connected "Zen"
fi

if [ "$uninstall" -eq 1 ]; then
    if [ "$dry_run" -eq 1 ]; then echo "Dry run: nothing was removed."; exit 0; fi
    echo "Done. Better Passwords can no longer reach Apple's helper."
    exit 0
fi

# Chromium browsers this script doesn't know yet but that have the extension installed: a profile
# folder in their user data directory holds Extensions/<id>.
is_known() {
    while IFS='|' read -r browser _; do
        [ "$SUPPORT/$browser" = "$1" ] && return 0
    done <<EOF
$BROWSERS
EOF
    return 1
}
unknown=""
for id in $CHROMIUM_IDS; do
    for extension in "$SUPPORT"/*/*/Extensions/"$id" "$SUPPORT"/*/*/*/Extensions/"$id"; do
        [ -d "$extension" ] || continue
        data="${extension%/*/Extensions/*}"
        is_known "$data" || unknown="$unknown$data
"
    done
done

if [ -n "$unknown" ]; then
    echo
    echo "Better Passwords is installed in a browser this script doesn't support yet:"
    printf '%s' "$unknown" | sort -u | sed 's/^/  /'
    echo "Ask for it here: $REQUEST_URL"
    echo "Until then you can try connecting it with --user-data-dir, for example:"
    printf '%s' "$unknown" | sort -u | head -n 1 | while IFS= read -r data; do
        echo "  curl -fsSL https://github.com/fanckush/better-passwords-extension/raw/main/scripts/setup-mac.sh | sh -s -- --user-data-dir \"$data\""
    done
fi

echo
if [ -z "$connected" ]; then
    supported=$(printf '%s\n' "$BROWSERS" | cut -d'|' -f2 | paste -sd, - | sed 's/,/, /g')
    echo "No supported browser found, so nothing was connected." >&2
    echo "Supported: $supported, Firefox and Zen." >&2
    echo "Using another browser? Ask for it here: $REQUEST_URL" >&2
    exit 1
fi
if [ "$dry_run" -eq 1 ]; then
    echo "Would connect: $connected."
    echo "Dry run: nothing was changed. Run it without --dry-run to connect."
    exit 0
fi
echo "Connected: $connected."
echo "Done. Click the Better Passwords icon in your browser to pair."
[ -n "$unknown" ] || echo "Missing a browser? Ask for it here: $REQUEST_URL"
