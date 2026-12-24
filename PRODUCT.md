# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Now:** small groups of friends and couples (including friends in China) watching together from different homes, on laptops and phones, usually in the evening, while talking in a voice call and chatting.
- **Later:** anyone on the internet who wants a free watch party without accounts, and developers who open rooms from their own product (Discord/Telegram bots, sites) through the public API.
- The person who creates a room is the host; everyone else arrives through an invite link, types a name, and is watching within seconds.

## Product Purpose

Partello lets a small group watch the same video at the same moment from different places, and talk while they watch. Success: a friend opens the link on any device, sees the same frame as everyone else, and the evening feels like sitting on one sofa.

## Positioning

- Self-hostable and standalone: one Rust binary serves the app, the WebSocket and the API; no accounts, no extensions, no installs.
- One authoritative clock per room: play, pause, seek and late arrivals land on the same frame on every screen, with drift corrected twice a second.
- Plays YouTube (official player, embeddable videos only) and video files people upload, including merging a silent video with separate sound and subtitles.
- Its own public developer API with self-serve keys (never the Watch2Gether API).

## Operating Context

- Rituals: a weekly movie night in a "kept forever" room, a couple watching a series episode by episode, friends replaying a scene, a 3-2-1 synchronized start.
- Invitations travel through WhatsApp, Discord, WeChat and similar chats as a pasted message with the link and PIN.
- Often run from the owner's laptop through a Cloudflare quick tunnel; sometimes deployed on a VPS with Caddy.
- Viewers use phones in portrait, laptops, and TVs; flaky mobile networks are normal.

## Capabilities and Constraints

- Pages: landing (create/join, trending trailers by genre), join gate (name, optional 4-digit PIN), room (player, playback bar, queue with YouTube search/playlist import/upload, chat with replies/mentions/timestamps, people list, voice/camera call mesh or LiveKit SFU, reactions, skip vote, countdown, theater mode, invite dialog, settings, push-notification bell, PWA install), developers page (API keys and docs), 404.
- Languages: English (source), Indonesian, Simplified Chinese; every UI string goes through `t()`, and a test fails on missing translations. Chinese text must render well (CJK fallback fonts).
- YouTube policy: no overlay on top of the YouTube iframe; YouTube's own controls stay visible; thumbnails credited to YouTube.
- The video must stay the brightest, most important thing in the room while it plays.
- Strict CSP; no third-party scripts beyond YouTube and optional LiveKit; motion respects `prefers-reduced-motion`.
- Stack: React 19 + TypeScript + Tailwind 4 (Vite), Rust/Axum server; frontend served as static files.
- Name: Partello. The current logo and wordmark may be replaced.

## Brand Commitments

- Name "Partello" stays.
- The owner wants the result to be good-looking, not AI slop, and cute/fun ("lucu") — playful and warm, not corporate.
- Voice: friendly, short, plain; never hype.
- Visual preference (chosen 2026-12-24): the category standard executed at top craft, a clean light app with one blue; quality bar Linear/Vercel finish, Discord comfort, Airbnb warmth, Notion/Duolingo character through small illustrations.

## Evidence on Hand

- Real product, working end to end; docs in `docs/` (API, architecture, deployment, WebSocket), OpenAPI spec.
- Trending trailers come from YouTube's daily chart via the server (`/api/trending`), with built-in fallback trailers.
- No testimonials, user counts, press or customer logos exist: never invent them.

## Product Principles

1. Together first: everything serves the feeling of watching on one sofa; the video and the people matter more than the chrome.
2. Zero friction: a link, a name, and you are in; no accounts, no installs.
3. Honest and private: no tracking, no invented claims; calls go browser to browser.
4. Works on any device and network, in English, Indonesian and Chinese.

## Accessibility & Inclusion

- Keyboard reachable controls with visible focus, screen-reader labels on icon buttons, reduced-motion support, readable contrast in the dark room.
- Mixed-language groups: interface language is per viewer and switchable on every page.
