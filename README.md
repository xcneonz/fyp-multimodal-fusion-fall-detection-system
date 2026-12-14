<p align="center">
  <img src=".github/assets/hero.svg" alt="Kinemera: a thermal sensor sees a person walk, fall and lie on the floor, while the motion sensor at the waist feels the jolt" width="100%">
</p>

<p align="center">
  <img alt="Python 3.13" src="https://img.shields.io/badge/Python-3.13-1A1915?style=flat-square&logo=python&logoColor=white">
  <img alt="TensorFlow" src="https://img.shields.io/badge/TensorFlow-fusion_models-D2541C?style=flat-square&logo=tensorflow&logoColor=white">
  <img alt="scikit-learn" src="https://img.shields.io/badge/scikit--learn-baseline-1A1915?style=flat-square&logo=scikitlearn&logoColor=white">
  <img alt="Flask + Socket.IO" src="https://img.shields.io/badge/Flask_+_Socket.IO-live_dashboard-1A1915?style=flat-square&logo=flask&logoColor=white">
  <img alt="SQLite" src="https://img.shields.io/badge/SQLite-on_the_hub-1A1915?style=flat-square&logo=sqlite&logoColor=white">
  <img alt="Tests" src="https://img.shields.io/badge/tests-680%2B_checks_passing-2E7D5B?style=flat-square">
</p>

<p align="center">
  <b>A fall happens. Within seconds, the right person is on the way.</b><br>
  <sub>Final Year Project · multimodal fusion of a low-resolution thermal sensor and a wearable motion sensor</sub>
</p>

<p align="center">
  <a href="#-why-kinemera">Why</a> ·
  <a href="#-what-it-does">Features</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-the-models">Models</a> ·
  <a href="#-a-look-inside">Gallery</a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-who-can-do-what">Roles</a> ·
  <a href="#-reference">Reference</a>
</p>

<br>

## 🔥 Why Kinemera

Falls are one of the biggest risks for older people living alone or in care, and the time spent on the floor before
anyone notices matters as much as the fall itself. The usual fixes each have a catch:

| | Camera | Wearable alone | **Kinemera** |
|---|:---:|:---:|:---:|
| Sees posture (standing, sitting, on the floor) | ✅ | ❌ | ✅ |
| Never captures a face or a picture of the room | ❌ | ✅ | ✅ |
| Works when they fall out of view (doorway, bathroom) | ❌ | ✅ | ✅ |
| Tells a fall from sitting down hard or a dropped phone | ⚠️ | ❌ | ✅ |
| Keeps working if one sensor goes quiet | ❌ | ❌ | ✅ |

Kinemera puts a **thermal sensor** high on the wall, which sees people only as warmth on a 32×24 grid, and a small
**motion sensor** clipped at the waist (accelerometer + gyroscope). A fusion network reads both together, so each covers
the other's blind spots. Everything runs on a hub in the home. No video is recorded, and nothing goes to the cloud.

<br>

## ✨ What it does

<table>
<tr>
<td width="33%" valign="top">

**🧠 Multimodal AI detection**<br>
<sub>A 3D-CNN fuses one second of thermal frames with motion data and names one of 14 activities. Five architectures are trained and compared; the best is chosen automatically.</sub>

</td>
<td width="33%" valign="top">

**🛡️ Built against false alarms**<br>
<sub>The AI alone can't raise an alarm: the sensors must agree. A short countdown follows, and if they get up, nobody is disturbed. Beds and sofas are marked, so a nap is never a fall.</sub>

</td>
<td width="33%" valign="top">

**🚨 Alerts that escalate**<br>
<sub>Caregivers on duty first, then every caregiver if nobody responds. A full-screen alarm, a phone push through ntfy, one-tap calling, and the details the ambulance needs.</sub>

</td>
</tr>
<tr>
<td valign="top">

**🗣️ Voice check-in**<br>
<sub>The room speaker asks "Are you okay?", listens for a short answer offline, and tells them help is coming. Their answer appears live on the alert.</sub>

</td>
<td valign="top">

