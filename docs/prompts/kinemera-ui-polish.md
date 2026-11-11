# Task: polish the UI without changing its look

The UI is good and I want to keep it that way. This is a polish pass, not a redesign: keep the fonts, colours, layout style and wording style. Improve whatever is clearly better improved, and leave alone anything that's already fine.

**Before writing code:** go through every screen (below), take screenshots with Playwright at desktop (1440 wide) and phone (390 wide) sizes, and give me a list of findings grouped by screen. For each finding give the problem, why it matters for the user, and the fix. Then wait for my OK. Mark each finding as one of my requests below or one you found yourself.

## My specific requests

**1. Sign-in (`login.html`, `gate.js`, `site.css`)**
Go through every case, not just the happy path:
- wrong password;
- account locked after 5 tries;
- account turned off;
- temporary password, so they must choose a new one;
- forgot password (with and without an email on the account);
- invite link (valid, used or expired);
- session expired;
- slow or failed network.

For each case:
- the message is clear and says what to do next;
- the message shows next to the right field;
- focus moves to the error;
- the button shows it's working and can't be pressed twice;
- nothing jumps around.

Also check that the password rules show before they type, not only after an error, and that it works well on a phone (keyboard types, autofill, show password).

**2. Spacing on the admin Settings page, and anywhere else it's off**
- **Spacing scale:** check spacing between sections, fields, help text and buttons. Use one consistent spacing scale (use the existing tokens in `style.css`; add tokens only if one is missing), and line up field widths and labels.
- **Long settings pages:** if a settings page is long, group related settings clearly so people can find them.
- **Saving:** make the save action easy to find, and show when there are unsaved changes.

**3. Selecting a person (People page) opens a pop-up**
Right now selecting a person opens a side panel (`#person-panel`). Change it to a proper pop-up (modal dialog):
- **Behaviour:**
  - focus moves into it and is trapped while open;
  - Esc and the close button close it, and focus returns to the person that was selected;
  - the background is dimmed;
  - on a phone it becomes a bottom sheet.
- **Highlight the selected person in the list:**
  - while the pop-up is open, keep that row clearly marked;
  - after saving, briefly highlight the updated row so they can see what changed.
- **Findability:** check whether a centre with many people needs search or a filter by role or on-duty status. Add it only if the list can realistically get long.
- **Same pattern elsewhere:** apply the same pop-up pattern anywhere else a list item opens a side panel or an edit form, so the app behaves the same way everywhere.

**4. Landing page: the heat background that follows the cursor (`landing.js`, the `#intro` canvas)**
- Make the glow that follows the cursor a bit brighter and slightly larger so people notice it. It should still feel subtle.
- The hero text must stay easy to read on top of it; check the contrast.
- Keep `prefers-reduced-motion` working.

**5. A custom cursor, on the landing page only**
- **The idea:** make it fit the product. A small warm "heat spot" cursor, for example a soft dot in the Inferno colours that warms slightly over the heat field, gets a bit bigger over links and buttons, and shows a small press effect on click.
- **Rules:**
  - Landing page only. Keep the normal cursor inside the app: it's an alert tool, and people must always know exactly where they're clicking.
  - The real cursor's hotspot stays exact; text fields keep the text cursor.
  - Touch devices and `prefers-reduced-motion` get the normal cursor.
  - It must not lag or cost noticeable CPU.

## Then improve anything else you find

Go through every screen for every role, for both care centre and home:
- sign-in;
- Home (live view, calm view);
- the fall alert screen;
- Events;
- Care log;
- Devices;
- AI model;
- Record;
- People;
- Settings;
- the landing page.

Also check the empty, loading and error states, and the dark heat views.

Look for:
- **Findability:** can people find the main action on each screen within a second? Is the most important information first?
- **Feedback:** every action shows that it worked or why it didn't. Loading states don't jump.
- **Consistency:** the same thing looks and behaves the same everywhere: buttons, pop-ups, toasts, badges, empty states, wording ("Respond" stays "Respond").
- **Accessibility:**
  - contrast;
  - visible keyboard focus;
  - touch targets at least 44 px;
  - labels on icon buttons;
  - screen reader text on live updates;
  - nothing that relies on colour alone.
- **Phone layout:** no horizontal scroll, nothing cut off, and the alert screen works with one thumb.
- **Small rough edges:** misaligned icons, uneven gaps, text that wraps badly, long names breaking layouts.

## Rules

- Don't run any git commands. Don't change `PHONE_URL`. Don't touch detection, alert logic, data, recordings or models.
- No new libraries or frameworks. Stay with the current HTML, CSS and JS.
- Don't change what any screen does or who can see it. This is about how it looks and feels.
- Text people see is written for the end user, in plain words.
- Keep the changes focused. Don't reformat or refactor files you're not improving.

## Testing

- Run `python tests/run_tests.py`.
- Take before and after screenshots of every screen you changed, at both sizes, and in dark and light if both exist.
- Check keyboard-only use on sign-in, the People pop-up and Settings.
- Send a test alert and check that the alert screen still works on desktop and phone.

## When you're done, give me

1. What changed, by screen, and which file.
2. The before and after screenshots, side by side.
3. Anything you noticed but didn't change, and why.
