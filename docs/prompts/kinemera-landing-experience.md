# Task: turn the landing page into one continuous, interactive story, and give the app a few signature moments

The landing page is already good: keep its content, sections, fonts and colours. I want it to go from "a nice page" to something people remember, like the sites where an egg drops and cracks as you scroll and every section feels physically connected to the last one. Here the subject isn't an egg. It's **warmth**: a room seen as heat, a person in it, a fall, and the first minute after it. Everything on the page should feel like it comes from that one heat world.

This replaces the landing glow and cursor parts of `kinemera-ui-polish.md`. The rest of that prompt still stands.

**Before building:**
1. Read `landing.html`, `landing.js`, `heatfield.js`, `site.css`, `login.html` and `gate.js`.
2. Send me a storyboard: one short paragraph per scroll stage covering what's on screen, what the scroll does, and what the cursor does. Include rough frame sketches (ASCII is fine).
3. Build only the hero and the first scroll transition as a working prototype, and send me screenshots and a short screen recording (Playwright video).
4. Wait for my OK before building the rest.

If you have a better idea than mine for any stage, pitch it alongside mine.

## The big idea: one heat world, one scroll

Don't treat it as separate sections stacked on top of each other. Make it one scene that the scroll moves through, with the heat field as the thread that connects everything.

Starting ideas for each stage. Improve them, and keep the existing section content and order unless you have a clearly better story:

1. **Hero ("It sees warmth, not faces"):**
   - **The reveal:** an ordinary room drawn as simple line art. As you scroll or move the cursor, it "develops" into the heat view. The walls cool to violet and the person glows, so the whole privacy idea is shown, not told.
   - **The cursor acts as the sensor:** where it moves, the line art turns into heat, like a torch.
2. **The first minute after a fall:**
   - **The fall:** scrolling scrubs time. The person walks, then falls, and the frame holds.
   - **Verification:** the countdown ring fills as you scroll.
   - **The alert:** a warm pulse leaves the room and travels along a line to the caregiver's phone, which lights up with the real alert screen. "On my way" appears, and the line turns calm green.
   - **The order of events:** it must follow the real flow. On-duty caregivers come first, then everyone if nobody responds. The family is told only when the caregiver confirms a real fall.
3. **A fall, second by second:** the existing replay becomes something you scrub with the scroll or by dragging. The posture, motion and fall probability readouts move in sync, so you can see why the system decided what it did.
4. **What happens after a fall:**
   - **Connected cards:** the feature cards light up one after another as the warm line reaches them, as if the alert is travelling through the product.
   - **Hover:** each card's icon reacts to the cursor with a small warmth.
5. **Who gets the alarm:** a small living diagram:
   - the room, the hub, caregivers on duty, every caregiver, and family;
   - the scroll plays the escalation, and the "care centre" and "home" switch replays it the other way.
6. **What it stores:** the privacy section.
   - **Dissolve:** a normal camera frame breaks into heat pixels, then into a few numbers (posture, position, time), then into the single short event record that is actually saved.
   - **Message:** the visual shows that the rest is never kept.
7. **Setting it up at home:** an exploded view of the kit.
   - **Assembly:** the sensor, the hub and the worn sensor float apart and assemble as you scroll, with each part labelled in one plain line.
   - **Ending:** this ends on the sign-in or get-started button, so the scroll has a clear ending.

**Visual connection between stages:** make the transitions continuous. Something from one stage carries into the next: the warm line, the heat field, the person's glow, the countdown ring. Nothing should just fade out and a new block fade in.

**"Made in Blender" depth:** give it real depth without faking a product photo:
- **Layers:** layered parallax with depth of field.
- **Heat glow:** soft bloom on the heat.
- **Material feel:** a light grain or noise so it feels material.
- **The kit:** for the kit stage, simple 3D shapes of our kit, built in code (WebGL or CSS 3D), lit softly.

Don't use stock 3D models or anything that imitates a real brand's device.

**One loud moment:** the fall in stage 2 is the emotional peak. Keep everything else calmer, so that moment hits.

## The cursor: make it part of the product

