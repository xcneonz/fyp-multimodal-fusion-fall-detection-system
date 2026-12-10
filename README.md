# Kinemera: thermal + IMU fall detection

Final Year Project. A wall-mounted low-resolution thermal sensor (32x24, modelled on the MLX90640; simulated from the
webcam) and a motion sensor clipped at the waist (a phone running Phyphox: accelerometer + gyroscope) are fused to
detect falls. Everything runs on the laptop; nothing is uploaded.

## Run the dashboard

    pip install -r requirements.txt
    python -m dashboard.app

Open http://127.0.0.1:5000. You land on the **front page** (what Kinemera is, plus Sign in / Join with an invite).
Already signed in on this device? It says so and offers **Continue**; it never jumps straight into someone's account.
Have Phyphox open on the phone with remote access on, and `PHONE_URL` in `config.py` set to the address it shows.

There is no thermal hardware: both thermal sensors are simulated from the **webcam**. Each webcam image is used to find
the body, turned into a heat map, then discarded. Point the laptop at the room (not your face at the desk), about
2.5–3 m away, so it sees you standing, sitting and lying down, like a wall-mounted sensor would.

Admins, caregivers and the home's main account switch between the **32×24** and **80×62** thermal sensors from the Home heat view or Devices
(a sharper picture; the model and the detector still get 32x24). The app names them as sensors. How they're
simulated, and what the simulation can't copy: `docs/thermal-simulation.md`. `THERMAL_SOURCE` in `config.py` only
sets the starting choice. To test without the phone: `set MOCK_IMU=1` (Windows) before running.

## Developer tools
A normal start shows Kinemera the way a family or a care centre would use it. For the project work, start with

    python -m dashboard.app --dev

to add the **Record** page (training data), the **AI model** page and "Teach the model" on events, for the admin only.

## Setting up, and how people join
Kinemera is used one of two ways, fixed when it's installed:

