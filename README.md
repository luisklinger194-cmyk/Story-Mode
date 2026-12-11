# Story / Adventure Mode for SillyTavern

A SillyTavern extension that turns a chat into a tabletop-style campaign. It tracks your character's stats, inventory, money and location, quests, status effects, companions, the NPCs you meet and the factions that run the world. Dice are rolled in JavaScript before the model writes, so the narrator describes an outcome instead of inventing one. Each turn the model gets a compact summary of the game state alongside the story.

You can play in two styles and switch between them mid-campaign: structured TTRPG with checks and difficulty classes, or choose-your-own-adventure (CYOA), where the narrator offers options you tap. The interface is built for phones in portrait (360 to 430 px wide) and works on desktop as well.

This is version 0.1.0. The automated tests run against a mock of SillyTavern, and some behaviour that depends on SillyTavern's own events (Continue, swipes, deleting messages) has not yet been confirmed on a live install. Export any campaign you care about.

## Requirements

- A current SillyTavern release with the Extensions panel.
- A Chat Completion API is recommended (OpenAI, Claude, OpenRouter, Google and other OpenAI-compatible sources). Text Completion backends such as KoboldCpp or llama.cpp work through a fallback that injects the game state as extension prompts, but without the tier ordering and cache markers described below.
- Optional: Connection Manager profiles, if you want the background calls to use a cheaper or faster model than the narrator.
- Optional: the Image Generation extension, for NPC portraits and map backdrops.

## Installation

1. In SillyTavern, open the **Extensions** panel and choose **Install extension**.
2. Paste `https://github.com/luisklinger194-cmyk/Story-Mode` and confirm.
3. A **Story / Adventure Mode** card appears in the Extensions settings panel (reload the page if it does not appear immediately on older SillyTavern builds).

SillyTavern checks this repository for updates automatically (`auto_update: true`). There is no build step—the extension is plain browser-native ES modules and CSS.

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

- Character: resources, the combat panel, the sheet for the active progression system, status effects, abilities, resting, your party and a free dice roller.
- Bag: inventory with filters (All, Equipped, Consumables, Key, Contraband), slot or weight load, and Use, Equip, Drop and "Reference in chat". Items that break local law are flagged. Below the inventory are the shops at your location.
- World: a pan-and-zoom map with fog of war and territory colours, travel previews (hours, danger, laws at the destination), faction cards with a diplomacy matrix, the laws where you stand and your bounty, conflict clocks, and "Edit map" for changing locations and routes.
- Codex: NPC memory books (what each NPC knows, their history with you), the quest journal, the campaign chronicle with prompt-cache statistics and settings, and saves with checkpoints, export and import.

There are three progression systems, chosen per campaign:

- Simple Level: levels from milestones, a few narrative traits, d20 plus half your level plus trait bonuses.
- Stat & Skill: attributes, one main level and individual skills that level up as you use them. Checks are d20 plus attribute modifier, skill level and gear against a DC.
- Power Scaling: power tiers with a perceived tier that can hide your true strength, breakthrough progress, and contests decided largely by the gap between tiers.

## Quests, combat and other game systems

The narrator's replies drive these systems through the sidecar described below, and every one of them can also be changed by hand in the tabs. Whatever involves numbers is worked out in JavaScript, and the result is queued for your next message the same way a check is.

Quests. The sidecar opens a quest when you take on a task, adds and ticks off objectives, and marks quests completed or failed. The Codex "Quests" tab lists them with a checkbox per objective, and you can write your own. The narrator sees each active quest with its next open objective.

Combat. When a fight starts in the story, the sidecar names the enemies with their HP, defense, attack bonus and damage dice. You can also start a fight yourself in the Combat panel. Everyone rolls initiative (d20). On your turn you pick a target and attack: the check goes through your progression system with the target's defense as the DC, so level, skills, tiers and status effects all count. A pass deals your weapon's damage, a critical pass doubles it and a partial success grazes for half. Weapon damage is read from the dice in the equipped weapon's mechanics text ("1d8+1 slashing"); a weapon without dice deals 1d6 and bare hands 1d4. On an enemy's turn you tap "Resolve" and the enemy rolls d20 plus its attack bonus against your defense, which is 10 plus 2 for every equipped piece of armor. Companions in your party fight on your side. The sidecar may add enemies, remove those who flee and end a fight, but it never reports damage.

Status effects. An effect has a name, a modifier to every check, optional HP loss or regeneration per hour, and an optional duration in in-game hours. Effects run down as time passes in the story, while travelling and while resting.

Abilities. An ability costs energy and gives a bonus to its check. "Use" spends the energy and rolls a check (DC 12) with that bonus; an ability without a bonus only spends the energy. The story can teach abilities, and you can add your own.

Resting. A short rest takes one hour and restores a quarter of your HP and half your energy. A long rest takes eight hours and restores everything. Resting is not possible during a fight. Faction clocks tick if a rest crosses into a new day.

