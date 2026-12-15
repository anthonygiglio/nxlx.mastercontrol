<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
# RNBO by Cycling '74: analysis for the NXLX practice

Written 2026-12-15. A research note, not a decision. Nothing here was tested on hardware, in Max, or on a Pi.

## 0. Read this first: what could and could not be reached

The brief asked for primary sources only. In this session the network refused almost every primary host, so most of this
note is NOT verified against an owning source. Be strict about the labels below.

| Source | Result |
|---|---|
| rnbo.cycling74.com (RNBO docs) | Refused: HTTP 403 from the agent proxy, and the fetch tool could not resolve the host. Not read. |
| cycling74.com (product, forums) | Refused the same way. Not read. |
| support.cycling74.com (licence and purchase articles) | Could not resolve. Not read. Its URLs appeared in a web search result list only. |
| docs.cycling74.com | Did not appear reachable; not fetched. |
| help.ableton.com | Could not resolve. Not read. |
| github.com/Cycling74 (rnbo.example.*, rnbo.oscquery, licences) | `gh api orgs/Cycling74/repos` refused (sessions are bound to their own repositories); `gh api repos/Cycling74/<repo>` refused; `add_repo` for Cycling74/rnbo.oscquery answered "not found or no access"; raw.githubusercontent.com answered 404 for the one guessed path. Not read. I did not keep guessing at repository names. |
| The NXLX repo (this checkout) | Read in full where cited. This is the only primary source for the "fit" sections. |
| A web search tool | Worked, but it returns a model-written summary plus a link list. That is secondary. I use it only where marked "search summary", and each such claim still needs checking at the linked page. |

Labelling used below:

- **[repo]**: read in this repository; the file is named.
- **[search summary]**: stated by a web search summary that pointed at the cited URL; the page itself was not read.
- **[unverified, from memory]**: my recollection of RNBO as of my training; not checked this session; may be out of date.

When an owner needs a fact for a purchase or a licence decision, read the cited page first. I have invented nothing; where
I do not know, I say so.

## 1. What RNBO is

- **[unverified, from memory]** RNBO is a library and toolchain from Cycling '74 (the makers of Max). You build a patch in
  a Max "RNBO patcher" (the `rnbo~` object holds it), using a subset of Max/MSP-style objects, and RNBO translates it to
  C++ code that can be compiled for other targets. It was launched in 2022 with Max 8.5. Owning source to check:
  <https://rnbo.cycling74.com/> (not reached).
- **[search summary]** A forum announcement titled "RNBO 1.0 now available, bundled with Max 8.5" exists at
  <https://cycling74.com/forums/rnbo-1-0-now-available-bundled-with-max-8-5>. Only its title was seen.
- **Export targets. [unverified, from memory], each to be checked at <https://rnbo.cycling74.com/>:**
  - C++ source code export (the base of everything else; an engine plus generated code).
  - Web export: WebAssembly or JavaScript for the Web Audio API in a browser, with Cycling '74 example repositories on
    GitHub (names I recall: `rnbo.example.webpage`, `rnbo.example.juce`, `rnbo.example.cpp`-style; exact names not
    verified).
  - Audio plug-in export (VST3 and AU, plus a JUCE route) for use in a DAW.
  - A Max external (an RNBO patch used as a Max object through `rnbo~`, and exportable as an external).
  - Raspberry Pi target: a Raspberry Pi image or package that runs an "RNBO Runtime"; you export from Max over the network
    to the Pi and the Pi plays the patch. Bela is a separate embedded audio board with its own export. I recall other
    embedded targets too (Daisy, others); I do not trust my memory of the exact list.
  - Unity and Unreal "style" plugin export: I recall a Unity native audio plugin export; I am not confident about
    Unreal. Treat both as unverified.
  - A VCV Rack module export. [search summary] A community thread "Rack + Cycling '74 RNBO" exists at
    <https://community.vcvrack.com/t/rack-cycling-74-rnbo/18613>; page not read.
  - Ableton Move: [search summary] an "RNBO Move Takeover FAQ" exists at
    <https://help.ableton.com/hc/en-us/articles/26178813450140-RNBO-Move-Takeover-FAQ>. Page not read, so what it enables
    is unknown to me.
- **The OSCQuery runtime. [unverified, from memory]** The RNBO Runtime on a Raspberry Pi (and the `rnbo.oscquery` library
  in the Cycling74 GitHub organisation, which I believe is the C++ OSCQuery implementation it uses) exposes the loaded
  patch's parameters, inports and outports over OSCQuery: a JSON tree over HTTP for discovery plus OSC for values. A
  controller can list parameters, set them over OSC, and receive outport messages. Whether the runtime can also *send*
  OSC to an arbitrary address on its own (as opposed to answering a listener it is connected to) I do not know; check this
  before relying on it (section 6, question 5). Sources to check: <https://github.com/Cycling74/rnbo.oscquery> and the
  runtime pages on <https://rnbo.cycling74.com/>; neither was reached.

