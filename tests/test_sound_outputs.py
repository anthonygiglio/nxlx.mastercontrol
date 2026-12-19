# SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
# SPDX-License-Identifier: Apache-2.0
"""The panel's short list of sound outputs (D154): one entry per real output, with a plain name."""
import unittest

import tests  # noqa: F401  (the package sets up the test run)

from mctl import hardware


def dev(name, desc):
    return {"name": name, "description": desc}


# mpv's audio-device-list on node-01, a Pi 4, 2026-12-18: 19 entries for 3 outputs
HP = "bcm2835 Headphones, bcm2835 Headphones/"
H0 = "vc4-hdmi-0, MAI PCM i2s-hifi-0/"
H1 = "vc4-hdmi-1, MAI PCM i2s-hifi-0/"
PI4 = [dev("auto", "Autoselect device"), dev("alsa", "Default (alsa)"),
       dev("alsa/plughw:CARD=Headphones,DEV=0", HP + "Hardware device with all software conversions"),
       dev("alsa/default:CARD=Headphones", HP + "Default Audio Device"),
       dev("alsa/sysdefault:CARD=Headphones", HP + "Default Audio Device"),
       dev("alsa/dmix:CARD=Headphones,DEV=0", HP + "Direct sample mixing device")]
for _card, _head in (("vc4hdmi0", H0), ("vc4hdmi1", H1)):
    PI4 += [dev("alsa/plughw:CARD=%s,DEV=0" % _card, _head + "Hardware device with all software conversions"),
            dev("alsa/default:CARD=%s" % _card, _head + "Default Audio Device"),
            dev("alsa/sysdefault:CARD=%s" % _card, _head + "Default Audio Device"),
            dev("alsa/hdmi:CARD=%s,DEV=0" % _card, _head + "HDMI Audio Output"),
            dev("alsa/dmix:CARD=%s,DEV=0" % _card, _head + "Direct sample mixing device")]
PI4 += [dev("jack", "Default (jack)"), dev("sdl", "Default (sdl)"), dev("sndio", "Default (sndio)")]

# a PC (an Intel HDA card with the analog jack and three HDMI or DisplayPort pins, as on the M710q of J-155): the forms
# ALSA lists for it, the HDMI PCMs 3, 7 and 8 being hdmi:DEV=0, 1 and 2
AN = "HDA Intel PCH, ALC233 Analog/"
PC = [dev("auto", "Autoselect device"), dev("alsa", "Default (alsa)"),
      dev("alsa/default:CARD=PCH", AN + "Default Audio Device"),
      dev("alsa/sysdefault:CARD=PCH", AN + "Default Audio Device"),
      dev("alsa/front:CARD=PCH,DEV=0", AN + "Front output / speakers"),
      dev("alsa/surround51:CARD=PCH,DEV=0", AN + "5.1 Surround output to Front, Center, Rear and Subwoofer speakers"),
      dev("alsa/hdmi:CARD=PCH,DEV=0", "HDA Intel PCH, HDMI 0/HDMI Audio Output"),
      dev("alsa/hdmi:CARD=PCH,DEV=1", "HDA Intel PCH, HDMI 1/HDMI Audio Output"),
      dev("alsa/hdmi:CARD=PCH,DEV=2", "HDA Intel PCH, HDMI 2/HDMI Audio Output"),
      dev("alsa/dmix:CARD=PCH,DEV=0", AN + "Direct sample mixing device"),
      dev("alsa/dmix:CARD=PCH,DEV=3", "HDA Intel PCH, HDMI 0/Direct sample mixing device"),
      dev("alsa/plughw:CARD=PCH,DEV=0", AN + "Hardware device with all software conversions"),
      dev("alsa/plughw:CARD=PCH,DEV=3", "HDA Intel PCH, HDMI 0/Hardware device with all software conversions"),
      dev("alsa/plughw:CARD=PCH,DEV=7", "HDA Intel PCH, HDMI 1/Hardware device with all software conversions"),
      dev("alsa/plughw:CARD=PCH,DEV=8", "HDA Intel PCH, HDMI 2/Hardware device with all software conversions"),
      dev("alsa/usbstream:CARD=PCH", "HDA Intel PCH/USB Stream Output"),
      dev("jack", "Default (jack)"), dev("sdl", "Default (sdl)")]
# hardware.hdmi_sound_screens() with screens on HDMI 0 (PCM 3) and HDMI 2 (PCM 8)
SCREENS = [{"card": 0, "card_id": "PCH", "device": 3, "hdmi_index": 0, "identity": ("DELL U2415", "0xac10", "0xa0a0")},
           {"card": 0, "card_id": "PCH", "device": 8, "hdmi_index": 2, "identity": None}]


