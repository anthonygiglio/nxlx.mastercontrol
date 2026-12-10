#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
# Runs bin/nxlx-convert FOR REAL, as root, under a real systemd (rename PR 2, D136): what the stage tests cannot
# show. usermod and groupmod, visudo, systemctl stopping and starting the units, the undo timer as a unit file,
# the run in its own transient unit, and the timed undo.
#
# The old node is the release before the rename of the system names (master at 0ff0ddb, rename PR 7) installed by
# its own install/install.sh, with a login account pvj-dev that has sudo and runs the player (node-02's shape). The
# release the cutover installs is this checkout, copied into the releases folder and made "current" by hand here, so
# the converter's own steps are seen one by one (install.sh does the same with --release; the real-install job runs
# that whole road). The converter holds the release and variable names until rename PR 8, as this code does.
#
# It creates and renames accounts, installs to /opt/pvj and writes sudoers. Run it ONLY on a machine that is thrown
# away afterwards (the CI runner). It refuses without the variable below. It is not a test of a Raspberry Pi.
#
#   sudo NXLX_REAL_CONVERT_TEST=yes-this-machine-is-disposable bash tests/real_convert_test.sh
set -euo pipefail

[ "${NXLX_REAL_CONVERT_TEST:-}" = "yes-this-machine-is-disposable" ] || { echo "refusing: read the top of this file" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 2; }
[ -d /run/systemd/system ] || { echo "no systemd here" >&2; exit 2; }
if [ -e /opt/pvj ] || [ -e /opt/nxlx ] || getent passwd pvj-dev >/dev/null || getent passwd nxlx-dev >/dev/null; then
	echo "refusing: this machine already has an install" >&2
	exit 2
fi

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONVERT=(python3 "$SRC/bin/nxlx-convert")
MAIN=(web player sysd supportd sound)
HOLDER=""

fail() {
	echo "FAIL: $*" >&2
	echo "--- the converter's journal" >&2
	tail -n 40 /var/backups/nxlx-convert/journal.jsonl >&2 2>/dev/null || true
	echo "--- the run" >&2
	journalctl -b --no-pager -u nxlx-convert-run -u nxlx-convert-undo -n 80 >&2 || true
	echo "--- units" >&2
	systemctl list-units --all --no-pager 'pvj-*' 'nxlx-*' >&2 || true
	exit 1
}
cleanup() { if [ -n "$HOLDER" ]; then kill "$HOLDER" 2>/dev/null || true; fi; }
trap cleanup EXIT
step() { printf '\n=== %s\n' "$*"; }
has_user() { getent passwd "$1" >/dev/null; }
has_group() { getent group "$1" >/dev/null; }
uid_of() { id -u "$1"; }
# A player that was started a moment ago has its socket before it answers on it, and the converter counts a player
# that does not answer as one that plays (when in doubt, the show goes on). Wait, at most 60 seconds, until it says
# it is idle, as the converter itself asks it, before a plan or a run that must not be refused for that.
player_idle() {
	python3 - "$SRC/bin/nxlx-convert" <<'EOF'
import importlib.machinery, importlib.util, sys
loader = importlib.machinery.SourceFileLoader("nxlx_convert", sys.argv[1])
spec = importlib.util.spec_from_loader("nxlx_convert", loader)
conv = importlib.util.module_from_spec(spec)
loader.exec_module(conv)
sys.exit(0 if conv.show_playing(conv.Node("")) is False else 1)
EOF
}
wait_player_idle() {
	systemctl is-active --quiet pvj-player.service || return 0
	local end=$((SECONDS + 60))
	while [ "$SECONDS" -lt "$end" ]; do
		if player_idle; then return 0; fi
		sleep 1
	done
	echo "the player has not said it is idle in 60 seconds; going on" >&2
}
names() {      # what a plan must not change: accounts, groups, folders, unit files, links, sudoers
	{
		getent passwd | cut -d: -f1,3,6
		getent group | cut -d: -f1,3,4
		ls -d /opt/pvj* /opt/nxlx* /var/lib/pvj* /var/lib/nxlx* /etc/pvj /etc/nxlx 2>/dev/null || true
		ls /etc/systemd/system /usr/local/bin /etc/sudoers.d
		readlink /opt/pvj/current /opt/nxlx/current 2>/dev/null || true
	} | sort
}

step "the old node: the release before the system rename, the login account pvj-dev (sudo, runs the player)"
BEFORE=0ff0ddbeb662efb405186a0e774839cb1f61b2de     # master with release 0.1.1, before rename PR 7 (fetched by the job)
OLDSRC="$(mktemp -d)"
git -C "$SRC" archive "$BEFORE" mctl bin install render | tar -x -C "$OLDSRC" || fail "no $BEFORE here (the job fetches it)"
useradd --create-home --shell /bin/bash pvj-dev
echo 'pvj-dev ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/010_pvj-dev
chmod 440 /etc/sudoers.d/010_pvj-dev
bash "$OLDSRC/install/install.sh" --user pvj-dev
OLD_CURRENT="$(readlink /opt/pvj/current)"
ACTIVE=()
for u in "${MAIN[@]}"; do
	if systemctl is-active --quiet "pvj-$u.service"; then ACTIVE+=("$u"); fi
