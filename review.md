# Code review: Story / Adventure Mode extension

Status: this review describes the code at commit `f3ad31f`. Commit `cdeee37` addressed its findings, so line numbers and descriptions below no longer match the current code. Keep it as a record, not as a list of open bugs.

Reviewed on 2026-12-11 at commit `f3ad31f` (branch `claude/zealous-hypatia-i6tsnt`, Phase 4). I read every file under `src/`, plus `index.js`, `style.css`, `manifest.json` and the tests. The existing suite passes (34 tests in 10 files). Each bug below marked "Reproduced" was confirmed with a small Node script against the real modules. I also rendered `tests/mobile-harness.html` in Chromium at 390x844 and measured every visible control on all four tabs.

Some findings depend on how SillyTavern itself behaves (which events fire when, and with which arguments). I could not run a live SillyTavern instance, so those are flagged in the text and collected again in "Open questions about SillyTavern behaviour" at the end.

Severity scale used here: High means state corruption, code execution or a broken core feature that a normal user can hit. Medium means wrong results or data loss in common situations. Low means edge cases, polish or rule drift.

## Index

| ID | Severity | Area | Short title |
| --- | --- | --- | --- |
| S1 | High | Security | LLM output can pollute `Object.prototype` (npcId / skillId `__proto__`) |
| S2 | High | Security | Slash-command injection through `/sd` portrait and backdrop prompts |
| S3 | Medium | Security | Imported campaigns keep hidden prompt text and unvalidated sub-trees |
| S4 | Low | Security | Imported `backdropUrl` loads arbitrary remote images |
| B1 | High | Prompt | Tier 2 is sliced by chat index on a different array; history and the latest user message vanish |
| B2 | High | Prompt | Every chat-completion generation is rewritten, including quiet, impersonate and continue |
| B3 | High | State | Epoch flush overwrites changes made while it waited; flushes can overlap |
| B4 | High | State | "Continue" applies the same turn's delta twice |
| B5 | High | State | A late sidecar result after a swipe or delete lands on the wrong message |
| B6 | Medium | State | Swiping back to an earlier swipe drops that swipe's state changes |
| B7 | Medium | State | Undo restores a whole snapshot, wipes later turns and survives rewinds |
| B8 | Medium | State | With the sidecar off, the turn counter never moves and no flush ever triggers |
| B9 | Medium | Data loss | Portraits vanish at every flush; export drops more fields |
| B10 | Medium | State | Non-standard NPC status resets to "alive" at the next flush |
| B11 | Medium | State | Checkpoint IDs collide once 50 checkpoints exist |
| B12 | Medium | Engine | `consume` always removes exactly one item |
| B13 | Low | Engine | Skills created by the sidecar get an empty name |
| B14 | Low | UI | Creating an NPC with an existing name overwrites that NPC's memory book |
| B15 | Low | Engine | Fractional hours are dropped; locale-dependent sort keys |
| B16 | Low | UI | Travel card leaks the owner of unexplored nodes |
| B17 | Low | UI | Export can throw inside the click handler |
| I1 | Medium | Integration | Text-completion backends never receive the tier prompts |
| I2 | Medium | Integration | One campaign can be bound to several chats |
| I3 | Low | Integration | 1024-token cap and 15 s timeout for generators; timeouts don't cancel |
| P1 | Medium | Performance | Campaigns and 50 full checkpoints live in `settings.json` |
| P2 | Low | Performance / UX | Every store event rebuilds the whole UI and wipes typed input |
| R1 | Low | AGENTS.md | Tier 1 contains live NPC relationship scores |
| R2 | Low | AGENTS.md | Nine source files exceed the 350-line target |
| R3 | Low | Hygiene | Dead setting and a state-to-bridge import |
| U1 | Low | UX | Destructive and repeatable actions lack confirmation or a busy state |
| U2 | Low | Accessibility | The closed bottom sheet stays keyboard-focusable |
| T1 | Low | Tests | No tests cover the wiring in `index.js` or hostile input |

## Security

### S1. LLM output can pollute Object.prototype (High, reproduced)