**📊 Fall severity**<br>
<sub>Each alert is rated Low / Medium / High from who they are (age from their date of birth, health, recent falls) and what just happened (asked for help, not moving, a hard impact).</sub>

</td>
<td valign="top">

**📍 Location when out of view**<br>
<sub>When they leave the thermal sensor's view, the motion sensor's GPS takes over, with honest accuracy ("within 12 m") and age ("40 s ago").</sub>

</td>
</tr>
<tr>
<td valign="top">

**💛 Wellbeing checks**<br>
<sub>Gentle alerts for things that aren't falls: no movement for hours during the day, or out of bed too long at night.</sub>

</td>
<td valign="top">

**⏪ Replays of every event**<br>
<sub>Each possible fall keeps 10 s before and 6 s after: heat and motion side by side, in slow motion. One click turns a false alarm into training data.</sub>

</td>
<td valign="top">

**🏠 Homes and care centres**<br>
<sub>Five roles, each seeing only what they need. Residents with rooms and beds, care logs, duty switches, family linked to their own relative, and invites by QR code.</sub>

</td>
</tr>
</table>

> [!NOTE]
> **About the hardware.** No thermal hardware is needed to run the project. The thermal sensor (modelled on the
> MLX90640, at 32×24 or 80×62) is emulated from a webcam: each image is used only to find the body, turned into a
> heat map, and discarded at once. The motion sensor is a phone running Phyphox, clipped at the waist.

<br>

## ⚙️ How it works

<p align="center">
  <img src=".github/assets/pipeline.svg" alt="Sense, understand, agree, verify, alert" width="100%">
</p>

A check only starts when **the evidence lines up**. Any one of these will do:

- 🤖 **The AI is confident** for about a second, **and** the sensors agree: a real jolt, or the body seen low on the floor.
- 👻 **They fell out of view.** A hard impact plus the body ending up lying (the sensor turned over by 50° or more). Running and jumping leave the body upright, so they don't count.
- 🔗 **Both sensors agree on their own.** A hard impact, then the thermal view shows them on the floor.
- 🐢 **A slow collapse.** Lying still on the floor for 30 seconds, away from any marked bed or sofa.

