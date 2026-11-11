# Task: catch a fall that starts in view and ends out of view

**What happens now:** I start falling in the heat view (my posture is clearly going down), I end up out of view, the motion sensor shows I'm not moving, and nothing is flagged.

**Likely causes (check these first, don't assume):**
- Out of view, a check only starts after a **hard impact** above the sensitivity threshold (`_check_pending` / `_fell` in `edge/detector.py`). A fall onto a mattress, or a slow collapse, may never reach it.
- The quick upright → lying rule ("posture drop") only runs when the AI model is off (`rules_enabled`). With the model on, a fall the model misses gets no second chance from the posture.
- The lying-still rule needs the person in view.

**Reproduce it first** as a scenario in `tests/test_detection.py` (fake clock, same style as the other cases), and confirm why it fails. **Then tell me your plan and wait for my OK.**

## What to add (code rules, not the AI model)

The model can't judge what it can't see, so this must work with the AI model on or off, from what both sensors already give.

**1. "Went down out of view": start a fall check.** All of these must be true:
- **Seen going down:** in the last few seconds before they left the view, the heat sensor saw them going from upright to low or lying, quickly. That means within `DROP_SEC` or similar, so a normal deliberate lie-down is too slow. Or the body's top and centre dropped fast. And it wasn't on a marked bed or sofa.
- **Then gone:** out of view for a short time in a row (named constant, so a flicker doesn't count) and not back.
- **The worn sensor agrees they're down:** the body turned over (the existing `TURNED_DEG` test against how it faced before), or it's slumped and still. No impact needed. If the phone sends nothing after they disappeared, treat that as agreeing; missing data never cancels an alert, as elsewhere.

Start the usual fall check, with a new trigger name such as `"went down out of view"`. The countdown, "Up and moving, out of view" and the alert stay as they are, so if they get up and walk off, it's logged as recovered.

**2. Not sure: raise a notice instead of staying silent.** If they were seen going down and then left the view, but the motion sensor can't tell (no clear turn), raise a wellbeing notice through the existing notice system. For example: "Lost sight of them as they were going down. Check on them." Situations:
- the drop was slower than a fall;
- the phone isn't being worn properly.

The notice ends by itself when they're back in view, or when someone marks it checked. It goes to the same people as other notices. **Don't raise it** if the motion sensor shows them upright and moving (they just bent down and walked off).

**Must not trigger:**
- walking out of view normally;
- bending down near the edge and walking off;
- sitting down on a chair out of view;
- a deliberate slow lie-down on a marked bed;
- a fall check or recording already running.

## Rules

- Don't change how existing triggers behave. All current tests must still pass.
- Don't run any git commands; don't change `PHONE_URL`; don't train or touch data or models.
- Only heat frames and the motion sensor. Nothing webcam-only. It must work with both heat sensors (posture and position come from the 32x24 model frame as now).
- Named constants with a short comment, like the ones at the top of `detector.py`.
- Text people see is written for the end user, in plain words.

## Testing

Add scenarios to `tests/test_detection.py` for:
- **Should trigger:**
  - a soft fall (no hard impact) that ends out of view → check starts, confirmed if they stay down;
  - the same, but they get up and walk off before the countdown ends → recovered;
  - going down out of view with the phone silent → check starts.
- **Should raise the notice:** a slow sink out of view with no clear turn → notice, no fall check.
- **Should do nothing:** walking out of view; bending near the edge and walking away; sitting on a chair out of view.

Run `python tests/run_tests.py` (use `SEED=1` and `SEED=2` too). Then try it live in dev mode: fall onto the mattress so you end up out of view, and check that it starts a check.

## When you're done, give me

1. Why it was missed before (what you found).
2. What changed, by file.
3. The new constants and why.
4. The new trigger name and notice text exactly as shown to users, so I can add them to my flowcharts.
