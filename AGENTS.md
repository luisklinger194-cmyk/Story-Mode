# SillyTavern Story/Adventure Mode — Agent Rules & Invariants

## Project Identity
- **Target Platform:** SillyTavern third-party client extension (`public/scripts/extensions/third-party/st-adventure-mode/`).
- **Runtime Constraint:** Zero mandatory build step for SillyTavern installation. All production code MUST be browser-native ES Modules (`type="module"`) and standard CSS so users can install directly via Git URL in SillyTavern.
- **Testing & Tooling:** Node.js + Vitest may be used strictly for unit/integration tests and linting (`package.json` devDependencies only; never import Node built-ins or unbundled npm packages into `src/`).

## Non-Negotiable Architectural Invariants
1. **Isolate SillyTavern Coupling:** All SillyTavern runtime access (`SillyTavern.getContext()`, `extensionSettings`, `saveSettingsDebounced`, `ChatCompletionService`, `TextCompletionService`, `ConnectionManagerRequestService`, `generateRaw`, `eventSource`, `eventTypes`, host DOM anchors) MUST live exclusively inside `src/st-bridge.js`. Core game logic (`src/engine/`, `src/state/`, `src/prompt/`) MUST remain pure, deterministic JavaScript testable without a running SillyTavern instance.
2. **Strict Prompt-Cache Immutability:**
   - NEVER inject mutable per-turn values (HP, gold, turn count, inventory diffs, timestamps, live NPC moods, dice results) into Tier 0 (System Prefix) or Tier 1 (Epoch-Locked State).
   - Tier 0 and Tier 1 MUST remain byte-for-byte identical between Epoch Flushes.
   - Use deterministic serialization (sorted object keys and stable array ordering) when building Tier 0 and Tier 1 strings so key-order drift never invalidates the cache.
   - All per-turn dynamic state MUST be injected only in Tier 3 (ephemeral Depth 0 block right before the latest user message) and NEVER permanently persisted into chat message text.
   - NEVER mutate or rewrite prior messages in Tier 2 (`M1..Mn-1`) mid-epoch.
   - If an unexpected NPC or faction appears mid-epoch, inject only a compact 2–3 line stub into Tier 3; promote their full Memory Book into Tier 1 only on the next Epoch Flush.
3. **Deterministic Mechanics First:** In TTRPG mode, dice rolls, stat/tier math, encumbrance, legal contraband checks, and conflict clock updates MUST execute deterministically in JS *before* calling the narrator LLM. The LLM narrates resolved outcomes; it never invents game math.
4. **Mobile-First UI Constraints:**
   - Design primarily for portrait viewports (`360px` to `430px` wide; verify at `390x844`) while scaling cleanly on desktop.
   - All interactive controls MUST have a minimum touch target of `44x44px`.
   - Respect `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)` and virtual keyboard viewport resizing (`100dvh`).
   - Keep `#stam-workspace` positioned cleanly beneath SillyTavern's top navigation bar (`top: var(--topBarBlockSize, 42px); z-index: 35`) so SillyTavern's top bar and native drawers (`z-index: 2000+`) remain permanently accessible and unobstructed.
   - Scope all CSS under `.stam-*` class prefixes and CSS custom properties inheriting SillyTavern theme variables (`--SmartThemeBodyColor`, `--SmartThemeBlurTintColor`, etc.) with safe fallbacks so native ST UI never breaks.
5. **Standalone Campaign Isolation:** Every campaign is its own self-contained chat session (`schemaVersion: 2`, owning `chat.messages[]`, `chat.undoEntries[]`, `features`, `world`, `player`, `npcs`, and `checkpoints`) keyed by `campaignId` inside `extension_settings.st_adventure_mode`. Story / Adventure Mode NEVER binds to, intercepts, or injects HUD chrome into regular SillyTavern character chats.
6. **Untrusted LLM JSON Parsing & Graceful Failure:**
   - All AI-generated payloads (World Builder, Persona Generator, Power System Generator, Sidecar Delta Extractor, Epoch Compactor) MUST be validated and sanitized through strict schema validators in `src/state/validators.js` before mutating state.
   - Never blindly `Object.assign` raw LLM output.
   - If a sidecar or compactor call fails, times out, or returns unparseable JSON, NEVER crash the adventure chat or corrupt campaign state—log the error and surface a non-blocking mobile toast with a `Retry` button.

## Working Protocol
- Keep modules small and cohesive (target under 350 lines per file).
- Use JSDoc type annotations (`@typedef`, `@param`, `@returns`) across all `src/` modules to maintain strict contract clarity without TypeScript compilation overhead.