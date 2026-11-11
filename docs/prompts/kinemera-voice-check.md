# Task: a voice check-in for the person who fell

When Kinemera thinks someone has fallen, the room should talk to them: ask if they're okay, listen for a short answer, and tell them help is coming. Whoever responds sees what they said on the alert screen. It's for the person on the floor, and it gives the responder information before they arrive.

**Keep it small and easy to test.** It's one new module plus small hooks into what already exists. Nothing in detection changes, and the alarm is never delayed.

**First:** read how the alert flow works (`edge/detector.py`, the alert parts of `dashboard/app.py` and `app.js`), tell me your plan, and wait for my OK.

## How it works

The hub (this laptop) is the "room speaker": it speaks with the laptop speaker and listens with its mic. Everything runs offline on the laptop; nothing is uploaded.

- **Speaking:** `pyttsx3` (uses the Windows voices, offline).
- **Listening:** `vosk` with the small English model, in **keyword mode** (a fixed word list, not free dictation). That is far more reliable for short answers, including from older voices.
- **Microphone:** `sounddevice`.
- **One background worker thread** with a queue does all speaking and listening, so it never blocks the app or the detector. It only listens *after* it has finished speaking, so it doesn't hear itself.

The flow:

1. **Possible fall starts:** "{Name}, are you okay? Say *okay*, or say *help*." Listen for about 8 seconds. If there's no answer, ask once more, then stop asking.
2. **What they said** is sorted into one of four results:
   - **Asked for help:** "help", "ambulance", "hurt", "pain".
   - **Says okay:** "okay", "fine", "yes".
   - **No answer.**
   - **Couldn't understand:** speech heard, but no keyword.
3. **What their answer does:** it **never changes the detection or the alarm**. "Okay" does not cancel anything; the sensors still decide if they got up. The answer is only added to the alert, live.
4. **Fall confirmed:** "I've told {who was alerted}. Help is coming." Then a short reassurance about every 30 seconds ("Help is on the way. Try to stay still.") until someone responds, at most 6 times.
5. **Someone taps I'm on it:** "{Responder} is on the way." Then it goes quiet.
6. **Recovered (they got up):** "Glad you're up. Take it easy." Then it stops.
7. **Quick messages from the responder:** two buttons on the alert screen, "On my way" and "Stay still, help is coming". The room speaker says them, and they appear in the event history.

## What people see

- **Alert screen:** a "They said" line that updates live:
  - "Asked for help, 10:42:05"
  - "Says okay, but still on the floor"
  - "No answer"
  - "Asking now…"

  It goes near the top, under the title, because it's the most useful information for whoever is going to them.
- **Events:** the check-in and quick messages appear in the event's step-by-step timeline. Store them on the event as a small JSON list (a new nullable column, so old events still load).
- **Settings > alert rules:** a "Voice check-in" switch, on by default: "When a fall is suspected, the room speaker asks if they're okay and tells them help is coming."
- **Devices:** a "Room speaker" row (speaker and mic working, or what's wrong).

## Easy to test

- **Command line:** `python -m edge.voice --test` speaks one line, listens once, and prints what it heard and how it was sorted.
- **Test alerts:** they run the voice check-in too, starting with "This is a test."
- **`--dev` only:** the alert screen gets three small buttons, "Simulate: Help / Okay / No answer", so I can test without speaking. They're hidden in normal mode.
- **If something is missing** (vosk isn't installed, the model isn't downloaded, or there's no mic): the app runs exactly as now, the switch shows why the feature isn't available, and the alert still works normally. Never crash.
- **The model:** tell me where to put it (for example `models/vosk/`) and add the download step to the README.

## Privacy

- The mic is only opened during a check-in, never otherwise.
- No audio is saved anywhere, only the result ("Asked for help") and the time.
- Say this in the README and in the setting's help text.

## Rules

- Don't run any git commands. Don't change `PHONE_URL`. Don't touch the detection logic, models, data or recordings.
- Keep changes small: one new module (`edge/voice.py`), plus hooks where the alert starts, is confirmed, is responded to, and recovers.
- English only for now.
- All text people see or hear is plain, short and calm, written for the end user.

## Testing

- Add tests for:
  - **the keyword sorting** (including "I'm not okay", which must count as help, not okay);
  - **the flow, with a fake speaker and listener:** what's said at each stage, that the reassurance stops on respond, and that nothing changes the detector's result;
  - **old events** still loading.
- Run `python tests/run_tests.py`.
- Live check in `--dev`: send a test alert and try each simulate button. Then do one real spoken "help" and one real "okay", and send me what the alert screen showed.

## When you're done, give me

1. What changed, by file.
2. Install steps (pip packages and the model download).
3. Every line the room speaker can say, in one list.
