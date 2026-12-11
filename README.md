# Story / Adventure Mode for SillyTavern

A SillyTavern extension that turns a chat into a tabletop-style campaign. It tracks your character's stats, inventory, money and location, the NPCs you meet and the factions that run the world. Dice are rolled in JavaScript before the model writes, so the narrator describes an outcome instead of inventing one. Each turn the model gets a compact summary of the game state alongside the story.

You can play in two styles and switch between them mid-campaign: structured TTRPG with checks and difficulty classes, or choose-your-own-adventure (CYOA), where the narrator offers options you tap. The interface is built for phones in portrait (360 to 430 px wide) and works on desktop as well.

This is version 0.1.0. The automated tests run against a mock of SillyTavern, and some behaviour that depends on SillyTavern's own events (Continue, swipes, deleting messages) has not yet been confirmed on a live install. Export any campaign you care about.

## Requirements

- A current SillyTavern release with the Extensions panel.
- A Chat Completion API is recommended (OpenAI, Claude, OpenRouter, Google and other OpenAI-compatible sources). Text Completion backends such as KoboldCpp or llama.cpp work through a fallback that injects the game state as extension prompts, but without the tier ordering and cache markers described below.
- Optional: Connection Manager profiles, if you want the background calls to use a cheaper or faster model than the narrator.
- Optional: the Image Generation extension, for NPC portraits and map backdrops.

## Installation

1. In SillyTavern, open the Extensions panel and choose "Install extension".
2. Paste `https://github.com/luisklinger194-cmyk/Story-Mode` and confirm.
3. Reload the page. A "Story / Adventure Mode" card appears among the extension settings.

There is no build step. The extension is plain ES modules and CSS.

## Getting started

The extension does nothing in a chat until a campaign is bound to it: no HUD, no extra buttons, no changes to the prompt.

1. Open a chat with the character you want as Game Master.
2. In the extension card, tap "Start New Adventure". This creates a small default campaign (one city, one law, a scout named Kael) and binds it to the chat. The card also lists your three most recent campaigns to bind instead. If one of them is already bound to another chat, its button reads "Fork", which copies the campaign so the two chats never share state.
3. To build your own world instead, tap "Build a World" in the extension card, or later open the Codex tab, then "Saves & Setup", then the World Builder. It has five steps: genre and seed, power system, polities and laws, starting map, and cast and starting hook. You can fill each step by hand or press "AI Reroll" to have the model draft it. You also choose the progression system and the play mode here. Finishing the wizard creates a new campaign and binds it to the current chat.
4. The Persona Creator sets up your character in one of three ways: manual entry, fully generated, or generated from a short description you write.
5. Send your first message.

"Unbind Chat" in the extension card returns a chat to normal SillyTavern behaviour. The campaign itself is kept.

## Playing

The screen gets three additions. A slim HUD at the top shows your location and its law status, HP and energy, the day, and a warning dot when a faction conflict is close to resolving. A strip above the message box holds quick actions. A bottom bar opens four tabs in a drawer that peeks at 55% of the screen height, so you can still read the last message, and expands to 95%.

In TTRPG mode the strip offers a check roller with difficulty presets (Easy 10, Moderate 13, Hard 16, plus a narrative fail, partial, full outcome in the Simple Level system), advantage and disadvantage. A roll is queued and sent with your next message as a fixed result the narrator is told to honour. In CYOA mode the narrator ends each reply with options inside `<choices>` tags. They appear as chips; tapping one puts it in the message box. A setting hides the raw `<choices>` block in the chat.

Under each narrator reply, an event chip lists what changed that turn (damage, gold, items, skill progress, NPC attitudes) and has an Undo button. If you edit a narrator reply, the extension takes back what it read from the old text and reads the new text again.

The tabs:

- Character: the sheet for the active progression system, the world's power system, and a check roller.
- Bag: inventory with filters (All, Equipped, Consumables, Key, Contraband), slot or weight load, and Use, Equip, Drop and "Reference in chat". Items that break local law are flagged.
- World: a pan-and-zoom map with fog of war and territory colours, travel previews (hours, danger, laws at the destination), faction cards with a diplomacy matrix, the laws where you stand and your bounty, and conflict clocks.
- Codex: NPC memory books (what each NPC knows, their history with you), the campaign chronicle with prompt-cache statistics and settings, and saves with checkpoints, export and import.

There are three progression systems, chosen per campaign:

- Simple Level: levels from milestones, a few narrative traits, d20 plus half your level plus trait bonuses.
- Stat & Skill: attributes, one main level and individual skills that level up as you use them. Checks are d20 plus attribute modifier, skill level and gear against a DC.
- Power Scaling: power tiers with a perceived tier that can hide your true strength, breakthrough progress, and contests decided largely by the gap between tiers.

## How the prompt is built

For a bound chat the extension rewrites SillyTavern's Chat Completion prompt into four layers, ordered from least to most changeable so that prompt caching keeps working:

| Tier | Contents | Changes |
| --- | --- | --- |
| 0 | GM instructions, rules of the progression system, world bible, power system, factions, your core persona | Only when you edit the campaign setup |
| 1 | Chronicle so far, political map, laws, conflict clocks, memory books of NPCs at your location | Only at an epoch flush |
| 2 | The chat messages since the last flush, unedited | Grows by one turn at a time |
| 3 | Live state: HP, money, inventory, location, alerts, NPC standings, the queued roll | Every turn, placed just before your latest message and never saved into the chat |

