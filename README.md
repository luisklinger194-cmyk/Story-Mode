# Story / Adventure Mode for SillyTavern

A standalone SillyTavern extension that adds a dedicated **Story / Adventure Mode** tab right in SillyTavern's top navigation bar—like its own self-contained chat mode for interactive TTRPG and CYOA campaigns. It is **not bound to regular character chats** and never intercepts or clutters them; every adventure is its own isolated chat with full world-building, deterministic mechanics, and prompt-cache-optimized narration.

## Key Capabilities

- **Dedicated Top Navigation Bar Tab (`🧭`):** Mounted directly inside SillyTavern's `#top-settings-holder`. Tap it anytime to enter the full-screen Story / Adventure Mode workspace right beneath SillyTavern's top bar (keeping API Connections, AI Config, Extensions, and Persona drawers always clickable), or tap again to return immediately to regular SillyTavern chats.
- **Full Extension Menu Settings (`#extensions_settings2`):** Configure everything *before* starting an adventure in a native collapsible SillyTavern drawer—Narrator/Sidecar/Compactor/Generator Connection Profiles, streaming, token limits, cache breakpoints, global GM instructions, default play mode, default progression system, default theme preset, all **12 game feature toggles**, and your saved adventures library (Open, Export, Import, Delete).
- **Pre-Game Adventure Studio:** Before clicking **Begin Adventure**, jump freely across 5 non-linear sections to configure:
  1. **Theme & Rules:** One-tap theme presets (Dark Fantasy, High Fantasy, Cyberpunk/Sci-Fi, Cultivation/Xianxia, LitRPG/Dungeon, Eldritch Mystery, Cozy Adventure), custom genre/tone/premise, custom GM instructions, calendar, TTRPG vs CYOA mode, progression system, and AI World Seed generation.
  2. **Power System:** Load presets, AI-generate, or manually edit power system name, source, acquisition, drawbacks, legality tags, and individual power tiers.
  3. **World Contents:** Direct pre-game editors for Factions & Laws, Interactive World Map & Shops, Conflict Clocks, Starting Cast NPCs, Quests, and the Opening Hook.
  4. **Hero & Gear:** 3-Way Persona Creator (Manual / Auto-AI / Prompt-Guided) plus direct editing of starting stats, resources, abilities, party, and starting inventory.
  5. **Features & Engine:** Toggle any of the 12 game systems (`combat`, `inventory`, `shops`, `quests`, `conditions`, `abilities`, `geopolitics`, `conflicts`, `worldMap`, `npcMemory`, `diceRoller`, `mediaGeneration`) per adventure—disabled features are cleanly removed from the UI, narrator prompt, and sidecar.
- **Standalone Streaming Adventure Chat:**
  - Streams replies directly from your active SillyTavern API (`ChatCompletionService` / `TextCompletionService`, with `generateRaw` fallback) or an optional Narrator Connection Profile (`ConnectionManagerRequestService`).
  - Supports **Opening Scene generation**, **Stop streaming**, **Swipes (`◀ 1/2 ▶`)**, **Regenerate**, **Continue** (delta-sliced), **Inline Edit** (reverts & re-extracts deltas), **Delete**, collapsible **Event Chips with Undo**, and **Checkpoint Rewind / Fork** synchronized with the standalone chat transcript.
  - Preserves the **4-Tier Prompt-Cache Architecture** (frozen Tier 0, epoch-locked Tier 1, verbatim Tier 2, ephemeral Depth-0 Tier 3) with automatic Anthropic explicit cache breakpoints.

## Installation

1. In SillyTavern, open the **Extensions** panel (`🧩`) and choose **Install extension**.
2. Paste `https://github.com/luisklinger194-cmyk/Story-Mode` and confirm.
3. Open **Extensions → Story / Adventure Mode** to configure your global defaults and profiles, or click the **🧭 compass icon** in the top navigation bar to launch the Adventure Lobby and Studio.

There is no build step—all production files are browser-native ES Modules and standard CSS.

## Migrating Existing Campaigns

Any saved `schemaVersion: 1` campaigns from earlier versions are automatically migrated to `schemaVersion: 2` on load and appear directly in your Adventure Lobby ready to configure or play.

## Development & Tests

```bash
npm install
npm test
```

You can also open `tests/mobile-harness.html` through any static local HTTP server to preview and interact with the simulated SillyTavern top bar, Extensions drawer, Adventure Lobby, Pre-Game Studio, and Standalone Chat Mode on mobile (`390×844`) and desktop viewports.