Then comes a **countdown** (3 s by default). If they're seen back on their feet, nothing is sent. If not, the alarm goes out:

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#FFFFFF','primaryBorderColor':'#D2541C','primaryTextColor':'#1A1915','lineColor':'#6B6860','fontFamily':'ui-sans-serif, system-ui'}}}%%
flowchart LR
    A([Possible fall]) --> B{Back on their feet<br>within the countdown?}
    B -- yes --> C([Nothing sent])
    B -- no --> D[Alarm for the<br>caregivers on duty]
    D -- nobody on duty,<br>or no answer in 2 min --> E[Alarm for<br>every caregiver]
    D --> F([I'm on it])
    E --> F
    F --> G{What happened?}
    G -- real fall --> H[Family get an<br>urgent alert]
    G -- false alarm --> I[Noted in the care log]
    style A fill:#FFF3EC,stroke:#D2541C
    style F fill:#1A1915,color:#F2F0EB,stroke:#1A1915
    style H fill:#FFF3EC,stroke:#D2541C
```

<sub>At home there's no care team to wait for, so **everyone in the family** is alerted at once. Missing data never cancels an alert: if the motion sensor goes silent after an impact, the fall is confirmed anyway.</sub>

<br>

## 🧪 The models

Five architectures are trained on the same split and scored the same way the dashboard uses them (fall probability =
sum of the four fall activities). Each is also tested **with the phone switched off** and **with the person out of
the thermal view**, because both happen in real life.

| Model | Fall F1 | Fall sensitivity | Specificity | Sensitivity, phone off | Sensitivity, out of view | ms / window |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| Random Forest on hand-crafted features | 0.924 | 0.898 | 0.980 | 0.523 | 0.792 | 12.96 |
| CNN + GRU fusion | 0.955 | 0.929 | 0.992 | 0.796 | 0.969 | 4.58 |
| CNN + LSTM fusion | 0.973 | 0.970 | 0.990 | 0.842 | 0.987 | 4.33 |
| **🏆 3D-CNN fusion** (live) | **0.977** | **0.979** | 0.988 | 0.811 | **0.989** | **2.30** |
| Transformer fusion | 0.973 | 0.969 | 0.990 | **0.864** | 0.926 | 3.79 |

<details>
<summary><b>Confusion matrix of the live model (3D-CNN)</b></summary>
<br>
<p align="center"><img src="model/artifacts/comparison/confusion_cnn3d.png" alt="Confusion matrix of the 3D-CNN fusion model across 14 activities" width="80%"></p>
</details>

**What makes them robust:**
- 🔌 **Phone off.** 30% of training windows are copied with the motion signal blanked. Without this, the Random Forest called every still window a fall.
- 🙈 **Out of view.** 30% are copied with the person erased from the heat frames, leaving the room exactly as it was.
- 🔁 **Fresh variations every epoch.** Mirrored rooms, sensor noise, the waist sensor tilted up to 20°, scaled by up to 10% and shifted by up to 50 ms. Batch normalisation, dropout and a plateau learning-rate schedule stop the networks memorising people.
- ⚖️ **Honest selection.** The live model is picked on the *validation* people. The test people are only used to report, so their numbers stay an honest estimate.

> [!IMPORTANT]
> These scores come from generated trials of 4 people who were never used for training or validation. They show the
> pipeline works end to end; real-world accuracy needs real recordings, which the Record page and "Teach the model"
> are built to collect.

<br>

## 🎬 A look inside

<sub>Stills from the guided setup, which walks a family through installing their kit, with a live check at every step.</sub>

<table>
<tr>
<td width="50%"><img src="dashboard/static/media/setup/posters/setup-03-mount.jpg" alt="Put up the thermal sensor"></td>
<td width="50%"><img src="dashboard/static/media/setup/posters/setup-04-aim.jpg" alt="Check what the thermal sensor sees"></td>
</tr>
<tr>
<td><img src="dashboard/static/media/setup/posters/setup-05-motion.jpg" alt="Clip on the motion sensor"></td>
<td><img src="dashboard/static/media/setup/posters/setup-06-zones.jpg" alt="Mark the bed and sofa"></td>
</tr>
<tr>
<td><img src="dashboard/static/media/setup/posters/setup-08-invite.jpg" alt="Invite the family"></td>
<td><img src="dashboard/static/media/setup/posters/setup-09-test.jpg" alt="Send a test alert"></td>
</tr>
</table>

<br>

## 🚀 Quick start

```bash
pip install -r requirements.txt
python -m dashboard.app
```

Open **http://127.0.0.1:5000**. A new hub asks for its **setup code** (printed in the terminal, like reading the label
on the box), then walks you through the guided setup.

<details>
<summary><b>Connect the motion sensor (Phyphox)</b></summary>
<br>

1. Install **Phyphox** on the phone and add the Kinemera experiment (the Devices page has a QR code).
2. Turn on **remote access** and press play.
3. Set `PHONE_URL` in `config.py` to the address Phyphox shows.

No phone to hand? Run with test motion data:

```powershell
$env:MOCK_IMU="1"; python -m dashboard.app
```
</details>

<details>
<summary><b>Open it on other phones (family, caregivers)</b></summary>
<br>

```powershell
$env:DASHBOARD_HOST="0.0.0.0"; python -m dashboard.app
```
It prints the link to open on any phone on the same Wi-Fi.
</details>

<details>
<summary><b>Developer mode, separate installations, and handy commands</b></summary>
<br>

```bash
python -m dashboard.app --dev         # adds the Record page, the AI model page and "Teach the model" (admin only)
python -m dashboard.app --site NAME   # a completely separate installation: own folder, own port
python -m edge.kit                    # the hub's label: kit ID and setup code
python -m edge.kit reset              # make the hub new again (everything is moved to data/backups/, not deleted)
python -m edge.users create-admin X   # make a care centre's admin on the hub (prints a temporary password)
python -m edge.users reset X          # forgotten password: prints a temporary one
python selfcheck.py                   # checks everything the dashboard needs works on this machine
```
</details>

<br>

## 👥 Who can do what

Kinemera is set up either **at home** or **in a care centre**, and every account sees only what its role needs.
Permissions live in one place (`CAPS` in [`edge/users.py`](edge/users.py)), every route declares the capability it
needs, and the page only shows what the account can use.

| | Admin<br><sub>centre</sub> | Caregiver<br><sub>centre</sub> | Family<br><sub>centre</sub> | Main account<br><sub>home</sub> | Family<br><sub>home</sub> |
|---|:---:|:---:|:---:|:---:|:---:|
| Live thermal view | ✅ | ✅ | | ✅ | ✅ |
| Fall alarm and responding | sees it | ✅ on duty | urgent alert on a real fall | ✅ | ✅ |
| Fall severity and health details | ✅ | ✅ | | ✅ | ✅ |
| Location when out of view | | ✅ | | ✅ | ✅ |
| Care log | | writes | reads, asks for a check-in | | |
| Residents, users and invites | ✅ | invites family | | ✅ family | |
| Room, alert and device settings | ✅ | ✅ | | ✅ | |
| Who gets alerted, emergency details | ✅ | | | ✅ | |
| Activity log | ✅ | | | | |

<details>
<summary><b>🔐 Privacy and security</b></summary>
<br>

- **No pictures, ever.** The thermal sensor sees warmth, not faces. Replays are heat maps and motion traces.
- **Phone alerts carry no health details**, no thermal picture, and not the text of a check-in.
- **A care centre's family never see severity or health details**, and once linked to a resident they see only that relative.
- **The microphone** opens only while the voice check-in listens for an answer, and no audio is kept.
- **Passwords** are salted scrypt hashes. 5 wrong tries locks an account for 5 minutes.
- **Invites** work once, expire after 7 days, and give exactly the role they were made for. Guessing codes is blocked after 10 wrong tries in 10 minutes (31⁸ possible codes).
- **Setup codes:** only someone holding the kit can claim a new hub.
- Every request that changes something is checked against cross-site requests. Turning an account off signs it out everywhere at once.
</details>

<br>

## 🗂️ Project layout

```
config.py            every setting in one place
capture/             sensors: the thermal sources and the Phyphox client
preprocessing/       align, window, normalise and split recordings into data/processed
model/               the five models (models.py), training and comparison (compare.py)
edge/                the detector, activity tracker, event clips, recorder, thermal posture features, storage,
                     users and care log, residents and severity, home kits, wellbeing checks,
                     guided setup, voice check-in, email
dashboard/           Flask + Socket.IO dashboard, sign-in and role checks, the web app
tests/               the automated checks (python tests/run_tests.py)
```

<br>

## 📚 Reference

<details>
<summary><b>Setting up, and how people join</b></summary>
<br>

| | At home | Care centre |
|---|---|---|
| How it's set up | A family member types the hub's **setup code** and signs up. They become the **main account**. | The installer types the setup code and makes the centre's **admin**, or runs `python -m edge.users create-admin <username>` on the hub. |
| Who's alerted first | **Everyone at once** | The caregivers **on duty**; **every caregiver** if nobody is on duty |
| If nobody responds | | **Every caregiver**, after 2 min (30 s to 15 min in Settings). Never the family. |
| After someone responds | They record **real fall** or **false alarm** | The same. A real fall sends the family an **urgent alert**; a false alarm only goes in their care log |

**The setup code.** Every hub has a label with its kit ID and an 8-digit setup code (`1234-5678`), made the first time
the hub starts and kept in `data/kit.json`. A new hub can only be signed up with that code. `/start?code=12345678`
fills it in, which is what the QR code on the card in the box opens.

**Invites, not typed passwords.** Tap **Invite** and you get a QR code, a link and a short code like `HXZG-JN6K` to
send by WhatsApp. The person opens it on their phone, sees who invited them and who they'll be helping look after, and
picks their own username and password. In a care centre, a family invite names the resident they're family of, so
they're linked to that relative from the moment they join. **Add account** still works for someone without a phone.

**Families with their own kit, inside a care centre's Kinemera** (`edge/homes.py`). The admin opens Users >
**Families with their own kit** > **Add a home kit** and sends the family its link. From then on the home is theirs:
its own person, room, emergency details, beds and sofas, wellbeing checks, events, replays and family. The admin sees
each home and its accounts, never what happens there, and the home never sees the centre.

**The guided setup** (`edge/guide.py`, `dashboard/static/guide.js`) runs one full-screen step at a time, each with
its clip and a live check on the hub's own sensors. Steps can be skipped and finished later, and steps done another
way tick themselves off. **Ember**, the guide, also points out the most important thing on each page the first time
it's opened, never while an alert is open.

**Forgot your password.** **Forgot password?** emails a link that works once, for 30 minutes (only a hash of it is
stored). Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM` to send real email. Without them
nothing leaves the hub: the email is saved in `data/outbox/` and its link printed in the terminal.
</details>

<details>
<summary><b>Detection, step by step</b></summary>
<br>

1. **Trigger**, any of:
   - the trained model is confident it's a fall for about a second **and** the sensors agree (a jolt, or the thermal
     sensor sees the person low or on the floor). The person must have been in view in the last 4 s, so a fall that
     *ends* out of view still counts, while an empty room can't start one.
   - **out of the thermal sensor's view**: a hard impact counts on its own when the body also ends up lying (turned
     over by 50° or more), or slumped and still after a very hard one.
   - a hard impact, then the thermal view shows them down on the floor.
   - lying still on the floor for 30 s (slow collapses have no hard impact). Lying on a marked bed or sofa is resting,
     never a fall.
   - with no trained model, simple rules: a hard impact, a quick drop from upright to lying, or lying still.

   Posture must hold about 1 s to count, and there's a 15 s pause after each check.