`src/state/delta-validator.js:167` accepts any string as `npcId`, and `src/prompt/sidecar.js:248` then reads `next.npcs?.[npcDelta.npcId]`. `sanitizeJsonValue` strips `__proto__` as a key but not as a value, so a sidecar reply containing `{"npcDeltas":[{"npcId":"__proto__","trustDelta":5,"newStatus":"dead"}]}` resolves `existing` to `Object.prototype`. Lines 250 to 262 then write `relationship` and `status` onto it. After one such reply, `({}).status === "dead"` and `({}).relationship` is `{"trust":5,"fear":0,"affinity":0,"debts":[]}` for every object in the SillyTavern page, which can break SillyTavern and other extensions in ways that are hard to trace. `npcId: "constructor"` writes the same fields onto the global `Object` function instead.

The same pattern exists for skills: `src/engine/progression/stat-skill.js:257` to `:267` index `prog.skills[skillId]`, and `skillId: "__proto__"` passes the regex at line 255. Reproduced: `({}).xp` becomes `NaN` and the chip reads `undefined +500 XP`.

The sidecar reads the narrator's reply, which in turn reads character cards, lorebooks and user input, so anyone who can get text into the story can trigger this.

To fix it, reject `__proto__`, `constructor` and `prototype` as id values in `delta-validator.js` (an allow-list such as `/^[a-z0-9_-]{1,80}$/` minus those three words is simplest), use `Object.hasOwn(map, id)` before every id lookup in `sidecar.js`, `stat-skill.js` and `memory-books.js`, and consider `Object.create(null)` or `Map` for `npcs`, `skills` and `bounties`. The same keyed writes appear in `src/prompt/generators.js:257`, `src/state/validators.js:349` and `src/ui/tabs/codex-characters.js:74`; there a `__proto__` id only swaps the local map's prototype, but the guard belongs there too. Add a regression test for both payloads.

### S2. Slash-command injection through /sd prompts (High)

`src/st-bridge.js:296` builds `/sd quiet=true mode=... ${safePrompt}` and only replaces double quotes. STscript treats `|` as a command separator and expands `{{macros}}` and `{: ... :}` closures inside arguments. The portrait prompt (`src/prompt/media.js:12`) includes the NPC's `name` and `role`, which come from sidecar stubs (narrative text) or the World Builder LLM, and the world `genre` and `tone`. An NPC named `Vex | /setvar key=x 1` or carrying a `{{setvar::...}}` macro runs that command when the user taps "Generate Portrait". A pipe to a destructive or message-sending command works the same way.

To fix it, escape `|`, `{{`, `}}`, `{:`, `:}` and backslashes before building the command, or strip everything outside a conservative character set from name, role, genre and tone. Calling the image generation extension's function directly instead of going through the slash-command parser would remove the problem entirely.

### S3. Imported campaigns keep hidden prompt text and unvalidated sub-trees (Medium)

`validateCampaignState` (`src/state/validators.js:269`) normalises the player, polities and NPCs but passes these through with at most an "is a plain object" filter: `memory.cachedTier0` and `memory.cachedTier1` (any string, lines 424 to 425), `checkpoints` with their full snapshots (428), `world.conflicts` including `onCompleteEffects` (388), `map.nodes` and `map.edges` (390 to 391), `world.diplomacy` (387), `memory.volatileDeltas` (426) and non-string `globalChronicle` entries (419).

Two consequences. First, `store.importCampaign` only rebuilds the cached tiers when they are empty (`src/state/store.js:262` to `:267`), so a shared campaign file can carry a Tier 0 system prompt that differs from anything visible in the UI, and the narrator follows it for the whole campaign. Second, `rewindToCheckpoint` (`src/state/checkpoints.js:230` to `:233`) copies `snapshot.player`, `snapshot.world` and `snapshot.npcs` straight into the live campaign, so validation can be bypassed entirely by rewinding to an imported checkpoint. Bad numbers there (for example `hp: "abc"`) turn into `NaN` in the HUD and in Tier 3.

To fix it, always rebuild `cachedTier0` and `cachedTier1` on import, validate nodes, edges, conflicts, effects and diplomacy entries with the same field-by-field approach used for polities, and run checkpoint snapshots through the validator either on import or at rewind time.

