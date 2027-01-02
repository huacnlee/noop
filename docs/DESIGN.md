# Noop design rules

How Noop's desktop client looks and why. `src/ui/README.md` covers the component layer (which control to use, the
radius ladder, states); this file covers the window, its materials and transparency, and the details that keep them
legible. When a change here and the code disagree, fix one of them in the same change.

## The window

- On Windows the window's background is the system's material behind it, set in `nsh.json` (`window.backdrop`) so Windows
  has it when the window is made (a backdrop set later does not make the window see-through there). At startup the app
  picks `popover` (Acrylic). Windows' Mica only tints the window with the wallpaper and never shows what is behind it, so
  it does not give the see-through look.
- macOS and Linux windows are opaque, and macOS drops the material at startup. A window with a material makes the window
  server draw and blur every window under it on each frame: a scroll ran at about 55 frames a second instead of about 118
  on an M3. For the same reason no glass is as large as the window or a pane; keep it to the composer, pills and buttons.
  The base and the pane are plain fills (`macWindowBase`, `macPaneFill` in `src/ui/glass.ts`), picked to match what glass
  over `colors.sidebar` and `colors.background` gave: pick them again when those colors change.
- No opaque fill may sit between the material and the content. On Windows the app root is transparent once signed in,
  and the pages that show the material (`seeThrough`: the channel, and the team settings on Windows) turn off
  `NavPage`'s `contentBackground` on every desktop. Its default fill is the system window's color, not the theme's: on
  macOS a neutral `#1e1e1e` in the dark appearance, lighter than the cards on it.
- Opacity is decided by layers, and layers multiply. The window's tint (`colors.sidebar`) is the one strong layer;
  the chat pane over it adds only a thin layer of `colors.background`, so the sidebar and the pane read as equally
  see-through. Changing how transparent the window looks means changing the window's tint, not each surface.

  | Layer (Windows) | Fill |
  |---|---|
  | Window tint, under the sidebar and the pane | `colors.sidebar` at 0.93 |
  | Chat pane, over the tint | `colors.background` at 0.25 dark / 0.3 light |
  | Pane rim | `colors.text` at 0.12 dark / 0.08 light: kept firm so the pane's edge stays clear |


## Machines

- The map reads like the Pull Requests page: one flat grey card (`plate`), no gradient, glow, border or shadow, text in three
  strengths. Green marks a machine that is online, blue is only the light on a line, and red is a figure at 90% or more.
- Machines are line drawings in the text's color (`src/ui/machine-art.tsx`), as thick as the icons. The agents' avatars are the
  only pictures, and each agent shows once per machine beside the number of its tasks.
- Motion says something: a light runs from the hub to a machine with agents at work, and a ring opens where it arrives. Lights
  set out one after another on one clock, so a ring never misses its light, and the map rests between turns. The platform
  animates them without JS. With Reduce Motion, or with the page out of sight, nothing moves.

## Pages on phones

- Every color of a page comes from `theme.json`. Never write a system grey (`#1c1c1e`, `#f2f2f2`) next to theme colors: the
  palette has its own hue, and the two show as patches.
- Depth goes one way: a card is always a step above its page (lighter in the dark appearance, white on a grey page in the
  light one), never below it.
- A page and its system header take one color (`pageColor`, passed as `headerStyle`), so no seam shows under the title.
  Android's own header is a Material grey that is off the palette.
- Settings pages use `groupedPage` / `groupedCard`. Rows of every kind (`SetRow`, `SettingsRow`, `SettingsChoices`) share
  one side inset (16) and one label size (16).
- A settings section's icon (`SectionIcon`) is a line glyph in one of the theme's `agent` colors over a light wash of it, with no tile or gradient behind; neighbours never share a color.
- A settings section's icon says what the section is (people, a schedule, a key, a package). Two sections never share one glyph
  unless they are the same kind of thing.
- A phone's browser is a phone: what depends on fingers reads `touch` (`tokens.ts`), not `platform.os`, which is `web`
  there. Its sheets are nearly opaque, as Android's: the dimmed page behind turns a light glass sheet grey.

## Transparency is always frosted

