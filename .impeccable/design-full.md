---
name: Partello
description: Watch the same second together, and talk while you watch.
colors:
  paper: "#ffffff"
  surface: "#f5f6fa"
  ink: "#14172b"
  muted: "#5b6178"
  line: "#e6e8f0"
  raised: "#f0f2f7"
  room-line: "#e3e6ee"
  stage: "#0d1020"
  brand: "#3355ff"
  brand-deep: "#2340e0"
  brand-soft: "#eef1ff"
  brand-ink: "#1a2a99"
  sun: "#ffc93c"
  sun-soft: "#fff6dc"
  sun-ink: "#8a5a00"
  mint: "#2fb67c"
  mint-soft: "#e6f7ef"
  mint-ink: "#1d7a52"
  danger: "#e5484d"
  danger-soft: "#fdecec"
  danger-ink: "#8f1d21"
typography:
  display:
    fontFamily: "Figtree Variable, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.5rem, 1.7rem + 3vw, 4.25rem)"
    fontWeight: 800
    lineHeight: 1.02
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Figtree Variable, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.5rem, 1.25rem + 1vw, 2rem)"
    fontWeight: 800
    lineHeight: 1.02
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Figtree Variable, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.125rem, 1.05rem + 0.3vw, 1.25rem)"
    fontWeight: 700
  lead:
    fontFamily: "Figtree Variable, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.125rem, 1.05rem + 0.3vw, 1.25rem)"
    fontWeight: 400
  body:
    fontFamily: "Figtree Variable, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
  control:
    fontFamily: "Figtree Variable, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
  label:
    fontFamily: "Figtree Variable, PingFang SC, Hiragino Sans GB, Noto Sans SC, Microsoft YaHei, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
rounded:
  sm: "8px"
  md: "12px"
  lg: "16px"
  panel: "20px"
  xl: "24px"
  full: "9999px"
spacing:
  unit: "4px"
  gutter-mobile: "20px"
  gutter: "32px"
  panel-gap: "12px"
components:
  button-primary:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.paper}"
    typography: "{typography.body}"
    rounded: "{rounded.full}"
    padding: "0 20px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.brand-deep}"
  button-secondary:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    height: "44px"
  button-secondary-hover:
    backgroundColor: "{colors.room-line}"
  button-ink:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.full}"
    height: "44px"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.paper}"
    rounded: "{rounded.full}"
    height: "44px"
  icon-button:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    rounded: "{rounded.full}"
    size: "44px"
  icon-button-active:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.brand}"
  start-field:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.full}"
    padding: "8px"
  room-panel:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.panel}"
  tab-track:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.full}"
    padding: "4px"
  tab-selected:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.full}"
    height: "36px"
  chip-live:
    backgroundColor: "{colors.mint-soft}"
    textColor: "{colors.mint-ink}"
    rounded: "{rounded.full}"
  chip-host:
    backgroundColor: "{colors.sun-soft}"
    textColor: "{colors.sun-ink}"
    rounded: "{rounded.full}"
  dialog:
    backgroundColor: "{colors.paper}"
    rounded: "{rounded.xl}"
    padding: "24px"
  toast:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    typography: "{typography.control}"
    rounded: "{rounded.lg}"
    padding: "12px 16px"
  toast-error:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.paper}"
---

# Design System: Partello

## Overview

**Creative North Star: "The Shared Sofa"**

Partello is the category standard done with care: a clean white app with one confident blue, where every action, selection and focus ring is the same blue and nothing else competes for it. Warmth does not come from costume or a cinema mood. It comes from round geometry (pill buttons, pill tabs, 20 to 24px panels), soft blurred shadows, and a small cast of hand-drawn "couch friends" who appear on empty states, the join gate, the 404 and the landing hero.

The room is light too. Only the video sits on a dark stage, so it stays the brightest, most important thing on screen while chat and call sit calmly beside it. Light is the default; a soft midnight-blue dark theme is opt-in through the theme switch (light, dark, automatic), with the same roles mapped to new values, never pure black.

The build rejects both the dark cinema room and the gradient SaaS template: there are no gradients on surfaces, no glow backdrops, and no section labels stacked above headlines.

**Key Characteristics:**
- White paper, faint blue-grey ground, ink text, one blue.
- Figtree throughout; extra-bold (800) tight-tracked headlines, CJK falling back to PingFang SC / Noto Sans SC.
- Pills for every control, 20px panels, 24px dialogs.
- Soft, layered, blurred shadows; borders are 1px hairlines.
- Couch-friend doodles: 2.5px ink strokes with flat blue, yellow and mint fills.

## Colors

All colour tokens live in `web/src/index.css`.

One blue carries all intent; yellow and mint are small signals; red is only for danger; everything else is paper, ground and ink.