The cursor should feel like a heat sensor reading the page, not a decorative dot. Ideas, take them further:
- **Heat trail:** it leaves a short warm trail that cools and spreads like real heat (diffusion), and the trail fades in the actual heat-view colours.
- **Sensor mode:** over a heat view it becomes a small sensor reticle that snaps to the heat grid's cells and shows the temperature of the cell under it (for example "34.1 °C"), read from the scene's actual data. Over the person it reads warm; over the wall it reads cool.
- **Buttons:** over buttons and links it grows into a soft ring, with a slight magnetic pull towards the button.
- **On click:** a small heat ripple.
- **Light sections:** on light sections it becomes a quieter warm dot, so it never fights the text.
- **Precision:**
  - the real click point is always exact;
  - text fields keep the text cursor;
  - it never hides the system cursor in a way that makes clicking unclear.

## Inside the app after signing in: a few signature moments, not a theme park

The app is an alert tool, so it stays fast and calm. Add a small number of moments that make it feel premium:
- **Sign-in to app:** a short transition where the heat field "warms up" into the live view, like the sensor waking. Keep it under about 600 ms, skippable, and never in the way.
- **Signing in:** while it works, the button gets a subtle heat shimmer. Errors are a gentle shake with the message next to the field.
- **Responding to an alert:** when someone taps Respond, the alarm colour calms into the "being handled" colour with one satisfying transition, so everyone sees the moment it changed hands.
- **Empty states:** small heat-style illustrations (no events yet, no care notes yet) instead of plain text.
- **Moving between pages:** use the View Transitions API where supported, with a plain fallback.

**Hard rules inside the app:**
- The fall alert screen appears instantly with no animation delay, and nothing decorative ever slows down alerting or responding.
- No custom cursor inside the app.

## The words people see

- **Who the text is for:** all text is written for the people who'd use or buy Kinemera: families, caregivers and care centre staff. It is not for me as the developer.
- **What to remove:**
  - anything that explains how it's built, what was requested, or why a change was made;
  - internal names, sensor resolutions, model names, thresholds, file names, "demo"/"prototype"/"placeholder" wording, and comments that leaked into the page.
- **What to check:**
  - read every text on the landing page, sign-in and every app screen, and list anything that reads like a developer note, with its replacement;
  - most current text is fine, so don't rewrite what already works;
  - keep the tone calm, warm and plain; no hype words.
- **Numbers:** they can stay where they help the user (for example "responded in 38 s"), but nothing technical for its own sake.

## Quality bar (none of this is optional)

- **Performance:**
  - 60 fps on a normal laptop;
  - no layout jank;
  - animations only run while on screen;
  - the page stays light: it runs on the local hub, possibly with no internet.
- **Libraries:** all code and assets are local, no CDNs. You may add a small, well-known library (for example GSAP with ScrollTrigger, or three.js) into `static/vendor/` if it clearly does the job better than hand-written code. Tell me which one and why, and keep the total small.
- **Phones:** a real version, not a broken desktop one. Use simpler scenes, touch scrubbing, and no cursor effects.
- **`prefers-reduced-motion`:** gets a complete, beautiful static version where every stage shows its key frame and nothing is missing.
- **Without JavaScript:** if JavaScript fails, all the content is still readable.
- **Accessibility:**
  - real headings and text, never baked into a canvas;
  - canvas scenes have a text alternative;
  - keyboard users can reach everything;
  - contrast passes on every stage.
- **Scrolling:** don't hijack it. The scroll stays native and smooth, and the scroll-linked scenes are driven by scroll position.

## Rules

- Don't run any git commands. Don't change `PHONE_URL`. Don't touch detection, alert logic, data, recordings or models.
- Don't change what any app screen does or who can see it.
- No fake testimonials, fake logos, fake press or made-up statistics. The fictional resident and caregiver already on the page are fine.
- Keep the changes inside the landing and sign-in files, plus the small app moments above.

## Testing

- Run `python tests/run_tests.py`.
- Record Playwright videos of the full landing scroll on desktop and phone, plus sign-in into the app.
- Check reduced motion, keyboard-only use and a slow CPU (4x throttle).
- Send a test alert and check that the alert screen still appears instantly.

## When you're done, give me

1. The videos and screenshots of each stage.
2. What you built for each stage and the cursor, by file.
3. The text you changed (old and new).
4. Anything you wanted to do but didn't, and why.