| | At home | Care centre |
|---|---|---|
| How it's set up | A family member opens Kinemera on a new hub, types the hub's **setup code**, and signs up. They become the **main account**. | The installer types the setup code and makes the centre's **admin** account ("Setting up for a care centre?" on the front page), or runs `python -m edge.users create-admin <username>` on the hub itself (prints a temporary password). |
| Who's alerted first | **everyone at once** (no care team to wait for) | the caregivers **on duty** (off duty means not at the centre); **every caregiver** if nobody is on duty |
| If nobody responds | | **every caregiver** is alerted, after 2 min (30 s to 15 min in Settings). Never the family. |
| After someone responds | they record **real fall** or **false alarm**; everyone sees it | they record **real fall** or **false alarm**. A real fall gives the family an **urgent alert** (one sound, a notification, who's with them, a call button); a false alarm only goes in their care log and incident history |

**The setup code: only someone with the kit can sign up.** Every hub has a label with its kit ID and an 8-digit
setup code (`1234-5678`), made the first time the hub starts and kept in `data/kit.json`. A new hub can only be signed
up with that code, so someone who merely reaches it over the Wi-Fi can't claim it, and guessing is blocked after 10
wrong codes in 10 minutes (shared with invite codes). A new hub prints its code when it starts, like reading the label:

    python -m edge.kit                 the label: kit ID and setup code
    python -m edge.kit reset           make this hub new again (for a new home). Accounts, events, settings and
                                       replays move to data/backups/, nothing is deleted. Stop Kinemera first.

`/start?code=12345678` fills the code in, which is what the QR code on the card in the box opens.

**Sign up, on a hub that's already set up**, offers the two real ways in:
- *Family of someone here* join with the invite the care team (or whoever set it up at home) sends them.
- *I have my own Kinemera kit*: for someone you look after at home, with no care centre involved. You type the setup
  code from your hub's label and Kinemera finds that hub nearby and takes you to it: straight to sign-up if it's new,
  or to its invite page if someone in the family already set it up. Each kit is signed up once, on its own hub.

**Families with their own kit, inside a care centre's Kinemera** (`edge/homes.py`). On a care centre's hub the admin
opens Users > **Families with their own kit** > **Add a home kit**: the kit gets an ID and a setup code (its label),
with a QR code, a link and a WhatsApp message to send the family. The family opens the link (or types the code at
Sign up > I have my own Kinemera kit) and signs up as that home's **main account**, on the same address as everyone
else. From then on the home is theirs: its own person, room, emergency details, beds and sofas, wellbeing checks,
events, replays and family, who they invite themselves, and everyone in it is alerted at once with no care team.
The admin sees each home and its accounts (and can turn one off or reset its password), never what happens there;
the home never sees the centre's users, events or replays. Every event, notice, activity minute, invite, account
and activity-log line is stored with its place (`home_id`, NULL for the centre).

This hub has one set of sensors, so they watch one place at a time: **Devices > Kinemera hub > The sensors are
watching** (admin). The place they watch is live; every other place shows **Not connected** ("Your Kinemera hub
isn't sending anything yet"), and its alerts, test alerts and replays only reach that place's users. The sensors
can't be moved during an alert. An unused kit can be removed; a signed-up one is turned off account by account.

`python -m dashboard.app --site NAME` still runs a completely separate installation (own folder, own port), and
prints a link with its setup code filled in (`--open` opens it).

**The guided setup** (`edge/guide.py`, `dashboard/static/guide.js`). Signing up (at home or for a care centre) opens a
full-screen setup, one step at a time, each with its clip and a live check on the hub's own sensors: what's in the box, plug in the hub,
the setup card, put up the thermal sensor, check what it sees (head to feet in view), clip on the motion sensor (a
gentle shake), mark the bed and sofa, the emergency details, invite the family (or the caregivers, and choose when
every caregiver is alerted), then a test alert answered with "I'm on it". Steps can be skipped and finished later;
what's left waits on Home as a short list, and the setup is back any time from the account menu (Guided setup) or
Help. Steps done another way (an address typed in Settings, an invite sent from Users) tick themselves off. Each step
links to the whole video, which is in Help with every step's clip.

**The heat view at home.** At home the family are the ones who go and check, so everyone in a home sees the live heat
view on Home (the `heat_view` permission). In a care centre it's the admin's and caregivers'; a centre's family doesn't.
`GET /api/guide/setup`, `/api/guide/check/<step>`. Ember, the guide, also points out the most important thing on each
page the first time it's opened (Settings > Your details > Tips from Ember), never while an alert is open.

**Users join with an invite**, not a password typed in for them. Tap **Invite** (Users page, or Care log for caregivers):
you get a QR code, a link and a short code like `HXZG-JN6K` to send by WhatsApp. The person opens it on their phone, sees
who invited them and who they'll be helping look after, and picks their own username and password.

- An invite works **once**, expires after **7 days**, can be cancelled, and gives exactly the role it was made for.
- Nobody can join a hub that's set up without an invite (otherwise a stranger could watch someone live). Signing up
  only happens on a new hub, with its setup code.
- Guessing codes is blocked after 10 wrong tries in 10 minutes (31^8 possible codes).
- The phone must be on the **same Wi-Fi** as this laptop (the link uses the laptop's Wi-Fi address automatically).
- **Add account** still works for someone without a phone: you choose the username and give them a temporary password.
- An invite must say who it's for (so each one in the list is recognisable); the relationship is one tap.

**Forgot your password.** Everyone who makes their own account (sign-up, joining with an invite) gives an email, used
for nothing else; others can add one under Settings > Your details. **Forgot password?** on the sign-in page emails a
link that works once, for 30 minutes (only a hash of it is stored, in the `resets` table), and the answer is the same
whether or not the account exists. Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` (and `MAIL_FROM`) to
send real email, e.g. Gmail with an app password. Without them nothing leaves the hub: the email is saved in
`data/outbox/` and its link printed in the terminal Kinemera runs in. No email on the account? The admin, or the
home's main account, resets it from Users (a temporary password). A device can ask for 10 reset links in 10 minutes,
counted apart from wrong codes, so asking never blocks joining with an invite.

**Pick, don't type** (`dashboard/static/picks.js`). Fields with a few usual answers are one tap: the relationship
(Daughter, Son, Granddaughter...; Nurse, Care assistant, Doctor for caregivers), the room at home, the emergency number
(999, 112), and common health information (Diabetic, Dementia, Uses a walking aid...), each with **Other** to type.

**Test data is never "connected".** When the motion readings are test data (`MOCK_IMU=1`), Home, the top bar and
Devices say so in plain words ("Test data, no sensor connected", "Motion test data"), for every account, and the
guided setup's motion step doesn't pass on them (with `--dev` it does, marked "Test data"). The app never says
"simulated": the thermal sensors are the product's sensors there.

## Who can do what
Permissions are decided in one place, `CAPS` in `edge/users.py`. Every route says which capability it needs
(`@allow("configure")`), every socket action checks one, and the page only shows what the account can use.

| | Admin (centre) | Caregiver (centre) | Family (centre) | Family (home) | Main account (home) |
|---|---|---|---|---|---|
| Home screen | live heat view | live heat view | calm view: how they're doing, care team | calm view | calm view |
| Fall alert | sees it, **doesn't respond** (no alarm) | on duty (or once every caregiver is alerted): full-screen alarm, responds or marks a false alarm, then records real fall / false alarm | no alarm while the care team handles it; **urgent alert** if a caregiver records a real fall | alarm, responds or false alarm, records the outcome | alarm, responds or false alarm, records the outcome |
| Care log | | check-ins, notes, answers requests | reads, **asks for a check-in** | | |
| Incidents | review, export | review, add notes | review | review | review, export |
| On duty switch | | yes | | | |
| Users, invites | yes (any role) | invites family | | | yes (family) |
| Room and alert settings, beds and sofas, devices, test alert | yes | yes | | | yes |
| Who gets alerted, emergency details | yes | | | | yes |
| Activity log | yes | | | | |
| Record, AI model (only with `--dev`) | yes | | | | |

The alarm sound is a setting per device (Settings > This device), so a phone in a pocket and the nurses' station screen can differ.

Security: passwords are stored as salted hashes (scrypt), 5 wrong passwords locks an account for 5 minutes, invites are
single-use and expire, accounts made for someone get a temporary password that must be changed at first sign-in, turning
an account off signs it out at once (a screen left open loses its live connection too), changing a password signs out
other devices, "Keep me signed in" is off unless ticked,
and every request that changes something is checked against cross-site requests. There's always at least one account
that can manage users. Forgot a password? `python -m edge.users reset <username>` prints a temporary one.

**Phones on the same Wi-Fi** (family, caregivers): start with `set DASHBOARD_HOST=0.0.0.0`
(Windows) before `python -m dashboard.app`; it prints the link to open on the phone.

## Pages
- **Home**: status, live thermal view (heat or 3D), rewind the last 60 s, motion traces, today's activity, latest events.
  During a fall check and after the alarm, a live "Right now" line says what the sensors see (on the floor, not
  moving / moving / back on their feet), so whoever responds knows if they're still down.
- **Events**: the last 7 days at a glance (falls, false alarms, typical time from the fall to "I'm on it", wellbeing
  alerts), then every possible fall with a replay of its clip (heat + phone motion, slow motion), what happened step by
  step, and "Teach the model": save the clip as a labelled training example. Filter, export CSV.
- **Record**: record labelled training trials, synced, in the training format
- **Devices**: what each sensor is sending, with fixes when something is wrong; the hub's kit ID; and **Beds and sofas**:
  drag across the heat view to mark where they lie down to rest (see How detection works)
- **Care log**: check-ins, notes, family check-in requests, alerts and wellbeing alerts on one timeline
- **Users** (admin, or the main account at home): invites, roles, reset passwords, turn accounts off; activity log
  (admin), which also notes when monitoring was down for more than a minute, and when it came back
- **Settings**: room, person's name, the countdown before the alarm, sensitivity, **Wellbeing checks**, who gets alerted, **In an emergency**
  (emergency number, where to send help, health information, their doctor), test alert; for everyone: this device's
  alarm sound, your details and password

**The alarm screen** gives whoever responds everything they need: I'm on it / false alarm first, then a one-tap call
to emergency services (999 by default), the people to call, and, folded away, *For the ambulance*: who, where, health
information and doctor. The address and health details are only sent to accounts that respond or look after the
person, never in the live status every screen gets, and they aren't copied into the activity log. Every device of an
account that responds to alerts or looks after the devices also gets a notification if nothing has been watched for
2 minutes.

**The activity log** uses the page's own words: the buttons' names ("I'm on it", "Marked as a false alarm", "Marked as
checked") and the settings' names ("Countdown before the alarm: 10 s"), never internal keys.

## Wellbeing checks
Gentle alerts for things that aren't a fall (`edge/wellbeing.py`, Settings > Wellbeing checks). They go to the same
people as a fall, as a notification and a card on Home with **Mark as checked**, without the alarm sound:
- **No movement** (default 3 hours, or 2 / 4 / off): between 7 am and 10 pm, when they're in the thermal sensor's view but
  haven't moved for that long, like someone slumped in a chair. Out of view counts as moving (they went somewhere), so an
  empty room never raises one, and a nap on a marked bed doesn't either.
- **Out of bed at night** (off by default, or 10 / 20 / 30 minutes): between 10 pm and 7 am, when they got up from a
  marked bed (a zone on the Devices page with "bed" in its name) and haven't gone back after that long.
Each ends by itself when they move or go back to bed, or when someone marks it checked; both are written to the
activity log and counted in the Events page's weekly summary. Stored in the `notices` table of `data/events.db`.

## Voice check-in
When a fall is suspected, the room speaker (the hub's own speaker and microphone) asks if they're okay, listens for a
short answer, and tells them help is coming (`edge/voice.py`, Settings > Fall alerts > Voice check-in, on by default).
**It never changes the detection or the alarm**: "okay" cancels nothing, the sensors still decide. What they said
is only added to the alert, live, as a "They said" line under the title (Asked for help, 10:42:05 / Says okay, but
still on the floor / No answer / Asking now…), for whoever is going to them, and to the event's history.

1. Possible fall: "{Name}, are you okay? Say okay, or say help." It listens for 8 seconds, asks once more if it heard
   nothing it understood, then stops asking. Test alerts start with "This is a test."
2. The answer is sorted from a fixed word list (vosk in keyword mode, far more reliable for short answers than
   dictation): **help** (help, ambulance, hurt, pain, no, "not okay"), **okay** (okay, fine, yes), **no answer**, or
   **couldn't make out the answer** (speech, but none of the words). When in doubt it's help.
3. Fall confirmed: "I've told {the caregivers on duty / every caregiver / the family}. Help is coming.", then "Help is
   on the way. Try to stay still." every 30 s, 6 times at most, until someone says "I'm on it".
4. "I'm on it": "{Responder} is on the way.", then it goes quiet. They got up: "Glad you're up. Take it easy."
5. Quick messages: whoever the alarm rings for (and then whoever said "I'm on it") has **On my way** and **Stay still,
   help is coming** on the alert screen; the room speaker says them ("Lim says: I'm on my way."), and they're in the
   event's history and the activity log.

One background worker does all the speaking and listening, and only listens after it has finished speaking, so it
never blocks the hub, never hears itself, and the alarm is never delayed. **Privacy:** the microphone is only opened
while it listens for an answer, never otherwise, and no audio is kept anywhere, only the result and its time (the
`voice` column of the event, a small JSON list; older events load with an empty one).

**Install** (offline once installed, nothing is uploaded):

    pip install pyttsx3 vosk sounddevice

then download the small English model (40 MB) from https://alphacephei.com/vosk/models
(`vosk-model-small-en-us-0.15.zip`) and unzip it into `models/vosk/`, so it ends up as
`models/vosk/vosk-model-small-en-us-0.15/`. Without any of these (or without a microphone), Kinemera runs exactly as
before: the switch in Settings and Devices > Room speaker say what's missing, and alerts work as normal.

    python -m edge.voice --test        speaks one line, listens once, prints what it heard and how it was sorted

With `--dev`, the alert screen also gets **Simulate: Help / Okay / No answer**, to try it without speaking.

## Phone alerts

A confirmed fall reaches phones with the screen locked and the browser closed, through the free **ntfy** app
(Android and iPhone). Each user turns it on in **Settings > Phone alerts**: they get a private code, subscribe to it
in ntfy, and press **Send a test**. The hub posts each alert to the ntfy server (`https://ntfy.sh` by default, or
your own with `NTFY_SERVER`), and ntfy delivers it to every phone subscribed to that code.

| What happened | Who is told | Priority |
|---|---|---|
| Fall confirmed (care centre) | Caregivers on duty | Highest, repeated each minute until someone responds (up to 10 min) |
| Nobody responded in time, or nobody on duty | Every caregiver | Highest |
| Fall confirmed (home) | Every family member of that home | Highest |
| Someone responded, or marked a false alarm | Everyone else who was alerted | Normal |
| Real fall recorded (care centre) | The resident's family | High |
| Check-in requested | Caregivers on duty (every caregiver if nobody is) | Normal |
| Check-in answered | The family member who asked | Normal |
| A sensor offline for a minute | The admin, or the main account at home (at most every 30 min) | Normal |

Alerts say what happened, who and where, nothing else: no health details, no thermal picture, and not the text of a
check-in. Tapping one opens Kinemera at the right page when the phone can reach the hub (start it with
`DASHBOARD_HOST=0.0.0.0`). Every alert sent is listed on the event in Events. The hub needs an internet connection
for phone alerts; everything else keeps working without one.

## Event clips
Every possible fall saves `data/clips/event_<id>.npz`: 10 s before it started and 6 s after
(same keys as a recording: thermal_ts, thermal_data, acc_ts, acc_data, gyr_ts, gyr_data).
Saving a clip from the Events page writes a normal trial into `data/raw/`, so real false
alarms become training data for the model.

## How detection works
1. **Trigger**, any of:
   - the trained model is confident it's a fall for about a second **and** the sensors agree (a jolt, or the
     thermal sensor sees the person low or on the floor, and not clearly standing). The person must have been in the heat
     view in the last 4 s, so a fall that *ends* out of view still counts, while an empty room can't start one.
   - **out of the thermal sensor's view** (fell behind the bed, in the doorway, in another room): the worn motion sensor
     is the only witness, so a hard impact counts on its own when the body also ends up lying (the sensor turned
     over by 50° or more), or slumped and still after a very hard one. Running, jumping or bumping into something
     leave the body upright, so they don't. This runs with the AI model in charge too: the model can't judge a fall
     it can't see.
   - a hard impact, then the heat view shows them down on the floor: both sensors agree on their own, so this starts
     a check even if the model missed it.
   - lying still on the floor for 30 s (slow collapses have no hard impact). With the model in charge this runs once
     beds and sofas are marked on the Devices page, because without them a nap on the sofa looks the same.
     Lying on a marked bed or sofa is resting, never a fall (and the AI can't start a check there either).
   - with no trained model, simple rules: a hard impact, a quick drop from upright to lying, or lying still.
   Posture must hold ~1 s to count, and there's a 15 s pause after each check, so one odd frame can't start alarms.
2. **Countdown**, 3 s by default (10 s, 30 s or 1 minute in Settings): if the thermal sensor sees them back on their feet,
   or (out of view) the motion sensor feels them upright and moving again, no alarm. Movement only counts from a
   second after the fall, so the impact itself is never mistaken for getting up. Short is safe because a check only
   starts when the sensors agree, and the hub keeps watching after the alarm.
3. **Confirmed**: red alert, repeating sound, desktop notification, until someone responds. The alarm screen keeps
   saying what the sensors see right now (still on the floor, moving, back on their feet). In a care centre it rings
   for the caregivers on duty, or every caregiver if nobody is on duty; if no one responds in time
   (`escalate_after_sec`), it rings for every caregiver. The family is never brought in by escalation.
4. **Responding**: "I'm on it" stops the alarm for everyone and shows who is responding; the response time is saved.
   No new check starts while someone is with them, for up to 10 minutes (`RESPONDING_MAX_SEC`).
5. **What happened**: the responder records **Real fall** or **False alarm**, which closes the alert (if the 10 minutes
   ran out first, the buttons stay on their screen). In a care centre, a real fall sends the family an urgent alert.
If the phone goes silent after an impact, the fall is confirmed anyway. Missing data never cancels an alert.

The countdown is a setting per hub: one that was set up before keeps the countdown it had (pick 3 seconds in
Settings for the new default).

## Project layout
    config.py           all settings in one place
    capture/            sensors: thermal sources, Phyphox client
    preprocessing/      align, window, normalise, split -> data/processed
    model/              the three models (models.py), training + comparison (compare.py), first version in legacy/
    edge/               detector, activity tracker, event clips, recorder, thermal posture features, SQLite storage,
                        users.py (accounts, care log, activity log), kit.py (the hub's label and setup code),
                        homes.py (home kits), wellbeing.py (wellbeing checks), guide.py (guided setup, tips),
                        mailer.py (password-reset email), voice.py (the voice check-in)
    models/vosk/        the voice check-in's speech model (downloaded, not in the repository)
    dashboard/          Flask + Socket.IO web dashboard, auth.py (sign-in and role checks)
    data/               recordings, processed sets, events.db (created when you run things)

## Training and comparing models
    python -m preprocessing.import_external <folder> --name friend_v1   # convert someone else's dataset (once)
    python -m preprocessing.build_dataset --external all                 # windows + train/val/test split
    python -m model.compare                                              # train + test all three models

- `import_external` reads folder-per-trial datasets (the format in `docs/fall-dataset-spec.html`, or the
  first synthetic sample), maps their labels to ours and warns about wrong units, frame rates or clocks.
  Converted trials go to `data/external/<name>/`.
- `build_dataset` splits by **person** whenever trials have participant IDs, so the test set is people the
  model never trained on. Synthetic data never goes into the test set once real recordings exist.
- `compare` trains a Random Forest (hand-made features), the CNN+LSTM fusion model and a 3D-CNN fusion model
  on the same split and writes `model/artifacts/comparison/`: a results table (`comparison.md/.csv`),
  a chart and a confusion matrix per model. Fall vs not-a-fall is scored the way the dashboard will
  use it: fall probability = sum of the four fall activities, alert above 0.5.
- **Phone off.** Each model is also tested with the phone signal removed (the phone disconnects in real
  life). Training adds copies of 30% of the windows with the phone blanked, so the models learn to cope.
  Without that, the Random Forest called every still window a fall whenever the phone was off.
- **Out of view.** Each model is also tested with the person erased from the heat frames (the room stays as it was,
  radiator and all), as when someone falls behind furniture. Training adds copies of 30% of the windows where the
  person leaves the view part-way through, or is out of it the whole time, labels unchanged.
- **Varied copies (arch 2, the default).** The networks are also trained on copies made fresh every epoch: the room
  mirrored left to right, a little sensor noise, the waist sensor tilted up to 20 degrees, its readings scaled by up to
  10% and shifted by up to 50 ms. With batch normalisation, dropout and a learning rate that halves when the validation
  people stop improving, this keeps the networks from memorising the training people. `--arch 1` trains the original
  networks the original way; models trained either way load in the dashboard (`arch` in each model's `meta.json`).
- The model the dashboard picks is the one with the best fall F1 averaged over as recorded, phone off and out of view,
  **on the validation people**. The test people are only used to report, so their numbers stay an honest estimate.
- `python -m model.compare --out some/folder` trains into another folder, to try something without touching the
  models the dashboard uses.

## The AI model in the dashboard
After `python -m model.compare`, the dashboard loads the best model by itself (or the one picked on the
**AI model** page) and runs it every half second on the last second of heat frames + IMU.

- **Home** shows what the AI sees (13 activities plus standing) and its fall probability.
- **A fall check starts** when the AI is above the threshold (default 60%, set on the AI model page) for
  about a second **and** the sensors agree: the phone felt a real jolt, or the thermal view shows the
  person low or on the floor. The AI alone can't raise an alarm. Then the usual "did they get up?"
  verification runs before anyone is alerted.
- **AI model page** (admin): live fall probability and per-activity bars, the threshold,
  AI vs the old rules, the three trained models with their test scores, confusion matrices,
  and per-activity results. Admin can switch the active model.
- No trained model on the laptop yet? The dashboard falls back to the old rules automatically.

Labelling: datasets that come with action start/end times are labelled second by second (before the
action = "standing", during = the activity, after = the activity if the person stays down, else standing).
Thermal frames have the room temperature subtracted before the model sees them, so it works the same in
warm and cold rooms.

## Recording training data
Use the **Record** page in the dashboard (protocol and safety notes in `capture/README.md`).
Every trial is tagged with the thermal sensor that recorded it (`webcam` or `webcam80`); both are used for training.

Third-party: MediaPipe selfie segmentation model (Apache 2.0) in `capture/models/`,
Socket.IO client, QR code generator by Kazuhiko Arase (MIT) and the Geist and Geist Mono fonts (OFL, licence in `dashboard/static/fonts/OFL.txt`) in `dashboard/static/`.

## Tests
    python tests/run_tests.py

Eight parts:
- **Voice check-in** (`tests/test_voice.py`): how answers are sorted ("I'm not okay" is help), what the room speaker
  says at each stage with a fake speaker, listener and clock, that the reassurance stops once someone responds, that
  an answer never changes the alarm, who can send quick messages, the --dev simulate buttons, and the switch.
- **Wellbeing checks** (`tests/test_wellbeing.py`): no movement during the day and out of bed at night, on a fake
  clock: when they're raised, when they end by themselves, naps on a bed, empty rooms, sofas, mornings, turned off.
- **Thermal sensors** (`tests/test_thermal_grid.py`): the 32×24 and 80×62 sensors give the detector the same grid.
- **Recording trials** (`tests/test_recorder.py`): where each recorded action starts and ends.
- **The pages' wording and requests** (`tests/test_text.py`): no "simulated", no he or she for the person, the same
  name for an action everywhere, and no request an account isn't allowed to make.
- **Guided setup and tips** (`tests/test_guide.py`): each step's check, skipping and finishing later, Ember's tips and
  welcomes per role, and never during an alert.
- **Fall detection** (`tests/test_detection.py`): falls played through the detector on a fake clock, with the thermal
  sensor's posture and the motion sensor's readings as the dashboard feeds them: falls out of view and in another
  room, running, jumping, getting up and walking off, struggling on the floor, the phone going silent, readings
  without gravity, the AI starting a check, the 3 s countdown right after an impact, beds and sofas, and the old
  rules. `SEED=n` replays them with other sensor noise.
- **Permissions and flows** (`tests/test_permissions.py`): who can do what (every role, both modes), setup codes,
  sign up, finding your own kit's hub, invites, guessing limits, settings, emergency details, who is alerted, who can
  respond and record what happened, the family's real-fall alert, turned-off accounts losing their live connection,
  the activity log's wording, and old databases still opening. Each mode runs in a throwaway installation that's deleted afterwards, so your accounts and events aren't
  touched.