### S4. Imported backdropUrl loads arbitrary remote images (Low)

`src/state/validators.js:393` accepts any string as `map.backdropUrl`, and `src/ui/tabs/world-svg-map.js:97` assigns it to `img.src`. A shared campaign file can point it at an external server, which then learns the user's IP address and when they open the World tab. Accept only same-origin relative paths (what `/sd` returns) plus `data:` and `blob:` URLs, and apply the same rule to `portraitUrl` once B9 keeps it.

A related game-integrity note: the sidecar clamps let a single turn move currency, HP and max HP by up to 10000 (`src/state/delta-validator.js:42`). A player who writes "I find a chest with 9,000 gold" will usually get it. Tighter per-turn caps, or caps relative to current values, would keep the economy from being talked into anything.

## Prompt assembly and generation

### B1. Tier 2 is sliced by chat index on a different array (High, reproduced)

`src/prompt/assembler.js:300` to `:304` filters SillyTavern's finished prompt (`eventData.chat`) to user and assistant messages, then drops the first `lastFlushedMessageIndex + 1` of them. That index was computed in `executeEpochFlush` from `bridge.getChatMessages()`, the full chat log. The prompt array is a different list: it is already trimmed to the context size, leaves out hidden messages and may contain example dialogue.

Reproduced with a prompt of 40 messages plus the user's newest message and `lastFlushedMessageIndex = 150`: the assembled stack is three system messages and nothing else. The narrator receives neither history nor the user's message. In shorter chats the offset is only a few messages off, so recent turns quietly disappear instead.

To fix it, build Tier 2 from `bridge.getChatMessages()` with the same filtering the flush uses (skip `is_system` and hidden messages), or tag messages with their chat index before the prompt is built and slice by tag. Never let the latest user turn be sliced away. Deleting messages after a flush has the same effect, because the stored index then points past the real chat; I2 makes it worse.

### B2. Every chat-completion generation is rewritten (High)

The `CHAT_COMPLETION_PROMPT_READY` handler (`index.js:496` to `:519`) replaces the prompt of every non-dry-run generation in a bound chat. Three problems follow from that.

The adventure stack replaces quiet generations from other extensions, such as Summarize and the prompt-writing step of image generation, and from this extension's own portrait button. Their instruction is a system message, the assembler drops all system messages, and they come back with story prose.

Impersonate and Continue break too. Impersonate's instruction is dropped, so the model writes as the GM. For Continue the last message is the assistant's partial reply, and Tier 3 is appended after it (line 334), so the model no longer continues its own text and the continue nudge is gone.

Every system message SillyTavern built is thrown away: character card, persona, World Info and lorebook entries, Author's Note, and anything other extensions inject. Users lose their lorebooks the moment a campaign is bound, without being told. On top of that, `consumePendingRoll()` runs for whichever generation comes first, so a quiet generation can eat the staged roll and the real turn goes out without `pre_resolved_check`.

To fix it, record the generation type (from `GENERATION_STARTED` or the generate interceptor) and leave quiet and impersonate prompts alone. Handle Continue so the partial assistant message stays last. Consider carrying World Info and other extension prompts into Tier 3 or a fourth slot instead of dropping them, and consume the pending roll only for normal and swipe generations.

### I1. Text-completion backends never receive the tier prompts (Medium)

`CHAT_COMPLETION_PROMPT_READY` only fires for Chat Completion APIs. With a text-completion backend (KoboldCpp, llama.cpp, text-generation-webui and others) the HUD and the sidecar still run, but the narrator never sees Tier 0, 1 or 3, so the mechanics are invisible to it. `bridge.setExtensionPrompt` exists but is only ever called with an empty string (`index.js:100`). Either inject a fallback through `setExtensionPrompt` for text completion, or detect the API and tell the user that Adventure Mode needs Chat Completion.

### I3. Token cap, timeout and cancellation for LLM calls (Low)

Requests through a connection profile are capped at 1024 output tokens (`src/st-bridge.js:210`). The polities-and-conflicts generator asks for two or three polities with laws plus conflict clocks, which can run past that and come back as truncated, unparseable JSON. The World Builder also passes the 15 s sidecar timeout to every generator (`src/ui/wizards/world-wizard.js:97`), which slower models miss regularly.

