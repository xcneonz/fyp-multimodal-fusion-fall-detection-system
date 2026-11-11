# Task: a guided setup that checks every step, a Help page, and Ember the guide character

Setting up a kit at home should feel like someone is sitting next to you. Right now the "Getting started" checklist at the top of Home (`GUIDE` in `app.js`, `/api/getting-started`) ticks steps off, but it's a list you have to work through yourself. Turn it into a proper guided setup, add a Help page, and bring in **Ember**, a small guide character, to make the app easier to learn.

**First:** read the current guide, the sign-up flow (setup code, `/start`), Devices, Settings and `edge/thermal_features.py`. Then tell me your plan, with rough sketches of the setup screens, and wait for my OK.

## What I've already made (use these, don't remake them)

I've put these in the repo:
- **Video and clips (`dashboard/static/media/setup/`):**
  - `kinemera-home-setup.mp4`: the full setup video (1:53, narrated, captions built into the picture).
  - `clips/setup-00-box.mp4` … `clips/setup-09-test.mp4`, `setup-intro.mp4`, `setup-outro.mp4`: one short clip per step, 720p, each with its own narration line.
  - `posters/*.jpg`: a still for each clip.
- **PDFs (also in `dashboard/static/media/setup/`):**
  - `kinemera-home-quick-start.pdf`: a printable 3-page guide.
  - `kinemera-when-the-alarm-goes-off.pdf`: the one-page fridge sheet.
- **Ember (`dashboard/static/ember/`):** `ember-open.svg`, `ember-happy.svg`, `ember-blink.svg`, `ember-wide.svg`, `ember-look-right.svg`.

Ember is the warm square that dots the i in the Kinemera wordmark, come to life. Keep it exactly as drawn. Its moods are the five SVGs, and you can animate it with CSS:
- a slow bob;
- a blink every few seconds;
- a small hop when a step succeeds.

## 1. The guided setup (right after the main account is created at home)

When someone signs up a new home kit, take them straight into a full-screen setup, one step per screen. Each screen has:
- **The step's clip** (looping and muted by default, with a pause button and a sound button to hear the narration), plus the title and one or two plain sentences.
- **A live check**, using the real sensors, that shows what Kinemera sees right now and turns into a ✓ when the step is done. Ember reacts: it watches while waiting and hops when the step is done.
- **Buttons:** "Next" (enabled once done), "Skip for now" (where it's safe), and "Back".
- **Progress** ("Step 4 of 9"). Setup can be left at any point and resumed where they stopped, from Home or Help.

The steps and how each one is checked. Use what the code already has, and tell me if any check isn't possible:

| # | Step | Done when |
|---|---|---|
| 1 | Plug in the hub | Already true (they're on it). Show it as done with a short "Your hub is on" moment. |
| 2 | Scan the setup card | Already true (they just signed up). Same. |
| 3 | Put up the heat sensor | The heat sensor is sending real frames. Show the live heat view. |
| 4 | Check what it sees | "Walk to the middle of the room": someone is present and standing, and the body's `bbox` doesn't touch the top or bottom edge of the frame (whole body in view). If it's cut off, say which way to tilt the sensor. |
| 5 | Clip on the motion sensor | The worn sensor feels movement ("give it a gentle shake"). Show a live motion line. |
| 6 | Mark the bed and sofa | At least one zone is marked. Use the existing zone drawing, inline in the step, not by sending them to Devices. "No bed in view" is a valid way to skip. |
| 7 | Emergency details | The address is saved. Emergency number and health info are on the same screen, using the existing picks. |
| 8 | Invite the family | An invite has been made, using the existing invite sheet inline. Can be skipped. |
| 9 | Send a test alert | A test alert was sent and someone responded. |

**After step 9:** a short finish screen. Ember hops, the screen says "You're all set", and it offers the fridge sheet to print.

**Rules for the checks:**
- **No real sensor:** keep the rule that simulation never counts as connected for real users. The step says plainly that no sensor is connected yet.
- **Demo mode:** with `--dev` only, let the simulated sensors pass so I can demo the whole flow, and show a small "Simulated" tag on those steps.
- **No dead ends:** a check never blocks forever. After about 30 seconds without success, show the matching fix (the same advice as the Devices page) and a "Skip for now" option.

**Care centre:** the admin setting up a care centre gets the same flow, with the steps that make sense there:
- the hardware steps;
- emergency details;
- invite caregivers instead of family;
- choose the escalation time;
- the test alert.

**Keep the old checklist:** keep it as the compact view on Home for any unfinished steps, linking back into the guided setup.

**Motion sensor wording:** some text currently says the motion sensor is worn on the wrist:
- the `GUIDE` text in `app.js`;
- `landing.html` (the kit section and step 2);
- `landing.js` ("felt by the wristband").

The model, the training data, the README, the video and the PDF all have it **clipped at the waist**. Make every piece of text, and any drawing of the kit, say waist. For example: "Clipped at the waist, where it feels a fall most clearly. Small and light enough to forget it's there."

## 2. Help (in the account menu, for everyone)

A Help page with:
- **The setup video:** the full video with a poster frame, and the step clips as a list you can jump to.
- **The PDFs:** quick-start and fridge sheet, to download or print.
- **Reopen the guided setup:** for whoever can configure.
- **"What does this mean?":** short answers to the things people see:
  - the heat view;
  - fall check vs fall alert;
  - on duty;
  - wellbeing notices;
  - Real fall / False alarm;
  - "Simulation".

  Write them for the role reading them.
- **"Show tips again":** turns Ember's tips back on.

## 3. Ember across the app, without getting in the way

Ember is for learning. It never shows up when things are serious.

**Where Ember appears:**
- the guided setup and Help;
- empty states (no events yet, an empty care log, no people yet);
- **first-time tips:** the first time someone opens a page, one short tip about the most important thing on it, pointing at it. At most one tip on screen at a time. Each is dismissible and never shown again once dismissed. A tip is never shown during an alert;
- **a short welcome on first sign-in, for each role:** 3 cards at most, showing what this person will see and do. A caregiver's welcome is different from a family member's.

**Where Ember never appears:** the fall alert, the alarm screen, Respond, or any screen while an alert is open. Also not on the landing page hero (it can appear in the landing setup section).

**How Ember talks:**
- first person, short and warm, plain words;
- no jokes about falls, no exclamation marks in anything serious;
- it explains *what* and *why*, never how the system is built.

**Who sees the tips:**
- **home families:** on by default;
- **caregivers and admins:** on for their first week, then off;
- **anyone:** can turn them off in Settings > Your details, and back on from Help.

**Accessibility:** Ember is decorative (`aria-hidden`), and the words carry the meaning. Respect `prefers-reduced-motion`: no bob or hop.

## Rules

- Don't run any git commands. Don't change `PHONE_URL`. Don't touch detection, alert logic, data, recordings or models.
- Don't change the media files or the Ember SVGs. Ask me if you need a new clip or a new mood.
- All text is for the person using the product, never developer notes.
- Keep to the current design language. No new libraries.

## Testing

- Run `python tests/run_tests.py`. Add tests for:
  - the setup progress (saved, resumed, skipped steps);
  - the new check endpoints;
  - the rule that Ember's tips never render while an alert is open.
- In `--dev`, reset a home kit (`python -m edge.kit reset`) and go through the whole setup on a phone-sized window. Send me screenshots of every step, the finish screen, Help, and one first-time tip.

## When you're done, give me

1. What changed, by file.
2. How each step is checked, and which ones you couldn't check for real.
3. Every piece of text Ember says, in one list, so I can read it all at once.
