# Task: full system check, fix what's broken, remove dead code

Go through the whole of Kinemera as if you were about to hand it to a real care centre and a real family tomorrow. Check that every flow makes sense, that the logic is consistent everywhere, that nothing is broken or half-finished, and that there's no dead or unused code left. Then fix it.

**Work in two phases:**
1. **Audit first, change nothing.** Send me a findings list, then wait for my OK.
2. **Fix** what I approve, in small batches, re-testing after each.

## Phase 1: the audit

### A. Walk through it like a real user

Use Playwright to actually use the app, not just read the code. Do this for **both setups (care centre and home)** and **every role**:
- Care centre: admin, caregiver on duty, caregiver off duty, family.
- Home: main account, family member.

For each, go through:
- **Getting in:**
  - front page, sign in, wrong password, lockout after 5 tries, account turned off;
  - temporary password (must change first), forgot password and reset link (valid, used, expired), sign out, session expired;
  - opening the app in two tabs.
- **Joining:**
  - setup code on a new hub, wrong or used setup code;
  - invite link and short code (valid, used, expired, cancelled);
  - "I have my own Kinemera kit", and adding a home kit from a care centre.
- **Every page** the role can see. Also try opening every page and API route the role **shouldn't** see, by typing the URL directly. It must be refused cleanly, never half-shown.
- **The full alert flow:**
  - possible fall, then the countdown;
  - recovered, vs confirmed;
  - who gets the alarm (on duty, nobody on duty, escalation after the set time);
  - I'm on it, then Real fall / False alarm;
  - the care centre family's urgent alert after a real fall;
  - what every other screen shows at each moment;
  - test alerts.
- **Everything else:**
  - wellbeing notices (raised, ended by themselves, marked as checked);
  - check-in requests and replies, care log notes;
  - events: replays, filters, CSV export;
  - beds and sofas, settings (every field, including invalid values);
  - devices (sensor missing, simulated, switching heat sensors);
  - people (add, edit, turn off, reset password, invites), the activity log.
- **Sizes and themes:** desktop (1440) and phone (390), light and dark, keyboard only.

Collect, for every screen and action:
- console errors;
- failed network requests (4xx/5xx);
- server errors in the terminal;
- anything that looks wrong.

### B. Check the logic is consistent everywhere

The same rule must hold in the backend, the frontend, the README and every piece of text. Check and list every mismatch:
- **Permissions:** what `edge/users.py` CAPS allow vs what the UI shows vs what the routes and socket handlers actually check. A button that shows but fails, or an action the server allows but the UI hides, is a bug.
- **Alert flow:**
  - on duty first, all caregivers if nobody is on duty or nobody responds;
  - never the family by escalation;
  - the outcome step;
  - the urgent family alert only for a real fall.

  Look for any leftover text or code from older versions ("the family is alerted in…", `escalate_if_no_duty`, `respond_escalated`).
- **Names of things:** the same action keeps the same name everywhere: the button, the toast, the activity log, the events timeline and the README ("I'm on it" vs "Respond", "False alarm", "Mark as checked", sensor names).
- **The motion sensor:** worn at the **waist** everywhere (some text says wrist, which is wrong).
- **Simulation is never shown as "connected"**, for any role, anywhere.
- **Settings:** each one actually changes what it says it changes. Defaults in `edge/db.py` match the defaults the UI shows, and the validation ranges match the choices offered.
- **Times and counts:** wellbeing hours (7–22), countdowns, escalation time, invite expiry (7 days), reset link (30 min), lockout. These match between the code and the text people see.
- **Live updates:** after any change (alert, notice, setting, person), every open screen that should update does update, and screens that shouldn't see it don't get it (check the Socket.IO rooms per role and per place).
- **Care centre vs home kits:** nothing from one place leaks into another (`home_id` on every query, event, notice, invite and log line).
- **README:** every statement is still true for the current code.

### C. Layout and polish

- **Visual problems:** uneven spacing, misaligned items, text that wraps badly, long names breaking layouts, overflowing tables on a phone.
- **States:** empty, loading and error states that are missing or vague; buttons with no feedback; anything that jumps.
- **Accessibility:** focus that gets lost after dialogs; contrast; touch targets under 44 px; icon buttons without labels.
- **Developer leftovers in text people see:** internal names, file names, "TODO", "demo", "placeholder", technical numbers that don't help the user.

### D. Dead and unused code

Find, with evidence (search for every reference, not a guess):
- **Python:** functions, classes, routes, config keys and imports nothing uses.
- **JS:** functions, event handlers for elements that no longer exist, `$("id")` lookups of IDs that aren't in any template.
- **CSS:** selectors that match nothing in any template or in JS-built HTML.
- **Templates, static files and icons:** anything nothing references.
- **Settings keys:** stored but never read, or read but never stored.
- **Leftovers:** commented-out blocks, old feature flags, and duplicated helpers that do the same thing.

**Don't count these as dead. They're for features that aren't built yet:**
- `dashboard/static/media/setup/`
- `dashboard/static/ember/`
- `docs/` (including `docs/prompts/` and `docs/setup-guide-source/`)
- everything under `data/` and `models/`

**Database columns:** keep them even if unused, so old databases still open. Just list them.

### The findings list

Group it by area. For each finding give:
- **Severity:**
  - **Broken:** doesn't work or shows an error.
  - **Wrong:** works, but the logic or the text is wrong.
  - **Rough:** layout or polish.
  - **Dead:** unused code.
- **Where:** file and line, or screen.
- **What happens vs what should happen.**
- **The fix** you propose.

Include screenshots for layout findings. Put the Broken and Wrong ones first.

## Phase 2: fixing (after my OK)

- **Order:** Broken, then Wrong, then Rough, then Dead. Re-run the tests after each batch.
- **Fix the cause, not the symptom.** If the same bug exists in several places, fix it once in a shared helper.
- **Behaviour changes:** fixes must not change how anything is supposed to work. If a fix needs a behaviour change, or you're not sure what the right behaviour is, ask me instead of guessing.
- **Removing dead code:**
  - Delete unused code inside files.
  - **Don't delete whole files.** Move them into `_unused/` (same folder structure) and list them, so I can delete them myself.
  - After removing anything, run the tests and the full Playwright walkthrough again to prove nothing depended on it.
- **Tests:** add a test for every Broken or Wrong bug you fix, so it can't come back.

## Rules

- Don't run any git commands. Don't change `PHONE_URL`.
- Don't touch the detection logic, the AI model, training code, recordings or data. Only report problems there.
- No new libraries. No redesigns. Keep the current look, wording style and layout. This is about making it correct and clean.
- Existing databases must still open; old events, settings and accounts must still load.
- Text people see stays written for the end user, in plain words.

## When you're done, give me

1. The findings list with each item marked fixed, skipped (and why), or "needs your decision".
2. What changed, by file.
3. Everything moved to `_unused/`, and the code you deleted from inside files, as a short list.
4. Test results before and after, plus the final Playwright walkthrough with no console errors and no failed requests.
5. Anything you noticed in the detection or model code that I should look at, without changing it.