When no profile is set, `generateRaw` does not pass `req.signal` on (`src/st-bridge.js:218` to `:222`), so a sidecar or compactor call that has "timed out" keeps running and still costs tokens. Pass the signal if the installed SillyTavern version accepts one, give generators their own larger timeout and token budget, and make the token cap a setting.

## Campaign state and turn handling

### B3. Epoch flush overwrites changes made while it waited (High)

`runEpochFlush` (`index.js:103` to `:129`) reads the campaign, awaits the compactor for up to 15 s, then stores `res.updatedCampaign`, a clone of the old copy. Any sidecar delta, travel, clock tick, undo or checkpoint that finished in between is lost. A sidecar that applied -10 HP and a sword during a manual flush disappears, while its event chip still shows it. Two flushes can also run at once (manual button, travel and the turn threshold all call it, and the button has no busy state), both producing epoch N+1 and losing one chronicle entry.

To fix it, re-read the latest campaign after the await and apply only the flush's own changes to it (chronicle entry, folded NPC books, counters, Tier 1), and keep a per-campaign "flush in progress" flag that queues or drops a second request. A small per-campaign mutation queue would solve this and B5 together.

### B4. "Continue" applies the same delta twice (High, needs confirmation in SillyTavern)

The `MESSAGE_RECEIVED` handler (`index.js:520` to `:546`) runs the sidecar on the whole message every time the event fires for an index. As far as I know SillyTavern fires `MESSAGE_RECEIVED` again for the same index after Continue, with a type argument of `"continue"`. The sidecar then sees "you find 50 gold" plus the new text and grants another 50. `recordUndoEntry` overwrites the first undo snapshot for that index, so the first application can no longer be undone either. Check the type argument and, for Continue, either revert the existing entry before re-applying or send only the appended text.

### B5. A late sidecar result lands on the wrong message (High)

The sidecar is asynchronous. If the user swipes or deletes the reply before it returns, `handleMessageDeletedOrSwiped` (`src/state/store.js:319`) finds no undo entry and does nothing. The late result is then applied by `runSidecarForTurn` (`index.js:466` to `:473`) for a message the user threw away, and its undo entry is keyed to an index that now belongs to a different message. The next swipe's own result overwrites that entry, so the stale change ("the guard stabs you, -12 HP") can never be undone. Before applying, check that `chat[messageIndex]` is still the same message and swipe (compare `swipe_id` and text, or a generation counter), and drop the result otherwise. The same check is needed for the Retry button, which can fire minutes later.

### B6. Swiping back to an earlier swipe drops its changes (Medium)

`MESSAGE_SWIPED` reverts the current entry and deletes it (`src/state/store.js:319` to `:329`). Swiping to a new swipe is fine because a fresh `MESSAGE_RECEIVED` follows. Swiping back to a swipe that already exists produces no new `MESSAGE_RECEIVED`, so that swipe's mechanical changes are reverted and never come back. Keep one stored delta per swipe and re-apply the stored one when the user swipes to it.

### B7. Undo restores a whole snapshot (Medium)

`undoMessageDelta` (`src/state/store.js:301` to `:317`) replaces player, calendar, NPCs, conflicts, volatile deltas and the turn counter with the snapshot taken before that turn. Undoing turn 5 therefore also erases turns 6 and 7, whose chips still offer "Undo". The snapshot does not include `world.map`, `world.polities` or `world.diplomacy`, so if turn 5 completed a conflict clock, the clock resets while the territory it flipped stays flipped, and completing the clock again applies its effects a second time.

The registry is not cleared on rewind, fork or epoch flush. After a rewind, tapping an old chip restores pre-rewind state and partly undoes the rewind. After a flush, the restored `volatileDeltas` are folded into the chronicle and NPC books a second time. The registry lives only in memory, so all chips disappear on reload, and it is keyed by message index, which shifts when an earlier message is deleted.

To fix it, store an inverse delta per message instead of a full snapshot (or allow undo only for the latest turn), clear or rebase the registry on rewind, fork and flush, and key entries by a stable message identifier rather than the index.

