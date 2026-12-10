# Technical Specification: Mobile-First SillyTavern Story/Adventure Mode (`st-adventure-mode`)

## 1. Overview & Goals
Build a mobile-first SillyTavern third-party extension adding a full **Story/Adventure Mode** supporting both **Structured D&D/TTRPG** and **Freeform CYOA** gameplay (toggleable mid-campaign). The extension acts as a deterministic game engine layered over SillyTavern's chat pipeline, featuring multi-campaign saves, interactive node-based world maps, geopolitical/law/conflict simulation, evolving per-character memory books, modular progression frameworks, and a 4-tier prompt architecture engineered for high prompt-cache / KV-cache hit rates.

---

## 2. Target Repository Structure & SillyTavern Manifest

```text
st-adventure-mode/
├── AGENTS.md
├── SPEC.md
├── manifest.json                 # SillyTavern extension manifest
├── index.js                      # Entrypoint: registers hooks, loads UI shell
├── style.css                     # Mobile-first scoped styles (.stam-*)
├── package.json                  # Dev-only: vitest, eslint (no runtime deps)
├── src/
│   ├── st-bridge.js              # ONLY file importing SillyTavern internals
│   ├── state/
│   │   ├── store.js              # Campaign registry, chat binding, undo stack
│   │   ├── checkpoints.js        # Message-indexed snapshots & branching fork
│   │   ├── validators.js         # Runtime JSON schema validation & repair
│   │   └── migrations.js         # Schema versioning + JSON import/export
│   ├── engine/
│   │   ├── dice.js               # Deterministic RNG & roll breakdowns
│   │   ├── progression/
│   │   │   ├── index.js          # Strategy registry
│   │   │   ├── power-scaling.js  # Mode 1: Tiered + numerical + hidden power
│   │   │   ├── stat-skill.js     # Mode 2: Attributes + main lvl + skill lvls
│   │   │   └── simple-level.js   # Mode 3: Streamlined milestone leveling
│   │   ├── inventory.js          # Slot/weight tracking, contraband law checks
│   │   ├── map-graph.js          # Nodes, edges, fog of war, travel resolution
│   │   ├── geopolitics.js        # Polities, diplomacy matrix, law enforcement
│   │   ├── conflicts.js          # Progress clocks & world-altering faction turns
│   │   └── memory-books.js       # Per-NPC memory books & info asymmetry
│   ├── prompt/
│   │   ├── assembler.js          # 4-Tier Stratified Prompt Builder + cache tags
│   │   ├── sidecar.js            # Async post-turn JSON delta extractor
│   │   ├── epoch-flush.js        # Compaction, chronicle folding, scene swap
│   │   └── generators.js         # World, Cast, Power System, 3-Way Persona AI
│   └── ui/
│       ├── hud.js                # Slim auto-hiding top HUD + event chips
│       ├── action-strip.js       # CYOA choice chips / TTRPG quick actions
│       ├── bottom-sheet.js       # 2-stage touch drawer (55% peek / 95% full)
│       ├── tabs/
│       │   ├── character-tab.js  # Active progression sheet + power system
│       │   ├── bag-tab.js        # Swipeable inventory + contraband flags
│       │   ├── world-tab.js      # Interactive SVG map, Factions, Laws, Clocks
│       │   └── codex-tab.js      # NPC Memory Books, Global Chronicle, Saves
│       └── wizards/
│           ├── world-wizard.js   # Multi-step mobile World & Cast Builder
│           └── persona-wizard.js # 3-Way Player Persona Creator
└── tests/
    ├── mobile-harness.html       # Standalone 390x844 mobile UI preview harness
    ├── prompt-cache.test.js      # Verifies byte-identical Tier 0 & Tier 1 prefix
    ├── progression.test.js       # Tests all 3 progression strategies
    ├── geopolitics.test.js       # Tests law flags, conflict clocks, node flips
    └── state-store.test.js       # Tests campaign isolation & checkpoint rewind
```

### 2.1 `manifest.json` Contract
```json
{
  "display_name": "Story / Adventure Mode",
  "loading_order": 50,
  "requires": [],
  "optional": [],
  "js": "index.js",
  "css": "style.css",
  "author": "st-adventure-mode",
  "version": "0.1.0",
  "homePage": ""
}
```

