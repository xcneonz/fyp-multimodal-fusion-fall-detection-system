# Task: landing page, part 2. Scroll in more than one direction, and a real setup section

This builds on `kinemera-landing-experience.md`. If those changes are already in, build on them and don't redo them. If they aren't, do this as part of that work. Same rules, same quality bar.

**First:** send me a storyboard of the whole page from top to bottom, showing which way each part moves and why. Then build the first direction change as a working prototype with a screen recording, and wait for my OK.

## 1. Change direction, but only when it means something

Right now almost everything scrolls straight down. The most creative moment is the screen shrinking into a smaller frame. Make the page move in different directions. The rule: **every change of direction must match what the story is doing**, otherwise it's a gimmick. Starting ideas; improve them:

- **The first minute after a fall goes sideways.** Time reads left to right. The section pins, and scrolling down moves the timeline horizontally:
  - 0 s, the fall;
  - the check counting down;
  - the alarm on the caregiver's phone;
  - "On my way";
  - responded in 38 s.

  A progress line along the bottom shows where you are in the minute.
- **A fall, second by second: split screen.** The text scrolls on one side while the heat scene stays pinned on the other and changes with each paragraph. Swap sides on wide screens if it reads better.
- **What happens after a fall: things arrive from the right.** The alert travels out of the room towards the phones, so the cards slide in from the right along the warm line, one by one, as if the alert is reaching them.
- **What it stores: a sideways wipe, then collapse.** A normal camera image is wiped away by heat moving across it, then everything collapses down into the one small record that is actually saved.
- **Who gets the alarm: zoom out.** Start close on the room, then pull back to reveal:
  1. the hub;
  2. the caregivers on duty;
  3. every caregiver;
  4. the family.

  The "care centre" / "home" switch replays it.
- **Setting it up: zoom in.** The scroll moves into the kit, which assembles. The final transition goes through the phone screen into sign-in.

**Make the directions feel connected:** something always carries across the change (the warm line, the person's glow, the heat field), so a turn sideways feels like the same journey turning a corner.

**Handle every kind of input:**
- trackpad and mouse wheel;
- keyboard (arrow keys, space, Page Down);
- touch.

The horizontal parts must never trap the scroll: if someone scrolls fast, they still get through.

**Phones:** horizontal sections become swipeable cards with clear dots.

**Reduced motion:** every section shows as a normal static layout with its key frame.

## 2. "Setting it up at home": make it a real section

This section shows people what setup involves before they buy or start, so they feel "I can do this". Use the media I made (in `dashboard/static/media/setup/`, see `kinemera-setup-guide-and-ember.md`):

- **The video:** `kinemera-home-setup.mp4` with its poster.
  - It plays only when they press play, never autoplay. It's narrated.
  - It has normal controls, a length label (1:53), and captions built into the picture, so it also works with the sound off.
- **An interactive preview of the 9 steps:** a horizontal stepper (this is another place where going sideways makes sense).
  - Each step shows its short clip looping and muted, the title and one line.
  - Ember sits beside it and reacts as you move through the steps: it watches, then hops on the last step. This is the only place Ember appears on the landing page.
  - Make clear in plain words that the real setup is smarter: "When you set up for real, Kinemera checks each step with your own sensors."
- **Downloads:** "Quick-start guide (PDF)" and "When the alarm goes off: fridge sheet (PDF)", with the file size shown.
- **Then the call to action:** "I have my own Kinemera kit", which goes to the existing sign-up with the setup code.

**Loading:** clips load only when the section is near the screen (no 10 MB on page load). Use the posters until then.

## Rules

- Same as `kinemera-landing-experience.md`:
  - no git commands;
  - don't change `PHONE_URL`;
  - all assets local;
  - text for end users only;
  - no fake testimonials or statistics.
- Don't change the media files or Ember's SVGs.
- Don't hijack native scrolling. Scroll-linked scenes follow the scroll position.

## Testing

- Record the full scroll on desktop with a mouse wheel, on desktop with the keyboard only, and on a phone-sized screen with touch.
- Check that reduced motion shows everything.
- Check a 4x slower CPU.
- Run `python tests/run_tests.py`.

## When you're done, give me

1. The recordings.
2. Which section moves which way, and why, in one short list.
3. Anything you tried and dropped.