## 2. Licensing and cost

Nothing in this section is read from an owning page. The URLs are where to check.

- **Cost. [search summary] and [unverified, from memory]** The search summary said RNBO is a paid add-on to Max and that
  the licence is attached to a Cycling '74 account after purchase
  (<https://support.cycling74.com/hc/en-us/articles/10542305345043-Purchasing-RNBO>,
  <https://support.cycling74.com/hc/en-us/articles/10500185155603-RNBO-Authorization>). From memory, RNBO had a one-time
  price in the low hundreds of dollars/euros and a cheaper educational licence (the search results listed Sweetwater
  entries RNBO, RNBOST and RNBOEDU, which fits an edu and a student tier, but I did not read them). From memory also,
  Max 9's packaging changed what RNBO needs; I do not know the current price or whether a given Max tier bundles RNBO.
  **What the free tier does and does not allow is the thing I most need verified:** I recall that you can build and
  listen to RNBO patches inside Max without paying, and that exporting needs the licence, but I cannot cite it.
- **Exported-code licence. [search summary]** The summary, citing
  <https://support.cycling74.com/hc/en-us/articles/10730031661587-Cycling-74-License-for-Max-Generated-Code-for-Export>
  and the RNBO export licensing FAQ (the article list showed an older "Gen Code Export Licensing FAQ" at
  <https://support.cycling74.com/hc/en-us/articles/360050779193-Gen-Code-Export-Licensing-FAQ>), said:
  - the generated code is dual licensed: the "Cycling '74 License for Max-Generated Code for Export" or GPLv3;
  - GPLv3 suits open-source projects; the Cycling '74 licence covers closed-source or mixed-code use;
  - Cycling '74 holds copyright in the exported source, your Max patch stays yours, and the RNBO engine source is MIT;
  - commercial use of exported code may need a commercial licence from licensing@cycling74.com;
  - a forum post (<https://cycling74.com/forums/rnbo-vst-sales>) discussed selling a VST; that is a user's claim, not an
    official statement.
  Also seen as a link: "Updated License Terms for Max-Generated Code for Export",
  <https://cycling74.com/forums/updated-license-terms-for-max-generated-code-for-export>. Terms have changed over time;
  read the current one.
- **What this probably means for the practice (my reading, not legal advice, not verified):**
  - **Artworks and installations (not sold as software):** running exported code inside your own work on your own machines
    is the ordinary case; the licence question is mainly about *distributing* the code or a plug-in. The exact wording on
    art installations and on "commercial" use must be read; I cannot state it.
  - **Shipping inside this Apache-2.0 repository:** this repo is Apache-2.0 with REUSE headers (see `CLAUDE.md`, "New code
    is Apache-2.0"). Exported RNBO C++ is not Apache-2.0: it is the Cycling '74 licence or GPLv3 (per the summary). So
    **do not commit exported RNBO source or binaries into this repository** unless the owner reads the licence and decides
    so, and records it (a project-log decision). GPLv3 code is one-way compatible with Apache-2.0 (Apache code may be
    included in a GPLv3 work, not the reverse), so mixing it into the Apache tree would make that combined distribution
    GPLv3; the clean way is to keep RNBO as a separate program that talks OSC. The `.maxpat` of a patch you wrote is
    yours to license as you wish; the repo already does this for `tools/max/nxlx-render-node.maxpat` **[repo]**.
  - **Shipping inside a GPL repo:** the GPLv3 option exists for this; check how GPLv3 interacts with the rest of that repo.
  - A patch that uses a third-party RNBO package or sample has its own terms.
- **Authorisation mechanics [search summary]:** a licence is bound to a Cycling '74 account; a Pi exporting needs the
  account on the machine running Max, not on the Pi, as I understand it. Unverified.

## 3. Limits

- **Audio and control only. [unverified, from memory]** RNBO is for audio (MSP-style) and control (Max-style messages,
  parameters, MIDI). There is no Jitter, no video, no OpenGL, no matrix, no `jit.*` objects inside RNBO. To get a picture
  you need a different tool (Max/Jitter, this repo's shaders, mpv). Check against the RNBO object reference on
  <https://rnbo.cycling74.com/>.
- **Object support:** RNBO supports a subset of MSP and Max objects, plus RNBO-only objects (for example `param`,
  `inport`, `outport`, `buffer~`, `rnbo.*`). Many familiar objects (UI objects, `jit.*`, `js`, most externals, third-party
  packages) are absent or different. Which objects exist is a documentation lookup; I do not list them from memory.
- **Latency:** depends on the audio device, the buffer size and the OS audio stack, not on RNBO alone. I have no
  measured number for a Pi and will not guess one. Control-to-parameter latency over OSC on a LAN is a separate figure to
  measure.
- **Hardware needs:** the Pi target needs a supported Pi (I recall Pi 4 and Pi 5; check the supported-model list) and an
  audio interface or the Pi's own audio. For sound capture on a Pi you need a USB audio input; the Pi has no line input
  of its own. A Pi 3 is probably not a good fit; unverified.
- **Authoring side:** you need Max with RNBO on a Mac or Windows machine to author and export. The Pi is the player.

## 4. How the repository already treats RNBO

All **[repo]**:

- `project-log/DECISIONS.md` D96: "RNBO (Max's export for the Pi) stays an optional later source: it would write the same
  layout below" (the 128-byte levels file that `pvj-sound` publishes).
- D97 item 4: "Advanced: levels sent in over OSC (Max/RNBO)". Messages under `/nxlx/sound/in/` on the box's OSC port:
  `level` (f 0 to 1), `db` (f), `envelope` (f 0 to 1), `beat` (no argument or i), `bpm` (f), `bands` (6 x f 0 to 1).
  Taken only from the IPv4 addresses of the render nodes (D94) and an Owner-kept "Accept from" list (at most 8, private
  addresses). Rate caps: 100 messages a second from one sender, 200 from all, 50 feeds a second. Nothing is sent back.
  The OSC receiving port is 9876 (`docs/OSC_Commands.md`). `mctl/SOUND.md` has the one-row summary.
- D97 "Not run": Max/RNBO sending in has not been tested. DEVICE-TESTING row SS5 is the step.
- D94 and `tools/max/`: the render node patch is a Max/Jitter patch, written by hand, "Untested in Max". It takes the box's
  `/nxlx/` cues on UDP 7400 and returns its picture as NDI via a third-party package (jit.ndi) that is not in the repo.
- D96: off by default; the sound service has no network; no audio is stored or sent; bands leave the box only averaged.
  An RNBO sender that sends *levels* fits this privacy rule; one that sent audio would not and the box has no path for it.
- No file in the repo contains an RNBO patch, export or dependency. "RNBO" appears only in the lines above, in
  `mctl/soundout.py`, `mctl/web/app.js`, `tests/test_sound_sources.py` and `tools/DEVICE-TESTING.md`.

## 5. Options for the practice

For each: what it is, pros, cons, risks. Unverified claims from sections 1 to 3 carry through.

### A. RNBO on a Pi (or a laptop) as a sound-reactive analysis node feeding `/nxlx/sound/in/`

An RNBO patch takes an audio input (line or mic through a USB interface), computes level, envelope, beat and six bands,
and sends the D97 messages to the box on port 9876.

- Pros: matches D97 exactly, so the box needs no change; Max people can make the analysis in a visual patch rather than in
  Python; allows band data from a source that the box's own "box sound" meter cannot give (D97 says that source has no
  bands); the analysis machine can sit next to the mixer, away from the projector box.
- Cons: the box already has a capture-device analyser (D96, `pvj-sound`) that does level, six bands, onsets, beat and tempo
  on its own; RNBO would duplicate it unless the patch does something the box's analyser does not (a custom feature
  extractor, other bands, a tempo source from a DAW). The sender must be a render node or listed in "Accept from".
- Risks: whether the RNBO runtime can *send* OSC to a chosen address and port is unverified (question 5). If it can only
  be polled via OSCQuery, a small bridge program would be needed, which means new code. Cost of a licence if export is
  paid. A second Pi to run and keep updated.

### B. RNBO as a generative-audio node (it makes sound; the box listens or the room hears it)

An RNBO patch generates sound or reacts to cues from the box (it could be cued with `/nxlx/` messages like the render
node) and plays through its own audio out. Generative music for an installation.

- Pros: gives the practice sound that is made by the same system as the picture; the Pi is a small, silent player.
- Cons: the box's cue vocabulary for a render node is defined for pictures (D94 profile); a sound node would be a new
  profile. Not asked for in the repo.
- Risks: audio on a Pi in a gallery means audio-device clocking, glitches and a USB interface, none of which I have data on.
  The box's levels path (D97 item 2) measures the box's own playback; it would not hear an external node's sound unless
  it were captured or sent as levels.

### C. Exported plug-in (VST3/AU) for a DAW

Use RNBO to build an effect or instrument and drop it into Ableton or another DAW (the repo already has Ableton Link
work; see HANDOFF).

- Pros: reuses a patch in studio work; useful if the practice makes sound as well as picture.
- Cons: the plug-in does nothing for this repo by itself; a DAW plug-in cannot easily send OSC levels to the box without
  extra Max For Live or OSC plumbing, and I cannot say how well RNBO plug-ins send OSC.
- Risks: the plug-in licence question (sale or distribution of the plug-in) is exactly where the Cycling '74 licence matters.
  Do not distribute before reading it.

### D. Web export for a browser piece

An RNBO patch exported to the Web Audio API and run in a page, possibly beside this repo's panel.

- Pros: no install for the visitor; works for an online artwork; Cycling '74 supplies web examples (names unverified).
- Cons: the repo's panel has a strict CSP and "plain JavaScript with no build step" (`CLAUDE.md`); an exported RNBO
  module with WebAssembly would be a large, unreviewed binary in a codebase that avoids both. It also falls under the
  licence question in section 2.
- Risks: browsers need a user gesture to start audio; microphone access in a page is a privacy matter (D96 states a firm
  line on what leaves the box). Keep any web piece outside this repo, in its own repo or folder with its own licence.

### E. Gallery installation robustness

Which of A to D survives a month of unattended running?

- What the repo shows: the box has supervisors, fallbacks, and a heartbeat (`docs/HEARTBEAT.md`) built for this. An RNBO
  node would sit outside it. Section 4 says D97 OSC-in is bounded and fails to nothing; that is the right shape for an
  optional input: if the RNBO node dies, the picture should not.
- What I do not know: how the RNBO runtime restarts after a power cut, whether it starts a patch by itself at boot,
  and how stable it is over weeks. None of that was checked. Until it is measured, treat an RNBO node as unproven for
  unattended use, and keep the box's own capture-device source as the fallback (the Owner can allow both, D97).

## 6. Recommended first small experiment

Smallest step that learns the most, on the owner's own gear, loopback or one LAN, no changes to the repo:

1. **No licence needed yet.** On a Mac with Max, build a tiny RNBO patch inside `rnbo~`: a sine or the line input into a
   level follower and a beat-ish pulse, no export. Confirm which objects the patcher accepts. Read the licence article and
   price page first (section 2 URLs) so the cost is known before any purchase.
2. **Test the OSC half without RNBO.** From any machine, send `/nxlx/sound/in/level 0.5` and `/nxlx/sound/in/beat` to the
   box on port 9876 (loopback, or from a listed address), following DEVICE-TESTING row SS5. This proves the box side with
   a plain Max `udpsend`, which is the part D97 says is still untested.
3. **Only then export to a Pi.** If, and only if, steps 1 and 2 look right and the licence is understood, export one patch
   to a spare Pi and answer the open questions: can the runtime send OSC to a chosen address; what is the control latency;
   does it start by itself at boot; what does a power cut do. Write what you find as a project-log lesson.
4. Do not commit exported code to this repository (section 2); keep the `.maxpat` or the RNBO patch source, which you
   own, if you want it version controlled, with the repo's SPDX header on the part you license.

What I would not do first: a plug-in, a web piece or a generative-audio node. Each needs answers from step 3 first.

## 7. Questions about the practice that the repo does not answer

1. Does the owner already hold a Max licence, and which version? Is RNBO already bought, or free-tier only?
2. Is any work sold or distributed as software or as plug-ins, or is it all shown by the artist at installations and
   performances? That decides how much the licence wording matters.
3. Is the sound analysis wanted from a source the box cannot hear (a mixer feed, a DAW, instruments), or is the box's own
   capture device enough? If enough, option A adds little.
4. Is there a wish to make sound (generative music, effects), or only to react to it? Options B to D only matter for the first.
5. Can the RNBO runtime on a Pi send OSC messages to a chosen host and port (the D97 need), or only answer OSCQuery
   queries? This is the key technical unknown and I could not check it.
6. Which Pi boards and audio interfaces are in use for sound, and is a spare Pi available for a node?
7. Should an RNBO node be a "render node" in D94's list (so the box accepts its OSC by rule) or an "Accept from" address?
8. Is a web piece planned, and if so, where would it live (inside or outside this repository)?
9. How much do gallery venues allow: network access for an extra node, a second machine, a USB audio input?

## 8. Not tested and not verified

- No RNBO patch was built, exported or run. No Pi, Max, or audio hardware was touched.
- No claim about RNBO's price, targets, licence terms, latency or runtime behaviour was read from an owning source in this
  session; see the table in section 0. Re-run the research when the hosts are allowed: rnbo.cycling74.com, cycling74.com,
  support.cycling74.com, docs.cycling74.com and the Cycling74 GitHub organisation.