2. **Countdown**, 3 s by default (10 s, 30 s or 1 minute in Settings). Back on their feet means no alarm. Movement only
   counts from a second after the fall, so the impact itself is never mistaken for getting up.
3. **Confirmed**: full-screen alert, repeating sound and notifications until someone responds. The alarm screen keeps
   saying what the sensors see right now (still on the floor, moving, back on their feet).
4. **Responding**: "I'm on it" stops the alarm for everyone and shows who is responding.
5. **What happened**: the responder records **Real fall** or **False alarm**, which closes the alert.
</details>

<details>
<summary><b>Fall severity</b></summary>
<br>

**Who they are** sets the starting level, and **this fall** moves it one step up or down (`edge/residents.py`):

| Who they are | | This fall | |
|---|---|---|---|
| Aged 75+ / 85+ | +1 / +2 | Asked for help | +2 |
| Health conditions (blood thinners, fragile bones, a past injury, dementia…) | up to +4 | No answer, or an answer it couldn't make out | +1 |
| Fell in the last 7 days / 30 days / 3 months | up to +3 | Not moving | +1 |
| | | A hard impact | +1 |
| | | Said they're okay | −1 |

The age comes from their **date of birth**, so it's always current. When several people fall at once, alerts are
ordered by severity, then by who fell first.
</details>

