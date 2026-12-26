# Zandila AI — Project Rules (`AGENTS.md`)

- **Brand:** Always use **Zandila AI** in all user-facing UI text, titles, voice greetings, and browser tab icons (use `zandila-logo.png`).
- **Database & Backend Integrity:** Never modify or break `/api/zandila`, `ZANDILA_SPREADSHEET_ID`, `ZANDILA_WEB_TOKEN`, `web/config.js`, or Google Sheets tab mappings (`Database Stok Legging`, `Database Stok Benang & Karet`, `Feedback Zandila`).
- **UI Aesthetic:** Dribbble Iridescent Lavender-Pearl (light) & Luminous Obsidian Mesh (dark) with a floating, borderless 3D audio-reactive voice orb (`#voiceOverlay`) and clean glass composer (`Tanya apa saja`).
- **Responsive & Mobile-First:** Zero horizontal/vertical clipping on mobile (`100dvh`, `overflow: visible` on welcome/orb, solid non-transparent popovers, PNG-only export on mobile, full action bar on desktop).
- **Performance & Context Hygiene:** Avoid heavy `backdrop-filter: blur(...)` on large/repeating containers (`.sidebar`, `.response`) so rendering stays 60fps. Keep `systemInstruction` static for Gemini KV prefix caching, pass dynamic memory/compact history (`<= 4` turns) in the user prompt, and scale `thinking` effort (`low` / `medium` / `high`) by task complexity.
- **Verify, Deploy & Backup:** Run syntax/logic checks (`node -c` + query assertions) before pushing. Commit & push to GitHub (`origin` -> `https://github.com/miranacozywear-ai/zandilaai.git`, branch `main`) — Vercel (`zandilaai.vercel.app`, Root Directory `web`) auto-deploys from `main`.