### 2.2 `src/st-bridge.js` Adapter Contract
All SillyTavern runtime coupling is encapsulated behind a mockable adapter object:
- **Events subscribed:** `CHAT_COMPLETION_PROMPT_READY` (Tier 0–3 assembly), `MESSAGE_RECEIVED` (Sidecar extraction + Event Chip render), `CHAT_CHANGED` (load/unload bound campaign), `MESSAGE_DELETED` / `MESSAGE_SWIPED` (sync or prompt rollback).
- **Persistence:** `extension_settings.st_adventure_mode` (campaign registry & global settings via `saveSettingsDebounced`), `chat_metadata.st_adventure_mode` (`{ campaignId, activeSnapshotId }` via `saveMetadata`).
- **Generation:** `generateRaw` wrapper supporting optional SillyTavern Connection Profile switching for Sidecar, Compactor, and World/Persona Generators.
- **Chat Input Helper:** `setChatInput(text, autoSend)` for CYOA choice chips and Inventory "Reference in Chat".

---

## 3. Core Data Contracts (JSON Schemas)

### 3.1 Campaign Root (`CampaignState`)
```json
{
  "schemaVersion": 1,
  "campaignId": "camp_uuid",
  "title": "Ashes of the Iron Crown",
  "playMode": "ttrpg",
  "progressionMode": "stat_skill",
  "calendar": { "day": 1, "hour": 8, "season": "Autumn", "era": "Year 412" },
  "world": {
    "seed": { "genre": "Dark Fantasy", "tone": "Gritty Political", "summary": "..." },
    "powerSystem": {},
    "polities": [],
    "diplomacy": {},
    "conflicts": [],
    "map": { "nodes": [], "edges": [], "currentNodeId": "node_01", "backdropUrl": null }
  },
  "player": {
    "name": "Kael",
    "originPolityId": "pol_01",
    "personaSummary": "...",
    "progression": {},
    "resources": { "hp": 30, "maxHp": 30, "energy": 10, "maxEnergy": 10, "currency": 45 },
    "inventory": { "encumbranceMode": "slots", "maxSlots": 12, "items": [] },
    "bounties": {}
  },
  "npcs": {},
  "memory": {
    "globalChronicle": [],
    "epochCounter": 1,
    "turnsSinceFlush": 0,
    "lastFlushedMessageIndex": -1,
    "cachedTier0": "",
    "cachedTier1": "",
    "volatileDeltas": []
  },
  "checkpoints": []
}
```

### 3.2 Power System (`PowerFramework`)
Configurable **manually** per world or **independently AI-generated** per world/scenario:
```json
{
  "id": "ps_01",
  "name": "Aether Resonance",
  "source": "Ambient ley-line channeling",
  "acquisition": "Awakened via trauma or Academy ritual",
  "tiers": [
    { "rank": 1, "label": "Spark", "powerRange": [10, 50], "description": "Minor telekinesis" },
    { "rank": 2, "label": "Conduit", "powerRange": [51, 200], "description": "Combat-grade constructs" }
  ],
  "drawbacks": "Overchanneling causes crystalline burn",
  "legalityTags": ["unlicensed_aether", "blood_channeling"]
}
```

### 3.3 Polities, Laws & World-Altering Conflicts
- **Polity:** `{ id, name, type: "kingdom|empire|republic|city_state|guild|cult|rebel", politicalSystem, stability: 0-100, resources: 0-100, laws: LawRule[], capitalNodeId }`
- **LawRule:** `{ id, category: "magic|weapons|contraband|speech|caste|taxation", tag, title, severity: "fine|confiscation|imprisonment|execution", summary }`
- **Diplomacy Matrix:** Keyed by sorted pair `"polA::polB"` -> `{ relation: "allied|trade|neutral|cold_war|open_war|vassal", score: -100..100 }`.
- **ConflictClock:**
  ```json
  {
    "id": "conf_01",
    "title": "Siege of Oakhaven",
    "type": "border_war",
    "aggressorId": "pol_01",
    "defenderId": "pol_02",
    "targetNodeId": "node_04",
    "segments": 6,
    "filled": 2,
    "tickIntervalDays": 7,
    "onCompleteEffects": [
      { "type": "flip_node_owner", "nodeId": "node_04", "newPolityId": "pol_01" },
      { "type": "impose_law", "polityId": "pol_01", "law": { "tag": "curfew", "severity": "imprisonment" } },
      { "type": "close_edge", "edgeId": "edge_03" },
      { "type": "chronicle_entry", "text": "Oakhaven fell to the Iron Crown; martial law declared." }
    ]
  }
  ```