<details>
<summary><b>Voice check-in</b></summary>
<br>

When a fall is suspected, the room speaker asks "{Name}, are you okay? Say okay, or say help." and listens for
8 seconds. Answers are sorted from a fixed word list (vosk in keyword mode): **help**, **okay**, **no answer**, or
**couldn't make out the answer**. When in doubt it's help. **It never changes the detection or the alarm**: "okay"
cancels nothing. Once a fall is confirmed it says help is coming, and once someone responds it says who is on the way.
Responders can send **On my way** and **Stay still, help is coming** from the alert screen, and the room speaker
says them.

**Install** (offline once installed):

```bash
pip install pyttsx3 vosk sounddevice piper-tts
python -m piper.download_voices --download-dir models/piper en_GB-jenny_dioco-medium
```

Then unzip `vosk-model-small-en-us-0.15` from https://alphacephei.com/vosk/models into `models/vosk/`. Without them,
Kinemera runs exactly as before and Settings says what's missing. `python -m edge.voice --test` speaks one line,
listens once and prints what it heard.
</details>

<details>
<summary><b>Phone alerts (ntfy)</b></summary>
<br>

A confirmed fall reaches phones with the screen locked through the free **ntfy** app. Each user turns it on in
**Settings > Phone alerts** and presses **Send a test**.

