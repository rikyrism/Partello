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

<!-- impeccable:design-map -->
Name: Partello
Colors: primary: brand #3355ff; secondary: sun #ffc93c; neutral: paper #ffffff; danger: danger #e5484d; primary: brand-deep #2340e0; primary: brand-soft #eef1ff; primary: brand-ink #1a2a99 (+14 more in the sidecar)
Fonts: Figtree Variable (display, headline, title, lead, body, control, label)
Type sizes: display clamp(2.5rem, 1.7rem + 3vw, 4.25rem), headline clamp(1.5rem, 1.25rem + 1vw, 2rem), title clamp(1.125rem, 1.05rem + 0.3vw, 1.25rem), lead clamp(1.125rem, 1.05rem + 0.3vw, 1.25rem) (+3 more in the frontmatter)
Spacing: unit 4px, gutter-mobile 20px, gutter 32px, panel-gap 12px
Radius: sm 8px, md 12px, lg 16px, panel 20px, xl 24px, full 9999px
North Star: "The Shared Sofa"
Rules:
- The One Blue Rule. If it can be clicked, selected or focused, its accent is Partello Blue; yellow and mint never mark an action.
- The Bright Video Rule. The video stage is the only dark surface in the light theme; nothing is placed over the YouTube iframe.
- The Float Rule. A shadow means "this sits above the page"; panels resting in the layout get a 1px hairline instead.
Elevation:
- soft: 0 1px 2px rgb(20 23 43 / 0.06), 0 4px 12px rgb(20 23 43 / 0.06)
- lift: 0 2px 4px rgb(20 23 43 / 0.06), 0 12px 32px rgb(20 23 43 / 0.1)
- pop: 0 4px 8px rgb(20 23 43 / 0.08), 0 24px 48px rgb(20 23 43 / 0.14)
- brand glow: 0 1px 2px rgb(35 64 224 / 0.3), 0 6px 16px -4px rgb(51 85 255 / 0.45)
Don't:
- Don't use yellow or mint to mark an action; yellow is illustration, host, mention-of-you and the highlighter over sung lyrics (#ffc93c in both themes, with ink text), mint is live and presence.
- Don't add gradients, glow backdrops or a dark cinema mood to the light theme; dark is the user's opt-in theme: a neutral graphite, never pure black.
- Don't put small labels or kickers above headlines; the headline speaks first.
- Don't use hard offset shadows or heavy borders.
- Don't add a second display face or a system display font; Figtree carries every level.
Do:
- Do use Partello Blue (#3355ff) for every action, selection, link and focus outline, and nothing else for them.
- Do make controls pills and room panels 20px, dialogs 24px.
- Do use the soft / lift / pop shadows only for things that float; rest panels on a 1px hairline (#e6e8f0 / #e3e6ee).
- Do set headlines in Figtree 800 at -0.03em with the `.display` utility, and route every string through `t()` so Chinese falls back to PingFang SC / Noto Sans SC.
- (+2 more)
Components (16): Buttons, Fields, Chips, Avatars, Toasts and dialogs, Doodles (signature), Motion, Primary Button, Secondary Button, Icon Button, Start Field, Room Tabs, Status Chips, Toast, Avatar, Couch Friend
Jam session (music mode): the lyrics lead, a yellow highlighter fills each word while it is sung; a black record with the song's cover and a moving tonearm; everything else is the incumbent panel, pill and blue
Map: web/src/features/music
Map: web/src/index.css
Map: web/src/lib/theme.ts
Map: web/src/components/Doodles.tsx
Full: .impeccable/design-full.md (read a section when you need its detail)
