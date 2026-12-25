<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-24, Auto never undoes a Blackout; ramps up never stop short

- After review of the Vibes dip fix, these leftovers.
- Auto (Vibes) on a screen with no dip wrote the Mix opacity after the GPU took the shader with no second look: a Blackout pressed meanwhile was lit again. That write is now one write of the level under the player's lock and the level's, and it is not made under Blackout, after a Fade out, or while a Fade in runs (mctl/vibes.py, the end of the rotation's step).
- The ramps up had no retry for a lost last step: the Fade in, the one fade button's way in, the rise after a Fade out (a shader, a clip's dip). All go through `Api._ramp_up` now, whose `missed` hands the ramp's token to `_level_again`, as the rise from black does. `Fader.ramp` calls `missed` with the token, so it cannot run before the token is known.
- Auto takes the fader for its dip under the player's lock and only while the screen is still its own (the epoch), so a dip that has already lost the screen never takes the fader from the new owner's ramp. It does not dip while a Fade in or a rise runs: the change is a cut under the fade.
- Tests: a Blackout while the GPU takes the first shader stands; each ramp up with its last step lost ends at the Mix opacity; the dip writes nothing after a newer wish (this pins the step check: it fails on master with the dip's steps after the wish). All fail on the code before this change.
- Correction to the level-stuck entry: the stress failure was seen on CI with Python 3.9 and 3.12, and it is intermittent (master's own run passed).
