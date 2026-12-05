#!/usr/bin/env bash
# Run a command with a throwaway, unlocked GNOME Keyring on a PRIVATE D-Bus
# session bus, without installing anything (no sudo, nothing persists).
#
# Why: on Linux, SecureStore wraps its master key with safeStorage, which needs
# a Secret Service (libsecret). A headless CI runner has none, and then the app
# writes the key in plaintext and stops on a modal "Encryption at rest
# disabled" dialog that only a person can dismiss (electron/storage.ts), so the
# update-survival gate could never see a store open. Real Linux desktops have a
# keyring; this gives the gate one too.
#
#   scripts/linux-scratch-keyring.sh <dir> <command> [args...]
#
# <dir> is scratch space: the .debs are fetched there with `apt-get download`
# (user-level, needs only the runner's apt lists), unpacked with `dpkg -x`, and
# the keyring's data lives there. The daemon gets LD_LIBRARY_PATH for its two
# libraries; the command does not. The bus, the daemon and the keyring all end
# with the command, and nothing outside <dir> is written.
set -euo pipefail

dir="$1"; shift
[ "$#" -gt 0 ] || { echo "usage: $0 <scratch-dir> <command> [args...]" >&2; exit 2; }
mkdir -p "$dir/debs" "$dir/root" "$dir/home/.local/share"
dir="$(cd "$dir" && pwd)"

if [ ! -x "$dir/root/usr/bin/gnome-keyring-daemon" ]; then
    # The daemon plus the two libraries Ubuntu does not ship by default.
    ( cd "$dir/debs" && apt-get download gnome-keyring libgcr-base-3-1 libgck-1-0 >/dev/null )
    for f in "$dir"/debs/*.deb; do dpkg -x "$f" "$dir/root"; done
fi
daemon="$dir/root/usr/bin/gnome-keyring-daemon"
libs="$dir/root/usr/lib/x86_64-linux-gnu"
if LD_LIBRARY_PATH="$libs" ldd "$daemon" | grep -q 'not found'; then
    echo "::error::scratch gnome-keyring is missing libraries:" >&2
    LD_LIBRARY_PATH="$libs" ldd "$daemon" | grep 'not found' >&2
    exit 1
fi

# Inside the private bus: start the daemon with --unlock, which creates the
# "login" collection and makes it the `default` alias (an EMPTY password does
# not: the alias stays "/", which the app's probe reads as "no wallet" and
# libsecret would answer with a GUI prompt). The password protects nothing:
# the keyring is throwaway and dies with this bus. Wait for
# org.freedesktop.secrets, run the command, then stop the daemon.
export SCRATCH_KEYRING_DAEMON="$daemon" SCRATCH_KEYRING_LIBS="$libs" SCRATCH_KEYRING_HOME="$dir/home"
exec dbus-run-session -- bash -c '
    set -uo pipefail
    eval "$(printf "scratch-keyring" | HOME="$SCRATCH_KEYRING_HOME" XDG_DATA_HOME="$SCRATCH_KEYRING_HOME/.local/share" \
        LD_LIBRARY_PATH="$SCRATCH_KEYRING_LIBS" "$SCRATCH_KEYRING_DAEMON" --unlock --components=secrets --daemonize)"
    export GNOME_KEYRING_CONTROL
    for _ in $(seq 1 50); do
        dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus \
            org.freedesktop.DBus.NameHasOwner string:org.freedesktop.secrets 2>/dev/null | grep -q "boolean true" && break
        sleep 0.2
    done
    dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus \
        org.freedesktop.DBus.NameHasOwner string:org.freedesktop.secrets 2>/dev/null | grep -q "boolean true" \
        || { echo "::error::scratch gnome-keyring did not come up on the private bus" >&2; exit 1; }
    echo "[scratch-keyring] org.freedesktop.secrets is up on a private session bus"
    rc=0; "$@" || rc=$?
    pid="$(dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus \
        org.freedesktop.DBus.GetConnectionUnixProcessID string:org.freedesktop.secrets 2>/dev/null | awk "/uint32/ {print \$2}")"
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
    exit $rc
' scratch-keyring "$@"
