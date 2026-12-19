<!-- SPDX-FileCopyrightText: 2026 NXLX.Systems and contributors
     SPDX-License-Identifier: Apache-2.0 -->
## 2026-12-19, the mapping's Delete and Remove ask first

- Projection mapping had two buttons that acted at once, against D50: a saved mapping's Delete and a surface's
  Remove. Both now ask in place with confirmRow, so the question waits 20 seconds like every delete and cancels if
  nobody answers.
- The saved mapping's name is taken when Delete is tapped, so a change of the list meanwhile deletes nothing else.
- The card's own follow-up while the show picture builds waits while a question is open, so the question is not wiped.
- The UI test checks both questions: Keep it keeps the saved mapping, and nothing is removed before the answer.