done
echo "running before: ${ACTIVE[*]:-none}"
UID_WEB="$(uid_of pvj-web)"
UID_DEV="$(uid_of pvj-dev)"
GID_SVC="$(getent group pvj | cut -d: -f3)"

step "the release with the new names: this checkout"
NEW="$(mktemp -d)"
git -C "$SRC" archive HEAD | tar -x -C "$NEW"
VERSION="$(sed -n 's/^__version__ = "\(.*\)"/\1/p' "$NEW/mctl/__init__.py")"
[ -n "$VERSION" ] || fail "this checkout has no mctl/__init__.py"
REL="/opt/pvj/releases/$VERSION-nxlx"
mkdir -p "$REL"
cp -a "$NEW/mctl" "$NEW/bin" "$NEW/render" "$REL/"
# The programs install.sh built on this runner for the old release, under their new names, as install.sh will
# build them for the new one (the converter asks for each one the node had).
for prog in mctl-render pvj-link pvj-link-peer pvj-raster; do      # the renderer has had its new name since rename PR 5
	if [ -x "$OLD_CURRENT/render/$prog" ]; then
		cp -a "$OLD_CURRENT/render/$prog" "$REL/render/${prog/#pvj-/nxlx-}"
	fi
done
chown -R root:root "$REL"
chmod -R go-w "$REL"
ln -sfn "$REL" /opt/pvj/current.tmp
mv -T /opt/pvj/current.tmp /opt/pvj/current
rm -rf "$NEW"

step "--plan changes nothing; with the old release current it refuses"
wait_player_idle
ln -sfn "$OLD_CURRENT" /opt/pvj/current.tmp && mv -T /opt/pvj/current.tmp /opt/pvj/current
if out="$("${CONVERT[@]}" --plan)"; then fail "a plan on a release without the new names was not refused"; fi
grep -q "does not have the new names" <<<"$out" || fail "the refusal does not say why: $out"
ln -sfn "$REL" /opt/pvj/current.tmp && mv -T /opt/pvj/current.tmp /opt/pvj/current
before="$(names)"
"${CONVERT[@]}" --plan || fail "the plan refused"
[ "$(names)" = "$before" ] || fail "a plan changed something"
[ ! -e /var/backups/nxlx-convert ] || fail "a plan wrote the backup folder"

step "--plan refuses while pvj-dev is logged in"
su -s /bin/sh pvj-dev -c 'exec sleep 120' &
HOLDER=$!
sleep 1
if out="$("${CONVERT[@]}" --plan)"; then fail "a plan with pvj-dev in use was not refused"; fi
grep -q "the account pvj-dev is in use" <<<"$out" || fail "the refusal does not name pvj-dev: $out"
kill "$HOLDER"
wait "$HOLDER" 2>/dev/null || true
HOLDER=""
# su opens a login session, so systemd keeps a user manager for pvj-dev for a few seconds after the shell is gone,
# and --run refuses while any process of the account is left. End the session, then wait until nothing is.
loginctl terminate-user pvj-dev 2>/dev/null || true
# The player's service runs as pvj-dev too, so only processes outside a service's unit count (as in the converter).
outside_dev() {
	local p
	for p in $(pgrep -u pvj-dev); do
		grep -qE '/(pvj|nxlx)-[A-Za-z0-9@_.-]*\.(service|socket)' "/proc/$p/cgroup" 2>/dev/null || echo "$p"
	done
}
for _ in $(seq 1 60); do
	[ -z "$(outside_dev)" ] && break
	sleep 1
done
left="$(outside_dev)"
if [ -n "$left" ]; then
	for p in $left; do echo "left: $p $(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null) $(cat "/proc/$p/cgroup" 2>/dev/null)"; done
	fail "pvj-dev still has processes outside its services after its login ended"
fi

step "--run, in its own unit"
"${CONVERT[@]}" --run || fail "the run failed"
for u in web player ndi ndisc sound link raster dev; do
	if has_user "pvj-$u"; then fail "pvj-$u is still there"; fi
