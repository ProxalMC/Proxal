# Proxal design system

The look of Proxal's dashboard: dark panels and Minecraft-style type in front of a slowly
moving portal. Open [index.html](index.html) in a browser to see every part.

| File | What it is |
|---|---|
| `proxal.css` | Colours, type, spacing and the parts built from them |
| `icons.css` | Proxal's icons as `.icon-<name>`. Built from `icons/icons.txt`, never edited by hand |
| `portal.js` | The background: `startPortal(element)` returns a function that pauses it |
| `fonts/` | Monocraft in regular and bold, with its licence |

## Use

```html
<link rel="stylesheet" href="design/proxal.css">
<link rel="stylesheet" href="design/icons.css">
<div class="portal" id="portal" aria-hidden="true"></div>
<script src="design/portal.js"></script>
<script>startPortal(document.getElementById('portal'));</script>
```

No build step and no requests to other servers.

## Rules

- **Text never sits on the portal itself.** It goes on a `.panel`, or on a `.plate` for a few
  words. Leave some of the portal uncovered.
- **Square everything.** No rounded corners, no blur, no soft shadows. One drawn pixel is 4 px.
- **One big thing per page.** `.hero` and `.plate.filled` are for what the player has to see
  first, such as the strongest enemy team.
- **Game colours use `.mc-0` to `.mc-f`**, with the exact values of the game. Proxal already gives
  teams, threat, stars and tags as `§` codes, so the code picks the class. Text from the game
  goes into `.mc-text`. `0`, `1`, `4` and `8` are hard to read on a panel, as they are in the
  game, so nothing Proxal writes for the page itself uses them.
- **`--accent` is Proxal itself**: connected, on, links. `--notice` is news such as an update,
  `--warn` and `--bad` are for problems.
- **Never colour alone.** A state also has a word or an icon.
- **Headings use the size tokens.** Monocraft is drawn on a grid of 9 pixels per em, so 18 and
  27 px stay sharp while sizes in between blur.
- **The background can be paused**, with a button on the page. It already stands still when the
  system asks for reduced motion.

## What may go in here

- No textures, sounds, logos, font files or shader code from Minecraft, and no copies of them.
  The portal and the icons are Proxal's own.
- Monocraft is by Idrees Hassan, under the SIL Open Font License 1.1. `fonts/OFL.txt` has to be
  shipped with the fonts.
- Every page carries this line: "Not an official Minecraft product. Not approved by or
  associated with Mojang or Microsoft."