Because tiers 0 and 1 stay identical between flushes, providers that cache prompt prefixes (including local KV caches) can reuse them. With Claude, directly or through OpenRouter, the extension also adds explicit cache breakpoints.

Normal, swipe, regenerate and Continue generations are rewritten. Quiet generations from other extensions and Impersonate are left alone. System messages that SillyTavern built (character card, World Info, Author's Note, other extensions' prompts) are carried into Tier 3, up to a budget of 12,000 characters by default. If they are longer, the rest is cut and a warning appears once per chat; the "Lore budget" setting raises the limit.

## State tracking and epoch flushes

After each narrator reply, a second, background request (the sidecar) reads the exchange and returns a JSON list of changes: HP, energy and money, items gained or used, skill progress, NPC attitude and status, bounties, conflict progress and time passed. On Chat Completion backends the request carries a JSON schema so the model answers in the right shape; if the backend cannot use the schema, the extension asks again without it. The extension validates the JSON before applying it. If the call fails or times out, the chat is not affected and a notice offers Retry. You can switch the sidecar off; the turn counter and rolls keep working, but nothing else updates by itself.

Every so often the extension runs an epoch flush. It summarises older turns into the chronicle (keeping the last six verbatim), folds recent NPC changes into their memory books, applies the results of finished faction conflicts, rebuilds Tier 1 and saves a checkpoint. A flush happens after 12 turns, when you travel to another map location, when a conflict clock ticks over or completes, and when you tap "Compact & Checkpoint" in the Chronicle tab.

## Settings

All settings are in Codex, Chronicle, under "Multi-Profile Routing & Engine". Numbers outside the allowed range are pulled back to the nearest limit.

| Setting | Default | What it does |
| --- | --- | --- |
| `sidecarConnectionProfile` | active profile | Connection profile for the sidecar |
| `compactorConnectionProfile` | active profile | Connection profile for chronicle summaries at a flush |
| `generatorConnectionProfile` | active profile | Connection profile for the World Builder and Persona Creator |
| `cacheControlMode` | `auto` | `auto`, `anthropic` (always add cache breakpoints) or `none` |
| `sidecarEnabled` | `true` | Run the sidecar after each reply |
| `stripChoicesFromDisplay` | `false` | Hide `<choices>` blocks in the chat view |
| `autoSendChoiceChips` | `false` | Send a CYOA choice immediately instead of filling the message box |
| `epochTurnLimit` | `12` | Turns between automatic flushes |
| `slidingWindowTurns` | `6` | Recent turns kept verbatim at a flush |
| `maxCheckpoints` | `25` | Checkpoints kept per campaign (5 to 50) |
| `preservedContextMaxChars` | `12000` | Lore budget: characters of World Info and other SillyTavern prompts carried into Tier 3 (0 to 60,000) |
| `sidecarTimeoutMs` | `15000` | Sidecar timeout |
| `compactorTimeoutMs` | `25000` | Compactor timeout |
| `generatorTimeoutMs` | `45000` | World Builder and Persona Creator timeout |
| `generatorMaxTokens` | `2560` | Output token limit for the generators |

## Saves, checkpoints and data

Campaigns, including their checkpoints, are stored in SillyTavern's extension settings, which means in `settings.json`. Checkpoints share every part of the world and every NPC book that did not change between them, so a campaign with 12 NPCs and 25 checkpoints takes about 110 KB instead of 520 KB. The link between a chat and its campaign is stored in the chat's metadata. A campaign belongs to one chat at a time: binding one that is already in use elsewhere offers a fork instead.

In Codex, "Saves & Setup" you can switch campaigns, save a checkpoint, preview what a rewind would change, rewind, fork a checkpoint into a new campaign, and export or import a campaign as JSON. Imported files are validated field by field, and the stored prompt text is rebuilt from the validated data rather than trusted. Portrait and map images are only loaded from SillyTavern's own server or from inline data, never from outside addresses.

Event chips and the changes behind them are saved in the chat's metadata, so they come back after a page reload. Undo after a reload reverses the recorded changes but does not turn back the clock, because the full pre-turn snapshot is only kept in memory.

## Development

```sh
npm install
npm test
```

Tests use Vitest and a mock SillyTavern adapter (`src/st-mock-adapter.js`). To try the interface without SillyTavern, serve the repository root with any static server, for example `python3 -m http.server`, and open `tests/mobile-harness.html` in a browser window or device emulator at 390x844.

Layout:

- `index.js`: entry point, mounts the UI and wires the runtime.
- `src/st-bridge.js`: the only module that talks to SillyTavern.
- `src/engine/`: dice, progression systems, inventory and law checks, map, geopolitics, conflict clocks, NPC memory books.
- `src/prompt/`: prompt assembly, sidecar, epoch flush, generators, cache telemetry, image prompts.
- `src/state/`: campaign store, validators, migrations, checkpoints, undo registry.
- `src/runtime/`: SillyTavern event handling and user actions.
- `src/ui/`: HUD, action strip, bottom sheet, tabs and wizards.

`SPEC.md` describes the data model and the planned phases. `AGENTS.md` lists the rules the code has to keep, such as the prompt-cache invariants and the 44 px minimum touch target.

## License

GNU Affero General Public License v3.0, the same license as SillyTavern. See `LICENSE`.
