<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
# The panel, as it is

An inventory of the control panel (`mctl/web`): every screen, card and control, who sees it, what it asks the box,
and what states it can be in. It is the reference for the design work of 2026-10-20 (the design sandbox in
`tools/sandbox/`, the Figma file "nxlx.mastercontrol Signal UI kit", and the proposals that follow). It describes; it
does not judge. What could be better goes in the proposals.

Taken from master at 06d1067 (the merge of #152, the mask list) by reading `app.js`, `room.js`, `shaders.js`,
`effects.js`, `app.css`, `mctl/policy.py`, the route table in `mctl/api.py`, `mctl/THEMES.md` and the decisions, and
brought up to master at 8d473ea on 2026-11-06 (the sources D101, the sources' chains D106, the final picture D108, the
box clock D116 and Ableton Link D117). Not checked in a browser while writing: the control lists of
`tests/ui/inventory.js` are the machine check of what each role can reach.

Keep it true: a change to a screen changes its section here in the same pull request.

## Contents

1. Who: the three roles and the other ways in
2. Widths: the real breakpoints, and the frames for Figma
3. The frame around every screen
4. The shared patterns
5. Play: Pads, Library, Shaders
6. Shape: Effect, Picture, Sound, Mapping
7. Room: Scenes, Walls, Guests
8. Setup: the index and its pages
9. Projectors (D99) in full
10. The mask list (D100) in full
11. The Mapping card in full
12. Sources (D101) and their chains (D106)
13. Design tokens
14. Accessibility facts
15. Routes and the role each needs
16. Now (2026-11-07): what is on and what needs you
17. Graphics (D129): text and logos on the screen
18. The new panel (D155, D178)

## 1. Who

The box says each device's reach in one word (`GET /api/status`, field `reach`); the panel shows or hides controls
from it, and the box checks every request again (`mctl/policy.py`). Hiding is a courtesy, never the protection.

| Role (id) | Reach word | Who | In one line |
| --- | --- | --- | --- |
| Owner (`full`) | `owner` | paired with the PIN, a recovery code, an owner link or an owner code from a controller | everything |
| Operator (`live`) | `operator` | an operator code, an operator link, or a controller's join code set to Operator | runs the room day to day: plays, mixes, maps, sets up the room and the schedule, uploads and deletes clips, lets guests in, locks guest controls, removes guests and other operators. Not: network, screen output, updates, power, the PIN, OSC, DMX, NDI settings, HTTPS, backup, looks |
| Guest (`view`) | `guest` while guest controls are open, `watch` while they are locked | a guest code, a guest link, a controller's code | watches; while guest controls are open (the default, D80) also plays pads and clips, applies scenes, starts and stops Vibes, chooses a shader or a preset, steps, Stop, Blackout, Previous and Next, projectors on, and projectors off with a confirm |
| Remote support | `presenter` below full | a support code typed through the support tunnel (D29, D84) | what the session's level allows, minus a list the box keeps (no pairing, no codes, no PIN, no power off of a projector, no factory reset) |
| Controllers | none | MIDI, DMX, OSC, Room scenes, the schedule | held to the fixed list `LEGACY_LIVE` (what a presenter had before D80) |

What a Guest may send is a fixed list of request forms (`policy.GUEST`): play, control, blackout, vibes, shaders
play, step and preset, effects on, step and preset, projector, room group, room scene. Each is rate limited (10 in 10
seconds per device, 30 for all guests), and switching projectors off takes two requests (the box answers 409 with a
token the second one must carry, within 30 seconds).

Who lands where: an Operator or a Guest lands on Room > Scenes when the Room module is on (the first load or right
after pairing); the Owner lands on Play > Pads. Nobody already on a screen is moved.

## 2. Widths

The panel uses container queries, not the window's width: `app` is the whole panel and `ws` is the workspace beside
the rail. The breakpoints that change the layout:

| Width of the panel (`app`) | Navigation | What the areas look like |
| --- | --- | --- |
| under 380 | as under 600, tighter: the strip's buttons 13 px, smaller gaps | one screen at a time |
| under 600 (phone) | four area tabs at the foot (Play, Shape, Room, Setup), the open area's screens as a row of tabs under the title | one screen at a time; the strip shows Freeze, Stop, Blackout and More; More opens the rest in place |
| 600 to 1199 (tablet) | a rail at the left with one button per area; the open area's screens as tabs across the top | one screen at a time; the strip folds less as the width grows (below) |
| 1200 to 1699 (laptop) | rail; Play's tab row is "Pads · Library" plus Shaders; Shape's is "Effect · Picture · Sound" plus Mapping | **desks**: an area's screens stand side by side as columns (Play: Pads and Library; Shape: Effect, Picture and Sound; Room: Scenes, Walls and Guests); Setup shows its index as a column beside the open page; Mapping and Shaders take the whole width as a tab |
| 1700 and up (wide) | rail; Play has no tabs | Play's desk is Pads, Library and Shaders together |

Inside the workspace (`ws`), from 900 px: the pads go from 3 to 4 a row, a page with a lot on it uses two columns
(`grid2`), the Shaders page puts its library in a column of its own, and the Mapping card puts its tools beside the
display. From 1100 px some pages gain a third column (the Shaders page's sets and controllers).

The transport strip folds its controls into More by width, in this order of leaving: back and forward 10 s first, then
Fade, Speed, Loop, Previous and Next. Shown on one line from: Previous and Next 800, Loop 940, Speed 1080, Fade 1280,
back and forward 10 s 1400. More is gone from 1400. Pause, Stop and Blackout are never folded.

Heights: under 600 and under 480 px of height the strip and the open More are held to part of the window and scroll
inside; a short window keeps the strip.

**Frames for Figma**, chosen from these breakpoints so each frame shows one layout and no frame sits on a line:

| Frame | Size | Why this size |
| --- | --- | --- |
| Phone | 390 x 844 | an iPhone 14 to 16; inside "under 600"; the strip at its most folded that staff see |
| Tablet | 820 x 1180 | an iPad Air in portrait; inside 600 to 1199, so the rail and tabs; the workspace stays under 900, one column of cards |
| Laptop | 1440 x 900 | the owner's M1 MacBook Air at its default scale; inside 1200 to 1699, so desks; the whole strip on one line with no More |
| Wide (optional) | 1728 x 1117 | an external monitor or a 16-inch MacBook Pro; the only layout where Play shows Pads, Library and Shaders together |

1280 x 800 is also inside the laptop range; it shows the strip with More still there (Fade folds at 1280, the 10 s
buttons at 1440). It is a useful check, not a frame of its own.

The widths are the panel's, not the window's. Measured in the design sandbox (D103) on Windows: Chrome draws a classic
15 px scrollbar inside a 1440 window, so the panel is 1425 wide. The strip used to keep More there; since PROPOSALS 8
its last line is at 1400, so a 1440 window shows the whole strip on Windows and on a Mac, where the scrollbars
float over the page and a 1440 window is a 1440 panel. A Figma frame has no scrollbar: 1440 there is the full strip.

## 3. The frame around every screen

Built once by `render()` and `chrome()` in `app.js`:

- **Pairing screen** (no device yet): "Connect to your node". One 6 digit field, "Code or Owner PIN" (`#joincode`,
  D174), with "Join with code"; a name for the device (`#devname`); "I have a recovery code" (folded, D81; a
  12-character field and "Pair with recovery code", or a link to https:// when the node takes owner codes over https
  only; until hello has answered the field is not offered, and "Try again" asks again); "Locked out?" (a fold that
  names every way back in). A PIN from a scanned QR code is not sent over http:// while owner codes are https-only:
  the link to https:// is shown in its place. Calls `POST /api/pair`; a wrong code or
  PIN is said in the message line, with "Try again in N seconds" when the box is holding off. A QR code puts the code or
  the PIN into the fields (`#code=` or `#pin=` in the address, removed at once). Through the support tunnel this screen is
  "Remote support" with one 9-character code field and Sign in (`POST /api/support/login`).
- **Title bar** (`#wshead`): the area's name as the title, one line of what the open screen is for (`#wsjob`), the brand
  "nxlx.mastercontrol", and the pill (`#pill`): the board, the temperature and "OK" or "No player".
- **Rail** (`#wsside`, from 600 px): Play, Shape, Room (when its module is on), Setup. An area's button returns to the
  screen it was left on (Setup: always its index).
- **Screen tabs** (`#wssub`): the open area's screens; on a desk, the desk's columns are one tab.
- **Area tabs** (`#wstabs`, under 600 px): the same four areas at the foot.
- **Message line** (`#msg`, role status): one per build; what a press did, or why it was refused (an error in the error
  colour).
- **Offline banner** (`#offline`): "Connection lost? The box keeps playing. Reconnecting..." after two failed requests in
  a row; gone with the next answer.
- **Support banner** (`#supportbanner`): while a remote support session is open: who is connected and the minutes left,
  with End session or Stop (Operator and up).
- **Transport strip** (`#wstp`, at the foot of every screen at every width). From left: what plays (`#np`, the clip,
  stream, shader, NDI source, test pattern or test tone, and the effect), "Clip N of M", the time; the place in the clip
  (`#seek`, a slider 0 to 1000, sends `seek_to` on release; never moved by the poll while a finger is on it); Speed
  (`#mv`, 0.25x to 2.00x, sent while dragging, at most every 80 ms; "1.00x · live" and held while a live source plays);
  Loop (on or off); Previous and Next (enabled only with a playlist of two or more); back 10 s and forward 10 s; Fade (the
  one fade button of D75: "Fade out", then "Fade in"; flashes while the picture goes down and while it is black from a
  fade, or stands inverted with a dashed edge for reduced motion); Pause (Play while paused, and while nothing is loaded after a Stop, when it starts the last clip again from its start, read from the status's `loaded` and `replay`; with nothing on the screen and nothing to play again it cannot be pressed; it was Freeze until 2026-11-11). Pause holds Source 1 still, a clip and a shader alike: a shader's time stands on the New renderer as on classic, an effect over it stands too, and Play goes on from where it stood (D175). Every new start on Source 1 plays, never paused: a pad, the Shaders page, Auto's next shader, a list, a clip. What it plays again is the last play of Source 1, whoever started it (a pad, the schedule, autostart); a clip deleted since is refused again each time until another is played. Stop; Blackout (Show
  while on, flashing). All go to `POST /api/control` except Fade (`/api/fade`) and Blackout (`/api/blackout`). Enabled
  for Operator and up; a Guest with open controls gets Previous, Next, Stop and Blackout only; a watching device gets
  none. The strip is built once and kept across redraws, so a finger on a slider is never cut off.
- **Node sheet** (`#nodesheet`, 2026-11-09): a dialog called Nodes that comes down from the top. Nodes in the title bar
  opens it, and so does the pill, which is a button. There is no swipe (decided: "I do not like the swipe up panel").
  This node first (its address, temperature and player; what is on the screen; Health with Open; the owner,
  2026-11-11: the node being looked at goes at the top), then Nodes on this network (the list itself, with Look again
  and the switch for looking; Owner and Operator, and the sheet is called This node without it), This device (name, role, secure or not), Tools (Reload, Full screen and Keep the screen on where the browser can, Look for the
  Owner, Log out), and the version line. Each section is a `section.nssec` under its own heading `h3.nshd` (the title
  style, 20/24 bold, on a full-width band of the card tone, space before it, no rule between it and its first row), so
  a heading reads as the start of its section and not as one of the rows. Closes with Close, Escape or a press around it; Tab stays inside it. Nothing
  opens inside the title bar, so it keeps its height. Inside the FireTab launcher (user agent `NXLXLauncher/`, root
  `data-launcher`) the strip keeps 28 px clear at its foot for the launcher's own swipe strip; the swipe up from the
  bottom edge is the launcher's drawer, a different thing.
- **Opening a trusted node signed in** (D132, slice 5): in the Nodes list, a row the node marks `carry` says "Opens
  signed in, without its PIN" and its Open is a button. The press opens a tab named for the node (no opener), asks this
  node for a one-time ticket (`POST /api/handover/ticket`, the node's id and the hash of a secret the page keeps) and
  posts a form to the other node's `/handover` in that tab (ticket, secret, this node's id; never in an address). A
  refusal sends the tab to the node's own address, where it asks for its PIN, and the line under the list says why. A
  node the page's policy does not name (it joined after the panel was loaded) is stopped by the browser and the line
  says to reload. Other rows keep the plain link and say "Asks for its own PIN". A device that came from another node
  gets no Open (nothing chains); one that may not carry gets plain links and the reason in the note. In the iOS Home
  Screen app the note says the node opens, and signs in, in Safari.
- **Nodes that open each other** (`#clustercard`, Setup > Nodes on this network, the Owner's, over https; D132):
  the banner when another node removed nodes (red when it removed more than one in a minute), the problems of the
  list and of the removals said plainly, the switch "Accept devices from other nodes" (Stop is asked first: devices
  from other nodes are signed out), this node's fingerprint, the trusted nodes (fleet list or accepted by fingerprint)
  each with Remove from this cluster (asked first, then how many devices were signed out), the removals with Allow
  again (the fingerprint typed back from that node's own panel) and Allow again everything one node removed. A node
  without hand-overs shows no card. Also there: the fleet list held, with Load a fleet list (fleet.json and fleet.sig
  chosen together, sent as they are); Stop trusting here on a node accepted by fingerprint (this node only); and Trust
  a node by its fingerprint for a node on the network with a secure connection that is not trusted yet: its card's
  fingerprint is shown, the Owner types the one THAT node's own panel shows (the box is never filled in) and answers
  "When someone from <node> opens this node:" (they keep their role; they can run the show but not change settings;
  they need this node's PIN); Trust <node> waits for both.

## 4. The shared patterns

Every page is built from these (D42, D43, D50, D52); the helpers are in `app.js` and handed to the other files.

| Pattern | Helper | What it is | States |
| --- | --- | --- | --- |
| Page shell | `sysPage` | Back (to the Setup index or where the page was opened from), the title, the page's one switch, a sentence of what it is for (`#sysblurb`), a state line (chip and words, `#sysstate`), the cards | Checking (the flag not read yet), On (the cards), Off ("Off. Your settings are kept while it is off." and, for the Owner, "Switch on ...") |
| The one switch | `toggle`, page switch `#sysswitch` | a real switch (`role="switch"`, `aria-checked`) with a noun for its label; a page switch is a list of steps (the module, then the feature's own flag) and shows On only when every step is on | off, on, busy (the request is out), refused (back to Off with the reason in the message line) |
| State chip | `showState`, `.chip` | a word in a box: Off, Set up, Ready, Active, Problem, Check; with one sentence beside it | the six words; none (nothing to say) |
| Question in place | `confirmRow` | the tapped control's row is replaced by the question, a danger button and a plain one; "no", or 8 seconds (20 for a Delete or Remove, which then says under the row that nothing was deleted), puts the row back; a new question answers an open one "no" first | asking, yes (the action runs), no or timed out (back as it was) |
| List row | `listRow` | a name, a sub line (address, maker), one state line, a red problem line, at most one main button, and More, which opens the rest in place, Remove last | closed, More open (one row at a time for the whole panel) |
| Add form | `addBlock` | "+ Add a ..." that opens the form in place; open by itself while the list is empty | closed, open, refused (the reason under its button) |
| Save bar | `saveBar` | "Save changes", disabled until something differs, "Not saved yet" beside it; the result under it and in the message line | clean (disabled), dirty, saving, saved, refused |
| Apply on tap | (each control) | a switch, a tick or a choice that does one safe thing is applied when tapped, with a brief "Saved" | idle, saved (2 s), refused |
| Feature off | `offNotice` | a choice that needs a feature that is off says so in place, with the switch itself | shown while that feature is off |
| Said in place | `sayAt` | a result beside the button as well as in the message line | none, said, error |
| Cursor kept | `keepCursor` | a card that is rebuilt gives the cursor back to the control that had it, and a field its text | |
| No redraw under a hand | `asking`, `inUse` | a card that polls waits while a question is open in it, a field has the cursor or a slider is held | |

Buttons: plain (outline), `on` (chosen: a block of the area's colour), `pri` (the primary action: filled like chosen;
in the new panel, section 18, the primary button is filled with the text colour, once in a view, an outline of it in a
night look, and the area's colour is never a button's fill),
`danger` (the problem colour), `small`, `big` (56 px), `back`, `linkish` (a text button), `segbtn` (a segment of a row of
choices). A pad is its own button (`.pad`). The pad editor is a sheet from the bottom (`.picker .sheet`, `role="dialog"`).

## 5. Play

Colour: `clips` (green in Signal). Screens: Pads, Library, and Shaders (when the Shaders and Vibes module is on); and, for an Owner
and an Operator, Graphics (section 17), a tab beside the desk as Shaders is, which is a page of Setup that is also a screen of Play.

### Pads (`#padsscreen`)

| Part | What it does | Server | States | Roles |
| --- | --- | --- | --- | --- |
| Guest card (`#guestcard`) or "locked" line | only on a box without the Room module: see Room > Scenes | | | Guest |
| Vibes row (`#vibesrow`) | the big Vibes button ("Start Vibes" / "Vibes is playing: name", "Tap to stop"); Previous and Next shader while a shader is on; the set to play when there are two or more; "Shaders ›" | `POST /api/vibes`, `POST /api/shaders/step`, `GET /api/shaders` | off, on, a shader without Vibes (Previous and Next shown) | Operator and up; a Guest with open controls gets the big button |
| Banks | one button per bank; the chosen one is `on` | none (local) | chosen, not | everyone |
| Pads (`#pads`) | 3 a row, 4 from 900 px; number, kind ("Shader", "NDI", "Render", or "Operator" for a guest) and label. A tap plays it | `POST /api/play {pad}` | empty (dashed), holds something, playing (`on`, `aria-pressed`), not available to this role (`na`, dotted, half seen), busy (an NDI source connecting), refused (dashed red, with `#padrefused` under the pads saying why) | Operator and up; a Guest with open controls (not NDI or render pads); watching: none |
| Edit pads / Done editing | in edit mode a tap opens the pad editor | | off, on | Operator and up |
| Pad editor (sheet) | "Pad N"; Clip, Shader, NDI source, Render cue; for a clip "When the clip ends" (Loop, Play once then black, Play once and hold) and the list of clips; for a shader the list and then its presets ("Its own start" or a preset); for NDI the sources allowed and the ones on the network, each with where it comes from (two senders with one name: not offered); for a render cue the node, a cue from its profile, the OSC address, the arguments and "Then show its NDI picture", Save the cue; Clear pad; Cancel | `POST /api/pads`, `GET /api/shaders`, `GET /api/ndi`, `GET /api/render` | per kind: loading, empty ("No clips in the media folder yet", "Shaders are off", "NDI is off", "No render nodes yet"), list, refused | Operator and up |
| Transition between clips (`#transitioncard`) | Cut, Dip to black, Crossfade, four wipes and four slides (two to a row), and Duration 0.5, 1, 2 or 5 s; applied on tap. On the New renderer a shader pad takes the same transition into and out of the shader (D130); on a node that cuts (a Pi 3, classic, or a renderer before 0.10.0) a line says a shader still arrives with a cut (`#mixshadercut`) | `POST /api/mix` | chosen; fallback (the box does a dip instead, with its reason and "Try again", `#mixfallback`); shader cut note (classic or a renderer before 0.10.0, `mix.shader_cut`) | Operator and up (choices disabled for others) |
| Screen snapshot (`#previewcard`) | "Take snapshot": one picture of what the box shows, never repeated by itself (each one stalls playback for about a quarter of a second) | `GET /api/preview.jpg` | idle, taking, picture, nothing on the screen (409), no picture (error) | everyone |

### Library (`#libraryscreen`)

| Part | What it does | Server | States | Roles |
| --- | --- | --- | --- | --- |
| Refresh | reads the list again | `GET /api/media` | | everyone |
| Play the whole folder (`#quickplay`) | Play all, loop; Play all once; Shuffle all; Play by number (files named 01_..., Loop or Once) | `POST /api/play {preset}` | shown only with clips | Operator and up |
| Live input (`#inputcard`) | a USB capture stick or camera: the device, the picture size, "Show live input" | `GET /api/inputs`, `POST /api/play {capture}` | hidden with no device | Operator and up |
| Slideshow (`#slideshow`) | from the media folder or a USB drive; each picture for 0.1 s to 1 minute; then start again, keep the last or black; random order; "Start slideshow" | `POST /api/play {slideshow}` | shown only with pictures | Operator and up |
| Upload (`#uploadbtn`) | free space and the largest file; choose files; a progress bar per file; the result of each kept under it | `POST /api/media/upload` (the server's own route) | idle, uploading (bars), done, failed per file | Operator and up |
| The clips | a row per file: name and size; Play; Info (codec, size, rate, sound, length, advice); Rename (in place, no browser dialog); Delete (with the question in place) | `POST /api/play {file}`, `POST /api/media/info`, `/rename`, `/delete` | empty ("No clips yet..."), list | Play: Operator, and a Guest with open controls; Info: everyone; Rename and Delete: Operator and up |
| A USB drive (`.usb-drive`) | per drive: its files; Play from the drive; Copy to the box (or Copy again, with the question in place); a line while it copies, with Cancel | `POST /api/play {usb}`, `POST /api/media/import`, `GET /api/media/import`, `/import/cancel` | copying (percent), done, stopped with the reason | Play: Operator and up; Copy: Operator and up |

### Shaders (`#shaderpage`, the page "Shaders and Vibes")

A page of its own (it has the module switch for the Owner) shown as a column of Play. On a phone, top to bottom; from
900 px the library is a column of its own; from 1200 px the sets and controllers are a third column. Each card is drawn
by itself and never under a hand.

| Card | What it holds | Server | States |
| --- | --- | --- | --- |
| On screen now (`#shadernow`) | the shader's name, a chip (Vibes or Playing; Changing), the state line with the countdown to the next one, a progress bar while Vibes runs, the load (light, medium, heavy, with dropped frames a second and ms a frame), Picture detail (Automatic or a number of lines, the Owner's), Previous, Next, Stop | `GET /api/shaders` (every 3 s while a shader plays, 5 s otherwise; nothing while the column is hidden), `POST /api/vibes`, `/api/shaders/step`, `/api/shaders {action: config}` | nothing on screen, one shader, Vibes; load light, medium, heavy, unknown; changing |
| Controls for the shader (`#shadercontrols`) | Speed, then the shader's own inputs by type (sliders, switches, colour, a point as an x and y pad, choices), a MIDI button beside each for the Owner | `POST /api/shaders/values` (a value as it moves) | shown while a shader is on; a control held is never moved by the box |
| Presets (`#shaderpresets`) | the shader's presets to apply; save the values as a preset, rename, remove | `POST /api/shaders/preset`, `/api/shaders/presets` | none yet, list, applied |
| The library (`#shadercard`, "Shaders (N)") | filters by family and work; one compact row per shader with its class (light, medium, heavy), Play, and whether it is in the rotation | `POST /api/shaders/play`, `POST /api/shaders` | filtered, empty filter, refused shader |
| Vibes and its sets (`#vibessettings`) | how long each shader stays, the guard, the sets (add, rename, choose shaders, remove) | `POST /api/shaders` | one set (sets stay out of sight until there are two, D47), several |
| Controllers (`#shaderremote`) | the MIDI switch, the Vibes rows to teach, the lighting desk's channel | `GET /api/midi`, `POST /api/midi/learn`, `/api/midi/map` | MIDI off, on, learning (a countdown), learned |

Who: watching devices see the state only; a Guest with open controls may play a shader, step and apply a preset;
Operators get everything here except the module switch, MIDI teach and DMX (the Owner's).

## 6. Shape

Colour: `mix` (violet). Screens: Effect (when the Shaders module is on), Picture, Sound (when this device has the Sound
page), Mapping (when the mapping module is on).

### Effect (`#effectscreen`, the Effects card `#fxcard`, `effects.js`)

One effect over the picture (D55, D74): on and off, previous and next, the effect's load, Effect detail (Automatic or a
size, D58), its controls (Amount and its own inputs), its presets, the list with filters, and Upload an effect. Server:
`GET /api/effects`, `POST /api/effects`, `/effects/step`, `/effects/values`, `/effects/preset`, `/effects/presets`,
`/effects/config`, `/effects/library`. States: off, on, heavy (a warning), refused. A Guest with open controls may switch
an effect, step and apply a preset; Operators everything else; MIDI teach is the Owner's.

**Strobe** (`#strobecard`, at the top of Shape > Effect, D134; Operators and Owners, not over remote support, with the
Shaders module on). "Hold to strobe" (`#strobehold`) flashes for as long as it is held: the press asks
`POST /api/strobe/hold` under a holder made for this tab (`panel-` and 24 hex digits, never stored), renews every 0.2 s
(`/renew`), and lets go (`/release`) on lifting the finger, sliding off the button, the browser taking the touch, the
button or the window losing focus, the page being hidden or left; Space and Enter hold and let go too. A refused
renewal ends the hold: "It stopped (...). Let go and press again." The line under it says Ready, Starting, Flashing,
Waiting a moment (the node's 0.35 s gap) or why it cannot. Its settings: Flashes a second (up to the cap the node
gives, 3, or more only with "Allow faster than the flash limit"; sent on letting go of the slider, since a change while
flashing waits 0.35 s), Colour, How long each flash lasts (10 to 250 ms) and Flash to (To the colour, To black, Colour
added). Showing the card sends `{"arm": true}`, so the first hold is quick.

### Picture (`#picturescreen`)

| Part | What it does | Server | Roles |
| --- | --- | --- | --- |
| Opacity, Size, Position X, Position Y | four sliders (`#mo` 0 to 100 %, `#ms` 1 to 200 %, `#mp` and `#mpy` -100 to 100), sent while dragging at most every 80 ms and on release | `POST /api/control` | Operator and up |
| Mirror | Flip left-right (`#fliph`), Flip upside down (`#flipv`), pressed while on | `POST /api/control` | Operator and up |
| Overlay pictures (`#overlaycard`) | the mask list, section 10 | `GET`/`POST /api/overlay` | Operator and up |
| Rotate | 0, 90, 180, 270 degrees | `POST /api/control` | Operator and up |
| Test pattern | only here when the box has no Mapping screen | `POST /api/testpattern` | Operator and up |
| Reset mix | puts every picture setting back | `POST /api/control {reset}` | Operator and up |

### Sound (the page "Sound", a column of Shape)

Volume (`#mvol`, 0 to 130 %), Audio on or mute, and the Sound output card: where the sound comes out (Automatic or a
device), and a test tone left, right, both. The choice lists the node's `outputs`, one per real output by a plain name
("Headphone jack", "HDMI 1, screen connected"), not the player's whole `devices` list (D154). Server: `POST /api/control` (volume, mute), `GET`/`POST /api/audio`,
`POST /api/testtone`. A Guest sees the volume and mute (disabled) without the page.

### Mapping (Shape > Mapping, the page "Projection mapping")

A tab of its own with the whole width. Section 11.

## 7. Room

Colour: `room` (yellow). There while the Room module is on. Screens: Scenes, Walls, and Guests (Operator and up, not
through remote support). Cards are `room.js`'s, put into the columns by `roomDesk()`. Staff press these, so in Signal
every button here is at least 56 px.

| Screen | Card | What it does | Server | States | Roles |
| --- | --- | --- | --- | --- | --- |
| Scenes | Guest card / locked line | a Guest with open controls: "You are a guest. Tap a scene, a pad or a clip...", Start and Stop ambience, a shader to Show, Next, Projectors on and off; locked: "The room is locked for a show: you can watch" | as below | open, locked | Guest |
| Scenes | Ambience (`#roomambience`) | the big button: "Start ambience" / "Ambience is playing: name", "Tap to stop"; "Next one"; the set; for the Owner a line when the saved picture detail is above the board's usual one, with its button | `POST /api/vibes`, `GET /api/shaders` | off, playing, starting (held for 5 s until the box agrees); module off: for the Owner "Ambience (Vibes) is switched off" and "Open Shaders and Vibes" | Operator and up; a watching device gets one line of state |
| Scenes | Scenes (`#roomscenes`) | one big button per scene; the one whose job runs is `on`; the job's result under them ("working", done, or the error) | `POST /api/room/scene`, `GET /api/room` (polled) | none yet, list, working, done, failed | Operator and up; a Guest with open controls (scenes not marked "Not for guests", and none that plays a stream) |
| Walls | a card per group (`.room-group`) | the group's state badge and a line; On and Off; Source (one button per named input, the chosen one `on`); Mute picture or Show picture; Mute sound or Sound on; the last result | `POST /api/room/group` | the badge words from the box (on, off, mixed, warming up, cooling down, no answer...) | Operator and up |
| Walls | Everything | All on; All off asks in place ("Turn off all N projectors? They need about a minute to cool..."), and a second tap in the first 600 ms is not taken | `POST /api/room/group {group: all}` | asking, working | Operator and up |
| Guests | Guest controls (`#guestlockcard`) | "Lock guest controls for a show" / "Open guest controls", with the line that says which | `POST /api/guests` | open (default), locked | Operator and up |
| Guests | Let someone in (`#roomletin`, a fold) | the guest code part of People and codes, opened on request | see Setup > People and codes | | Operator and up |

Setup > Room holds the set-up card ("Set up the room", Operator and up): groups (a name and its projectors) and scenes
(a name, per group the power, input, picture mute and sound mute, what the box plays, and "Not for guests"). Server
`POST /api/room`.

## 8. Setup

Colour: `system` (blue). The index (`#sysindex`) is rows in groups, each with a chip and a sentence worked out from the
row's GET answer (about fifteen requests when the index opens; Health asks again every 5 s). From 1200 px the index
stays as a column beside the open page. A row a role cannot use is not shown; a module that is not on this board, or
not built yet, is in a fold at the foot (Owner only).

| Row | Group | Shown to | Switch | Cards | State words (examples) |
| --- | --- | --- | --- | --- | --- |
| Health | top | everyone | | Health: power, temperature, the player, the helpers, each projector's warnings | "This box · all well"; Problem or Check with the worst line |
| Projectors | Everyday | Operator and up (module `projector`) | module, with a question when it goes off | Projectors (section 9) | No projectors added yet; X does not answer; 2 of 3 on |
| Room | Everyday | Operator and up | module | Set up the room | No groups or scenes yet; 2 groups, 4 scenes; Working: name |
| Schedule | Everyday | Operator and up | module and its flag (asks before switching on with entries) | Schedule: entries (time, days, what: a clip, stop, black, show, Vibes, a scene, projectors on or off), the box's clock | Next: Sat 18:00 Play x; Last run failed |
| Shaders and Vibes | Everyday | everyone | module (asks when a shader is on screen) | a column of Play (section 5) | Vibes is playing; N shaders in the rotation |
| People and codes | Everyday | Operator and up, never through support | | Let someone in; for the Owner also A code from a controller, Paired devices (with the link that does not expire and the PIN: Show, Copy, New PIN, Unblock joining), Guest controls, If every owner device is lost (recovery codes, the USB stick); for an Operator Guests and operators, Guest controls | N devices, a guest code |
| Sound | Everyday | Operator and up | | a column of Shape | Automatic: device |
| At power-up | Show tools | Operator and up | | what plays at power-up (off, a file, all, slideshow, a pad, USB, Vibes), after how long, loop, Test | The box waits for you; Plays x |
| Streams | Show tools | Operator and up (module `inputs-srt`) | module | saved SRT, RTSP and RTMP addresses, Play; adding is the Owner's | No streams saved yet; Playing: x |
| NDI input | Show tools | Operator and up (module `inputs-ndi`) | module (asks when an NDI picture is on) | Sources on the network, Where sound comes from, Addresses to ask, Which senders this box looks for, Sources that pads may hold; the settings are the Owner's | Showing: x; Waiting for x |
| Render nodes | Show tools | Operator and up | | Render nodes (add, the Owner's), Send a cue | Showing x; No render nodes yet |
| Sound reactivity | Show tools | Operator and up | | Sound reactivity (device, gain: the Owner's; the level, the beat and "About N BPM"), Follow Ableton Link (the Owner's, off by default, D117; a line says off, joining, no peers or "following N peers at N BPM"), A shader input that follows the sound (smoothing 0.05 to 10 s) | Listening: -18 dB |
| NDI discovery server | Show tools | Owner, never through support | module | The discovery server this box runs, Where it listens, What this is | Listening on address:port |
| Graphics | Show tools | Operator and up (no module) | | Play > Graphics (section 17) | No graphics yet; 2 graphics on the screen; Problem: name and why |
| Projection mapping | Show tools | Operator and up (module `mapper`) | module (asks when the mapping is on screen) | Shape > Mapping (section 11) | On the screen; Being placed |
| Boxes in step | Show tools | Operator and up (module `wall`) | module (asks when it leads or follows) | Boxes in step: lead or follow, the group, a tile of a video wall; changing it is the Owner's | Leads group x; Following x |
| MIDI controller | Show tools | Operator and up (module `control-midi`) | module and its flag | the controllers plugged in (layouts, lights, levels), Mappings (learn, map, remove) | 2 controllers: names; No controller plugged in |
| DMX lighting desk | Show tools | Owner (module `control-dmx`) | module and its flag | Lighting desk (protocol, universe, start channel, networks, Save changes), Channels | Frames arriving; Listening, nothing received yet |
| OSC | Show tools | Owner | its flag (the paired-device lock comes on with the first switch-on, D83) | OSC (port, who may send, the key), Send state back | Open: anyone on this network can control the box |
| Network | This box | Owner (module `network`) | module | Network: wired and Wi-Fi, automatic or fixed, a direct cable, a hotspot; every change waits for a confirm and goes back by itself | A change is waiting for your confirmation |
| Screen output | This box | Owner | | Screen output (Automatic or a mode, tried and kept or put back, D90), Renderer (classic or New, D95; for the New one Picture detail inside, Sources: Automatic or 1 to the board's cap, D101, and Final picture: Automatic, the screen's own size or 720 lines scaled by the display, with a line saying which is in use and why, D108; Use this asks first, and choices not yet applied survive a redraw; below them, for the Owner, the debugging switch Show stats on output (`#statsswitch`, D133) with a Corner (`#statscorner`), a state line (`#statsline`: Off, or On in the corner with the time left and, while a PIN or code or a blackout hides it, why) and a note that it turns itself off after 15 minutes and at every restart; a refusal (a player that is not running, a New renderer too old to draw it) is said in `#statsmsg` and the switch goes back; through remote support it is shown off and disabled) | 1920 x 1080 at 60 Hz (Automatic) |
| Updates | This box | Owner | | Updates: from a USB stick or an upload, signed only | Version x |
| Remote support | This box | Owner (and the support session itself) | its flag; the card shows while off | Remote support: state, start a session (how long, what support may do), the code to read, extend, stop; Advanced: the server, this box's key, recent sessions and what support did | Session open, 40 min left |
| Secure connection | This box | Owner | | State, Certificate, this device | |
| Backup and reset | This box | Owner | | Settings file (export with or without passwords, import), Diagnostics, then "Danger": Factory reset | |
| Look | This box | Owner | | Appearance: the looks as small pictures, an accent where the look allows one; Your own themes (add, remove) | the look's name |
| About and power | This box | everyone | | This box (versions, storage, screens, the clock); for the Owner Restart and power (Restart player asks first); for everyone else This phone with Log out | board · 52°C · 12.1 GB free |

## 9. Projectors (D99)

Setup > Projectors, card `#projcard`. The list is read every 5 seconds while the page is open (the box asks each
projector every 10 seconds while someone looks, 45 otherwise), and never drawn over a field being typed in or an open
question.

- **The line** (`#projline`): "N projectors, M on. The box asks each one how it is every few seconds." With none:
  "No projectors yet. On the projector, open its network menu and switch PJLink on. Then add it here."
- **All on, All off** (`#projallon`, `#projalloff`, with two or more): each asks in place first. All off is not shown
  through remote support.
- **A row per projector** (`listRow`, class `proj-entry`, `data-power` for a style that draws a chip): the name; a sub
  line (maker and model, the address and port, "password set", the control when not PJLink); the state line (On, Off,
  Warming up, Cooling down; the input; what is muted; frozen; lamp hours; then "Error: ..." or "Warning: ..." from its
  own report); a red problem line when it does not answer ("Not answering at address. Is it plugged in at the wall, and
  is PJLink switched on in its network menu?"); a note (the input it will switch to when ready, up to 90 seconds; the
  result of the last action).
- **The one power button** (primary): "Checking..." (disabled), "Try again" (no answer), "Warming up..." and "Cooling
  down..." (disabled), "Turn off" (asks first: "It needs about a minute to cool before it can come on again."), "Turn
  on". Through remote support an On projector shows "On (switched off in the room)", disabled.
- **While it is on**: Mute (black) / Unmute; with Epson control also Freeze / Unfreeze; then the picture block: Brightness
  (a slider 0 to 255, sent on release; "the projector keeps its nearest step"), Eco light (a switch), Colour mode (Epson's
  numbers, "(in use)", "(not tried yet)"; a refused one is not offered again). Through remote support the picture block
  is one line saying it is changed in the room. If the picture settings could not be read: "Picture settings not read: ...".
- **Input**: a list of the inputs by their names ("Choose..." until one is in use), applied on choosing; with no inputs
  yet "Inputs appear once the projector is on..." and Read inputs; with Epson control only, a line saying inputs need
  PJLink.
- **More**: Blank the picture / Show the picture, Mute the sound / Unmute the sound, Name the inputs (Owner), Check now,
  Read details again, Test (Owner: asks PJLink and Epson control at once and says what answered and which control is
  best), Edit (Owner), Remove (Owner, asks first).
- **Edit** (in place of the row): Name, Address, Port, PJLink password (empty keeps it; "Remove the password" as a switch
  when one is set), Control (PJLink; PJLink and Epson control; Epson control only); Save changes (disabled until
  something differs), Cancel. A new address says that the stored password and the input names are kept.
- **Name the inputs** (a panel under the row): a field per input (up to 24 characters) with Show beside it, Save names,
  Close. Naming never switches the projector.
- **Add a projector** (the add form, Owner; beside the list from 900 px): Name, Address, Port (4352), PJLink password,
  Control, Test (picks the best control), Add, Cancel.

Server: `GET /api/projectors` (view); `POST /api/projector {id, action, value?, input?}` (live; a Guest's form for on,
off with the confirm, and the input); `POST /api/projectors {add | edit | remove | label | test}` (full). Who: see the
table in D99. Not pressed against a real projector yet (rows PX1 to PX8 in `tools/DEVICE-TESTING.md`).

## 10. The mask list (D100)

Shape > Picture, card `#overlaycard`, "Overlay pictures (logos or masks over the video)".

- **Status line** (`#overlaystatus`, role status): "Loading...", "Combining...", "1 mask on", "3 masks on", "The overlay is
  off", "No masks yet", "Nothing is shown", or the box's error ("m2.png is not in the media folder any more (left out)").
  While combining, the card asks again every 0.7 s.
- **The whole switch** (`#overlaytoggle`, a button with `aria-pressed`): "Show overlay" / "Overlay is on. Turn off"; while
  the request is out "Combining..." or "Turning off...". With no mask yet it adds the picture chosen below and shows it.
- **A row per mask** (`.maskrow`): "1. name.png" ("(not in the Library)" when missing); On or Off and a real switch
  (`.maskswitch`); up and down (disabled at the ends); Remove (asks in place: "Take name.png out of the masks? The
  picture stays in the Library.").
- **Add**: a list of the Library's PNGs not yet in the list, and Add ("Add and show" for the first). With 8 masks: "Up to 8
  masks. Remove one to add another." With no PNG at all: "Upload a PNG (transparent where the video should show) in the
  Library (under Play) to use it here."
- With two or more: "Later masks are drawn over earlier ones. They stay in place on the screen, over a mapping too."

Server: `GET /api/overlay`; `POST /api/overlay` with `{add}`, `{remove}`, `{mask, mask_on}`, `{mask, move}`, `{on}`; the
answer is the whole state with `status.state` combining, on, off or error. Operator and up; a Guest sees nothing of it.
No thumbnails (there is no thumbnail route for media).

## 11. The Mapping card

Shape > Mapping, `#mapcard` (a desk of its own: `.mapdesk`). With the module off: "Projection mapping (beta). Off.
Switch it on under Setup, Projection mapping (beta)."

- **The stage** (`#mapstage`): the status (`#mapstatus`): "Mapping is off", "Preparing the mapped picture...", "Mapping is
  on", "Editing on the display" or "Problem: ...", then the screen's size and the number of surfaces. While the picture is
  built the card asks again every 1.2 s.
- **The display** (`#mapcanvas`, a canvas at the screen's aspect, focusable): the surfaces as outlines (the chosen one
  yellow with its corners, others cyan, hidden ones grey, names written in); in Picture corners only the chosen surface's
  part of the picture. Drag a corner (sent at most every 120 ms while editing on the display, else only on release; one
  request at a time, the newest next); tap inside a surface to choose it; the arrow keys nudge.
- **Under it**: Mapping on / off (`#mapon`), Edit on the display (`#mapedit`, outlines on the real screen), Screen corners
  or Picture corners (`#maptarget-*`), Test pattern with its line; a warning when the mapping was made on a screen of
  another shape (D90); the masks' line; for the Owner "Controllers may adjust the mapping" (a switch, D75), for an
  Operator a line saying how it stands. When a controller is in mapping mode, a line says so with its step and when it
  ends.
- **The tools** (`#maptools`, beside the display from 900 px): Surfaces (+ Quad, + Triangle, + Grid, disabled at 16);
  the list, the first on top, each with the name to choose it, forward and back, Hide or Show, Remove; with none "No
  surface yet. Add one, then drag its corners on the display above."
- **The chosen surface** (`#mapsurface`): which corner of how many (or the whole surface); left, up, down, right with a
  step of 1, 10 or 50 px; Next corner; Move the whole surface; the name and Rename; for a grid its columns and rows (1 to
  8) and Set grid.
- **Saved mappings** (N of the limit): the list with Load and Delete; a name and Save.

Server: `GET /api/mapper` and `POST /api/mapper {action: on | edit | place | move | add | remove | order | show |
rename | grid | load | delete | save | source (D101)}`, each answering the whole state; `POST /api/mapper/remote`
(Owner). Answers are numbered so an old one is never drawn over a newer one. Operator and up use it; anyone else gets
the stage with the status and Test pattern only.

A surface's Remove and a saved mapping's Delete ask in place first (D50), and the question waits 20 seconds like
every delete. Facts noted for the proposals: the display's colours are written in the script (`#ffd800`, `#00ccff`,
`#ff2878`, `#808080`, `#111`), not taken from the look.

## 12. Sources (D101) and their chains (D106)

On master since #153 (D101) and #172 (D106 step e). Sources 2 and up are clip layers of the New renderer beside the
player's own picture (Source 1); the mapping chooses which one each surface shows. A play to one is a cut, with no
sound. On the classic player there is one source and none of this is shown, except the line in the Sources card.

- **Play to** (`#playtorow`, above the pads): a list "Source 1 (the player)", "Source 2" ... and a hint. With another
  source chosen, a pad's clip plays there (`POST /api/play {pad, source}`), "Source N plays x."; on the New renderer a
  shader pad's shader too. An NDI or render pad is refused in plain words. Shown to Operator and up, only when the box
  has two sources or more.
- **Shows** (`#mapsource`, in the chosen surface's panel of the Mapping card): which source the surface shows; sent at once
  (`POST /api/mapper {action: source, id, source}`). A source the box does not run now stays chosen and is said
  ("Source 3 needs the New renderer ...: until then this surface shows Source 1."). The surface list says ", Source N".
- **Sources** (`#mapsources`, a card under the Mapping card): a row per source, "Source N: what plays" (Source 1 is the
  player); for Sources 2 and up a clip list, Play and Stop. Read every 4 s (`GET /api/sources`), `POST /api/sources
  {source, action: stop}`. On the classic player: "Sources 2 and up need the New renderer (Setup > Renderer)." A warning
  when a source over 720 lines plays while two others do. Operator and up.
- **A source's chain** (in each row of the Sources card, New renderer only, when `GET /api/effects/chain` says it is
  available). For Sources 2 and up: a Shader list and Play (a shader as the source's picture); an Effect list with On
  (Change when one is on), Off, and an Amount slider while it is on; and a fold "More effects (advanced)" with effects 2
  and 3, which run in order over the one before. Source 1 has no Effect row (its first effect is the one on Shape >
  Effect): only the fold, titled "More effects after the Effect (advanced)", with effects 2 and 3 run after it. A fold
  opens by itself when one of its effects is on, and stays as it was left by hand. `POST /api/effects/chain {source, slot, id | off | controls}`. With Effects off only the shader row
  shows. A shader that could not be built again after a change says so on the Shaders page ("Source N keeps x as it
  was: why"). At 390 px each row wraps under its list.

The box clock (D116) has routes (`GET`/`POST /api/tempo`, `POST /api/tempo/tap`, Operator and up) but no control on the
panel yet: a tap comes from a MIDI control mapped to "Tap the tempo (box clock)", or from OSC.

## 13. Design tokens

The colours come from the theme (`theme.css`, written by the server from a theme file in `mctl/themes.d/`); the rest are
in `app.css`. A fresh box uses the look **Darkstage** (`dark-stage`, the default style); the redesign's direction is
**Signal** (D54, D57) in two themes, Signal (dark room) and Signal light.

### Colour

| CSS name | Figma name | Darkstage | Signal | Signal light |
| --- | --- | --- | --- | --- |
| `--bg` | colour/page | #121214 | #0b0b0d | #f2f0ea |
| `--cd` | colour/surface | #1c1c20 | #1a1a1f | #ffffff |
| `--fg` | colour/text | #f2f1ec | #f5f5f0 | #0b0b0d |
| `--ln` | colour/line | #4a4a54 | #f5f5f0 | #0b0b0d |
| `--mu` | colour/muted | #a9a8a3 | #b8b8c0 | #4a4a52 |
| `--ac` | colour/accent | #f59e0b | #ffd60a (or the area's) | #ffd60a (or the area's) |
| `--on` | colour/on colour | #1a1300 | #0b0b0d | #0b0b0d |
| `--ar-room` | area/room | | #ffd60a | #ffd60a |
| `--ar-shaders` | area/shaders | | #ff4fa3 | #ff4fa3 |
| `--ar-clips` | area/live | | #3ddc97 | #3ddc97 |
| `--ar-mix` | area/mix | | #b78cff | #b78cff |
| `--ar-system` | area/system | | #7aa2ff | #7aa2ff |
| `--st-off` | state/off | | #3a3a42 | #d6d6dc |
| `--st-setup` | state/setup | | #ff9500 | #ff9500 |
| `--st-active` | state/active | | #00e0ff | #00e0ff |
| `--st-problem` | state/problem | | #ff3b30 | #ff3b30 |
| `--st-error` | state/error text | | #ff3b30 | #b00020 |

Which area colour a screen wears (`data-area` on the root): Play `clips`, Shape `mix`, Room `room`, Setup `system`, and
the Shaders screen `shaders` while it is the one screen on the page. In Signal `--ac` and `--on` follow the area, and
`--ink` is the area colour where it reads as a thin line, else the text colour. The default look's Problem chip is a
fixed #b00020 with white text. A theme may also set an accent the owner chooses (Darkstage's six: #f59e0b, #c2410c,
#22d3ee, #e879f9, #a3e635, #ffffff).

### Type

The default look: the system face, 16 px body, labels (`.k`) 11 px capitals in a monospace face, card titles 15 px.
Signal (from `mctl/THEMES.md` and the style block of `app.css`):

| Use | Size | Weight and case | Face |
| --- | --- | --- | --- |
| Screen title (phone) | 44 | Black, capitals, line 1.05 | Archivo |
| Page title (a block of the area's colour) | 30 | Black, capitals | Archivo |
| On screen now (laptop) | 48 | Black, capitals | Archivo |
| Row name | 18 to 20 | Black or Bold, capitals | Archivo |
| Primary action | 18, 0.04 em | Black, capitals | Archivo |
| Button, slider name | 16, 0.04 em (small 14) | Black, capitals | Archivo |
| Section label, tab | 14, 0.04 em | Black, capitals | Archivo |
| Chip, the switch's words | 13, 0.04 em | Black, capitals | Archivo |
| Body | 16, line 1.35 | Regular | Archivo |
| Label, hint, state line | 14 | SemiBold / Regular | Archivo |
| Number beside a slider | 20 | Medium | JetBrains Mono |
| Numbers, times, addresses, codes | 13 to 16 | Medium | JetBrains Mono |

### Shape, size, space, motion

| Token | Signal | Default look | Theme key (range) |
| --- | --- | --- | --- |
| Corner of a control, of a panel | 0 | 6 px (pads 6, chips 10, the sheet 12 at the top) | `radius_control`, `radius_panel` (0 to 24) |
| Rule (every outline) | 3 px | 1.5 px | `border_width` (0 to 4) |
| Control height | 44 px | 44 (small 34) | `control_height` (44 to 72) |
| Large control (staff, tabs) | 56 px; Room's On, Off and sources 64; scenes 72 | 56 | `control_height_large` (56 to 72) |
| Pad | at least 80 px tall | 80 | |
| Switch | 52 x 32 drawn in a 52 x 44 target | the same | |
| Density | 1 (0.75 compact, 1.3 roomy) | | `density` |
| Gaps used | 2, 4, 6, 8, 10, 12, 16 px (8 most); a screen's padding 16 (phone) and 24 by 28 (from 900 px) | | |
| Shadows | none for depth; inset rules mark a chosen row (3 px at the left) and a chosen pad (2 px); a theme may give the primary button and the open tab a shadow | the same | `primary`, `tabs` |
| Motion | the fade and Blackout flash: 0.5 s steps, twice a second; a progress bar 0.2 s; a slider's knob 0.12 s; Signal's message toast 8 s. With reduced motion asked: no flash (inverted with a dashed edge instead) | the same | |

## 14. Accessibility facts

Facts only; judgements are for the proposals.

- **Everywhere**: the language is set (`lang="en"`); the message line, the status lines of the cards and the confirm row
  are announced (`role="status"`, `role="alert"`); the workspace says it is busy while the box is asked (`aria-busy`);
  focus is a 3 px ring in the accent (Signal: in `--ink`) with a 2 px offset, on buttons, fields, links, lists, folds,
  the x and y pad and the mapping canvas; the cursor is kept when a card is rebuilt and when the layout changes with the
  width; reduced motion is honoured for the two flashing buttons. Text is put in with `textContent` only; no browser
  dialog is used.
- **Tap targets**: buttons 44 px tall (Signal; the default look's small buttons are 34); staff buttons on Room 56 to 72;
  pads 80 tall; the switch 52 x 44; sliders 32 tall. Some list buttons are narrow: the mask list's up and down arrows, the
  surface list's arrows, the mapping nudges (one character wide, padding 10).
- **Contrast** (`mctl/THEMES.md`, computed): Signal's text on the page 17.98:1, muted 9.98:1, black on each area colour
  6.46:1 (pink) to 13.93:1 (yellow), the error line 5.54:1 on the page and 4.89:1 on a surface. The mapping canvas draws
  its own colours on #111.
- **Labels**: fields have a visible label (`labelled`) or an `aria-label`; buttons that repeat in a list carry the item's
  name in their `aria-label` ("Remove name", "Turn off name", "Move name up"); the position slider says its value as a time
  (`aria-valuetext`); state is said in words beside every colour (chips, badges, "On"/"Off" beside a switch).
- **Pages**: Pads: pads say playing with `aria-pressed`, unavailable with `aria-disabled`. Mapping: the canvas has a label
  and arrow keys, but a surface can only be chosen on it by pointer or from the list. Projectors: the brightness slider
  has a label with its value. The pad editor is a `role="dialog"` sheet without a focus trap.

## 15. Routes and the role each needs

From the route table in `mctl/api.py` and `policy.OUTSIDE` (a Guest's extra forms are in section 1):

- **Nobody** (before pairing): `GET /api/hello`, `POST /api/pair`, `/api/session`, `/api/logout`, `/api/support/login`.
- **Guest (view)**: the reads the panel draws from: `GET /api/status`, `/media`, `/pads`, `/modules`, `/theme`, `/health`,
  `/projectors`, `/room`, `/schedule`, `/shaders`, `/effects`, `/overlay`, `/mapper`, `/audio`, `/autostart`, `/streams`,
  `/sync`, `/support`, `/system`, `/inputs`, `/osc`, `/media/import`, `/preview.jpg`, `/media/thumb` (D166) and
  `/shaders/thumb` (D181; neither for a
  controller or a support session below the Owner's, which are held to `policy.LEGACY_LIVE`); `POST /api/media/info`.
- **Operator (live)**: playing and mixing (`/api/play`, `/control`, `/blackout`, `/fade`, `/fadein`, `/fadeout`, `/mix`,
  `/testpattern`, `/testtone`, `/player/restart`), shaders and effects (every POST), Vibes, pads, the overlay, the
  mapping and mapping mode's nudge, projectors' actions (`/api/projector`), the room (`/room`, `/room/group`, `/room/scene`),
  the schedule, power-up, sound output and sound reactivity's mapping and source, media (upload, delete, rename, import),
  access (`/access`, `/access/code`, `/access/cancel`, `/access/screen`, `/devices`, `/devices/invite`, `/devices/revoke`,
  `/guests`), MIDI (`/midi`, `/midi/learn`, `/midi/map`, `/midi/lights`), the sources and their chains (`/api/sources`,
  `/api/effects/chain`), the box clock (`/api/tempo`, `/api/tempo/tap`), render cues, the look (`POST /api/theme`, and
  its export), `/api/support/stop`, and the reads of NDI, render nodes and sound.
- **Owner (full)**: network, screen output and the renderer, updates, clock, reboot and power off, the PIN, recovery,
  controller codes, following Ableton Link (`/api/tempo/link`), DMX, OSC (and its key, its messages and state sent back), NDI settings and the discovery server,
  streams' changes, render nodes' changes, sound reactivity's device, boxes in step, adding and changing projectors
  (`/api/projectors`), mapping mode's switch, remote support's settings, start and extend, HTTPS (every route), settings
  export and import, diagnostics, factory reset, adding and removing looks.

## 16. Now (2026-11-07): what is on and what needs you

The first area for an Owner and an Operator (a Guest has none), and where they land. One screen, `#nowscreen`: Needs
you across the top, then On the screens, The room, The node and Today (four columns on a laptop, two on a tablet, one on a
phone). It reads Health, the sources and the room every 5 s, and the rows of Setup every 30 s; nothing under a finger.

- **The room** (`#nowroom`): the scenes as the Room's blocks; each wall with projectors (`#nowwall-<id>`) with the Room's
  own words for its state, a chip, and On and Off (Off asks first; the pair waits while one is on its way), for an
  Owner or an Operator in the room, not a support login below full; a node with no walls lists its projectors
  (`#nowproj-<id>`); All on, All off (asks first), Open the walls.
- **The node** (`#nownodecard`): the Clock (`#nownode-clock`, D116 and D117): the tempo and who set it, Link's peers, and Tap,
  for an Owner or an Operator (Tap not through a support login); then Power, Temperature, the Player, the load and the
  address from Health, and Sound reactivity, Network and Remote support as their rows of Setup say them, with Open.

## 17. Graphics (D129): text and logos on the screen

Play > Graphics (`play/graphics`, `#graphicscard` and `#logofilescard`), Owner and Operator only (a Guest has neither the
screen nor the Setup row, and the box refuses every route). It is a page of Setup (`id: graphics`, group Show tools, role
`op`; a row that opens the screen of Play, like Mapping, via `HOMES`). Colour `clips`. A graphic is drawn over the screen on
every tier. Slice 3 adds motion: where the player has the New renderer's graphics stage (a Pi 4, a Pi 5, a computer; the
state says `mode: "gpu"`) a graphic fades, types, scrolls or crawls, worked out by the renderer every frame; on classic mpv
(`mode: "overlay"`, a Pi 3 or a node that fell back) only None, Fade and Typewriter exist, stepped about twelve times a
second, and Scroll and Crawl are greyed out with the reason. Keys, effects and "over or as a source" are still said in words to
come later and have no control (design/text-and-logo-sources_2026-11-08.md sections 3 and 10).

| Part | What it does | Server | States | Roles |
| --- | --- | --- | --- | --- |
| Headline (`#graphicsstatus`) and Hide all (`#graphicshideall`, big) | "N graphics on the screen", "Nothing on the screen", "No graphics yet", "Hidden with Hide all. Show a graphic to bring them back.", or "The picture helper is not running on this node, so text and logos cannot be drawn." Hide all switches the stage off; each graphic keeps its own switch | `POST /api/graphics {all: false}` | nothing to hide (disabled), shown, hidden | Operator, Owner |
| Add text (`#graphicaddtext`), Add logo (`#graphicaddlogo`) | a new graphic in the lowest free slot (1 to 8), its settings open | `POST /api/graphics {add}` | at most 8 ("Up to 8 graphics. Remove one to add another.", `#graphicsfull`, both disabled) | same |
| A graphic (`#graphic-N`, N is its slot) | its name and a state line (`#graphic-N-state`: Off, Drawing..., On the screen, the helper's refusal in its words, or "N characters cannot be drawn"), the big Show or Hide (`#graphic-N-show`, `aria-pressed`), and Replay (`#graphic-N-replay`, big: plays the motion again; disabled unless the graphic is on and has a motion this node draws). A motion that was chosen and this node cannot draw adds "Drawn still: scroll and crawl need the New renderer." to the state line | `POST /api/graphics {id, on}`, `{id, replay: true}` | off, drawing, on, error, held | same |
| Motion (inside the fold, `#graphic-N-motionbox`) | five buttons in a group (`#graphic-N-motion`: None, Fade, Typewriter, Scroll, Crawl; `aria-pressed`; one that this node cannot draw is disabled with the title "Needs the New renderer."); under them a note on a classic node (`#graphic-N-motionnote`: "This node draws graphics without the New renderer: only None, Fade and Typewriter, with steps.") and a line on what the chosen motion does (`#graphic-N-motionhint`, or `#graphic-N-motionstill` when the chosen one cannot be drawn here: "This node cannot draw crawl. It is shown still. Choose one of the motions above."). Fade: Fade in and Fade out (`#graphic-N-fadein`, `#graphic-N-fadeout`, 0.1 to 30 s, out may be 0). Typewriter: the time to type it all (`#graphic-N-typetime`, 0.1 to 30 s). Scroll and Crawl: Speed (`#graphic-N-speed`, 2 to 100 percent of the screen's height or width a second) and Loop (`#graphic-N-loop`, `role=switch`) | `POST /api/graphics {id, set: {motion: {kind, seconds, out, speed, loop}}}` | a slider that is held is never drawn again under the hand; a refusal (a Scroll on a classic node) is the box's sentence in the message line | same |
| Text (`#graphic-N-text`) and Send | a line typed in a box (Enter sends, Shift and Enter starts a line; 280 letters, 6 lines); the preview under it is the line as typed, made by the node, and nothing is saved or shown until Send, which saves the line and shows it | `GET /api/graphics/preview.png?id=&text=`, `POST /api/graphics {id, text, on: true}` | empty, typed, sent | same |
| Preview (`#graphic-N-preview`, in a frame of the screen's shape on a checkerboard) | the node's own picture of the graphic, asked for after typing stops and one in 250 ms for all the graphics (the node makes five a second) | `GET /api/graphics/preview.png` | none yet ("Type a line to see it here."), picture | same |
| Look, place and saved lines (a fold, `#graphic-N-settings`) | Name; for a text: Font (11 bundled, with a note each), Weight (a slider only for a font with several), Size (1 to 60 percent of the screen's height), Colour (seven swatches and a picker), Alignment, Outline (colour and width), Shadow (softness), Back plate (colour, opacity); for a logo: Logo file (from Logo files), Size (share of the screen's width), Rotate, Mirror; for both: a nine-point grid for where (an edge sits 5 percent in), Nudge across and down, Opacity; for a text, Saved lines (up to 20: a tap on one sends it at once, Remove, "Keep line") | `POST /api/graphics {id, set}` or `{id, line}` | a slider that is held is never drawn again under the hand | same |
| Up, Down, Remove | the order of the list is the order of drawing (a later graphic over an earlier one); Remove asks first, in place | `POST /api/graphics {move}`, `{id, remove}` | first has no Up, last no Down | same |
| Logo files (`#logofilescard`) | Upload a logo (`#logouploadbtn`, a PNG, JPEG or SVG, up to 10 MB), a row per file with a thumbnail, its size and "used by N graphics", Rename (in place), Delete (asks first, and says what it costs) | `POST /api/graphics/upload`, `GET`/`POST /api/graphics/file`, `GET /api/graphics/thumb` | none yet, list; a refusal in plain words (`#logoresult`); "The picture helper is not running" | same |

Words the panel says (all plain, none says "layer"): "Masks (Shape > Picture) are full-screen pictures that never move. Graphics
are text and logos you place on the screen. This node shows N graphics at a time." (4 on a Pi 3 and a Pi 4, 8 on a Pi 5 and a PC);
"Drawn over the screen. Keys and effects, and showing it over or as one source, come in later releases." The section's fold is
called "Look, place, motion and saved lines".

Facts for the builders. The state is `GET /api/graphics`: `on` (the stage), `items` (each with `id`, `slot`, `kind`, `name`, `on`,
`where`, `place`, `text` or `logo`, `motion`, `key`, `fx` and a `status` of `state`, `message`, `missing`), `showing`, `max_items`,
`max_on`, `tier`, `mode` (`"gpu"` or `"overlay"`), `stage` (`{slots, side}` of the renderer's graphics stage, or null), `note` (the
sentence for a node without the stage), `step_hz` (12), the lists of what this node can do (`motions`: all five with the stage,
`["none", "fade", "typewriter"]` without it; `keys: ["alpha"]`, `effects: []`, `where: ["screen"]`), `fonts`, `files`,
`available` (the picture helper answers), `screen`, `limits` and `anchors`. A motion is stored as `{kind, seconds, out, speed,
loop}` (seconds: the fade in, or the whole typing; out: the fade out; speed: percent of the screen's height (scroll) or width
(crawl) a second); a kind this node cannot draw is kept and drawn still. Place: `anchor` is one of
`tl tc tr ml mc mr bl bc br`, `x` and `y` nudge by a share of the screen's width and height (down is positive), and the picture is
kept on the screen. A crawl crosses the whole screen, so for it only the row of the grid and the nudge down count (`#graphic-N-anchorhint` says so
and the nudge across is disabled); a scroll rises from below the screen to above it, so only the column and the nudge across count. A scroll or crawl chosen
for a graphic that is on starts at once; a change of place sent to one that is not looped sends it across again, so the new place is seen (one that had
run off was nothing on the screen), but not for the nudge it ignores and never for a looped one. The preview of a crawl is its one line on its row. The
card applies the answers of its changes in the order they were sent and never lets a refresh asked before a change (or while one is out) overwrite it. The settings are `graphics` in `settings.json` (no schema change). Drawing: a worker builds one picture per
change (newest change wins, 5 a second for one graphic and 20 a second in all); a graphic that is off has no picture, no file and no
cost. With the renderer's stage (`Player.graphics_stage()`, mctl-render 0.11.0 on) each graphic is a slot there, in the order of the
list: the picture is loaded once (`mctl-graphic load`), its place and motion are numbers (`set`), `show`, `hide` and `replay` start
and stop it, and the renderer draws it over the final picture, under the text layer, so the masks (id 30) and the pairing codes
(40 to 43) stay on top; nothing is sent while a motion runs. Without it, mpv's `overlay-add` with ids 20 to 27 draws the picture
still, and a stepping thread (about twelve steps a second, each motion finite, the pictures stepped at once bounded at 12 MB) writes
a faded or part-typed copy of the picture for a fade or a typewriter; Scroll and Crawl are refused in words. A crawling text is made
as one wide line, no wider than the chip's texture limit, and refused in the helper's words when it would have to be made smaller.
A new line sent to a graphic that is on plays its motion again. Graphics are held while the PIN or a pairing code is on the display,
and the pin screen tells the graphics at once when one comes or goes. A node that falls back to classic mid-show keeps the graphics
on, still (nothing plays again); when the renderer comes back each motion starts as a show does. A player that does not answer for a moment
is not a fall back: the mode last known stands. After a hold a graphic comes back as it was, with no fade or typing played again (a scroll or
crawl simply goes on); Replay plays it. Things to know: moving a graphic in the list replays its motion (it is drawn again in its new
slot); a fade out already running finishes while a code is on the screen (the hold takes the others off at once); a graphic shown again
during its fade out fades in from the level the fade out had reached, on both kinds of node. Roles: every route is the Operator's
and the Owner's (`tests/test_roles.py`); `GET /api/status` gives every role `graphics_on`. OSC: `/mctl/graphic/N`, `/text`, `/send`
and `/mctl/graphic/hide` (mctl/OSC.md). The browser test is `tests/ui/panel.test.js` (the Graphics step, the row, the menus) and the
page is in the list of `tests/ui/signal-pages.js`.

## 18. The new panel (D155, D178, D179)

A second page of the node, `/next.html` (`mctl/web/next.html`, `next.js`, `next.css`), built beside this panel piece by
piece (the panel reset). The node's address opens it by default (D178): the server answers `/` with this panel's page,
and its script, before it draws anything, goes on to `/next.html` (`location.replace`) unless one of these holds:

- this browser chose the classic panel: `localStorage` `mctl.panel` is `classic`, kept by every "Classic panel" link of
  the new panel (`/#classic`, which also stays here for that visit where storage is blocked);
- the address is a visit from the new panel (`/#classic=<page>`), which has Back to the new panel (D163);
- the device is not paired and comes through the remote support tunnel (hello's `remote`): the Remote support screen;
- the node does not have the page: a `HEAD /next.html` that is not answered 2xx within 2.5 seconds (an older release
  after a rollback, or a request that hangs) leaves the classic panel to draw.

`mctl.panel` has two values, `classic` and `next`; nothing, or any other value, is the node's default. A device that
is not paired goes to the new panel's Connect screen (D174) with a scanned `#code=` or `#pin=` carried in the address.
The page is blank until the decision (`#app` stays empty and nothing is polled before it), so a browser that
goes on to the new panel is never shown this one. The index of Setup ends with the card `#newpanelcard`, whose button
`#newpanel` "New panel" keeps `next` in this browser and opens the page; every role has it. Every board opens the
new panel with no choice kept, a Pi 3 too (D179); the card's line says "This node opens the new panel by default".
What the new panel has so far is the frame, Play's Live, FX and Controls pages, the Library, Control and
Setup:

- **What the node has** (D179): the panel keys on the node's own answers, never on the board's name. The status
  (`GET /api/status`, every second) carries `modules`: `on`, the modules switched on, and `none`, those this node has
  not got (its board does not run them, or they are not built yet; a module carried on from another node's settings
  is in `none` where this board does not run it, and `Registry.enabled` says it is off there). Until the first status
  the parts that hang on it (`.nx-wait` in `next.html`: the switch, the Shaders and Inputs kinds, Setup's Shaders and
  Auto row) keep their room and are not shown; the last `modules` this node gave in this tab (`sessionStorage`
  `mctl.modules`) stand in meanwhile. Setup's own list (`GET /api/modules`) is read again when `modules`
  changes. What is in `none` is not offered at all, not shown as off: without `shaders` Play has no FX (and no
  Strobe) and no Controls (and no Audio-reactive), and with Live alone the switch `#nxmode` is not shown (the banks
  keep the line, so the pads stand where they stand on any node); the Library has no Shaders kind; the pad's selector
  has no Shaders kind (and no Inputs kind without `inputs-ndi`), and opens on Clips for a pad that holds one of them;
  Startup and Schedule offer no Start Vibes (an entry carried from another node keeps its own, said as doing nothing
  here, in Startup's note and on the Schedule entry's line and sheet); Setup has no Shaders and Auto row, Output and
  effects is called Output and has no FX files, Audio and tempo calls its section
  Listening (the levels still go out over OSC and give the tempo), and Controllers offers no Vibes, shader, effect,
  Strobe or mapping-mode action. Without `inputs-ndi` Inputs has one row "NDI: Not available on this node" and keeps
  the capture devices; without `mapper` Mapping and graphics has one row "Projection mapping: Not available on this
  node" and keeps the masks and the graphics. A pad carried from another node whose shader or NDI source this node
  cannot play is greyed and not sent; a tap says why ("Pad A1 holds a shader, and this node cannot draw shaders.").
  A module that is there and switched off keeps its "off" words. The routes of what is not there are not asked for
  (`/api/shaders`, `/api/effects`, `/api/strobe`, `/api/ndi`, `/api/mapper`).
- **The renderer** (D179): `status.renderer.drawing` says which program draws. Where classic mpv draws, FX has its one
  slot, said as no fault, and the chain (`GET /api/effects/chain`, more slots) is not asked for; the transitions are
  the node's own list (`mix.transitions`). New chosen where classic draws is said once, in plain words, on This node
  ("New is chosen, and classic draws here: ..."); `GET /api/renderer` gives `new_why` where New cannot run (a Pi 3:
  "mctl-render needs OpenGL ES 3 and this node's graphics chip only has version 2"), said as "The new renderer cannot
  run here: ...", and New is offered there as "New (mctl-render, not on this node)", not chosen. Only that reason
  (`why` equal to `new_why`) reads as plain words: a fallback at run time (mctl-render ending twice in a row, and the
  like) and the player ending mctl-render are marked as faults (D105). The status line says nothing of it.
- **Load** (D179): the status is asked for every second, as the classic panel does (`app.js`); the server is threaded
  (`ThreadingHTTPServer`) and a status costs about a dozen calls to the player plus a read of the renderer's report.
  FX, Controls and each page of Setup are read only while they are in view, so a lean node is not asked for what it
  does not show. Not measured on a Pi 3.

- **Place bar** (`#nxplace`): the open screen's name (`#nxname`) on the area's colour (Play: clips, Library: mix,
  Control: room, Setup: system; the accent in a look without a colour per area), and the node button (`#nxnode`): the
  node's name and OK or CHECK (`GET /api/health`, `overall`; CHECK at once while the player is not running).
- **Status line** (`#nxstatus`, role status): one line of a fixed height. What a press did, a refusal in the error
  colour, "Waiting for the node..." after 1.5 s, and the lost connection. It never grows and nothing moves for it. A
  long message is cut with dots, whole in its title; an error or a refusal that answers a press is read whole for 8
  seconds: its words are laid over the top of the page under the line (`.nx-laid`), wrapped, up to three lines on the
  line's colour, a tap goes through them, and then they go back to the cut line in place (the error stays, whole in
  its title); a message that follows takes its place at once. Every message line of the panel (`.nx-padmsg`: the
  pages of Setup, the popups, Library, Control, Play's Controls) does the same with an error that answers a press, on
  the page's colour, three lines at most (four for a line that keeps the room of two). An error drawn from the node's
  state (a read-only disk, a feature off, the lost connection, a read refused) stays in its line, so a lasting one
  never covers the line under it. A
  question laid over the rows stands over an error. A new answer is written again even when its words are the same,
  so a screen reader says it again; the FX popup's line (`#nxfxmsg`) is laid over the list already, on two lines so
  the list's first row stays in sight. The words are in the line's span (`.nx-said`); the line keeps its room.
- **Connect** (`#nxconnect`, D174): a device that is not paired gets this screen in the page itself (it went to the
  classic panel before). The place bar says Connect and the node's name (`#nxcnode`: the name the page was opened
  with, without `.local`), on Setup's colour; the status line, the tabs, the node button and the strip are not there.
  One code of 6 boxes (`#nxcode`): a guest or Operator code or the Owner PIN, the same field for every role; "Device
  name" (`#nxdevname`, iPhone, iPad, Android phone, Android tablet, Mac, Windows PC or Device from the browser); one
  Connect button; the message line (`#nxconnectmsg`) under it keeps the room of four lines, so a wrong code ("That code
  is wrong or has expired."), "Too many tries. Try again in N seconds." or the PIN refused over http:// moves nothing.
  `POST /api/pair {pin, name, tz}` as the classic panel; then "Connected as Owner." (Operator, Guest) and the panel
  opens on its tab. A QR code fills the boxes (`#code=` or `#pin=` in the address, removed at once; also through the
  classic panel when this browser chose the new one). In a saved app's window the line of D151 says why it asks again.
  **Locked out?** opens a popup from the top over the whole window (`#nxlocked`; the back key and Escape close it, Tab
  stays in it): a recovery code (12 characters, XXXX-XXXX-XXXX, never 0 O 1 I L) and the other ways in (the USB stick
  with `nxlx-recover`, `sudo nxlx-pin`, a factory reset). The field waits for hello in a box of its own height, so
  nothing moves; if hello does not answer the field stays shut, with "Could not ask the node." and Try again. When
  owner access is https-only and the page is on http:// the field is not there and the secure address is (a link
  only when it starts with https://), and nothing is sent. A PIN from a scanned QR code (`#pin=`) is known to be the
  PIN: it is not sent before hello has answered, nor over http:// in that case (the line gives the address). A 6
  digit PIN typed by hand over http:// in that case reaches the node, which refuses it and makes a new one (D79 kept:
  the PIN that crossed the network in the clear is dead); the line says so with the address. After a pairing the
  typed code and recovery code are cleared. Through the support tunnel the page goes to the classic panel's Remote support.
- **Ask to join** (D176): under Connect and its line, "or" and **Ask to join** (`#nxcaskbox`, `#nxaskgo`), with the
  Device name above. Its room is kept (`visibility: hidden`, `data-off`) until hello says the node offers it
  (`ask: true`: the Owner's switch is on, requests are not stopped for a while, and the page is not on the support tunnel), so nothing moves. Tapping it
  asks the node (POST `/api/access/ask {name, tz}`), which answers with a two digit number and a long request secret.
  The page keeps the secret in a variable only (never in the address, storage or the page) and, in the place of the
  form (`#nxcwait`, the Connect screen's own frame), shows "Waiting for an Owner", "An Owner sees this number on
  their panel. Check that it matches.", the number, the chip WAITING, the name and the time left ("ends in 1:52"), and
  Cancel (Escape too). Every 1.5 s it waits with the secret (POST `/api/access/ask/wait {secret}`). Let in: the chip
  says Let in, the line "Connected as Guest. Opening the panel." (Operator, Owner) and the panel opens as after a code.
  Refused: "An Owner refused."; nobody answered in 2 minutes: "No Owner answered."; let in but removed before it
  connected, stopped by an Owner, the node reset: said so; each is said in the view and then
  on the form's line, back on the Connect screen after 1.5 s. Cancel tells the node (POST `/api/access/ask/cancel`)
  and says "You stopped asking.". A refusal of the node (too many asking, a wait after a refusal, the pause after requests in a row that were not
  let in) is said on the
  form's line with how long to wait. The heights of the waiting view's parts are fixed, so nothing in it moves.
- **A device asks to join** (D176): on an Owner's panel only (the status carries `asks` for an Owner and never through
  remote support). Nothing opens by itself. A waiting request is a notice in the status line's own room
  (`#nxasknote`, laid over the line's words, so the line keeps its height and nothing moves): "iPhone asks to join ·
  Number 47" (or "2 devices ask to join") and **Open**; the node button starts with "Join · ", and the Nodes sheet has
  an entry at its top for an Owner ("1 device asks to join: Open", "No device asks to join" when none, so nothing
  moves). The notice takes no focus and no press, so a held Strobe, a pad or a key goes on as it was; it is reached
  with Tab, and the whole bar is its tap. The line's own words come first: anything new on it (a confirmation, the
  new release) is read for 4 s before the notice comes back, an error hides the notice for as long as it stands, and
  while the node does not answer (the away line) its requests are not known, so there is no notice and no word on the
  node button. When the notice goes while Open has the focus, the focus goes to the node button. A screen reader hears
  each request once (`#nxasktell`, polite), not at every read. The Setup row says an Owner's stop ("Requests stopped
  for 15 min") or the node's hold ("Held for 8 min after 3 requests nobody let in"), and On, pressed while on, ends
  either.
  **Open** opens the sheet (`#nxasksheet`) from the top over the whole window, with the focus on its heading, a guard
  of 0.8 s against a tap and the keys still down swallowed until let go (as the pad, FX and shader sheets do): "A
  device asks to join", "1 of N", Later; the device's name, what the node knows of it (the browser from its user agent,
  "on this network" or "from another network"), "Number" and the same number; "Check the number on their screen, then
  pick what they may do."; **Guest** (in the words of the Guests row: "Watch only" while guest controls are locked,
  "Watch, and presets, pads, projectors" while open), **Operator** (Play, Library and Control), **Owner** (Everything,
  with Setup), **Refuse** (the danger outline), and **Stop requests**: **15 min** (POST `/api/access/asks/pause`: no
  new request for 15 minutes, then again by itself) and **Off** (the Setup switch). Owner asks once more in the place
  of its row ("Let this device in as an Owner?" / "It can do everything, including Setup.", Let in and Keep, the ask
  pattern). Owner is not offered for a device that asked over http:// while owner access is https-only. The sheet holds
  the one request it was opened for, the oldest: a new request changes only "1 of N". When that request ends (answered
  here or by another Owner, cancelled, replaced by a new ask from the same address, run out) the sheet closes and the
  status line says how ("Owner phone let Phone C in as Operator.", "Owner phone refused Phone B.", "Phone A stopped
  asking."); another waiting request is the notice again, to be opened afresh. Later, Escape and the back key close
  it; Escape ends the Owner question first. Answers: POST `/api/access/asks/answer {id, answer}`.
  Setup > Users and access has the Owner's switch **Ask to join** (Off, On; off unless switched on), POST
  `/api/access/asks/switch {on}`; switching on also ends a 15 min stop. The classic panel has none of this.
- **A new release** (D168): the page carries the build of the panel's files it was served with (`meta nxlx-build`,
  written by the node) and the status the build the node serves now (`build`, `mctl/webapp.py` `build`: the version
  and a checksum of the files of `mctl/web`). A page left open (the launcher's WebView, a Home Screen app), which never
  loads its files again by itself, loads itself again when the two differ, at a calm moment only: no popup, More or
  question open, no Setup page open (its form may hold what was typed; Setup's own list is not a page), no finger or
  key down and nothing pressed, scrolled or touched for 3 s (the wheel, a scroll and the touches count, as a finger
  that scrolls ends its pointer), no field or menu with the cursor, no request out but the status's own and no press
  still working (`T.busy`, `C.busy`), no file being added and no Startup change waiting to be saved. The status line
  says "The node has a new release of the panel. Loading it..." first, and 2.5 s later, if it is still calm, the page
  asks for `/next.js` (`no-store`) and loads only if the node serves it; if not, nothing more is said and it tries
  again at a later calm moment, 2.5 s after at the soonest. Anything in between waits for the next calm moment. The
  open tab is kept (it is in the address).
- **The browser's bars**: the page's `theme-color` is set to the place bar's colour at each change of area, and the
  page under the panel (which the panel covers whole) has that colour too, so Safari on an iPhone and Chrome on Android
  colour the room of the status bar with the open area's colour in every look (an iPhone kept Play's colour over
  Control and Setup).
- **Tabs** (`#nxtabs`, a tablist): Play, Library, Control, Setup, in that order; Play is open first; the open tab is
  in the address (`#play`). Setup is built (D162). The arrows move along the tabs (Left and Up back, Right and Down on),
  Home and End to the ends. From 1200 px the tablist is the rail: it is put first in the panel then, so the keyboard
  and a screen reader meet it first, and it says `aria-orientation="vertical"` (D164).
- **Play, the Now panel** (`#nxnow`, D158): a flat tile with the output's size (`#nxtile`, from the status's `screen`),
  what plays (`#nxnowname`), one plain word for its state, Live, Paused or Stopped (`#nxnowstate`; while something plays
  with the picture set out of sight on Setup, Output and effects, "Opacity 0%" or "Size 1%" in the place of Live, D169), the place in it
  (`#nxnowtc`), a line of 2 px for the same (`#nxnowbar`) and a line kept for "Next: name" (`#nxnownext`, empty until
  the node says what is next). No chips. Every line has its height whatever it says. **More** (`#nxmore`, "Less" while
  open, under 760 px) opens `#nxmorebox` over the top of the pads, under the line of Live and FX and the banks, which it
  leaves free, as small as its two lines; no pad moves (where Play is too short for it, the open screen scrolls to it).
  Less, Escape (the focus goes back to More) and a tap anywhere else close it; a tap on the pads or FX that closes it
  does nothing else, so no pad is played by it (D164): **Transition** (`#nxtrans`:
  Cut and Crossfade with its time as buttons, the node's other transitions in the menu `#nxtransmore`, and Time,
  `#nxtranstime`; `POST /api/mix`; only what the status names in `mix.transitions`, D157) and **Volume** (`#nxvol`, 0 to
  the status's `player.volume_max`, 130 on a node, with a mark on the track at 100, the file's own level, under the
  thumb at 100: the slider's thumb is drawn by the sheet at 20 by 20 px in the area's colour with the corner of a
  control, the track 4 px, in every engine (D166: the Fire tablet's WebView and iOS Safari drew the 28 px block of the
  text colour as a tall white block), so the mark stands where it is on iOS too; `POST /api/control` `volume`). Both
  are greyed for a Guest. Where the box reaches a row of pads in part (an upright tablet under 760 px has tall pads),
  it is made as tall as the foot of that row, so no name shows under its edge (D166); the pads still do not move.
- **Play, its pages** (`#nxmode`): Live, FX and Controls (D167). Playlist and Auto are not in the page until they are built.
  On a node without shaders only Live is left, and the switch is not shown (D179).
- **Play, Live** (`#nxm-live`, D156, D158): the node's banks (`#nxbank`, A, B, C; `GET /api/pads`, asked again every
  five seconds) and the open bank's 16 pads in four rows of four (`#nxpads`, each `#nxpad-N`), all in view on a phone.
  A pad shows its number (A1 to C16) and the kind of what it holds (Clip, Still, Shader, NDI, Cue) on its top line,
  each in its own place, and its name at its foot in two lines before it is cut; the pad whose source plays has an outline in the live colour and `aria-pressed`.
  A pad that holds a clip or a still shows its picture (D166): the node's thumbnail fills the pad under the number, the
  kind and the name, each on a flat band of the page's colour (`--nx-ground`; no gradient, glow or shadow), and the live
  pad's outline (and the hold's) is drawn over it. The node names the pictures it has made in `GET /api/pads` (`thumbs`,
  file to key) and the pad asks for `GET /api/media/thumb?name=&v=key`; the picture is placed over the whole pad and
  shown once it has loaded, so one that comes late moves nothing, and one that is missing or refused leaves the plain
  tile; it is asked for once more after the next read of a list (on every pad that has it), then not again while the page is open.
  A shader pad shows its shader's picture the same way (D181): `GET /api/pads` names them in `shader_thumbs` (shader
  id to key; not there on a node without shaders or without shader pictures) and the pad asks for
  `GET /api/shaders/thumb?id=&v=key`; the SHADER kind and the name stay as they are. An NDI or cue pad and an empty
  pad keep the plain tile. A tap plays it with the
  transition in use (`POST /api/play` `{pad: [bank, index]}`) and says so; from stopped (nothing on the screen) a
  Crossfade, a wipe or a slide brings the pad up from black over the Time (D173). An empty pad says to hold it. A hold of
  450 ms (ended by a move of more than 10 px, by the finger leaving and by the browser taking the press away; Space
  and Enter are held the same way) opens the source selector for an Owner and an Operator. A Guest plays pads and is
  told that an Operator assigns them; a watching device is told that it watches. Pads that could not be read are said
  whole in the pads' place, "Pads could not be read. Trying again." (`#nxpadsnote`), while there are none to show, and
  on the status line while the last ones read are still shown; they are asked for again at the next poll (D164).
- **The source selector of a pad** (`#nxpadsheet`, a dialog over the whole panel from the top): the pad's number and
  what it holds, Cancel and Save at the top (`#nxpadcancel`, `#nxpadsave`); Loop, Once and Once, hold (`#nxpadend`: the
  node's `loop`, `stop` and `hold`, for a clip or a still) beside Clear pad (`#nxpadclear`), which asks in place
  (`#nxpadask`, Keep and Clear); the kinds Clips, Stills, Inputs and Shaders (`#nxpadkinds`; `GET /api/media`, a still
  being a picture file, `GET /api/ndi`, `GET /api/shaders` with the preset a shader starts with, `#nxpadpreset`); and
  the list (`#nxpadlist`), where a tap chooses a row; between the kinds and the list only the message line's one line
  of 16 px. Nothing is written before Save: one `POST /api/pads` in the form
  this panel's pad editor sends. A refusal is said in the selector (`#nxpadmsg`), which stays open. A row of Clips or
  Stills starts with the file's picture in a box of 64 by 36 px (`.nx-lt`) that is there with or without one (D166);
  a row of Shaders starts with the shader's picture in the same box (D181, `thumb` of each shader in `GET /api/shaders`).
- **Play, FX** (`#nxm-fx`, D160): the FX over source 1, one row a slot in the order the node applies them
  (`#nxfxslots`, each `#nxfx-N`): its number, the FX's name or Empty, a line with Mix and the FX's own numbers (or
  "Select an FX"), and On and Off (`#nxfxon-N`, `#nxfxoff-N`) for an Owner and an Operator, a chip for others; every
  row keeps its height whatever it holds. Only this page takes an FX off (a slot's Off, Clear slot): Stop leaves the
  slots as they are (D165). Slot 1 is the Effects engine's effect (`GET /api/effects`; `POST /api/effects`
  `{id}` and `{off}`; `POST /api/effects/values` `{id, values, controls}`); slots 2 and up are the chain of source 1 on
  the New renderer (`GET` and `POST /api/effects/chain` `{source: 1, slot, ...}`, D106), drawn only when the node says
  the chain is there and only for a session whose reach (`GET /api/status`) is Owner or Operator: three slots on the
  New renderer today (the chain's limit is three, `fxchain.MAX_SLOTS`), one on the classic renderer, for a Guest and
  for a presenter (a support session below Owner, held to `policy.LEGACY_LIVE`, which has no chain), whose page does
  not ask for the chain. A slot holding the Strobe's parked copy reads as Empty. Off is a Mix of 0 (the node keeps the
  FX and draws nothing for it); On puts back the last settled Mix above 0 (the Mix before a drag began, or one let go
  of at 5% or more; never a value a drag passed through), else 100%. A slot just filled says "Starting..." until the
  read made at once has the node's Mix and values. Read every two seconds while FX is in view. A read that fails keeps
  what was last read: the slots, an open popup, the Strobe and a hold stay; the caption says "not read now" (its line
  keeps its room) and the status line says why, once. A change the node has not answered in 10 seconds is given up
  and said at its control. A refusal is said in the slot's line for five seconds and in the status line.
- **A slot's popup** (`#nxfxsheet`, over the whole panel from the top; Close, Escape; under the header only the
  message line's one line, `#nxfxmsg`, whose sentence, when it is longer, is laid over the top of the list on the
  popup's colour while it is said, on two lines at most so the list's first row stays in sight, the whole sentence
  in the line's title, and the list does not move): an empty slot opens on the list
  of the node's FX (`#nxfxlist`, from its library; the Strobe's own filter left out; one that flashes only where the node
  allows it; one the node cannot use shown and not offered); a slot with an FX opens on On and Off (`#nxfxonoff`), Mix
  (`#nxfxmix`, 0 to 100%), Speed for one that moves and its own controls by type (`#nxfxctls`), then Change FX
  (`#nxfxchange`, the list, Back) and Clear slot (`#nxfxclear`), which asks in place (`#nxfxask`: the confirming Clear
  first, Keep where Clear slot was; the confirming Clear takes no tap for 500 ms; 20 seconds, then "Nothing was
  cleared."). For 500 ms after it opens the popup takes no tap, and the key that opened it presses nothing in it until it
  is let go. While the Strobe is held a slot opens no popup. A Guest with open controls has the list and Clear slot for slot 1; a watching device opens nothing and is
  told it watches. Audio-reactive and Static are not offered: the node's sound follows an input of the shader on the
  screen, not an effect.
- **Strobe** (`#nxstrobe`, `#nxstrobeset`, under the slots; the node's Strobe, D134): Hold to strobe flashes for as long
  as it is held, once the press has stayed down 120 ms without moving more than 6 px, so a flick or a scroll that
  starts on it holds nothing (the button takes no scroll, `touch-action: none`). The pointer is captured: once it
  holds, a finger that drifts on or off the button keeps holding. `POST /api/strobe/hold` under a holder made for each
  press (`panel-` and 24 hex digits, never stored; a late answer to an earlier press releases only its own), `/renew`
  as the node says with one renewal out at a time, `/release` on lifting it, the browser taking the press, the button
  or the window losing focus, the page hidden or FX leaving view. A renewal the node answers as not flashing and not
  waiting ends the hold and says so; a hold not answered in 5 s, a renewal in 1.5 s, is given up. Space and Enter hold
  it, their repeats hold nothing more; a press with no pointer and no key, or a tap let go before 120 ms, is told to
  hold. Showing FX arms the node (`{arm: true}`), and arms it again when the node says it has parked its copy
  (`armed` false after 300 s unused). Settings (`#nxstrobesheet`): Flashes a second (up to the node's cap; a saved
  rate above it reads as the rate the node uses, and the line under the settings says so), Flash length, Flash to (To
  the colour, To black, Colour added) and Colour, each sent as it is set (`POST /api/strobe`). An Owner's and an
  Operator's, not over remote support.
- **Play, Controls** (`#nxm-controls`, D167): the controls of the shader that plays on this node. With none playing the
  page is still there and says so in one line ("No shader is playing.", or "Shaders are off on this node."), its
  buttons greyed in their places. At the top Reset, Save as preset and Save (`#nxshacts`) and Preset share one line
  where the page has about 600 px (under that Preset stands under the buttons), then the page's line, 2 px from them
  and from the rows (`#nxshmsg`: what a press did, the reason for a greyed control, else where Save writes, "Save writes to Bright." or
  "Save writes to the default.", and which control is Audio-reactive), Preset (`#nxshpreset`, a menu of the shader's
  presets, the one the values came from chosen as the node names it, `playing.from_preset`, None when they came from
  none; `POST /api/shaders/preset`; a name picked is held in the menu until the node names it, and a pick that fails or
  is not answered goes back to the node's; Save waits while a pick is on its way) with **Changed** in a room of its own
  beside it (`#nxshchanged`, shown from `playing.changed` or a change of the page on its way), and the rows (`#nxshrows`,
  which scroll inside the page while the buttons, the line and Preset stay put): Speed, Colour turn and Brightness, which every shader has, then one
  row an input in the file's order, by its type: a slider with its value for a number and for a whole number with a
  range, On and Off for a switch, a menu for a choice, a colour picker for a colour, two sliders (X and Y) for a point,
  and a button of 56 px for an event. Every row is one line: under 760 px a row of 46 (a control of 44) has the number, the name with the
  value under it (a long name is cut with dots, whole in its title), the slider in the room left and Audio-reactive in
  two lines, a button of 60 standing 10 px from the slider (so a drag to the end does not end on it); the name's
  column is 88 px and grows with the page from 380 px (28 % of the row, at most 160), 72 under 380; a switch, a menu
  and a colour stand beside the name, starting where the sliders start; an event's row is the one that is taller (58).
  The page's line keeps the room of two lines under 760. Audio-reactive pressed has the text colour's ring on the
  pressed fill with a bar of the live colour at its foot, so it reads in every look (in the light look the live colour
  alone on white was 1.6:1). From
  760 a row of 56 has the value after the slider. At 360 x 800 six rows stand whole in the list. A row has the number of its knob (1 to 8, as the node counts them for MIDI and OSC;
  colours and points have none). A value goes as the control moves (`POST /api/shaders/values {id, values,
  controls}`): one request at a time, at most one in 100 ms, the newest value of each control merged, the last one
  always sent; what the page sent is laid over what it reads for 3 s, and the control in the hand is never redrawn under
  it. A double tap on a slider puts it back. Read every two seconds while in view (`GET /api/shaders`, and `GET
  /api/sound` for an Owner and an Operator), and at once when the status names another shader. **Save** writes the
  values on the screen to the preset the node says they came from (`from_preset`, the same on every device; else
  `default`, the shader's own saved values, which a plain Play uses), after any value still on its way (`POST
  /api/shaders/presets {action: save}`). It always asks in place (`#nxshask`: "Save over the preset Bright?", "Save as
  the default?" or "Save over the default?"; the confirming Save first, then Keep where Save was; no tap for 500 ms, no
  answer in 20 s is a no). **Save as preset** names a new one in the room of the buttons (`#nxshnamerow`: Cancel, the
  name, Save, each of one width and one line; Enter saves, Escape cancels); the shader's presets are read again first,
  and a name it has (any letter case) asks in place the same way, Keep going back to the name. At the node's limit (16)
  it says so and does not open. **Reset**
  sends the file's values and the three controls' own, live. Each number row has **Audio-reactive** (`.nx-shar`,
  pressed on the one that has it), which opens `#nxshsound`, a dialog over the whole panel from the top: On and Off,
  Follows (Level, Beat, the node's bands), Rests at, Depth and Smoothing; the node's one sound mapping (`POST
  /api/sound/map`). On for another control moves the mapping there with the settings in the form; a setting of the
  control that has it goes at once (a slider when let go); the note says which control has it and when the node is not
  listening. Several mappings and Audio-reactive FX are not built. Roles: an Owner and an Operator have all of it; a
  presenter (remote support below Owner) moves values, applies presets and resets, and has no Save and no
  Audio-reactive (the node refuses them); a Guest applies presets only, sees the values greyed and is told why on a tap;
  a watching device reads.
- **Library** (`#nx-library`, D159): where the files are (`#nxstore`: This node or Media drive and its label, the free
  space and the largest file, or the drive's own sentence), the kinds (`#nxlibkinds`: Clips, Stills, Inputs, Shaders),
  Add and Refresh (`#nxlibadd`, "Add clips", "Add stills", "Add shaders"; kept in its room and not shown on Inputs;
  `#nxlibrefresh`), a line kept for what Add says with a 2 px bar of its progress (`#nxlibmsg`, `#nxlibbar`), and the
  rows (`#nxliblist`: the name, the type and size or a shader's load and presets or an input's sender, and Open, or Live
  for what plays; a clip's or a still's row starts with its picture in a box of 64 by 36 px that is there with or without
  one, from `thumb` of each file of `GET /api/media`, D166; a picture made after the list was read shows at the next read). The lists are read when the tab is opened and at Refresh: `GET /api/media` (Clips and Stills, a still
  being a picture file), `GET /api/shaders`, `GET /api/inputs` (capture devices) and, for an Operator and an Owner,
  `GET /api/ndi`. Add sends each chosen file in turn: clips and stills to `POST /api/media/upload?name=`, shaders as
  `POST /api/shaders {action: upload}`. Operator and up; a Guest has Refresh only. Under Shaders, before anything is
  chosen, the line under Add says what is taken, from the node's `limits` ("ISF generator .fs, up to 32 KB, 61 of 64
  places left."). After an Add of shaders the same line says each file's result from the answer's `uploaded` (D177):
  "Added Fractal 17. 2 controls. Checked when first played.", what the node corrected ("Corrected: 2 values set outside
  main now set at the start of main."), or the file's name and the reason it was refused. Several files: the count
  first ("2 of 3 added, 1 refused. Tap here to read each."), then the line's text is a button (in the same room) and a tap, Enter or Space shows each file in turn; the line's
  title holds them all, and a long one is laid whole over what is under it for a while, as an error is. Nothing moves.
  Clips and stills say it the same way (D180). Before anything is chosen, under Clips and under Stills, the line says
  what is taken, from `limits` of `GET /api/media` (the node's own lists of types and its size limit): "Clips and
  sounds: MP4, MOV, MKV and more, up to 8 GB.", "Stills: PNG, JPG, JPEG and more, up to 8 GB.". After an upload each
  file's result comes from the answer's `uploaded` (`verdict` and `notes`): "NAME added. Plays well on this node.",
  "NAME added. Note: " and the first sentence of each of the node's notes, "NAME added. Heavy for this node. " and the
  same, "NAME added. The node could not read it as a clip." (the file is kept), or "NAME added. Not checked yet; open it
  to see how it plays." when the node could not look within about two seconds (its Info looks when it is opened). A
  still or a sound says "NAME added." only. The notes are the same sentences as Note on the clip's Info.
- **Paste code** (`#nxlibpaste`, D184; under Shaders only, beside Add; Operator and up, as Add): shader code as text. It
  shares the room of Add; Refresh keeps its place and 96 px under every kind. The form (`#nxsppaste`, a dialog over the
  whole panel from the top; Cancel and Add in its head; Escape and the back key close it, but not while a request is on
  its way) has Name, Code (a monospace box that takes the room left, 240 px at least), Source, Credit and Licence (a menu
  of the node's values, "None / not stated" first chosen). Under each field a line says what it takes, and in its place
  what the node refused: a 400 at the field its message starts with, any other 400 and a 422 under Code, a bundled
  shader's name under Name; anything else on the line under the head (`#nxspmsg`). A request with no answer (20 s, or the connection lost) says
  "No answer from the node. It may have added the shader: check the list.", and closing the form then reads the list
  again. The lines keep their room (two lines under 600 px) and longer words are laid over the gap under them, and Add
  keeps its width, so nothing in the form moves. The form stays open with everything typed. The panel does not say what the code is: it sends it and the node answers. A name in use (409 "a shader with that
  name already exists") puts the question in the place of the name (`#nxspask`: Replace, which sends `replace: true` and
  takes no tap for its first 500 ms, and Change name); other 409s have no Replace. Taken: the form closes, the lists are read, the
  line under Add says it as an upload's answer with the first of `pasted.notes`, and a tap reads the next note.
- **The Non-commercial mark** (D184): a shader's row says Non-commercial in a small frame under its line when its `licence` is
  "non-commercial", and its opened item has Licence (`licence_text`) and Source (`source_url`, opened in a new tab with
  `rel="noopener noreferrer"` when it is http or https, else plain text). The mark informs only: such a shader may be played,
  put on a pad and put in Auto like any other, and nothing leaves it out.
- **An item of the Library** (`#nxitem`, a dialog over the whole panel from the top; Close, Escape): the name and its
  kind, then Play now (`#nxitemplay`; `POST /api/play {file}`, `{ndi}` or `{capture: {device, mode}}` with the picture
  size from `#nxitemmode`, or `POST /api/shaders/play {id}`), Add to a pad (`#nxitembank`, `#nxitempad`, a menu each, the
  pads saying what they hold; `#nxitemadd` "Add to C3" or "Replace C3"; one `POST /api/pads`; not for a capture device),
  Rename and Delete (`#nxitemedit`; Rename for a clip or a still, Delete also for an added shader). Rename puts the new
  name in their place (`#nxitemnamerow`, the stem typed, the file's type kept; `POST /api/media/rename`); Delete puts
  the question there (`#nxitemask`: the confirming Delete first, then the question in two lines cut to one row each, the
  file named with its type and what the delete breaks, "Playing now" or how many pads hold it, then Keep, where the
  opening Delete was; the confirming Delete takes no tap for its first 500 ms; 20 seconds, then "Nothing was
  deleted."; a refusal ends the question; `POST /api/media/delete` or `POST /api/shaders {action: delete}`). Escape
  closes the item wherever the cursor is, unless a request of it is on its way; after a refusal the cursor is back on
  the control that was pressed. Under them a line for the node's answers (`#nxitemmsg`) and what the node
  says of the item (`#nxitemfacts`: for a file its name, size, folder and, from `POST /api/media/info`, picture, sound,
  length, format and notes; for a shader its problem, description, load, kind, presets, credit; for an NDI source where
  it comes from and whether it is on the network; the pads that hold it). An Owner and an Operator have all of it; a
  Guest with open controls has Play now for clips, stills and shaders only; a watching device reads.
- **Control** (`#nxctl`, D161): running the room with what the node has. Needs attention (`#nxneedslist`, an
  attention edge while it holds anything; "Checking..." before the node has said, "The health could not be read." when
  it could not be read, asked again every 10 seconds, then "Nothing needs attention."): the node's own sentences from
  `GET /api/health` for power, temperature, the player, a helper not running, storage, a projector's warning and, for
  an Owner, OSC open to every address; and every projector that does not answer ("No answer: ..." from `GET
  /api/projectors`), that row with Try again (`POST /api/projector {id, action: state}`) for an Operator and an Owner
  (a projector that answers with a warning has none). What Try again said stays only while its row is there with the
  sentence it was pressed on. The sentences wrap: this part grows and shrinks with what the node says. Presets (`#nxpresets`, two columns, one under 600 px so what a preset does is read whole on its two lines): the Room's scenes from `GET /api/room`, each with what it does in
  the node's terms ("Main wall on, HDMI 1 · plays pad A1"), the last applied pressed (the Room's job), applied on a tap
  with `POST /api/room/scene {scene}`; how the node says it went in the line under them (`#nxpresetmsg`). They are made
  and changed in Setup, not here. Projectors (`#nxprojs`): a row each, the name, a line with the power, the input and a
  mute (or what the last press said), a chip (On, Off, Warming, Cooling, Check) and On and Off (`aria-pressed` follows
  the power; disabled while it warms or cools or does not answer; `POST /api/projector {id, action}`, which answers when
  the projector has, up to 30 seconds). All on and All off (`#nxall`; `{id: all}`) say under them (`#nxprojmsg`) how
  many took it, and the first that did not. All off asks in place (`#nxallask`, the height of the two buttons): the
  confirming Turn off first, the question, then Keep on where All off was, so a double tap keeps; Turn off takes no tap
  for its first 500 ms; 20 seconds, then "Nothing was turned off."; Escape is Keep; leaving Control ends it. A press
  shows at once ("Turning on..."); the node's refusal stays at its control and in the status line until the control is
  pressed again or the projector itself changes. A refusal for the device's role (it watches, the room is locked,
  remote support) goes after 5 seconds, and at once when its reason no longer holds. Both lists are read every 2
  seconds while Control is in view, one read at a time. Roles follow the node: an Owner and an Operator have all of it;
  a Guest with open controls applies presets and switches projectors (the node asks it again before a switch-off,
  policy.GuestControls: the page asks the question above, "Turn off X?" with Keep on, or "Apply X?" with Cancel for a
  preset, says it in the status line, brings it into view, and sends the second request with the node's token; such a
  question is not put while Control is not shown, and one that comes while another is open is not put: its row says
  "Not sent: answer the open question first."), has no Try again, and is not given a preset that plays a stream, an NDI source
  or a render cue (policy._scene: it says so, "Ask an operator to start it."); a watching device reads, and a tap says
  why. Through remote support nothing is switched off (D99): Off, All off and a preset that switches projectors off are
  not given, and say why. Room off: "Presets are off on this node."; Projector control off: "Projector control is off on
  this node."
- **Setup** (`#nxset`, D162, D163): Basics (`#nxbasics`: Projectors, Presets, Schedule, Users and access, Startup, Network,
  Updates, System) and Advanced (`#nxadvanced`: Output and effects, Mapping and graphics, Inputs, Controllers, Audio and
  tempo, Shaders and Auto, Other nodes, This node), both in plain view, then Panel with `#nxclassic` "Classic panel".
  Every Basics row (`#nxset-<page>`, Open) is a page here (Projectors, Presets, Users and access and Network since D163),
  and so is every Advanced row (Output and effects, Audio and tempo, Shaders and Auto since D169; Inputs, Controllers
  and This node since D170; Mapping and graphics and Other nodes since D172). A row inside a page that leads to the
  classic panel is a link to `/#classic=<page>`, which opens that page of this panel for one visit (or a screen of an
  area, `shape/picture`; the index when this device has no such page) and keeps the choice of panel. On a phone the open page (`#nxsetpage`)
  stands in the place of the lists, with Back to Setup (`#nxsetback`); from 760 px the lists stand on the left (288 px,
  360 from 1200) and the page beside them, at most 640 px. Under the title a line says what this role has there
  (`#nxpgrole`), for a role that has less than the Owner only; the note on the rows marked Classic (`#nxsetnote`) is on the
  lists only. The phone's back key closes the popup on top, then the page, back to the lists, and only then leaves the
  panel (each is a step of this tab's history, with the address as it is); Back to Setup is the same step. The steps
  are made to match what is open on loading the page (a reload with a popup open) and whenever popups close, by any
  route and any number at once (a projector removed elsewhere under its Edit form), so the key has no step that does
  nothing; a question still ends as Keep on it. Each new
  page ends with one row to its classic page (`#nxpjmore`, `#nxpsmore`, `#nxacmore`, `#nxnetmore`, `#nxoutmore`,
  `#nxaumore`, `#nxshfmore`, `#nxinmore`, `#nxmimore`, `#nxmpmore`, `#nxndmore`; Other nodes has none, as all of its
  classic page is drawn) for what is rare
  there, such as switching the feature on or off; a page of the classic panel opened from such a row has one line at
  its top, "Opened from the new panel." with Back to the new panel (`#visitbar`, `#visitback`, `/next.html#setup`),
  shown for that visit only; for a visit from the new panel in this tab (a mark in `sessionStorage`, `mctl.visit`) it is
  a step back in this tab's history, past the visit's own steps, so the visit leaves no step behind. A row this device may not open is greyed and says why on a tap (once the node has said who this is; a tap
  before that waits for its answer, then opens the page or says why not): Updates is the Owner's, Startup and
  Schedule an Operator's and the Owner's, System everyone's; a Classic row the classic panel would not open for this
  device (its role, remote support, a feature that is off) stays in place the same way and does not leave the panel.
  Every page keeps a line for what its controls say (`#nxstmsg`, `#nxscmsg`, `#nxupmsg`, `#nxsymsg`); a refusal there
  goes after 5 seconds. A choice shows and hides its own options directly under it, and no room is kept for the
  options it does not have (D182): its options are out of the layout (`hidden`) and what is under them moves up, so a
  choice with none leaves no gap. Only message lines (the lines under buttons and of uploads) keep their room, so a
  message never adds a line or moves the page. The control that has the focus stays where it is in the window when a
  read shows or hides options above it, when it was in view. Something that comes or goes as the result of a press
  or a timer is a message, not an option, and keeps its room (This node's keep row). Play, Library and Control are
  not so: there a state change moves nothing.
  A page is read on opening and after each press, one read at a time; while in view Startup and
  Schedule again every 3 seconds, and System, Updates, the node's clock and zone and which features are on every 30
  (System's health is the panel's own read, every 10).
  A question stands in the row of the control that asked it: the confirming button first, the question, then Keep
  where the pressed button was, so a double tap keeps; the confirming button takes no tap for 500 ms; 20 seconds is a
  no and says so; Escape is Keep; leaving the page or Setup ends it.
  The rows of Projectors, Presets, Users and access and Network are drawn in place: a read changes only the words and
  states that changed, and a part that shows the same is kept (with the newest press behind it), so a read that changes
  nothing shown replaces nothing and a tap is not lost; a menu that is open or has the cursor and a slider being
  dragged are left as they are until they are let go.
  - **Startup** (`#nxpg-startup`; `GET` and `POST /api/autostart`, `POST /api/autostart/test`): Cancel and Save at the
    top, At startup (`#nxstmode`, the node's eight modes), and the options of the chosen mode only, directly under it
    in `#nxstopts` (no room kept, D182): Clip (the node's files), Pad (the pads that hold a clip or a shader), Script name
    (an old start script, typed), Each still, Order, At the end, Wait first (menus). Nothing clears the rest. Try it now
    (`#nxsttry`) runs what is saved; the last run is said under it (`#nxstlast`).
  - **Schedule** (`#nxpg-schedule`; `GET` and `POST /api/schedule`, sent whole with the flag): Add an entry and Off and
    On at the top (`#nxsctop`); switching on with entries asks in their place (`#nxsconask`); the node's time and the
    next entry; the entries (`#nxsclist`, Edit and Remove, Remove asked in its row); the node's clock (`#nxscsetclock`
    when it is not set from the network; `POST /api/system/clock`) and time zone (`#nxsczone`, a menu, the Owner's;
    `GET` and `POST /api/timezone`). An entry opens in `#nxscsheet`, over the panel from the top, Cancel and Save side
    by side at its top: Time, Days (`#nxscdays`, and Every day, Weekdays, Weekend), Action (the node's nine), the one
    thing the action needs (a clip, a set of shaders when there are two or more, a preset, a script name) and a Note.
    A menu keeps the entry's own value while its list is not read yet; a clip's loop is kept as the entry has it.
    The node's time is its own, in its zone (the schedule's `now`, or its clock and `GET /api/timezone`), never this
    device's. The clock and the zone are the Owner's: for anyone else they are greyed and say why. A schedule switched
    off on the node is switched on by the Owner with On (`POST /api/modules/scheduler`); then, as in the classic panel,
    saved entries are asked about first, held off until the answer, and Not yet leaves the schedule off.
  - **Updates** (`#nxpg-updates`, the Owner's; `GET` and `POST /api/system/update`, `POST
    /api/system/update/rollback`, `POST /api/system/update/upload?name=`): Upload an update at the top, the version,
    the last update, what waits (`#nxuplist`, Install), Go back to the release before (`#nxupback`), what the settings
    disk did. Through remote support Go back is greyed and says why (`support.REMOTE_DENY`); Install is not.
  - **System** (`#nxpg-system`): Restart the player (Operator and up, not remote support below Owner; `POST
    /api/player/restart`), Restart the node and Power off (the Owner's; `POST /api/system/reboot`,
    `/api/system/poweroff`; Power off and Show the address not through remote support), each asked in place; this device with
    Log out (not for the Owner; `POST /api/logout`); what the node says of itself (`GET /api/system`), its health
    (`GET /api/health`), its addresses with Show the address on the display (the Owner's; `POST /api/access/screen`);
    and a row to the classic Health page for the heartbeat, the events and the notes from the room.
  - **Projectors** (`#nxpg-projectors`, D163; `GET` and `POST /api/projectors`, `POST /api/projector`): Add a
    projector at the top (the Owner's), All on and All off (asked in place; not through remote support), and a row for
    each projector with what it says, which opens its controls (`#nxpjctl`, over the panel from the top, Close at the
    top): Power (Switch off asked in place), Mute, Freeze, the input (a menu of the projector's own list, or Read
    inputs), Picture and sound, Ask it again, its details; for Epson control Brightness, Light and Colour mode (not
    through remote support; a colour mode is shown by its Epson code, "Mode 06", as the node knows no names for them);
    then the Owner's Test, Name the inputs (`#nxpjnames`), Edit and Remove (asked). Add and
    Edit open `#nxpjform`: Name, Address, Port, Password (never shown again; Keep it or Remove it for a stored one),
    Control (PJLink, PJLink and Epson, Epson only) and Test, Cancel and Save at the top; Test keeps the Control chosen and
    offers the one the node suggests. An Operator has the controls,
    greyed set-up controls that say why, and a role line. Read every 3 seconds while in view.
  - **Presets** (`#nxpg-presets`, D163; `GET` and `POST /api/room`, `GET /api/streams`): New preset and New group at
    the top, then the presets and the groups, each with Edit and Remove (asked in place). A preset (`#nxpsform`): Name
    (as long as the node takes, `room.NAME_MAX`, 32, from `limits` of `GET /api/room`; a group's too),
    Guests (Allowed or Staff only), for each group and All projectors Power with Source, Picture and Sound, which
    are cleared and hidden when Power is Switch off, with no room kept, then what the node does, with only its own options
    (a clip and its end, a pad from the pads that hold something, any of the 16 of a bank, as the node takes since
    D163, a stream). A group (`#nxgpform`): Name and each
    projector In or Out. Cancel and Save at the top. A preset's MIDI control stays in the classic page.
  - **Users and access** (`#nxpg-access`, D163; `GET /api/access`, `POST /api/access/code`, `/cancel`, `/screen`,
    `/controller`, `GET /api/devices`, `POST /api/devices/invite`, `/revoke`, `POST /api/pin/show`, `/rotate`,
    `/unlock`, `POST /api/guests`): Guest code and Operator code at the top with their time (15, 60 or 120 minutes; an
    Operator makes guest codes only); each code in a slot that keeps its room, with its QR code and End (asked); a new
    code while one is active asks first. Show a code on the display (its four rows stand from the first draw, greyed
    before the node is read and on a node with no such display, so the read moves nothing), the paired devices with Remove (asked), a device
    link (a role menu, asked, shown until the page is left), the PIN (Show, 12 seconds as in the classic panel, Copy,
    New PIN asked, Unblock; the Owner's), the guest controls (Open or Locked) and controller mode. Leaving the page (the
    back key, another tab or page, a classic visit) takes the PIN, the link and the codes out of its rows at once; a code
    still valid is read again and shown when the page is opened again. Recovery codes, the
    access sheet and logging out an Owner device stay in the classic page.
  - **Network** (`#nxpg-network`, D163, the Owner's; `GET /api/network`, `POST /api/network/plan`, `/apply`,
    `/confirm`, `/revert`, `/scan`): the action row at the top (Commands and Try, Try asked in place; while a change
    waits, Go back now and Confirm in its place, read every second), the connections, then Connection (a menu), Mode
    (the node's modes: for a cable Automatic (DHCP), Fixed address, Link-local (direct cable) and DHCP server; for Wi-Fi
    Join a network, Join, fixed address, Own hotspot and Wi-Fi off), directly under it only the fields of that mode (no
    room kept, D182): the network from a scan menu or Another name, Security, Password, Hidden, Band, Address, Prefix
    length (a menu), Gateway, DNS servers; then Goes back. Only what the form shows is sent (a name typed under Another name and then left is not). Try's question names
    the connection and, for a Wi-Fi, the network ("Join "Studio" on Wi-Fi (wlan0)?"), and the form is held while it
    stands, as what is sent is the setting at the press. The time left of a change that waits is counted down here from
    the last deadline the node said, so a read that fails does not stop it. The
    node's own revert is kept as it is: a change goes back by itself unless confirmed, and through
    remote support Confirm is greyed and says why (`support.REMOTE_DENY`).
  The three Advanced pages (D169) are an Operator's and the Owner's (a Guest and remote support as an Operator get the
  row greyed, saying why); a row that does not apply to the choice above it is out of the layout (`hidden`) and the
  rows under it move up, with no room kept (D182), so Off hides what depends on it and nothing above the switch moves. Their rows are drawn in place, as
  the four pages above. A line that says a state of the node (`i.nx-st2`) and each page's message line keep the room of
  two lines at every width; under 380 px every line of these pages does, and a page's title may take two lines. Under
  480 px a menu stands on its own line under its name, at the full width, so it shows its value (`.nx-advsel`, the
  row's height the same whatever the value). Their questions have long words (the node's AV costs, the epilepsy
  warning): the row keeps its place and room, hidden under the question's two buttons (the confirming one first, Keep
  where the pressed button was), and the words are laid over the rows under it, wrapped (`.nx-qover`), so they are read
  whole at any width and nothing moves; they are scrolled into sight as far as the buttons stay in sight. Their box is
  opaque and ends at a clean edge: it reaches down to the foot of the last row or heading under the asking row that it
  would cover in part (after the last row of a group, the next group's heading and first row), so no part of a row
  peeks out under it. The other
  pages' short questions are as they were.
  - **Output and effects** (`#nxpg-output`): Picture: Opacity, Size, Position X and Position Y sliders (`POST
    /api/control` with the status's `mix`, sent as they move, one request at a time and the newest value next; a double
    tap puts one back), Flip left-right, Flip upside down, Rotate (0, 90, 180, 270), Test pattern (`POST
    /api/testpattern`; on over something loaded asked in place, as it stops it), Reset picture (opacity, size,
    position, flip, rotate and the playback speed) asked in place. FX files: Add an FX file at the top of the page (`POST
    /api/effects/library` `upload`, one file after the other, the node's size limit; the page's line says what is taken
    and each file's result as Shaders and Auto does, D177), the count of bundled and added
    FX, and each added file with Remove asked in place (`delete`); FX are put on from Play, FX. Output, the Owner's
    (`GET` and `POST /api/output`, `POST /api/output/av`, D128): the connector from a menu with Use asked in place (the
    node restarts the player at once, which reads it at its start), the AV output of a
    Pi turned on or off asked in place with what it costs, and its TV standard, shown only while it is off and can be
    turned on; not changed through remote support. An Operator sees "The owner sets the output."
  - **Audio and tempo** (`#nxpg-audio`): Sound output, an Operator's (`GET` and `POST /api/audio`, the node's own
    outputs, Automatic with what it is now; its line is the node's own note for Automatic, `automatic_note`, or none),
    Test sound Left, Both and Right (`POST /api/testtone`; asked in place while
    something plays, as it stops it). Audio-reactive (`GET /api/sound`, read every 3 seconds): Listening (`POST
    /api/sound` `on`, the Owner's; through remote support it may be switched off, never on), its state in words, then
    only while on: Source (`POST /api/sound/source`, between the sources the Owner allowed, an Operator's too), Capture
    device and Input (menus of what the node has), Gain trim (a menu, -24 to +24 dB), To render nodes and To state
    targets (the Owner's), and the level. Through remote support the Owner is greyed, with the node's reason, what the
    node refuses there: listening on, another capture device, another input while listening, the capture device as
    the source while listening to another, and To render nodes or To state targets on. Tempo: the node's clock with Tap (`POST /api/tempo/tap`, not through remote
    support) and Ableton Link (`POST /api/tempo/link`, the Owner's; through remote support off only). The shader input
    the sound moves stays on Play, Controls.
  - **Shaders and Auto** (`#nxpg-shaders`): Add a shader file at the top (`POST /api/shaders` `upload`; the line under
    it says what is taken and then each file's result, as the Library's Add does, D177), the count,
    Skip heavy ones (`config` `guard`); Auto: Vary each round (`vary`) and Each shader stays (`dwell`, a menu within the
    node's limits); Flash limit: Turn off, the Owner's here (the node also takes it from an Operator), asked in place
    with the warning about photosensitive epilepsy; Turn on at once, an Operator's too. With shaders off on the node the controls are greyed
    and say so. Sets and the rotation stay in the classic page.
  The three Advanced pages of D170 are drawn as those of D169 (rows in place, a row that does not apply hidden with no
  room kept, two-line state lines, a menu under its name under 480 px, `.nx-qover` questions). Inputs and Controllers open
  for an Operator and the Owner with the feature on (`inputs-ndi`, `control-midi`), as their classic pages; This node is
  the Owner's. Setup reads every second while the node waits on an answer here (a screen mode tried, a control learned).
  - **Inputs** (`#nxpg-inputs`): Add at the top: the kind (`#nxinkind`: Address to ask, Group, Discovery server), the
    field (`#nxintext`, its name, length and example follow the kind: 15, 64 and 21 characters, as the classic page),
    and Add (`#nxinadd`; `POST /api/ndi` `add_address`, `add_group`, `add_discovery`; a discovery server asks first while
    an NDI source is on the screen, since NDI starts again), the Owner's. NDI sources (`GET /api/ndi`, every 3 seconds):
    a line for why the node finds none (not set up, the helper, the runtime, a sender that stopped), then each sender
    with Play (`POST /api/play` `ndi`, an Operator's too; asked in place over something loaded) and, for a sender that
    sent only sound, Use for sound (`sound_from`, the Owner's; Play of it stays in the Library). An NDI name is
    "MACHINE (Source name)": here, in the sound source's menu, in the Library and in the pad's source selector the
    source name is the row's name (`.nx-ndi`, wrapped to two lines before it is cut; the whole name in its title); the
    line under it has the state first, then the machine and the address, so a cut falls on the address. A blank source
    name ("PC ( )") shows the whole name. Questions and messages say the whole name.
    Sources pads may hold:
    each with Remove asked in place (`forget`). NDI sound: No sound, The source on the screen, One source for every
    picture (`sound`, `sound_from`), then the sound source and the delay against the picture (`sound_delay`, -250 to
    +500 ms), shown only for one source. Where the node looks: the groups, discovery servers and
    addresses it asks, each removed after a question. Capture devices (`GET /api/inputs`, read only: they are played
    from the Library and the pads). An Operator is told "Operator: play a source. The rest is the owner's." More in
    the classic panel (`#nxinmore`, `/#classic=ndi`): setting NDI up, NDI on or off, its own discovery server.
  - **Controllers** (`#nxpg-controllers`): Add a mapping at the top: What it does (`#nxmiaction`, the classic list of
    actions; the two that show an access code are left out for an Operator), the bank and pad (`#nxmibank`, `#nxmipad`,
    only for a pad, the bank only for a pad of a bank), and Learn (`POST /api/midi/learn` `start`,
    Cancel while it waits, with the seconds left, 20 by the node's own wait; the control the node catches is mapped at
    once, `POST /api/midi/map` `add`, any channel, as the classic page saves it). A learn is this page's only from the
    node's yes until the page, the Setup tab or the browser tab is left: then the node is told to stop (`start: false`),
    so a control moved meanwhile is never mapped on coming back; a refused Learn keeps the node's words. Through remote
    support Learn is greyed for an action that shows an access code. MIDI (`GET /api/midi`, every 3 seconds, every second while
    learning): On and Off (`POST /api/midi` `enabled`, the Owner's), the built-in map (`builtin`). Controllers plugged
    in: each with what the node knows of it, its Standard layout (`controller`, `standard`; greyed for an Operator, and
    for the Owner through remote support, when the layout has a control that shows an access code), Lights (`lights`),
    Brightness (`brightness`, where the controller has it) and Test lights (`POST /api/midi/lights`), shown only while
    the lights are on, and Back to the standard (`POST /api/midi/map` `reset`, asked; the row stays when no control is
    changed, and is greyed through remote support for a layout with an access-code control). While MIDI is off the
    controllers it last listed keep their rows, greyed, saying "Switch MIDI on first.", so Off and On move nothing.
    Mappings: each with Remove (`remove`, asked, the question naming the control and what it does; one that shows an
    access code is the Owner's), and Remove all (`clear`, asked; for an Operator it counts and says only what the node
    removes, the Owner's access-code mappings staying). DMX lighting desk
    (`#nxmidmx`) and OSC (`#nxmiosc`) open their classic pages, the Owner's; More in the classic panel (`#nxmimore`,
    `/#classic=midi`): each control of a controller's drawn layout.
  - **This node** (`#nxpg-node`), the Owner's: Screen mode (`GET /api/screen`): In use, Mode (`#nxndmode`, Automatic and
    the screen's modes), Try this mode (`#nxndscrtry`, `POST /api/screen` `mode`, asked: the player restarts; through
    remote support the question says it goes back by itself, as it cannot be kept there), then
    Keep it within the node's time (`POST /api/screen/confirm`, not through remote support) or Go back now (`POST
    /api/screen/revert`); the keep row comes from a try and goes on the node's timer, so it is a message and keeps its
    room while nothing waits (D182), and the node goes back by itself. Output:
    the rows of Output and effects (`#nxndconnpick`, `#nxndconnuse`, `#nxndav`, `#nxndnorm`). Renderer (`GET` and `POST
    /api/renderer`): Drawing now, the node's tier, the Renderer menu (New only where mctl-render is built), Picture
    detail, Sources and Final picture shown only for the new renderer, and Use asked in place (the
    player restarts); not through remote support. Stats on the output (`GET` and `POST /api/stats-overlay`): Show stats
    and the Corner, off by itself after a while; not through remote support. Then Remote support (`#nxndsupport`),
    Backup and reset (`#nxndbackup`) and Look (`#nxndlook`), each its classic page, and More in the classic panel
    (`#nxndmore`, `/#classic=screen`): the test pattern with its grid, the tier's settings and their reasons.
  The last two Advanced pages (D172) are drawn as those of D169 and D170, every call one the classic panel makes, of the
  same shape. Mapping and graphics opens for an Operator and the Owner (a Guest and remote support as an Operator get
  the row greyed); the masks and the graphics work with the mapper module off, the mapping's rows then greyed, saying
  so ("Projection mapping is off on this node. The owner switches it on under Setup."). Other nodes is the Owner's and
  not through remote support, as the classic page `nodes`. Setup reads every second while the node is building the
  mapping, combining masks or building a graphic. Names are short enough to be read whole at 320 px (Outlines,
  Controllers, OSC text, Accept devices), the detail in the second line; a row of a name and two buttons (a saved
  mapping, a trusted node, a node's removals; `.nx-stack`) has the name on its own line under 480 px, wrapped, the
  buttons under it.
  - **Mapping and graphics** (`#nxpg-mapping`): at the top, Save as (`#nxmpname`, 40 characters, `POST /api/mapper`
    `save`; a name saved already asks Replace first) and Add a mask (`#nxmpmaskpick`, a menu of the Library's PNG
    pictures that are not masks yet; `POST /api/overlay` `add`, the first one with `on: true`; the node adds a mask on,
    so the row says it goes on the output at once). Mapping (`GET
    /api/mapper`, every 3 seconds): the state, Mapping on and off (`action: on`; off asked: the picture goes back to the
    whole screen at once), Outlines on the display (`action: edit`; on asked; outlines this page turned on, by its yes
    or by the read after an On whose answer was lost, are turned off when the page, the Setup tab or the browser tab is
    left, the page reloaded or closed, or another page opened, such as a row to the classic panel or another node: the
    Off is a `fetch` with `keepalive` and the panel's headers, sent as the page goes; outlines turned on elsewhere are
    shown as on, the row saying they were turned on elsewhere and stay, with Off there for them). Known limits: a role
    taken away while they are on (the node refuses a Guest's Off) and a lost connection leave them on the display until
    Off is pressed again, here or in the classic panel. Controllers may adjust it (`POST
    /api/mapper/remote` `allow`, the Owner's). Saved mappings: Load (`load`, asked, naming how many surfaces it
    replaces) and Delete (`delete`, asked). Surfaces: each with its kind, Shown (`show`; hiding asked while the mapping
    is on), the source it shows (`source`, only when the renderer plays more than one source; asked while the mapping is
    on) and Remove (`remove`, asked). Masks (`GET /api/overlay`): all on or off (`on`; off asked), each with Shown
    (`mask`, `mask_on`; off asked when it is the only mask shown, as the masks off are) and Remove
    (`remove`, asked; the picture stays in the Library). Graphics (`GET /api/graphics`): what shows, Hide all (`all:
    false`, never asked: it takes light away), each graphic on or off (`id`, `on`), and Controllers may push text
    (`POST /api/graphics/remote` `allow`, the Owner's). Then Mask order (`#nxmpmaskorder`, `/#classic=shape/picture`),
    Graphics editor (`#nxmpgfxedit`, `/#classic=graphics`) and More in the classic panel (`#nxmpmore`,
    `/#classic=mapping`): Warp and Keystone on the display, the corners and nudges, grids, new surfaces, their names and
    order. Drawing a mask and the text and logo editor stay there too. An Operator is told "Operator: the mapping, masks
    and graphics. The owner lets controllers in."
  - **Other nodes** (`#nxpg-others`), the Owner's, not through remote support: Add a node at the top: Found (`#nxotpick`,
    the nodes on the network, over https, not trusted yet), Ask (`POST /api/fleet/accepted/look` `id`), what it says
    its fingerprint is (`.nx-fp`: whole at every width from 320 px, in mono, wrapping between its groups, four lines of
    room kept for it, so nothing moves when it comes; the row above keeps "If they differ, stop" while it is shown),
    the fingerprint typed as its own panel shows it (`#nxotprint`, never filled in from the answer; any change of the
    node picked empties it, with the answer and the choice below), what someone from it gets here (`#nxotcarry`) and Trust (`POST /api/fleet/accepted` `id`, `carry`,
    `typed`; the node checks the fingerprint). What was asked or typed is forgotten when the page or the Setup tab is
    left, and kept while the browser tab is hidden, since the fingerprint is read on the other node's panel. This node
    (`GET /api/fleet`, every 30 seconds; a node with no hand-overs says so, and over plain http, a 403, it says they
    work over the secure connection only): its notices, one a row, each read whole (`.nx-whole`), its own fingerprint
    (`.nx-fp`), Accept devices from other nodes (`POST /api/fleet/accept` `on`; off asked) and the fleet list, loaded
    from its two files together (`#nxotfile`, at most 65536 bytes and a signature of 2048 characters, as
    `mctl/fleetlist.py`; `POST /api/fleet/list` `list`, `sig`; asked when it replaces one held, the question saying the
    name, serial, date and nodes the new file says it has, the node checking its signature). Looking for other
    nodes (`GET /api/nodes`, read on opening, after a change of trust and on Look again only; the announcement's state in
    `mctl/fleet.py`'s words): Looking on and off (`POST
    /api/nodes/discovery` `on`; off asked) and the nodes on this network. Trusted nodes: each with Stop trusting (`POST
    /api/fleet/accepted/remove`, asked) and Remove from this cluster (`POST /api/fleet/remove`, asked; it says how many
    devices were signed out). Removed from this cluster: Allow again (`#nxotallowpick`, the fingerprint typed back in
    `#nxotallowprint`, emptied whenever the removal picked changes, by hand or by a read; the press sends the removal
    picked then; `POST /api/fleet/allow` `n`, `epoch`, `typed`) and, for removals another node sent, Allow again
    everything it removed (`POST /api/fleet/allow/by` `by`, asked). Then Render nodes (`#nxotrender`,
    `/#classic=render`) and Nodes in step (`#nxotsync`, `/#classic=sync`), their classic pages.
- **Transport strip** (`#nxstrip`, over the tabs at every width; its four buttons are one width): Stop (`#nxstop`, held for 450 ms; `POST /api/control`
  `stop`; it ends what plays and leaves the FX slots as they are, the same FX, values and order, so the next thing
  played comes up with them, D165; MIDI, OSC, DMX and the classic panel's Stop do the same, while a schedule entry,
  a room scene and a factory reset send `{"action": "stop", "fx": "off"}`, which takes the FX off too), Pause or Play (`#nxpause`; `pause`, with the words and the disabled state of
  this panel's `#freeze`; what it holds and what clears it: D175), Fade
  out or Fade in, 2 s (`#nxfade`; `POST /api/fade`, D75), Blackout (`#nxblack`, held; `POST /api/blackout`; pressed
  and "ON" while it is on). A tap on a hold button says "Hold Stop to stop." or the like in the status line. Operator
  and up have all four; a Guest with open controls Stop and Blackout; a watching device none.
- **Nodes list** (`#nxnodes`, a dialog over the whole panel from the top; the node button, Close, Escape): This node
  (`#nxnodehere`: its address, board and temperature, what plays, the node's own sentences for a CHECK), then, for an
  Operator and an Owner not on remote support, Other nodes on this network (`#nxnodeslist`, `GET /api/nodes`, Look
  again). A row opens that node as this panel's list does (a link in a new tab, or signed in by a ticket, D132), under
  the same checks of its id, port and address. One node at a time: no groups, no All nodes.

Widths (D164). They are asked of the window, which the panel spans (media queries, not container queries), so an
engine without container queries (Safari before 16, an Android WebView before 105) lays the panel out the same.
Upright, the column is at most 480 px under 600, 720 from 600, 960 from 1200, with the tabs under the strip; in
landscape from 760 px (a Fire tablet or an iPad on its side) the column takes the width and the tabs stand beside the
strip; from 1200 px the tabs are a rail of 88 px on the left and the strip keeps the foot, which keeps its own box.
Landscape is a window at least 4 wide for 3 tall (`min-aspect-ratio: 4/3`), not `orientation`: the keyboard of an
upright tablet of 800 x 1280 leaves it upright. A wide upright window (1200 x 1300) has the upright Play. Under 380
the strip is 13 px with smaller gaps and the output tile is left out of the Now panel; under 440 the pads' caption is
kept for a screen reader only (Live, FX and Controls and the banks take its line, D167); under 760 what plays has two lines of 16 px. The panel is pinned to the window's four edges (not 100dvh: a Home Screen app on an
iPhone gives that without the status bar) and only the open screen scrolls. The safe areas are the variables
`--nx-sa-t`, `-r`, `-b` and `-l` (from `env()`), each counted once: the place bar is 52 px plus the top one, the foot
has the bottom one under the tabs, and a bar of the place colour (`.nx-sbar`), as tall as the top inset, covers any
top inset that is still given (an icon added before J-202 that kept black-translucent); with `default` that inset is
0 in a Home Screen app on an iPhone. The status bar style of both pages, the classic one too, is `default` in every look (J-202): in a Home Screen app on an iPhone the
page then starts under the status bar and the top safe area is 0. (With `black-translucent` iOS gave the page a window
one status bar shorter than the screen, drew nothing below that window and took no touches there, so the foot could not
be reached by letting the panel down past it.) iOS blurs the top of a page under the status bar unless a bar is pinned
to the top edge of the page, so in a Home Screen app on a phone (`navigator.standalone` and a screen under 500 px on its
short side; next.js sets `html[data-home="phone"]`) the panel is laid in the page, as tall as the window, with
`overflow: clip`, and the place bar is `position: sticky` at its top; an iPad, Safari, Android and computers keep the
fixed box. An offset iOS leaves on the page there (after a turn) is put back to the top, except while a field is typed
in. A window under 440 px tall (a phone on its side in Safari, about 300 to
393 px under its bars) has smaller bars at every width: the place bar 44 px, the status line 25, the strip's buttons
and the tabs 44, so at 852 x 300 the open screen has about 157 px where it had 121; a taller window is as before. Play fills the open screen: the Now panel, a line with Live and FX, the caption and the
banks, and the pads in the room left (`#nxpadbox`), each row a quarter of its height, never under 56 px (and, where
the engine has `cqh`, never taller than wide). The pads' row of the grid is never less than four pads of 56 px, so
where that does not fit (320 x 454, 640 x 360, a phone on its side) the open screen scrolls and every pad is reached;
the 16 are in view with nothing to scroll at 1024 x 600, 600 x 1024, 820 x 1180, 800 x 1280, 1180 x 820, 1440 x 900,
1200 x 1300, 393 x 852 (with the iPhone's safe areas too), 393 x 659 (Safari with its toolbars) and 360 x 800. Under
560 the caption is "Pads" alone, and in landscape under 1000 too. From 760 px the Now panel shows Transition, Time and
Volume with no More: upright a band of two lines over the pads (what plays; then Transition across, Time and Volume
side by side), so no word is cut at 800; in landscape a column beside the pads (Live or FX stands in the place of the
pads; the mock-up's second page beside them is not built). Popups fill the panel with a column of 640 px from 760. From 760 px the
Library's kinds and its two buttons share a line, and Library and Control keep at most 1120 px in landscape; the
mock-up's list beside the opened item is not built. FX is one column at every width. Controls stands where FX does and
scrolls in that room; every row is one line, 46 px under 760 and 56 from 760, and Preset shares the buttons' line where
the page has about 600 px. From 760 px Control is two
columns, the presets beside the projectors, with Needs attention across the top; the mock-up's node name on each
projector row (projectors across nodes) is not built: a node controls its own projectors. From 760 px Setup's two
lists stand on the left and the open page beside them, at most 640 px; under 760 the page stands in their place.
Held by `tests/test_next_panel.py`, `tests/ui/next-frame.js`, `tests/ui/next-live.js`, `tests/ui/next-fx.js`,
`tests/ui/next-controls.js`, `tests/ui/next-library.js`, `tests/ui/next-control.js`, `tests/ui/next-setup-basics.js`,
`tests/ui/next-setup-basics-2.js`, `tests/ui/next-setup-advanced.js` (the three Advanced pages, D169), `tests/ui/next-setup-advanced-2.js`
(the three of D170), `tests/ui/next-setup-advanced-3.js` (the two of D172), `tests/ui/next-setup-gaps.js` (no empty room in Setup, D182), `tests/ui/next-wide.js`, `tests/ui/next-release.js` (the bars,
the primary button and a new release, D168) and `tests/ui/next-thumbs.js` (the pictures, D166, with `tests/test_thumbs.py` for the node's side).

**The pictures of clips and stills** (D166, `mctl/thumbs.py`): the node makes them with mpv, which it has already (no
ffmpeg, no imaging library): one frame, a tenth of the way into a clip (the keyframe before it) or the picture of a
still, made of square pixels (mpv writes a frame at its display size, so an anamorphic DVD of 720 x 480 came out 378
px wide and got none) and fitted into 320 by 320 px, written as a JPEG of quality 75 (`--vo=image`). A clip that
gives no picture a tenth of the way in (mpv's error there, or no small JPEG) is tried once more from its start. One file at a time, in a thread
of its own, at nice 19 and SCHED_IDLE, `oom_score_adj` 1000, one decoding thread and one filter thread, software
decoding, no address-space ceiling (one fails by the number of processors), 15 seconds at most; nothing starts until
transitions (`transitions.busy()`) have been quiet for 5 seconds, and a job running when one begins is stopped and
done after it (at the back of the queue once it was stopped twice). A still is sized from its header (PNG, JPEG, GIF,
BMP) first so that mpv stays under about 200 MB: one over 40 megapixels or over a cost of 96 million (width x height x
channels, 16-bit samples four times, a BMP five channels: 32 megapixels of RGB, 24 of RGBA, 19 of a BMP), or one whose
header cannot be read, gets none. A listing (`GET /api/pads`, `GET /api/media`) never waits: it names what is made and
queues at most 50 more; later listings queue the rest. A file gets no picture for good (until it changes) only when
mpv ends with its own error on a file that can be read, or writes no small JPEG (a clip at both starts); each such file is one line in the
journal. A timeout, a file that cannot be read (a drive pulled), a state folder that cannot be written or a fault of
the code is tried again at later listings after 30 s, 2 and 8 minutes, three times at most while the panel runs, and is
not kept. The failures in the index carry a version (`failed_version`, 3 since the square pixels and the second
start); a release that raises it tries them again. The
cache is `thumbs/` in the state folder, named by a hash of the file's real path, size and modified time (not the
inode, which an exFAT drive changes at each mount), with an index written at most every 5 seconds or 20 changes and at
stop (a temporary file, synced, then renamed; a write that fails is one line in the journal, then again when it works
or after an hour). The server stops it on the way out (mpv, then the index), for good. At most 3000 pictures and 48
MB. Delete and Rename from the panel remove a file's picture at once; any other picture is kept, also one whose file
is not there (every media drive is mounted at the same place, so the file may be on a drive that is out). When a
picture of a file that is there needs room, pictures of files that are not there go, oldest first; a picture of a
file that is there is never removed for room, so when the cache is full of those no more are made and the rest keep
the plain tile. A lost or broken index loses no picture: each is taken back when its file is listed, and counts as a
picture of a file that is not there until then. `NXLX_THUMBNAILS=off` in `/etc/nxlx/nxlx.env` switches them off
(the route then answers 404, and the lists carry no keys). `GET
/api/media/thumb?name=&v=` resolves the name as a play does (`resolve_media`: only a file of the media folder, no link
out of it, no traversal), answers a clip or a still only, and with the key it was given sends `Cache-Control: private,
max-age=31536000, immutable` (without it, `no-cache` with an ETag). A Pi 3 makes none (`made_here`), though it opens
the new panel too (D179): what making them costs there is not measured (its 1 GB is shared with the graphics chip,
and the peaks above were measured on x86 only). Nor does a smaller Pi (pi-other) or an ARM board not known by name
(arm-other). `NXLX_THUMBNAILS=on` switches them on for one of those, to measure it.

A shader's picture (D181) is made only while the screen shows nothing, for 10 seconds, with no transition running and
400 MB free (MemAvailable). "Nothing" is asked of the player in one connection with a 0.5 s wait (`thumbs.screen_quiet`):
its pid, no file loaded, idle, every source of the renderer idle (`mctl-sources`) and no generator in any source,
Source 1 too (`mctl-shaders`); any error, no reply or answer not understood counts as showing. It is not
`_screen_empty` (the fades from black, D173), which takes a player that cannot be reached as an empty screen and asks
the renderer about Sources 2 and up only. While a picture is made the question is asked every 250 ms, and the job is
stopped within about a quarter of a second of something starting (its process group killed at once; measured 0.24 to
0.26 s with a stand-in) and done later; such stops are not failures. A refusal by the GPU ("the GPU refused") is the
one file's failure for good; a build out of time, a file mctl-render cannot open or any other refusal is passing.
After 3 jobs of one shader whose mctl-render could not start or draw, that shader is failed; after 3 different shaders
in a row so, no more are made until the panel starts again, and the pictures made already are still served.
`OOMPolicy=continue` in nxlx-web.service: an OOM kill of a picture job (clip or shader) ends that job only.
**Pasted shader code (D183; the form is Paste code in the Library, D184).** `POST /api/shaders`, an Operator's and an
Owner's as an upload is:

```
{"action": "paste", "name": "My shader",       the file's name, with or without .fs: the rule of an upload, 60 characters
 "code": "...",                                ISF code, or the Image tab of a Shadertoy shader
 "source"?: "https://...",                     http or https, 200 characters at most; required for Shadertoy code
 "credit"?: "...",                             one line, 200 characters at most; required for Shadertoy code
 "licence"?: "mit" | "cc0" | "cc-by" | "cc-by-nc-sa" | "other" | "none",
 "replace"?: bool}                             as for an upload
```

The answer is an upload's answer (the whole state with `uploaded`: `name`, `size`, `accepted`, `corrected`, `controls`,
`gpu`, `thumb`, `thumb_when`, `not_corrected`) plus
`pasted: {"kind": "isf" | "isf-bare" | "shadertoy", "converted": bool, "notes": [sentences to show as they are]}`.
`converted` is false only when the stored text is the pasted one (before a correction, which `uploaded.corrected` says).
`isf-bare` is ISF code without its JSON header: it plays with no controls.

Refusals, each with `error` in plain words: 400 for `Name`, `Source`, `Credit` or `Licence` missing or not right (the
message starts with that word) and for text that is no shader the node knows; 422 for a shader that is not supported
(`name.fs: it reads iChannel0 (...), which is not supported yet`, and what an upload is refused for); 409 for a name in use
and for too many uploads. Nothing is stored then. The size limit (`limits.bytes`) is of the pasted code and
of the finished file both: the header and the lines added to Shadertoy code usually take 0.5 to 1 KB of it (up to about
1.3 KB with every field full, more where Credit is not plain ASCII). The kind is known only to the node: ask for Source and
Credit at the first 400 that names them, or always show both fields.

Each shader of `GET /api/shaders` has `licence` ("non-commercial" or "": show the mark "Non-commercial" for the first),
`licence_text` (the words in the file, for Info) and `source_url`, which is "" or an address with this much checked, from
a paste and from any file alike: it starts with http:// or https://, has at most 200 characters, all visible, with no
blank space, quote, `<`, `>` or backslash, and no user name (`@`) before the host. Where it leads is not checked: show
the address itself, and open it in a new tab with `rel="noopener noreferrer"`. They are read from
the file's own header (`NXLX_LICENSE`, `NXLX_SOURCE`), so they are there after a restart and go with the file. Shadertoy
code with no `licence`, or `none`, is marked: the site's default is a non-commercial licence. Whatever was chosen, and for
ISF code too, code whose own comments name a non-commercial licence is marked, and `pasted.notes` says so. It goes by the
words, so a comment that says "commercial or non-commercial" is marked as well. The picture of a paste follows the rule of a panel upload, next.

An upload (`POST /api/shaders` upload, `POST /api/media/upload`, which a USB copy uses too) asks for its picture with
`Thumbs.upload`: first in the queue, ahead of the bundled backlog (one already waiting moves to the front), and an
uploaded shader needs no quiet time, only an empty screen, no transition and the memory floor, until it is first
stopped or has waited for the screen (then the 10 s rule holds for it too); the stop on play holds (on a board not
on the list below). A look at the
screen older than 2 s (`LOOK_GAP`) counts for nothing: the quiet time starts again. After making stops (3 shaders in
a row), shaders already queued are not started. The Library's look is one chain at a time (a new Add moves its end)
and reads only while the Library is shown and the page is not hidden. It ends for an upload as soon as its row has
the key, its row is gone, or the list says `thumb_failed: true` (GET /api/media `details`, GET /api/shaders: no
picture comes soon, failed for good or waiting for a later try, `Thumbs.gave_up`); a `made` or `pending` answer
starts none.
On a Pi 4 with 4 processors or more (`thumbs.upload_beside_play`, the kinds of `BESIDE_PLAY_KINDS`: the one board
measured, with a 1080p movie and one effect playing on the New renderer, no frame dropped, D181; a Pi 5 and an x86
node keep the quiet-screen rule until measured) a shader added through the panel's upload (`POST /api/shaders`
upload, `POST /api/media/upload`) gets its picture at once even while something plays, as a clip's is: one job at a
time, over the memory floor, never during a transition or in the 5 s after one, stopped when one begins and done
again after it; after 2 such stops it waits for the quiet screen like the backlog, so transitions close together do
not start it after each one. A play neither holds it nor stops it. A USB copy, the bundled backlog and any other
shader keep the quiet-screen gate; so does a failed upload's later try. Replacing a shader marks its new bytes only,
and a delete takes the pass away. `NXLX_SHADER_THUMBS=idle` in `/etc/nxlx/nxlx.env` forces the old rule everywhere
(an upload waits for the quiet screen too).
The answer's `thumb` is `made`, `making` (it starts once the job running now ends, or the transition), or for a
shader that cannot start now `pending`: with `thumb_when: "not playing"` only where the pass does not apply (a board
not on that list, `idle`, a USB copy), plain while only memory holds it; no `thumb` when no picture is made of it (a sound, a failed file). A
clip's is `making` (clips are made during playback, between transitions). The Library's Add reads the lists again
every 2 s for up to 20 s until each `making` upload's row has its key (`picLook`), then the usual reads; the picture
fills the box the row already has. The line under Add says "Picture when the node is not playing." only with `thumb_when: "not playing"`. Clip pictures keep their rule (made during playback, between transitions), and
shaders waiting never keep a clip out of the queue (50 clips and 100 shaders wait at most). At the panel's start every
shader of the library is asked for, so the bundled ones come at the first quiet moments. `NXLX_SHADER_THUMBS=always` in `/etc/nxlx/nxlx.env`
makes them during playback too, to measure it (`tools/shader-thumb-cost.py`); the memory floor still holds.