| What happened | Who is told | Priority |
|---|---|---|
| Fall confirmed (care centre) | Caregivers on duty | Highest, repeated each minute until someone responds |
| Nobody responded, or nobody on duty | Every caregiver | Highest |
| Fall confirmed (home) | Every family member of that home | Highest |
| Someone responded, or marked a false alarm | Everyone else who was alerted | Normal |
| Real fall recorded (care centre) | The resident's family | High |
| Check-in requested / answered | Caregivers on duty / the family member who asked | Normal |
| A sensor offline for a minute | The admin, or the home's main account | Normal |

The hub needs internet for phone alerts only. Everything else works without it.
</details>

<details>
<summary><b>Wellbeing checks</b></summary>
<br>

- **No movement** (default 3 hours): between 7 am and 10 pm, in view but not moving for that long. An empty room
  never raises one, and a nap on a marked bed doesn't either.
- **Out of bed at night** (off by default, or 10 / 20 / 30 minutes): between 10 pm and 7 am, up from a marked bed and
  not back after that long.

Each ends by itself when they move or go back to bed, or when someone marks it checked.
</details>

<details>
<summary><b>Training and comparing models</b></summary>
<br>

```bash
python -m preprocessing.import_external <folder> --name friend_v1   # convert another dataset (once)
python -m preprocessing.build_dataset --external all                 # windows + train/val/test split
python -m model.compare                                              # train and test every model
```

- `build_dataset` splits by **person**, so the test set is people the model never trained on.
- `compare` writes a results table, charts and a confusion matrix per model to `model/artifacts/comparison/`.
- `--arch 1` trains the original networks the original way. `--out some/folder` trains somewhere else, leaving the
  live models alone.
- Thermal frames have the room temperature subtracted first, so the model works the same in warm and cold rooms.
- Recording your own trials: the **Record** page (with `--dev`). Protocol and safety notes are in
  [`capture/README.md`](capture/README.md). Every event also saves a 16-second clip, and **Teach the model** turns
  it into a labelled training example.
</details>

<details>
<summary><b>Tests</b></summary>
<br>

```bash
python tests/run_tests.py
```

| Suite | What it covers |
|---|---|
| `test_detection` | Falls played through the detector on a fake clock: out of view, running, jumping, getting up, the phone going silent, beds and sofas, the AI starting a check |
| `test_permissions` | Every role in both modes, setup codes, invites, guessing limits, who is alerted, who can respond |
| `test_residents` | Residents, dates of birth, severity, family linked through invites |
| `test_alerts` | Phone alerts: who gets what, and that no health details leak |
| `test_voice` | How answers are sorted, what the speaker says at each stage, that an answer never changes the alarm |
| `test_wellbeing` | No movement and out of bed at night, on a fake clock |
| `test_guide` | Each setup step's live check, skipping, and Ember's tips per role |
| `test_thermal_grid` | Both thermal sensors give the detector the same grid; GPS readings |
| `test_recorder` | Where each recorded action starts and ends |
| `test_text` | The wording on every page, and that no page makes a request its account isn't allowed |

Every suite runs in a throwaway installation that's deleted afterwards, so real accounts and events are never touched.
</details>

<details>
<summary><b>Credits</b></summary>
<br>

MediaPipe selfie segmentation model (Apache 2.0) in `capture/models/`, the Socket.IO client, the QR code generator by
Kazuhiko Arase (MIT), and the Geist and Geist Mono fonts (OFL, licence in `dashboard/static/fonts/OFL.txt`).
</details>

<br>

<p align="center">
  <img src="dashboard/static/ember/ember-happy.svg" width="56" alt="Ember"><br>
  <sub>Made with care as a Final Year Project. <b>Kinemera</b>: it notices, so someone can be there.</sub>
</p>