Shops. A shop belongs to a map location and has a price multiplier and stock. Buying takes the price from your money and puts the item in your bag; stock with a quantity runs out. A shop pays half its own price for goods it sells, and half of a list price by rarity for anything else (common 4, uncommon 20, rare 80, epic 300, legendary 1000). The narrator sees the shops and prices where you stand, so the story quotes the same numbers the Bag charges.

Companions. NPCs at your location can join your party, follow you when you travel and fight beside you. In a SillyTavern group chat, the Party panel offers to add the group's characters as companions; anyone without a memory book gets a new one.

Dice. The dice roller understands `1d20+3`, keep highest or lowest (`4d6kh3`, `2d20kl1`), exploding dice (`3d6!`), Fate dice (`4dF`) and sums of several terms (`1d8+1d6+2`). A roll can stay private or be queued for the narrator. The last 20 rolls, attacks included, are kept in a log.

Map editing. "Edit map" in the World tab renames and moves locations, changes their discovery state, status and owner, and adds, closes or removes routes. Removing a location also removes its routes and shops; the location you are standing in, a faction capital and the target of an open conflict cannot be removed. The narrator sees map edits from the next epoch flush on.

## How the prompt is built

For a bound chat the extension rewrites SillyTavern's Chat Completion prompt into four layers, ordered from least to most changeable so that prompt caching keeps working:

| Tier | Contents | Changes |
| --- | --- | --- |
| 0 | GM instructions, rules of the progression system, world bible, power system, factions, your core persona | Only when you edit the campaign setup |
| 1 | Chronicle so far, political map, laws, conflict clocks, memory books of NPCs at your location | Only at an epoch flush |
| 2 | The chat messages since the last flush, unedited | Grows by one turn at a time |
| 3 | Live state: HP, money, inventory, location, alerts, NPC standings, status effects, abilities, party, active quests, shops here, the current fight, the queued roll | Every turn, placed just before your latest message and never saved into the chat |

Because tiers 0 and 1 stay identical between flushes, providers that cache prompt prefixes (including local KV caches) can reuse them. With Claude, directly or through OpenRouter, the extension also adds explicit cache breakpoints.

Normal, swipe, regenerate and Continue generations are rewritten. Quiet generations from other extensions and Impersonate are left alone. System messages that SillyTavern built (character card, World Info, Author's Note, other extensions' prompts) are carried into Tier 3, up to a budget of 12,000 characters by default. If they are longer, the rest is cut and a warning appears once per chat; the "Lore budget" setting raises the limit.

## State tracking and epoch flushes

After each narrator reply, a second, background request (the sidecar) reads the exchange and returns a JSON list of changes: HP, energy and money, items gained or used, skill progress, NPC attitude and status, bounties, conflict progress, time passed, and changes to quests, status effects, abilities, fights, the party and shops. On Chat Completion backends the request carries a JSON schema so the model answers in the right shape; if the backend cannot use the schema, the extension asks again without it. The extension validates the JSON before applying it. If the call fails or times out, the chat is not affected and a notice offers Retry. You can switch the sidecar off; the turn counter and rolls keep working, but nothing else updates by itself.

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

Event chips and the changes behind them are saved in the chat's metadata, so they come back after a page reload. Undo on the latest turn restores everything as it was before that turn. Undo on an earlier turn, and any Undo after a page reload, only reverses the recorded changes to HP, energy, money, items, NPC attitudes and bounties. It leaves the clock, progression, conflicts, quests, status effects, abilities, fights, the party and shops as they are, because the full pre-turn snapshot is only kept in memory, and restoring it for an earlier turn would also wipe every turn after it.

## Development

```sh
npm install
npm test
```

Tests use Vitest and a mock SillyTavern adapter (`src/st-mock-adapter.js`). To try the interface without SillyTavern, serve the repository root with any static server, for example `python3 -m http.server`, and open `tests/mobile-harness.html` in a browser window or device emulator at 390x844.

Layout:

- `index.js`: entry point, mounts the UI and wires the runtime.
- `src/st-bridge.js`: the only module that talks to SillyTavern.
- `src/engine/`: dice and dice notation, progression systems, inventory and law checks, map and map editing, geopolitics, conflict clocks, NPC memory books, quests, status effects and resting, abilities, combat, shops, party.
- `src/prompt/`: prompt assembly, sidecar, epoch flush, generators, cache telemetry, image prompts.
- `src/state/`: campaign store, validators, migrations, checkpoints, undo registry.
- `src/runtime/`: SillyTavern event handling and user actions.
- `src/ui/`: HUD, action strip, bottom sheet, tabs and wizards.

`SPEC.md` describes the data model and the planned phases. `AGENTS.md` lists the rules the code has to keep, such as the prompt-cache invariants and the 44 px minimum touch target.

## License

GNU Affero General Public License v3.0, the same license as SillyTavern. See `LICENSE`.