### B8. With the sidecar off, no flush ever triggers (Medium)

When `sidecarEnabled` is false, `index.js:531` to `:540` calls `applyValidatedDelta` only to record a roll chip and throws away the updated campaign, so `turnsSinceFlush` never increases. The turn-threshold check only runs inside `runSidecarForTurn`. Users who switch the sidecar off never get an automatic epoch flush, so Tier 2 grows without limit and the chronicle stays empty. Increment the counter and run `shouldTriggerEpochFlush` on this path as well.

### B9. Portraits vanish at every flush; export drops more fields (Medium, reproduced)

`handleGeneratePortrait` stores `npcs[id].portraitUrl` (`index.js:242` to `:244`), but `foldVolatileDeltasIntoBooks` rebuilds every book through `createNpcMemoryBook` (`src/engine/memory-books.js:204`), which returns a fixed field list without `portraitUrl`. Reproduced: the URL is `undefined` after one flush. Export and import go through `validateCampaignState`, which also drops `portraitUrl`, plus `memory.activeCheckpointId` and `memory.branchName` (reproduced), and caps Simple Level traits at 10 although the game lets the sidecar add more. Carry these fields through `createNpcMemoryBook` and the validator, and add a round-trip test (create, play, flush, export, import, compare).

### B10. Non-standard NPC status resets to "alive" (Medium, reproduced)

The sidecar writes any 40-character string into `existing.status` (`src/prompt/sidecar.js:260` to `:262`). `createNpcMemoryBook` only keeps the six statuses in `VALID_STATUSES` and falls back to `"alive"` (`src/engine/memory-books.js:67`). Reproduced: `newStatus: "deceased"` shows as "deceased" until the next flush and then the NPC is alive again. Map common synonyms (deceased, killed, slain) to the fixed set in the validator, reject the rest, and tell the sidecar the allowed values in `SIDECAR_SYSTEM_PROMPT`.

### B11. Checkpoint IDs collide once 50 exist (Medium, reproduced)

`createCheckpoint` derives the sequence number from `checkpoints.length + 1` (`src/state/checkpoints.js:40` to `:41`) and trims the list to 50 (line 68). From then on every new checkpoint gets sequence 51, so two checkpoints with the same epoch and message index share an ID. Reproduced: 52 saves at the same message give 50 checkpoints with 49 distinct IDs. Rewind and fork use `find` by ID and pick the wrong one, and the tree view mis-parents entries. Use a counter stored in `memory` or a random suffix.

### B12. consume always removes exactly one item (Medium, reproduced)

The validator keeps `quantity` for consume ops (`src/state/delta-validator.js:74`) and the sidecar schema advertises it, but `applyInventoryOps` calls `consumeItem` (`src/engine/inventory.js:319` to `:321`), which is hard-coded to remove one. Reproduced: consuming 3 arrows from 10 leaves 9. Pass `op.quantity` through for consume, as the remove branch already does.

### B13. Skills created by the sidecar get an empty name (Low, reproduced)

The validator turns a missing skill name into `""` (`src/state/delta-validator.js:128`), and `stat-skill.js:260` falls back with `??`, which does not catch an empty string. Reproduced: a new `lockpicking` skill is stored with `name: ""` and the chip reads ` +25 XP`. Use `||` or have the validator leave the field undefined.

### B14. A duplicate NPC name overwrites the existing memory book (Low)

Manual NPC creation in `src/ui/tabs/codex-characters.js:66` to `:75` derives the ID from the name, so adding a second "Guard" silently replaces the first guard's facts, secrets and history. Check for an existing ID and append a suffix, as `addItem` already does for items.

### B15. Fractional hours and locale-dependent keys (Low)

`advanceCalendar` floors `timeElapsedHours` (`src/prompt/sidecar.js:149`), so a story told in half-hour steps never moves the clock; carry the remainder in the campaign. The season never changes at all.

