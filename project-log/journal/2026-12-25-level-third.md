<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-25, The stress round that failed again after #364: two Auto dips at once

- Report: after #364 was on master, tests.test_transitions.Stress seed 4242 round 40 failed once more on CI (Python 3.9): brightness -67, label None, the mix asking 255. Its rerun passed, and so did the later runs of #366, #362 and #361.
- Cause: the round's two "vibes dip" actions begin at the same moment, and the stress helper ran both on the one Vibes. Dip B takes the fader and writes a step; dip A takes the fader from B, runs down and up to its end and clears the dip's token; B writes its next step with no token left to check against; the stream takes the screen and leaves the level alone (its mark is older than both takings); B finds the screen gone and has no dip of its own to put back. The level stays part way. Made by hand in `test_two_auto_dips_at_once_and_a_stream_that_took_the_screen`: with the helper as it was, it fails at -33 on de1190ef (#364) and on b356149f (master, with #366). So #366 did not close it.
- Vibes itself never makes that order: `tick`, and the worker's clearing of the screen, take `_work` without waiting and give up if it is taken, for each change, the dip included. The order exists only in the stress helper.
- Fix: the stress helper takes `_work` as `tick` does, so a second dip that begins while one runs gives up. The test now checks that the second dip writes nothing and that the level ends at the Mix opacity. No change to mctl/.
- Checked: round 40 of seed 4242 run 2,000 times, and the Stress class 20 times, on this branch. Only Python 3.14 is on this machine (no 3.9 or 3.12, no pyenv or uv), so the CI versions were not run here.
- Not covered: whether `_fade` should defend itself against two dips at once if a future caller skips `_work`. It does not today; `_work` is the guard.