### Primary
- **Partello Blue** (#3355ff): every primary button, the selected state, links, focus outline (2px, 2px offset), the caret, unread badges, the logo bubble, the speaking ring. Hover deepens to **Pressed Blue** (#2340e0).
- **Blue Wash** (#eef1ff): selected icon buttons, text selection, the focus halo on fields (4px spread), the reply bar, the hero's backing slab.
- **Blue Ink** (#1a2a99): text on Blue Wash (selection, POST method chips, your own mention).

### Secondary
- **Sunny Yellow** (#ffc93c): illustration fills, the logo's dot. Its soft tint (#fff6dc) with Sun Ink (#8a5a00) marks the host badge and messages that mention you.
- **Mint** (#2fb67c): live and presence only (live dot, the join gate's "people inside" dot, hero checkmarks). Mint Wash (#e6f7ef) with Mint Ink (#1d7a52) for the Live chip and GET method chips.

### Neutral
- **Paper** (#ffffff): page and panel background (light theme `theme-color`).
- **Ground** (#f5f6fa): the room's background and alternating landing bands.
- **Raised** (#f0f2f7): secondary buttons, icon buttons, the tab track.
- **Ink** (#14172b): text, the ink button, toasts, doodle outlines (fixed in both themes).
- **Muted** (#5b6178): secondary text, placeholders, counts.
- **Hairline** (#e6e8f0 public, #e3e6ee room): 1px borders and dividers; room-line is also the hover fill of Raised controls.
- **Stage** (#0d1020): behind the video only.
- **Danger** (#e5484d, soft #fdecec, ink #8f1d21): leave and destructive actions, field errors, error toasts.

### Dark theme
Set by `data-theme="dark"` on `<html>` (`web/src/lib/theme.ts`; `theme-color` becomes #12142a). Paper #12142a, Ground #181b36, Room #0f1126, Panel #171a34, Raised #21254a, Lines #2a2e52 / #2d3158, Ink #eef0ff, Muted #a6acca, Blue #4664ff (hover #5b77ff), Blue Wash #232b60, Blue Ink #c7d0ff, Stage #07081a. Blue text becomes #93a5ff to stay readable. Soft tints darken (sun #3a3120, mint #173a2e, danger #3f1d25) and their inks lighten. Shadows switch to black at higher alpha.

### Named Rules
**The One Blue Rule.** If it can be clicked, selected or focused, its accent is Partello Blue; yellow and mint never mark an action.

**The Bright Video Rule.** The video stage is the only dark surface in the light theme; nothing is placed over the YouTube iframe.

## Typography

**Font:** Figtree Variable (self-hosted via @fontsource, CSP-safe), with PingFang SC, Hiragino Sans GB, Noto Sans SC and Microsoft YaHei for Chinese. One family, varied by weight: friendly round geometry at 800 for headlines, plain and quiet at 400 to 600 everywhere else. Chinese text resets letter-spacing to 0.

### Hierarchy
- **Display** (800, clamp 2.5rem to 4.25rem, line-height 1.02, -0.03em, balanced wrap): the landing hero headline only, two lines at desktop.
- **Headline** (800, clamp 1.5rem to 2rem, line-height 1.02, -0.03em): section, 404 and developers titles via the `.display` utility; landing sections step up to 2.5 to 2.75rem from 640px, the developers H1 to 3rem. Dialog and docs subheads use the same size at 800 with -0.02em.
- **Title** (700, 1.125 to 1.25rem): card and step headings.
- **Lead** (400, 1.125 to 1.25rem, Muted, about 44ch): the one-sentence ledes under headlines.
- **Body** (400 to 500, 1rem): copy and inputs; paragraphs use pretty wrapping.
- **Control** (600, 0.9375rem): small buttons, tabs, chat text, toasts.
- **Label** (600, 0.875rem): field labels, meta rows, counts; times and counters use tabular numerals (`.tabular`).

## Layout

Public pages center in a 1320px container with 20px gutters (32px from 640px). The hero is a two-column grid from 1024px (`1fr / 1.18fr`, 64px gap) with the copy column capped near 34rem. Sections breathe with 80 to 112px vertical padding. Breakpoints are Tailwind's defaults and lg (1024px) is the main switch: the room stacks on phones and becomes video-left, tabbed side panel right on desktop. The room is a full-height (`100dvh`, shrinking with the mobile keyboard) light shell: a 64px header, then separate 20px-radius panels for the video, the reaction/playback strip, the call stage and the side panel, 8 to 12px apart. Spacing follows Tailwind's 4px unit.

## Elevation & Depth

Depth is layered and soft: blurred, low-alpha ink shadows stacked in two layers, never hard offsets. Most room surfaces stay flat with a hairline border; shadows mark what floats.

**Shadow Vocabulary**
- **soft** (`0 1px 2px rgb(20 23 43 / 0.06), 0 4px 12px rgb(20 23 43 / 0.06)`): the selected tab, the start field, language switch, small cards.
- **lift** (`0 2px 4px rgb(20 23 43 / 0.06), 0 12px 32px rgb(20 23 43 / 0.1)`): popovers, the mention menu, feature cards, the join card.
- **pop** (`0 4px 8px rgb(20 23 43 / 0.08), 0 24px 48px rgb(20 23 43 / 0.14)`): dialogs, toasts, the hero's product frame.
- **brand glow** (`0 1px 2px rgb(35 64 224 / 0.3), 0 6px 16px -4px rgb(51 85 255 / 0.45)`): the primary button only.

**The Float Rule.** A shadow means "this sits above the page"; panels resting in the layout get a 1px hairline instead.

## Shapes

Round and soft. Every button, icon button, tab, chip, badge and avatar is a full pill or circle. Fields inside the hero sit in a pill track from 640px up; on phones the field and the button are two separate pills, 52px tall and 12px apart; the chat composer is a 22px-radius rounded field. Room panels and the hero product frame use 20px; dialogs 24px; the hero's blue backing slab 32px; menus and list rows 12 to 16px. Borders are 1px hairlines. The logo is a rounded speech bubble with a play triangle and a yellow dot, one shape for "watch and talk".

## Components

### Buttons
Pill, 600 weight, a gentle press (scale 0.97, 150ms). Sizes: 36px (small, 0.9375rem), 44px (default), 52px (large, 1.0625rem). Primary is Partello Blue with the brand glow, hover Pressed Blue; Secondary is Raised, hover room-line; Ghost is transparent, hover Raised; Ink is ink on paper, hover 90% opacity; Danger is red. Disabled drops to 45% opacity; loading swaps the icon for a spinner and sets `aria-busy`.

### Icon buttons and theme switch
Circles (44px, or 36px small) on Raised, hover room-line, press scale 0.94; active state is Blue Wash with blue icon. Always labelled (`aria-label` and `title`). The theme switch is a 36px circle that cycles light, dark, automatic with Sun, Moon and Monitor icons. Icons are Lucide line icons at 16 to 18px.

### Fields
The start form is one pill track (paper, hairline, soft shadow) holding the input and the primary button; below 640px the track goes away and the input is its own bordered pill above the button. Focus turns the border blue with a 4px Blue Wash halo, errors turn it red with the message below in red. Settings inputs are 44px with the same focus treatment.

### Room side panel and tabs
A 20px panel holding a pill segmented control: Raised track with 4px padding, 36px tabs, the selected tab Paper with the soft shadow; counts in Muted tabular numerals, unread as a blue pill badge.

### Chips
Pill chips at label size: Live (Mint Wash, Mint Ink, with a mint dot), Host (Sun Wash, Sun Ink), HTTP method chips (GET mint, POST blue).

### Avatars
Round initial badges (28, 36 or 80px, bold) tinted from the person's id: `hsl(h 85% 92%)` background with `hsl(h 60% 30%)` text. A speaker gets a solid 3px blue outline, not a shadow.

### Toasts and dialogs
Toasts are bottom-centered 16px-radius cards with pop shadow, ink (info) or danger (error), entering with a 220ms rise. Dialogs are native `<dialog>` at 24px radius, pop shadow, an ink/40 blurred backdrop, 24px padding.

### Doodles (signature)
`web/src/components/Doodles.tsx`: CouchFriends, EmptyBucket, HelloBubble, LostTv, KeyFriend, WavingFriends. Round friends with dot eyes and pink cheeks, drawn with a 2.5px ink stroke, round caps and joins, flat fills of blue, Blue Wash, yellow, periwinkle (#9fb2ff) and mint (#8fe0bd). Always decorative (`aria-hidden`), one per surface, peeking from a corner or centered in an empty state.

### Motion
One easing (`cubic-bezier(0.22, 1, 0.36, 1)`): entrances rise 24px over 700ms with 75ms staggers, pop-ins 220ms, the 3-2-1 countdown lands from 1.6x, reactions float up over 2.6s. Under reduced motion everything still appears, without travel.

## Do's and Don'ts

### Do:
- **Do** use Partello Blue (#3355ff) for every action, selection, link and focus outline, and nothing else for them.
- **Do** make controls pills and room panels 20px, dialogs 24px.
- **Do** use the soft / lift / pop shadows only for things that float; rest panels on a 1px hairline (#e6e8f0 / #e3e6ee).
- **Do** set headlines in Figtree 800 at -0.03em with the `.display` utility, and route every string through `t()` so Chinese falls back to PingFang SC / Noto Sans SC.
- **Do** keep the video on the dark stage (#0d1020) as the brightest thing in the room, with nothing over the YouTube iframe.
- **Do** map new colors through the tokens so the dark theme follows; keep doodle outlines ink (#14172b) in both themes.

### Don't:
- **Don't** use yellow or mint to mark an action; yellow is illustration, host and mention-of-you, mint is live and presence.
- **Don't** add gradients, glow backdrops or a dark cinema mood to the light theme; dark is the user's opt-in theme, never pure black.
- **Don't** put small labels or kickers above headlines; the headline speaks first.
- **Don't** use hard offset shadows or heavy borders.
- **Don't** add a second display face or a system display font; Figtree carries every level.