done
{ has_user nxlx-web && has_user nxlx-dev && has_group nxlx-svc; } || fail "the new accounts are missing"
{ [ "$(uid_of nxlx-web)" = "$UID_WEB" ] && [ "$(uid_of nxlx-dev)" = "$UID_DEV" ]; } || fail "an account's uid changed"
[ "$(getent group nxlx-svc | cut -d: -f3)" = "$GID_SVC" ] || fail "the shared group's gid changed"
{ [ "$(getent passwd nxlx-dev | cut -d: -f6)" = /home/nxlx-dev ] && [ -d /home/nxlx-dev ]; } || fail "the login account's home"
{ [ -d /opt/nxlx ] && [ ! -e /opt/pvj ] && [ -d /var/lib/nxlx ] && [ -f /etc/nxlx/nxlx.env ]; } || fail "the folders"
{ [ -f /etc/systemd/system/nxlx-web.service ] && [ ! -e /etc/systemd/system/pvj-web.service ]; } || fail "the units"
grep -q '^User=nxlx-dev$' /etc/systemd/system/nxlx-player.service || fail "the player's unit does not run as nxlx-dev"
[ "$(readlink /usr/local/bin/nxlx-player)" = /opt/nxlx/current/bin/nxlx-player ] || fail "the command links"
# only the file the converter wrote: the CI runner's own /etc/sudoers.d/runner has the wrong mode and fails a full check
{ [ -f /etc/sudoers.d/010_nxlx-dev ] && visudo -c -q -f /etc/sudoers.d/010_nxlx-dev; } || fail "sudoers"
sudo -l -U nxlx-dev | grep -q NOPASSWD || fail "nxlx-dev lost sudo"
{ systemctl is-enabled --quiet nxlx-convert-undo.timer && systemctl is-active --quiet nxlx-convert-undo.timer; } || fail "the undo timer is not armed"
if grep -q '^OnBootSec=' /etc/systemd/system/nxlx-convert-undo.timer; then fail "the main undo timer has OnBootSec, so it fires at once on a node that has been up a while"; fi
grep -q '^OnBootSec=' /etc/systemd/system/nxlx-convert-undo-boot.timer || fail "the undo does not survive a restart"
systemctl is-enabled --quiet nxlx-convert-undo-boot.timer || fail "the boot undo timer is not enabled"
if systemctl is-active --quiet nxlx-convert-undo-boot.timer; then fail "the boot undo timer was started during the run"; fi
for u in "${ACTIVE[@]}"; do
	systemctl is-active --quiet "nxlx-$u.service" || fail "nxlx-$u did not start under its new name"
done
second="$("${CONVERT[@]}" --run 2>&1)" || true
grep -q "Nothing to convert" <<<"$second" || { echo "$second" | tail -40; fail "a second run did something"; }

step "--confirm takes the timer away"
"${CONVERT[@]}" --confirm
if systemctl is-enabled --quiet nxlx-convert-undo.timer 2>/dev/null; then fail "the timer is still enabled"; fi
[ ! -e /etc/systemd/system/nxlx-convert-undo.timer ] || fail "the timer's file is still there"
[ ! -e /etc/systemd/system/nxlx-convert-undo-boot.timer ] || fail "the boot timer's file is still there"

step "--undo puts the old names back"
"${CONVERT[@]}" --undo || fail "the undo failed"
{ has_user pvj-web && has_user pvj-dev && has_group pvj && ! has_user nxlx-web && ! has_user nxlx-dev; } || fail "the old accounts are not back"
{ [ "$(uid_of pvj-dev)" = "$UID_DEV" ] && [ -d /home/pvj-dev ]; } || fail "the login account and its home"
{ [ -d /opt/pvj ] && [ ! -e /opt/nxlx ] && [ -f /etc/systemd/system/pvj-web.service ]; } || fail "the folders and units"
{ visudo -c -q -f /etc/sudoers.d/010_pvj-dev && sudo -l -U pvj-dev | grep -q NOPASSWD; } || fail "pvj-dev lost sudo"
# The old names with the old release: what install.sh's rollback to "previous" does.
ln -sfn "$OLD_CURRENT" /opt/pvj/current.tmp && mv -T /opt/pvj/current.tmp /opt/pvj/current
for u in "${ACTIVE[@]}"; do
	systemctl restart "pvj-$u.service"
	systemctl is-active --quiet "pvj-$u.service" || fail "pvj-$u does not start again on the old release"
done

step "the timed undo (its service started at once instead of after 15 minutes)"
ln -sfn "$REL" /opt/pvj/current.tmp && mv -T /opt/pvj/current.tmp /opt/pvj/current
wait_player_idle          # restarted a moment ago, above
"${CONVERT[@]}" --run || fail "the second run failed"
systemctl start nxlx-convert-undo.service || fail "the timed undo failed"
{ has_user pvj-dev && [ -d /opt/pvj ]; } || fail "the timed undo did not put the old names back"
[ ! -e /etc/systemd/system/nxlx-convert-undo.timer ] || fail "the timed undo left its timer"
[ ! -e /etc/systemd/system/nxlx-convert-undo-boot.timer ] || fail "the timed undo left its boot timer"

step "done"
