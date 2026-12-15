<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## Addendum to D148 (2026-12-14): how a node stops using the kept disk

D148 left open how to stop using the kept disk and copy back. `nxlx-kept release --yes` does it, by these rules:

- Only with the read-only disk off now and not set to come on at the next restart (overlayroot's `/etc/overlayroot.local.conf` or `overlayroot=tmpfs` on the Pi's cmdline.txt; a file that exists but cannot be read is refused too). Otherwise the next boot would be read-only with nothing kept.
- Only when every folder the kept disk holds is bound on this start. A folder left on the system disk at this boot has newer writes there, and the kept copies of the others are newer: copying back would lose one or the other, so it refuses and names them. `--forget` is the explicit way out for a disk that is lost or not this node's: nothing is copied, and the node goes on with the system disk's older copies (which hold no paired devices or recovery codes, as D148 made them).
- The copy back uses the same copy as the seeding (as root, no link followed, a relative link without `..` made again, anything else left out and said), into a folder beside each place, flushed before anything is unbound. Then every place is unbound (one that cannot be unbound binds the others again and stops), each old system copy is renamed aside and the returned copy put in its place, the system disk is flushed, and the config is retired: `kept.json` becomes `kept.json.stopped` (it names the disk) and `kept.secret` is removed, so that disk is never trusted again unless it is prepared anew. That rename is the commit; a failure before it puts every folder back and binds it again.
- The older system-disk copies are deleted only after the commit. Why delete: they are older than the returned copies, were emptied of what grants access, and the kept disk still holds the same data as the returned copies, so nothing is lost; keeping them would double the media on the system disk. The kept disk itself is never changed by `release` (it is unmounted at the end).
- Room: the system disk must have room for all the returned copies at once (the old ones are still there until the commit), plus the 32 MB spare; media in `/var/lib/nxlx/video` counts. It refuses otherwise, and also while another disk is mounted inside a kept folder (unbinding would fail or hide it).

Also decided here: the panel shows the kept disk on the Updates card (Owners), from `/run/nxlx-kept.json` read without root (it is 0644, written by root; opened without following a link and size capped). And the event log and feedback notes count as kept when the read-only disk is on but `/var/lib/nxlx` is bound from the kept disk on this start.

Not decided here, still part 2: the journal on the kept disk, a guard against media filling it, and the image's kept partition (J-168). Not proven: any of this on a real node (DEVICE-TESTING KS9 to KS11).