`diplomacyKey` sorts the two polity IDs with `localeCompare` (`src/engine/geopolitics.js:21`), and Tier 0 and Tier 1 sort polities, laws, conflicts and NPCs the same way (`src/prompt/assembler.js:33`, `:88`, `:94`, `:111`, `:127`). `localeCompare` depends on the browser locale, so the same campaign opened on two devices can produce different diplomacy keys and different Tier 0 or Tier 1 bytes. A plain code-point comparison (`a < b ? -1 : a > b ? 1 : 0`) is deterministic everywhere, which is what AGENTS.md asks for.

NPC relationship scores are also unbounded between flushes (`src/prompt/sidecar.js:251` to `:254`) and only clamped to -100..100 at the flush.

### B16. Travel card leaks the owner of unexplored nodes (Low)

For an unexplored node the map shows "???" and the card title says "Unexplored Territory", but `src/ui/tabs/world-svg-map.js:318` still prints the destination polity's name, and the card lists its laws. Hide polity and law details until the node is at least rumored.

### B17. Export can throw inside the click handler (Low)

`exportCampaign` throws when validation fails (`src/state/migrations.js:69`), and the Export button calls it without a try/catch (`src/ui/tabs/codex-tab.js:354` to `:356`). The user gets no toast, only a console error. Catch it and show the validation errors.

## Integration with SillyTavern

### I2. One campaign can be bound to several chats (Medium)

The settings launcher (`src/ui/settings-launcher.js:45` to `:53`, first three campaigns) and the Saves tab (`src/ui/tabs/codex-tab.js:339` to `:349`, all campaigns) offer campaigns for binding, including ones already bound to another chat, without a warning. Both chats then write to the same state. `lastFlushedMessageIndex` and the undo registry are message indices from whichever chat wrote them last, so B1 and B7 trigger in the other chat, and two diverging stories share one inventory and one calendar. That is the cross-chat leak AGENTS.md invariant 5 forbids. Either record which chat owns a campaign and refuse or warn on a second binding (offering "Fork into this chat" instead), or keep the per-chat indices in `chat_metadata` rather than in the campaign. SillyTavern's "branch" feature may also copy `chat_metadata`, binding the branch to the same campaign; see the open questions below.

## Performance and storage

### P1. Campaigns and 50 full checkpoints live in settings.json (Medium)

Every campaign is stored in `extension_settings` (`src/state/store.js:52`), which SillyTavern loads at startup and writes back in full on each `saveSettingsDebounced`. Each campaign keeps up to 50 checkpoints, and each checkpoint holds a full copy of world, NPCs, player and the whole chronicle (`src/state/checkpoints.js:52` to `:64`), so the chronicle is copied once per checkpoint and storage grows roughly with the square of campaign length. `updateCampaign` also `structuredClone`s the entire campaign, checkpoints included, on every mutation (`store.js:182`), several times per turn. Long campaigns will slow down every save and bloat SillyTavern's settings backups. Moving checkpoints to separate storage (chat metadata, or files through SillyTavern's file API), storing diffs, or capping chronicle copies would keep `settings.json` small.

### P2. Every store event rebuilds the whole UI (Low)

`store.subscribe(() => syncUi())` (`index.js:489`) re-renders the settings launcher, HUD, action strip, every event chip and the open sheet tab on every store event. Typed text is lost as a result. Tapping a DC preset or Adv/Dis in the roller resets the "Check action" label to "Action Check" and clears the skill selection and the Mask/Counter toggles (`src/ui/action-strip.js:148` to `:153`, `:159` to `:160`). A sidecar result arriving while the user is typing wipes the import textarea, the add-fact field and the add-NPC form, and expanded event chips collapse. Keep roller state outside `render()`, and skip re-rendering a tab whose inputs have focus (or diff instead of rebuilding).

## Project rules from AGENTS.md

### R1. Tier 1 contains live NPC relationship scores (Low)

Invariant 2 forbids "live NPC moods" in Tier 1, but `buildTier1Prompt` writes `relationship` (trust, fear, affinity) into `presentNpcMemoryBooks` (`src/prompt/assembler.js:134`). Because Tier 1 is cached per epoch this does not break the cache, but the narrator sees start-of-epoch values while the current ones never reach it, and Tier 3 has no relationship line. Move the numbers to Tier 3, or put a coarse band that only changes at a flush into Tier 1.