- Floating pills and notices over the timeline (`↓ N 条新消息`, `回到底部`, `已发送`) use **X-grade clear Liquid Glass** (`clearGlassPill` in `src/ui/glass.ts`): on iOS 26+ and macOS 26+, `glassEffect: "clear interactive"` with `backgroundColor: "transparent"`, `borderWidth: 0`, `boxShadow: "none"`, `borderCurve: "circular"`, and a calibrated `glassTintColor` — never an opaque fill over `"regular"`, which turns glass milky grey. On macOS the neutral pills use `"regular"`: with Reduce Transparency on, macOS draws `"clear"` as an opaque dark grey that text cannot be read on.
- The composer and the `↓ N 条新消息` / `回到底部` pill are **always glass** wherever the system draws it. Nothing is filled over the material: a wash of the theme's color, however useful for contrast, turns glass into a flat slab. Contrast comes from `"regular"`, which blurs the text behind, and from `glassTintColor`; the unread pill's blue is a tint too, as light as Merge's, and its label carries the color (`glassAccentInk`), never white on solid blue. Its arrow and key take slots of one width, so the label is centred. The composer adds a hairline, without which it has no edge on a white page. `tests/glass.test.tsx` fails when a fill comes back, a tint gets close to solid, or the chat page paints over either surface.
- While a message is on its way or dictation runs, two glints circle the composer (`composerBeam`): a crisp 1.25 pt line on the glass's own rim, white cooling to clear blue on dark, blue on light. Nothing glows inside the edge, where it reads as a smudge.
- The composer's send button is black glass (`sendGlass`; white in the dark appearance): the color is the tint, pure black (white) at 0.88, with no fill; at 0.8 the white composer behind turns it gray. It is the one glass control that lies on glass, as the composer's main action. Without Liquid Glass it is the solid circle.
- Merge is the same glass everywhere (a message's pull request row, the pull request page, the confirm dialog and the iPhone sheet): `liquidGlassButton("success")`, a light green tint with a green label (`glassSuccessInk`), never white on a solid green block. A row in a message is quiet, and a solid block of color shouts over it. The same test holds it.
- On Windows (and Linux) these buttons are flat: a plain fill in the button's color and one even 1 pt hairline, with no blur, lit top edge or drop shadow. A button lies on a flat page, so a blur there only picks up its own shadow and the button beside it, and the lit edge comes out as a white crescent on the capsule's corners. Hover and press are the same color a step stronger (`flatButtonState`). Floating pills, toasts and the composer keep the blur on Windows, with an even hairline in place of the lit edge.
- The phone's sidebar sheet, a whole page of rows, is `"regular"` glass or a blur under a wash of the theme's color at about 0.8: a tint alone leaves the text behind readable between the lines.
- On earlier macOS/iOS, Web and Android 12+, floating surfaces fall back to `backdropFilter: "blur(24px) saturate(1.6)"` with a crisp specular rim. Only Linux and Android before 12 draw none, and there these surfaces stay opaque.
- Desktop floating panes (`paneGlass`) use directional top/bottom specular light catch (`paneGlassEdge`) and adjacent split columns use a two-line bevel (`sidebarBevel`). Selected sidebar and list rows use `selectedGlass()` (`regular interactive` on macOS 26+, specular-lit layered pill elsewhere).
- A popup's layer (menus, the account menu) does not see the window under it on Windows, so a blur there has nothing
  to blur. Popups stay all but opaque (0.96) on Windows; the blur is kept for when the runtime draws it.
- Surfaces that lie directly on the system material (the window tint, the chat pane) need no blur of their own: the
  material is already blurred.
- A card on the see-through chat pane (macOS, Windows) is a wash (`cardFill`), not the `card` color, opaque or thinned:
  the pane is already near that color, so on macOS an opaque card came out darker than the pane in the dark appearance,
  and a thinned one disappears into it.

## Edges and fades

- A scroll's edge that no hairline separates from what is beside it fades out (`maskImage`) instead of cutting its
  content off: `fadeTop` / `fadeBottom` in `App.tsx`, always `EDGE_FADE` (12 pt). One short length everywhere: a long
  fade is a blurred band, and a screen should have few of them.
- Content clears its own fade: pad the scroll's content by the fade's length, so the first and last rows read in full
  at rest.
- A fade runs straight into the element after it, with no gap: the sidebar's account row sits right under the list's
  fade.
- An edge with a hairline (a page header's bottom border, a dialog header with a border) needs no fade.
- Text that is cut short ("Show more") fades into the surface it lies on; it is never cut through a line, and no hairline
  parts it from its button. The button is there only when enough is hidden to be worth a press (`DESC_SLACK`).
- What scrolls under a floating composer fades into the page before the window's edge, or cut lines of text show below the
  capsule. On an opaque page a gradient of the page's color does it (`pr-composer-scrim`), with no mask on the scroll.
- A view takes one mask. A scroll that fades at both ends takes the top fade on a view around it and the bottom fade
  on itself.

## Highlights on see-through surfaces

- Hover, press and selected fills are the text color at the `fill` steps (`tokens.ts`). On Windows' see-through
  surfaces they are scaled by `seeThroughFill` (0.6), so a selected row does not read as a grey slab over the material.
- A trigger stays highlighted while its menu is open (the sidebar rows, the account bar), so it reads as the one the
  menu belongs to.

## Controls

- One size for every control at `md` on the desktops: 32 pt high (`size.control` / `size.field`) with 14 pt text
  (`controlFont`). A field, a number input, a search field, a button, a dropdown and a filter button line up in a row
  and read as one set. Phones keep fields at 16 pt, under which iOS zooms a focused field.
- Corners stay tight (`corner` in `tokens.ts`): field 7, button 6, icon button 5, badge 4, key 3. Only the surfaces
  controls sit on are soft: menu popup 10, settings card 14, dialog 16, composer 24.
- Controls are flat: no drop shadow under a button, a dropdown or a field (on a see-through surface a drop reads as a
  smudge). Shadows belong to surfaces that float: menus, popovers, dialogs.
- A trigger that opens a choice (`Dropdown`) looks like a secondary `Button`: the field's fill, a 1 pt edge at
  `edge.rest`, a firmer edge under the pointer.
- A picked option (`Button` `checked`) takes a light tint of its check's blue and a blue edge, never a grey wash,
  which reads as pressed or disabled.
- A text field's focus strengthens its edge (`fieldFocus`) and draws no ring. Buttons, switches and chips keep the
  keyboard focus ring (`focusRing`): they have no caret to show where the focus is.
- `focusRing` goes on `focusVisibleStyle`, never on `focusStyle`: Tab and the keys bring the ring up, while a click or a
  dialog that opens draws none.
- A dialog that is only for reading (a report, the shortcuts) opens with `autoFocus={false}`, so that no toolbar button
  takes the focus and Space presses none; Tab moves into it. Any other dialog focuses its first control, a field if it can.

## Menus

- Every menu row is a `MenuRow` (`src/ui/menu.tsx`), never a hand-made `MenuItem` with its own padding, type or
  check: one height (30 pt, 44 on phones), one inset and gap (8), a 15 pt leading icon or mark (`lead`), 14 pt label,
  12 pt `detail` under it, `right` for a shortcut or a value, and a choice's check on the trailing side (`checked`).
- A group inside a menu takes a `MenuLabel` title and is parted from the next by a `MenuSep`.
- A custom menu that cannot use `MenuRow` (the account menu's segments) takes its measures from `menuRow`.
- On macOS 26+ the menu is glass with no fill, and it draws its own hairline and a faint shadow (`menuPopup`): a popup's
  window has no shadow, so without them the menu lies flat on a white page. `tests/glass.test.tsx` holds it.
- A menu never lays out the choices of a submenu in itself: the row shows the current value and a chevron, and the choices
  open from it (the account menu's language). Appearance is the exception, as it is one short control: segments.
- On iOS the account menu is the system's glass sheet. What lies on it is a wash of the text color (`Section` and
  `Segmented` with `glass`), never an opaque card, so the sheet reads as one piece of glass. A row with nothing to do
  (Mark all as read) and a masked value are left out rather than shown dimmed.

## Sidebar header

- The mark is the app icon's shaded ribbon (the infinity loop) without its dark tile: `assets/logo/logo-dark.png` and
  `assets/logo/logo-light.png` (with `@2x` / `@3x`), cut from `assets/icon/icon-desktop.png`. Never redraw it as a flat outline.
- Dark appearance: the icon's own cream and teal. Light appearance: the cream band turns to ink with its shading kept,
  the teal stays, so it holds up on a light background.
- 18 pt next to the 14 pt name. It is centred on the rows' icon column, and the name starts where the rows' labels do.
  Check alignment on a screenshot: measure the edges rather than judging by eye.

## Composer

- On desktops the field's text is 15 pt (17 pt on phones), a step under the messages, so the field reads as a field.
- Its line is 22 pt in the 36 pt compact pill. On Windows it is padded 5.5 pt above and 8.5 pt below, so the text's ink
  centres on the round buttons (`+`, the microphone); other desktops pad it evenly. When the size or the font changes,
  re-measure the text against the buttons on each platform.

## Discussion

What the owner writes on a task or a PR is answered in that conversation. There is no page, pane or sidebar item for it.

- While an answer is prepared the conversation shows Noop's name and `Waiting`: a light running round the app's mark and a
  light-hearted line that changes every 4.2 s (`src/state/waiting.ts`). Never steps, files read or a log: how it got there
  does not help the owner decide, so a line never claims one. After 45 s every other line says it takes longer. The answer
  takes their place.
- In the main chat, going on about a message is the quiet chat icon beside Copy, and "Discuss…" among a card's choices.
  Both open the task itself with the caret in its composer.
- An answer that proposes a step has one button, "Do this". It puts the step into the composer, editable, with a line
  saying that sending starts the work. Nothing starts from a single press.

| Change | Motion | Reduced motion |
|---|---|---|
| Waiting for an answer | A light with a fading tail runs round the mark, 2.2 s a round, moved by the platform | The mark stands still |
| The line changes | Leaves rising 4pt in 180 ms, the next rises 5pt into place in 300 ms | The text changes at once |
| The answer arrives (main chat) | Fades in rising 8pt, 180 ms, as any message | At once |
| The answer arrives (task, PR) | None: it takes the wait's place, and the page keeps its end in view | Same |
| "Do this" pressed | The control's own press; the caret moves to the composer | Same |

## Appearance

- Appearance is Auto, Light or Dark everywhere it is offered (the account menu, settings, the app menu). Auto follows
  the system as it switches and stores nothing; the selected segment is the user's choice, not the current scheme.

## Checking a change

- Look at it on the platform it is for, in both appearances, with the window active (Windows draws Mica and Acrylic
  solid in an inactive window) and over a busy wallpaper.
- Sample pixels from a screenshot when something looks off: a neutral grey where a tint should show means an opaque
  layer is still in the way.