### 3.4 Map Graph (`MapNode` & `MapEdge`)
- **MapNode:** `{ id, name, region, x, y, parentNodeId, ownerPolityId, discovery: "unexplored|rumored|discovered|cleared", status: "normal|besieged|ruined|blockaded", localPoiIds: [], presentNpcIds: [] }`
- **MapEdge:** `{ id, from, to, travelHours, terrain, danger: 1-5, closed: false, borderCrossing: true }`

### 3.5 Per-Character Evolving Memory Book (`NpcMemoryBook`)
```json
{
  "npcId": "npc_krell",
  "name": "Inquisitor Krell",
  "role": "Border Magistrate",
  "factionId": "pol_01",
  "currentNodeId": "node_02",
  "status": "alive",
  "relationship": { "trust": -10, "fear": 5, "affinity": -20, "debts": [] },
  "knownFacts": [
    "Believes the player is an unlicensed merchant from the south."
  ],
  "secretsHeld": [
    "Quietly skimming border tariffs to fund rebel smugglers."
  ],
  "episodicHistory": [
    { "day": 2, "summary": "Confiscated player's forged transit pass at Northgate." }
  ]
}
```
*Information Asymmetry Rule:* Only facts present in `npc.knownFacts` (plus public world knowledge) are presented as known by that NPC. Global secrets are never leaked into an NPC's knowledge scope.

### 3.6 Modular Progression Modes (Strategy Contract)
Every strategy module implements:
- `createInitialState(config)`
- `resolveCheck(playerState, checkRequest)` -> `{ successTier, rollDetails, mechanicalSummary }`
- `applyDelta(playerState, delta)` -> `{ updatedState, notifications }`
- `formatTier0Rules()` -> static ruleset text for Tier 0
- `formatTier3Summary(playerState)` -> compact volatile stat line for Tier 3

1. **Power Level & Scaling (`power_scaling`):**
   - Tracks `trueTier`, `perceivedTier` (supports hidden-power archetypes), `powerIndex` (optional numerical scale), `breakthroughProgress` (0–100%), `affinities/abilities[]`.
   - Resolution compares acting tier vs. target tier using a dominance curve (overwhelming gap forces failure unless a tagged counter/artifact/weakness applies).
2. **Stat & Skill System (`stat_skill`):**
   - Tracks configurable `attributes` (e.g., STR/DEX/CON/INT/WIS/CHA or world-defined), **1 `mainLevel` + `mainXp`** (unlocking HP, perks, attribute points), and **`skills: Record<skillId, { level, xp, attr }>`** where each individual skill levels independently via usage ticks or training.
   - Resolution: `d20 + attrMod + skillLevel + gearMod` vs. `DC`.
3. **Simple Level System (`simple_level`):**
   - Tracks `level`, `archetype`, `traits[]` (3–5 narrative feats), minimal `hp`/`energy`.
   - Advancement via milestones; resolution via `d20 + floor(level/2) + traitBonus` (or 3-tier narrative outcome: Fail / Partial / Full).

### 3.7 Inventory Item
```json
{
  "id": "item_01",
  "name": "Ashen Sigil Dagger",
  "category": "weapon|armor|consumable|key|misc",
  "equippedSlot": null,
  "quantity": 1,
  "slots": 1,
  "weight": 0.5,
  "rarity": "common|uncommon|rare|epic|legendary",
  "mechanics": "+2 Combat Checks",
  "legalityTags": ["concealed_weapon", "blood_channeling"],
  "notes": ""
}
```
Whenever `currentNodeId` changes or items are acquired, `inventory.js` cross-references `item.legalityTags` against the controlling polity's `laws[]` and marks active violations for both the UI and Tier 3 prompt injection.

