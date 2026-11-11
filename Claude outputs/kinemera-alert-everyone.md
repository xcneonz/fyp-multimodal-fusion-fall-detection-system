# Task: alert everyone at once and remove escalation

**New rule:** when a fall is confirmed, the alert goes to everyone responsible for the person at the same time:
- **Care centre:** all caregivers and the resident's family.
- **Home:** every family member, as now.

There is **no escalation** any more: no "caregivers first, family after 2 minutes", and no "alert family if nobody is on duty". Caregivers are always on duty in a deployed care centre. **On duty** stays, but only as an indicator of who is in charge, so the family knows whom to contact. It no longer decides who is alerted.

**Who can close an alert (respond or mark a false alarm):** caregivers in a care centre, and family members at home. Care centre family members **receive the full alert** (alarm sound, notification, replay, emergency contacts), plus who is on duty with a way to call them. They cannot close the alert. The alarm keeps repeating until someone who can close it does.

**Tell me your plan and wait for my OK before writing code.**

## What to change (check each one in the code first)

- **`edge/detector.py`:** remove the escalation path: `_escalate`, `check_escalation`, `HOME_REASON`, `escalated_at` / `escalate_reason` and the snapshot fields `escalated`, `escalate_in`, `escalate_after`. Keep the verification countdown, confirmation and `acknowledge` / `cancel` exactly as they are.
- **`dashboard/app.py`:**
  - remove the `check_escalation()` call and `_on_escalate`;
  - remove `escalate_after_sec` / `escalate_if_no_duty` from the settings keys and their validation;
  - in `on_ack` / `on_cancel`, keep the permission checks (`respond`, `false_alarm`).
- **`edge/db.py`:**
  - remove the two settings from the defaults;
  - keep the `escalated` column in the events table so old events still load, but stop writing to it;
  - if the Events page or the CSV export shows "escalated", show it only for old events, or drop it if that's simpler, and tell me which.
- **`edge/users.py`:** `family_centre` no longer needs `respond_escalated`. Remove it, and make sure nothing else depends on it.
- **Front end (`dashboard/static/app.js`, `dashboard/templates/index.html`):**
  - **Care centre family:** today they see a calm "the team is on it" view and get the alarm only when escalated. They must now get the full alarm screen with sound and notification. Instead of the respond and false alarm buttons, show who is on duty with a call button, and show live who is responding.
  - **Settings:** remove the "who gets alerted" / escalation options.
  - **Status bar:** remove any escalation countdown.
- **Other places:** update `README.md` (the "Who's alerted first" / "If nobody responds" rows, the permissions table, How detection works) and anything else that mentions escalation, such as the Getting started guide and the activity log wording.

## Rules

- Don't run any git commands. Don't change `PHONE_URL`. Don't touch data, recordings or models, and don't train.
- Existing databases must still open: old settings rows and old escalated events must not crash anything.
- Text people see is written for the end user, in plain words.
- Keep it small; no unrelated refactors.

## Testing

- **Update the tests that relied on escalation** (`tests/test_detection.py`, `tests/test_permissions.py`). Add tests for:
  - a confirmed fall in a care centre alerting the caregivers and the centre family at once;
  - a centre family member not being able to respond or cancel;
  - a caregiver closing the alert for everyone;
  - home unchanged.
- **Run** `python tests/run_tests.py`.
- **Live check:** in dev mode, sign in as a caregiver and a care centre family member in two browsers, send a test alert, and check that both get the alarm, that only the caregiver can close it, and that both see the outcome.

## When you're done, give me

1. What changed, by file.
2. What happens to old escalated events.
3. The exact text the care centre family now sees on the alert screen.