### R2. Files over the 350-line target (Low)

`index.js` (594), `src/state/validators.js` (431), `src/ui/wizards/world-wizard.js` (450), `src/ui/tabs/codex-tab.js` (409), `src/ui/tabs/world-svg-map.js` (381), `src/engine/map-graph.js` (369), `src/prompt/generators.js` (367), `src/prompt/assembler.js` (352) and `style.css` (888). `index.js` is the obvious candidate: the generation and message handlers could move into their own module, which would also make them testable (T1).

### R3. Dead setting and a state-to-bridge import (Low)

`stripChoicesFromDisplay` is defined in `DEFAULT_EXTENSION_SETTINGS` (`src/state/store.js:21`) and never read, so `<choices>` blocks always stay visible in chat. Either implement it or remove it. `src/state/store.js:7` imports `EXTENSION_KEY` from `st-bridge.js`, which pulls the bridge and the mock adapter into the state layer; moving the constant to a small shared module keeps `src/state/` free of bridge imports, in the spirit of invariant 1.

## UX and accessibility

### U1. Missing confirmations and busy states (Low)

"Delete" in the saves list removes a campaign permanently with one tap, right next to "Export JSON" (`src/ui/tabs/codex-tab.js:358` to `:365`), and any other chat bound to it goes dormant. "Start New Adventure" (`src/ui/settings-launcher.js:40`) and "Compact & Checkpoint" (`codex-tab.js:137` to `:141`) can be tapped twice and create two campaigns or two overlapping flushes (see B3). Add a confirm step for delete and disable buttons while their async work runs.

### U2. The closed bottom sheet stays keyboard-focusable (Low)

When closed, the sheet is moved off-screen with a transform and marked `aria-hidden="true"` (`src/ui/bottom-sheet.js:72`, `:150`), but its buttons and inputs stay in the tab order. Screen readers then land on hidden controls. Set the `inert` attribute on the sheet while it is closed.

## Tests

### T1. Coverage gaps (Low)

The 34 tests cover the engines and prompt builders well, but nothing exercises `index.js`: the prompt-ready handler, `MESSAGE_RECEIVED`, swipes, deletes, retries or concurrent flushes, which is where B1 to B8 live. There are no tests with hostile ids (`__proto__`, `constructor`), no round-trip export/import test, no consume-with-quantity test and no checkpoint-ID uniqueness test. The mock adapter in `src/st-mock-adapter.js` is already capable enough to drive these scenarios; each fix above should come with a test that fails today.

## Checked and found sound

The UI never uses `innerHTML` with data (the only use is a clear in `world-tab.js:295`); all text goes through `textContent`, and SVG attributes are set with `setAttribute`. No `eval` or `new Function` anywhere. `JSON.parse` output is run through `sanitizeJsonValue`, which removes `__proto__`, `constructor` and `prototype` keys (S1 is about values, not keys). SillyTavern access is confined to `src/st-bridge.js` as invariant 1 requires. Tier 3 is only injected into the outgoing prompt and never written into chat messages. Dice use `crypto.getRandomValues`. In the harness at 390x844 every visible control on the Character, Bag, World and Codex tabs measured at least 44x44 px, and the page logged no errors.

## Open questions about SillyTavern behaviour

These could not be checked without a running SillyTavern and affect how serious some findings are.

1. Does `MESSAGE_RECEIVED` fire again for Continue and for new swipes, and with which type argument? (B4, B6)
2. What does `MESSAGE_DELETED` pass? I believe recent versions pass the new chat length rather than the deleted index. If so, `handleMessageDeletedOrSwiped` reverts whichever entry sits at that length, which is the wrong message when anything but the last one was deleted.
3. Does `/sd` accept a `mode=` named argument? If not, `mode=face` and `mode=background` in `st-bridge.js:298` are ignored and the text is treated as a free-mode prompt, so portraits and backdrops use the default size.
4. How does SillyTavern's Claude request converter handle system messages whose `content` is an array with `cache_control`? SillyTavern has its own prompt-caching options, and the two may conflict or the array may be flattened.
5. Does "branch from here" copy `chat_metadata`? If it does, branches inherit the campaign binding (I2).
