# Task: change who is alerted, and when, after a confirmed fall

The current flow (on-duty caregivers first, then the family as the fallback when nobody responds or nobody is on duty) doesn't fit a real care centre. Change it to the flow below. **Read the current alert code first (`edge/detector.py`, the alert parts of `dashboard/app.py`, `dashboard/static/app.js`, `edge/users.py` CAPS), tell me your plan, and wait for my OK.**

## The new flow

**Care centre**

- **Who gets the alarm first:** the **caregivers on duty**. There are several caregivers in a centre, and the ones on duty are the ones monitoring. Off-duty caregivers are not alerted at first.
  - **Safety fallback:** if nobody is marked on duty (someone forgot the switch), alert **every caregiver** instead. Never route to the family because of the duty switch. This replaces `escalate_if_no_duty`.
- **Escalation, now to staff not family:** if no one responds within the escalation time (`escalate_after_sec`, keep the setting and its 30 s to 15 min range), alert **every caregiver in the centre**. The family is not alerted by escalation.
- **Responding happens in two steps:**
  1. **"Respond"** (as now). It stops the alarm for the other caregivers, and everyone sees who is responding.
  2. **Record the outcome:** once with the resident, the responder records **Real fall** or **False alarm**. "Mark as a false alarm" before responding stays possible, as now. The alert is closed when the outcome is recorded.
- **Family of the resident:**
  - **During the alert:** they get no alarm while the caregivers handle it.
  - **Real fall:** if the outcome is a real fall, they get an **urgent alert**: one alert sound and a notification, plus who is with the resident and a button to call the caregiver on duty. It isn't a repeating alarm, because they can't attend in person.
  - **False alarm:** nothing loud. It only appears in their care log and the incident history.

**Home** (unchanged apart from the outcome step)

- Every family member gets the alarm at once, as now.
- The responder uses the same two steps: respond, then record real fall or false alarm. Everyone in the home sees the outcome.

**Both:** the alarm keeps repeating until someone responds. The response time and the outcome are recorded for every event.

## What this likely touches (verify each)

- **`edge/detector.py`:**
  - escalation targets all caregivers instead of the family;
  - remove the no-duty escalation and `HOME_REASON` as an escalation;
  - add the outcome step (state after acknowledge, until the outcome), stored on the event;
  - keep the verification countdown and the detection logic untouched.
- **`edge/db.py`:**
  - new outcome field on events (real fall / false alarm), with old events still loading;
  - remove the `escalate_if_no_duty` default (old rows must not crash);
  - keep the `escalated` columns for old events.
- **`edge/users.py`:** `family_centre` loses `respond_escalated`; check nothing else relies on it.
- **`dashboard/app.py`:**
  - socket handlers for respond, outcome and false alarm, with the same permission checks as now;
  - send the urgent family alert when the outcome is a real fall in a care centre;
  - settings validation: drop `escalate_if_no_duty`, keep `escalate_after_sec`, labelled for staff ("Alert every caregiver if nobody responds within…").
- **`dashboard/static/app.js` and `index.html`:**
  - **Alarm screen:** after "Respond", show "Real fall" / "False alarm".
  - **Care centre family:** the new urgent alert screen.
  - **Settings:** update the escalation wording (it now reaches all caregivers, not the family).
  - **Remaining escalation text:** remove every "the family is alerted in…" message and the no-duty text.
  - **Events page:** show the outcome; old events still show what they had.
- **`README.md`:** the alerting table, the permissions table and How detection works.

## Rules

- Don't run any git commands. Don't change `PHONE_URL`. Don't touch data, recordings or models, and don't train.
- Existing databases must still open; old events and settings must not crash anything.
- Text people see is written for the end user, in plain words.
- Keep it small; no unrelated refactors.

## Testing

- **Update the tests that relied on family escalation** (`tests/test_detection.py`, `tests/test_permissions.py`). Add tests for:
  - on-duty caregivers alerted first;
  - nobody on duty → all caregivers (never the family);
  - no response in time → all caregivers;
  - respond, then outcome "real fall" → urgent family alert in a care centre;
  - outcome "false alarm" → no family alert;
  - a centre family member can't respond, record an outcome or cancel;
  - home: everyone alerted, and the outcome step works.
- **Run** `python tests/run_tests.py`.
- **Live check:** in dev mode, sign in with two caregivers (one on duty, one off) and a care centre family member in three browsers. Send a test alert and check each step above.

## When you're done, give me

1. What changed, by file.
2. How old events and settings are handled.
3. The exact text on the new screens: the outcome buttons, the family's urgent alert, the settings label.