---

## 4. Memory & Prompt-Caching Architecture

### 4.1 Four-Tier Stratified Prompt Stack
Hook into SillyTavern's `CHAT_COMPLETION_PROMPT_READY` event (`src/st-bridge.js` -> `src/prompt/assembler.js`). Construct the final message stack strictly from coldest to hottest, bypassing keyword-triggered World Info mid-prompt churn:

| Tier | Position | Contents | Mutability | Cache Control |
| :--- | :--- | :--- | :--- | :--- |
| **Tier 0** | System Message #1 | GM Directive, Active Play Mode & Progression Ruleset Spec, World Bible, Power System, Macro-Polity Foundations, Player Core Persona | **Frozen** (Static unless manually edited) | Explicit Breakpoint #1 (`cache_control: { type: "ephemeral" }` on Anthropic-compatible backends) |
| **Tier 1** | System Message #2 | Consolidated Global Plot Chronicle, Active Geopolitical Snapshot (territories, active laws, faction standings, conflict clocks), Active Region Summary, Present NPC Memory Books | **Epoch-Locked** (Rebuilt ONLY on Epoch Flush) | Explicit Breakpoint #2 |
| **Tier 2** | Native Chat Messages (`M_start .. M_n-1`) | Unedited narrative turns since `lastFlushedMessageIndex` (keep sliding verbatim window after flush, e.g., last 6 turns) | **Append-Only** | Optional Moving Breakpoint #3 at `M_n-2` |
| **Tier 3** | Ephemeral Depth-0 Injection (immediately preceding or prepended to latest user turn `M_n`, never saved to chat) | Compact YAML/JSON (~150–400 tokens): Live HP/Energy/Power/Level, Inventory diffs since epoch, Active Law/Contraband alerts, Active Conflict alerts, Mid-scene unexpected NPC stubs & delta notes, Pre-rolled deterministic check results for this turn | **Volatile (Every Turn)** | **Uncached** (Tail-only, zero upstream invalidation) |

*Note on Local Backends (KoboldCPP / llama.cpp) & Automatic Cloud Caching (OpenAI / Gemini):* Because Tiers 0, 1, and prior Tier 2 turns stay byte-identical turn-to-turn, prefix/KV caching hits automatically without provider-specific hacks. Anthropic-compatible endpoints additionally receive explicit `cache_control` markers when enabled in settings.

### 4.2 Sidecar State Extraction Pipeline
1. **Main Turn:** Narrator LLM receives Tiers 0–3 and outputs pure narrative prose (plus a compact `<choices>...</choices>` block in CYOA mode, parsed into UI chips and optionally stripped from visible prose).
2. **Post-Turn Sidecar (`MESSAGE_RECEIVED`):** Asynchronous call via `generateRaw` (supporting an optional dedicated SillyTavern Connection Profile for fast/cheap models). Input: last 1–2 turns + compact current state snapshot. Output: strict JSON Delta Patch:
   - `resourceDeltas` (HP/Energy/Currency)
   - `inventoryOps` (add/remove/consume/equip)
   - `progressionOps` (XP, skill usage ticks, breakthrough progress, milestone)
   - `npcDeltas` (`{ npcId, trustDelta, fearDelta, affinityDelta, addedFact, newStatus }`)
   - `lawAndConflictOps` (bounty changes, conflict clock ticks)
   - `timeElapsedHours`
3. **Apply & Undo:** Validated deltas apply immediately to `CampaignState` (appended to `memory.volatileDeltas` for Tier 3 rendering). An Undo snapshot is attached to that message's Event Chip so the user can revert or manually tweak any hallucinated delta in one tap.

### 4.3 Epoch Flush & Compaction Triggers
Tier 1 is rebuilt ONLY when one of these triggers fires:
1. `turnsSinceFlush >= config.epochTurnLimit` (default: `12`).
2. Player travels to a new Map Node or crosses a Polity jurisdiction border.
3. Calendar advances past a Conflict Clock `tickIntervalDays` boundary (runs off-screen faction turn simulation).
4. User manually taps **"Compact & Checkpoint"** in the HUD.