def pairs(result):
    return [(o["name"], o["label"]) for o in result["outputs"]]


class SoundOutputsTest(unittest.TestCase):
    def test_a_pi_4_has_three_outputs_named_plainly(self):
        r = hardware.sound_outputs(PI4, ["HDMI-A-1"], None, "auto", "alsa/sysdefault:CARD=vc4hdmi0")
        self.assertEqual(len(PI4), 19)
        self.assertEqual(pairs(r), [("alsa/sysdefault:CARD=Headphones", "Headphone jack"),
                                    ("alsa/sysdefault:CARD=vc4hdmi0", "HDMI 1, screen connected"),
                                    ("alsa/sysdefault:CARD=vc4hdmi1", "HDMI 2")])
        self.assertEqual((r["device_label"], r["automatic_label"]), ("Automatic", "HDMI 1, screen connected"))

    def test_a_pi_with_the_screen_on_the_second_port_or_none(self):
        r = hardware.sound_outputs(PI4, ["HDMI-A-2"], None, "auto", "alsa/sysdefault:CARD=vc4hdmi1")
        self.assertEqual([o["label"] for o in r["outputs"]], ["Headphone jack", "HDMI 1", "HDMI 2, screen connected"])
        r = hardware.sound_outputs(PI4, [], None, "auto", "auto")
        self.assertEqual([o["label"] for o in r["outputs"]], ["Headphone jack", "HDMI 1", "HDMI 2"])
        self.assertEqual(r["automatic_label"], "the player's own choice")

    def test_an_output_saved_in_another_form_is_shown_by_that_name(self):
        r = hardware.sound_outputs(PI4, ["HDMI-A-1"], None, "alsa/plughw:CARD=vc4hdmi0,DEV=0", "alsa/sysdefault:CARD=vc4hdmi0")
        self.assertEqual(pairs(r)[1], ("alsa/plughw:CARD=vc4hdmi0,DEV=0", "HDMI 1, screen connected"))
        self.assertEqual(len(r["outputs"]), 3)
        self.assertEqual(r["device_label"], "HDMI 1, screen connected")
        # the Automatic line still names the output in words, though its name is another form of it
        self.assertEqual(r["automatic_label"], "HDMI 1, screen connected")

    def test_a_saved_output_left_out_or_gone_stays_in_the_list(self):
        r = hardware.sound_outputs(PI4, [], None, "jack", "auto")
        self.assertEqual(pairs(r)[-1], ("jack", "JACK"))
        self.assertEqual(r["device_label"], "JACK")
        r = hardware.sound_outputs(PI4, [], None, "alsa/plughw:CARD=Device,DEV=0", "auto")
        self.assertEqual(pairs(r)[-1], ("alsa/plughw:CARD=Device,DEV=0", "Device, not found now"))
        self.assertEqual(len(r["outputs"]), 4)

    def test_a_pc_has_one_entry_per_jack_and_hdmi_pin(self):
        r = hardware.sound_outputs(PC, ["HDMI-A-1", "DP-1"], SCREENS, "auto", "alsa/plughw:CARD=PCH,DEV=3")
        self.assertEqual(pairs(r), [("alsa/sysdefault:CARD=PCH", "Analog jack"),
                                    ("alsa/plughw:CARD=PCH,DEV=3", "HDMI or DisplayPort 1, DELL U2415 connected"),
                                    ("alsa/plughw:CARD=PCH,DEV=7", "HDMI or DisplayPort 2"),
                                    ("alsa/plughw:CARD=PCH,DEV=8", "HDMI or DisplayPort 3, screen connected")])
        self.assertEqual(r["automatic_label"], "HDMI or DisplayPort 1, DELL U2415 connected")

    def test_the_j155_test_list_and_a_failed_screen_read(self):
        j155 = [dev("auto", "Autoselect device"), dev("alsa/default:CARD=PCH", "HDA Intel PCH, ALC233 Analog"),
                dev("alsa/hdmi:CARD=PCH,DEV=0", "HDA Intel PCH, HDMI 0"), dev("alsa/hdmi:CARD=PCH,DEV=2", "HDA Intel PCH, HDMI 2"),
                dev("alsa/plughw:CARD=PCH,DEV=3", "HDA Intel PCH, HDMI 0"), dev("alsa/plughw:CARD=PCH,DEV=8", "HDA Intel PCH, HDMI 2")]
        r = hardware.sound_outputs(j155, [], None, "alsa/hdmi:CARD=PCH,DEV=2", "auto")
        self.assertEqual(pairs(r), [("alsa/default:CARD=PCH", "Analog jack"),
                                    ("alsa/plughw:CARD=PCH,DEV=3", "HDMI or DisplayPort 1"),
                                    ("alsa/hdmi:CARD=PCH,DEV=2", "HDMI or DisplayPort 3")])

    def test_pulseaudio_and_pipewire_outputs_and_two_cards_of_one_kind(self):
        devices = PC[:3] + [dev("pulse", "Default (pulse)"),
                            dev("pulse/alsa_output.pci-0000_00_1f.3.hdmi-stereo", "Built-in Audio Digital Stereo (HDMI)"),
                            dev("pipewire/alsa_output.usb-x", "USB Speaker"),
                            dev("alsa/plughw:CARD=Device,DEV=0", "USB Audio Device, USB Audio/Hardware device"),
                            dev("alsa/plughw:CARD=Device_1,DEV=0", "USB Audio Device, USB Audio/Hardware device")]
        labels = [o["label"] for o in hardware.sound_outputs(devices)["outputs"]]
        self.assertEqual(labels, ["Analog jack", "USB Audio Device (Device)", "USB Audio Device (Device_1)",
                                  "Built-in Audio Digital Stereo (HDMI), through PulseAudio", "USB Speaker, through PipeWire"])

    def test_two_outputs_of_one_name_on_one_card_are_told_apart(self):
        devices = [dev("alsa/plughw:CARD=PCH,DEV=0", "HDA Intel PCH, ALC892 Analog/Hardware device"),
                   dev("alsa/plughw:CARD=PCH,DEV=2", "HDA Intel PCH, ALC892 Alt Analog/Hardware device"),
                   dev("alsa/plughw:CARD=PCH,DEV=1", "HDA Intel PCH, ALC892 Digital/Hardware device")]
        self.assertEqual([o["label"] for o in hardware.sound_outputs(devices)["outputs"]],
                         ["Analog jack (ALC892 Analog)", "Analog jack (ALC892 Alt Analog)", "Digital out (S/PDIF)"])
        # nothing tells them apart (no PCM name): a number, so no two labels are the same
        same = [dev("alsa/plughw:CARD=X,DEV=0", "X"), dev("alsa/plughw:CARD=X,DEV=1", "X")]
        self.assertEqual([o["label"] for o in hardware.sound_outputs(same)["outputs"]], ["X", "X 2"])
        labels = [o["label"] for o in hardware.sound_outputs(PC + devices[:2], [], SCREENS)["outputs"]]
        self.assertEqual(len(labels), len(set(labels)))

    def test_a_cardless_alsa_output_with_a_description_is_kept(self):
        devices = PI4 + [dev("alsa/bluealsa", "Bluetooth Audio ALSA Backend/playback"), dev("alsa/room", "Room speakers"),
                         dev("alsa/lavrate", "Rate Converter Plugin Using Libav/FFmpeg Library"), dev("alsa/nodesc", "")]
        r = hardware.sound_outputs(devices, [], None)
        self.assertEqual(pairs(r)[3:], [("alsa/bluealsa", "Bluetooth Audio ALSA Backend"), ("alsa/room", "Room speakers")])
        r = hardware.sound_outputs(devices, [], None, "alsa/room")
        self.assertEqual(r["device_label"], "Room speakers")

    def test_no_backend_or_alsa_plugin_is_offered(self):
        junk = [dev(n, "x") for n in ("auto", "alsa", "jack", "sdl", "sndio", "oss", "openal", "pulse", "pipewire",
                                      "alsa/null", "alsa/default", "alsa/usbstream:CARD=Headphones", "null")]
        self.assertEqual(hardware.sound_outputs(junk)["outputs"], [])
        self.assertEqual(hardware.sound_outputs(None)["outputs"], [])

    def test_names_known_only_by_name(self):
        self.assertEqual(hardware.sound_name_label("alsa/sysdefault:CARD=vc4hdmi1"), "HDMI 2")
        self.assertEqual(hardware.sound_name_label("alsa/plughw:CARD=Headphones,DEV=0"), "Headphone jack")
        self.assertEqual(hardware.sound_name_label("alsa/hdmi:CARD=PCH,DEV=1"), "HDMI or DisplayPort 2")
        self.assertEqual(hardware.sound_name_label("alsa"), "ALSA's default")
        self.assertEqual(hardware.sound_name_label("weird/thing"), "weird/thing")


if __name__ == "__main__":
    unittest.main()
