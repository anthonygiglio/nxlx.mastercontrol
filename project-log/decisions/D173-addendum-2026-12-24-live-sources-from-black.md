<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## Addendum to D173 (2026-12-24): live sources from stopped come up from black too

Decided: with a timed Transition chosen (Crossfade, a wipe or a slide), a live source started from stopped (a stream, the capture input, an NDI source) comes up from black over the Mix duration, as a clip does. This replaces the line of D173 that said live sources still start with a cut. Over a picture a live source is still cut to, as D71's addendum says; Cut, Dip, Blackout and opacity 0 are as in D173.

How: the same three steps as the other routes. `_black_start` is asked at the tap (for NDI before the player lets go of the pipe, so a switch from one NDI source to another, which goes black for a moment, is not taken for "stopped"); `_darken` puts the level to 0 before the load (for NDI inside `ready`, under the player's lock, once every check passed); `_live_rise` then waits on a thread of its own for the first frame, with the signals D71's still uses (`time-pos` and `seeking`, or idle), at most `transitions.FIRST_FRAME` (10 s), and begins the labelled rise. The call answers at once. A wish for the level made while it waits (Blackout, the Opacity slider, a fade, Stop, another start) takes the fader, and the rise is then not begun.

A start that fails or is refused (a capture card that is not there, an NDI source that does not answer or is overtaken, a stream that does not open) gives the level back with `_level_back`: the screen is never left at 0.

Not covered: a source whose player reports a frame before the picture is really drawn rises early, as the still would. A source shown again by the NDI watch (`again`) is on the screen already and is not darkened.