**Epoch Flush Sequence:**
1. Run any due Conflict Clock ticks and apply `onCompleteEffects` to the map, polities, and laws.
2. Fold `volatileDeltas` into persistent NPC Memory Books (compressing old episodic entries if count > 12).
3. Summarize Tier 2 turns older than the verbatim sliding window (default: keep last 6 turns) via Sidecar and append to `memory.globalChronicle`.
4. Rebuild and cache-serialize Tier 1 string deterministically (sorted keys) into `memory.cachedTier1`.
5. Reset `volatileDeltas = []`, `turnsSinceFlush = 0`, increment `epochCounter`, and save an automatic Checkpoint.

---

## 5. Mobile-First UI/UX Specification

### 5.1 Viewport Layout (`360px–430px` Portrait)
- **Slim Top HUD (`44px`, fixed, auto-hides on scroll-up):**
  - Pill 1: Current Location + Polity Law Status badge (green/amber/red if contraband/bounty active).
  - Pill 2: Primary stat bar (HP + Energy or Power Tier / Level).
  - Pill 3: Calendar Day + pulsing Conflict Alert dot (when a clock is >= 75% full).
  - Pill 4: Campaign Switcher / Settings / Cache Telemetry icon.
- **Narrative Viewport (Native ST Chat):**
  - Injects collapsible **Event Chips** directly beneath GM messages (e.g., `d20: 17 (Pass) · -15g · Stealth +1 · [Undo]`).
- **Contextual Action Strip (Floating above ST text input, collapsible):**
  - *CYOA Mode:* Horizontal scrollable Quick Choice Chips; tap to submit or populate input.
  - *TTRPG Mode:* Quick action buttons (`Check`, `Ability`, `Use Item`, `Travel`, `Mode Toggle`).
- **Bottom Navigation Bar (`52px`, safe-area padded, toggleable):**
  - 4 tabs (`44x44px` min targets): **Character**, **Bag**, **World**, **Codex**.

### 5.2 Two-Stage Bottom Sheet Drawer
- Tapping any Bottom Nav tab opens a shared drawer component with drag handle and backdrop tap-to-close:
  - **Peek (`55dvh`):** Lets the user reference stats, laws, or items while reading the latest message above.
  - **Expanded (`95dvh`):** Full-screen workspace for World Map, Diplomacy Matrix, Wizards, and Memory Books.
- **Tab Contents:**
  - **Character:** Progression sheet tailored to active mode (`Power Scaling` / `Stat & Skill` / `Simple Level`), Power System viewer, quick check roller, and persona edit.
  - **Bag:** Filter pills (`All`, `Equipped`, `Consumables`, `Key`, `Contraband`), slot/weight meter, left-swipe or tap menu (`Use`, `Equip`, `Drop`, `Reference in Chat`), amber law-violation badges.
  - **World:** Sub-tabs:
    1. *Map:* Touch pan/zoom SVG graph with Fog of War, political territory coloring, pulsing conflict nodes, tap-node travel preview card (`Hours`, `Danger`, `Law Changes`, `Travel Here`).
    2. *Factions:* Polity cards (political system, stability bar, diplomatic matrix).
    3. *Laws:* Active jurisdiction rules + player bounty/heat level.
    4. *Conflicts:* Visual circular segmented Progress Clocks showing effects if completed.
  - **Codex:** Sub-tabs:
    1. *Characters:* Sorted by Present/Nearby first; tap NPC to open Memory Book (`Relationships`, `What They Know`, `History`).
    2. *Chronicle:* Global plot timeline + manual Epoch Compact button + Cache Hit telemetry.
    3. *Saves:* Campaign switcher, Branching Checkpoints (rewind/fork), JSON Export/Import.

### 5.3 Mobile Stepper Wizards
- **World & Cast Builder:** 5 single-focus cards (`1. Genre & Seed` -> `2. Power System [Manual/AI]` -> `3. Polities, Laws & Conflicts` -> `4. Map Graph` -> `5. Cast & Starting Hook`) with sticky `Back / Reroll / Next` footer.
- **3-Way Persona Creator:** Choice screen (`Manual` | `Auto-Generate` | `Prompt-Guided`) feeding into a compact preview/edit card before binding to the campaign.

---

## 6. Phased Development Roadmap & Acceptance Criteria

### Phase 1: MVP — Core Engine, Cache-Safe Loop & Mobile Shell
**Scope:**
- `manifest.json`, `index.js`, `style.css`, `src/st-bridge.js`
- `src/state/store.js`, `validators.js`, `migrations.js` (multi-campaign saves, chat binding, JSON export/import)
- `src/engine/dice.js`, `src/engine/progression/simple-level.js`, `src/engine/inventory.js`
- `src/prompt/assembler.js` (4-Tier stack + Anthropic/prefix cache support) & `src/prompt/sidecar.js` (delta extraction + undo)
- Mobile UI shell: Slim Top HUD, Event Chips, Contextual Action Strip (CYOA chips + basic TTRPG check), Bottom Nav + 2-Stage Bottom Sheet (`Character`, `Bag`, `Saves`) + `tests/mobile-harness.html`.

**Acceptance Criteria:**
- Automated unit tests verify Tier 0 + Tier 1 serialized strings remain **100% byte-identical** across 10 simulated turns with changing HP, inventory, and dice rolls.
- Switching between two SillyTavern chats cleanly isolates campaign states; unbound chats render zero HUD elements.
- Mobile viewport verification (`390x844`) confirms zero horizontal overflow, >= `44px` tap targets, and working Peek/Expanded drawer transitions.

### Phase 2: World/Cast Builder, Modular Progression & NPC Memory Books
**Scope:**
- `src/engine/progression/power-scaling.js` & `stat-skill.js` (all 3 modes selectable per campaign)
- `src/engine/memory-books.js` (per-NPC books + information asymmetry)
- `src/prompt/epoch-flush.js` (automated turn-threshold compaction & memory folding)
- `src/prompt/generators.js` + mobile stepper UIs (`world-wizard.js`, `persona-wizard.js` with Manual / Auto / Prompt-Guided flows + Manual/AI Power System config)
- `codex-tab.js` (`Characters` & `Chronicle` views).

**Acceptance Criteria:**
- Unit tests cover all 3 progression strategies (tier-gap dominance + hidden power, independent skill leveling vs. main level, milestone leveling).
- Epoch Flush deterministically folds 12 turns of `volatileDeltas` into NPC Memory Books and Global Chronicle, resets `turnsSinceFlush`, and creates a checkpoint.
- Information asymmetry check confirms NPC A's secret/fact does not appear in NPC B's `knownFacts`.

### Phase 3: Interactive World Map, Geopolitics, Laws & Conflict Engine
**Scope:**
- `src/engine/map-graph.js`, `geopolitics.js`, `conflicts.js`
- `src/ui/tabs/world-tab.js` (touch pan/zoom SVG map, Fog of War, political overlay, tap-to-travel preview, Factions/Diplomacy, Laws, visual Progress Clocks)
- Cross-wired legal checks in `inventory.js`, `hud.js`, and Tier 3 prompt assembly
- Automated off-screen Faction Turns on calendar ticks + Travel-triggered Epoch Flushes.

**Acceptance Criteria:**
- Unit test demonstrates a Conflict Clock filling to max on a calendar tick, automatically flipping a map node's `ownerPolityId`, closing an edge, imposing a new law, and flagging a previously legal player item as contraband.
- Mobile touch test verifies pan/zoom map interaction and tap-to-travel flow at `390x844`.

### Phase 4: Branching Checkpoints, Multi-Profile Routing & Cache Telemetry
**Scope:**
- `src/state/checkpoints.js` (visual checkpoint tree, state-diff preview, rewind/fork integration)
- Dedicated Connection Profile selector for Sidecar/Compaction/World Generation calls
- Live Cache Telemetry indicator in HUD/Codex (estimated prefix cache ratio, Tier 0/1/2/3 token estimates, turns until next Epoch Flush)
- Optional media hooks (NPC portraits & map backdrops via ST image generation).

**Acceptance Criteria:**
- Rewinding to an earlier checkpoint restores exact inventory, map ownership, conflict clocks, and NPC memory books matching that message index.
- Telemetry accurately reports token counts per tier and flags any unexpected Tier 0/1 mutation.