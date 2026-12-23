# Game Development Agent — Game Rules & Acceptance Contract

This framework belongs to the dedicated Game Development Agent. It does **not** modify Katie's top-level orchestrator, global retries, budgets, permissions, database or deployment controls.

## Before coding

For every game, including an original game, build a versioned rules record understood by `validateGameRules` in `lib/game-development/rule-contract.mjs`:

- `game`: stable id, title, explicit edition, `kind` (original or reproduction).
- `sources`: id, kind (user, official, authorized_reference, other), reference, official edition when applicable. Cite source links and where applicable relevant page/rule numbers in reference text. A citation is not proof that the source was read.
- `rules`: stable id, description, category (setup/action/turn/phase/combat/randomness/information/victory/persistence/reset/ui/other), status (verified, approved_interpretation, unresolved), sourceIds. User-approved interpretations need a user decision source.
- `unknowns`: id, question, open/resolved status, blocking true/false, affected ruleIds, and decisionSourceId if resolved. No invented edition mechanics. A blocking unknown prevents the contract from becoming ready.
- `invariants`: stable id, description, ruleIds. Examples: illegal action preserves state; turn ownership rotates correctly; victory states become terminal; seeded outcomes replay deterministically.
- `stateModel`: JSON-serializable initialState and an explicit phases array (empty for a game with no phases).

Do not include unlicensed imagery, copied rulebook text, unsupported assumptions, or invented gameplay. Identify the source edition and contradictions before claiming fidelity.

## Acceptance evidence

Write a separate `acceptance` object with matching gameId, schemaVersion and scenarios. Each scenario has id, description, kind, ruleIds, invariantIds and steps. A new game plan has schemaVersion 2, which adds what the next chapter describes. A plan in schemaVersion 1 stays valid, and so does a follow-up project of such a plan; it cannot register positions, a computer player or the `from` of a scenario.

- **Model**: steps are `{action:{type,...},expectedState:{...}}`. Check every state snapshot exactly with `runGameModelAcceptance(spec,acceptance,realGameTransition)`. The transition must not mutate input state. Include illegal/boundary actions, phase changes, turn ownership, victory states, persistence-related transitions and seeded events as appropriate.
- **Browser**: steps follow the existing browser runner: goto(path), click(selector), fill(selector,value), expectVisible(selector), expectText(selector,value). Require visible assertions of gameplay. Browser scenarios must execute through the authorized real-browser harness against an actual built route and the immutable private Preview, with source-bound receipts.
- Every verified/approved rule needs acceptance coverage; unresolved rules cannot be claimed as passed. Preflight `contractReady` means the **contract is ready for execution**, not that the game is released.
- The model runner deliberately returns `browserChecks: 'NOT_RUN'` and `readyToRelease: false`. A green model receipt is never a substitute for real browser evidence.

Track each rule ID → source/edition → invariant → model/browser scenario → verified run ID and immutable commit. Report exactly which tests were executed and their results.

## Acceptance schemaVersion 2

Registered moves alone show neither how a computer player decides nor what the engine does away from those moves. In schemaVersion 2 the verifier plays the game through an interface that is the same for every game.

```
acceptance = {schemaVersion: 2, gameId, scenarios, positions, opponent}
scenario   = {id, description, kind, ruleIds, invariantIds, steps, from?}   from: the id of a position, only with kind model
positions  = [{id, state}]                                                  1 to 24
opponent   = null | {path, levels: [{id, sound, beats?}], movems?}          1 to 4 levels; null: the game has no computer player
```

### The engine file

The file at `enginePath` has no imports and exports three functions:

- `transition(state, action)` returns the next state. It returns the state unchanged for an action that is not legal.
- `legalActions(state)` returns every legal action of the side that acts. The list is empty exactly when the game is over. An action with free text cannot be listed in full: list a few fixed examples, each wherever it is legal.
- `status(state)` returns `{over, toMove, winner}`. `toMove` is null exactly when the game is over. `winner` is null before that and for a draw; otherwise it names the side as `toMove` names it.

It holds the play only. The computer player, page modes and levels are outside. `transition` may know an action of the page, such as a reset, but `legalActions` never lists it. Choices before play are legal actions of their phase. The engine reads no clock and makes no random choice: chance comes only from a seed in the state, so that a run can be repeated. An outcome such as a throw is never a field of an action, never an entry of `legalActions` and never a side in `toMove`: a computer player would choose its own dice, and in games between levels the dice would take the seat of a player.

### Positions

A position is a state the game can be in. Its `state` holds the top-level fields that differ from `initialState`, with every field the engine derives set as the engine sets it. A model scenario starts in the position that `from` names, so that a rule which applies late needs one or two steps instead of a line of play from the first move. Every rule of category action, turn, phase, combat or victory that is not unresolved is cited by a model scenario. A rule of the page has category ui.

The page opens in a registered position when its address has `?position=<id>`, whatever the browser has stored; without the parameter it opens as usual. At least one browser scenario does this. Register a finished game too and open it there: the independent reviewer then sees one. The address is the path of `finalContract`, because no other page has to know positions. When a level is sound, register also a position in which the side to act can win at once and one in which it must prevent a loss, as far as the game has such states: in a long game random play may never come near an end, and then nothing else would test the level.

### The computer player

`opponent.path` is a file of its own. It exports `chooseAction(state, level)`, which returns one of `legalActions(state)` for whichever side acts. It imports the engine and nothing else. It may call `Math.random`, which the verifier seeds, but it reads no clock: a search is bounded by depth, not by time.

- `sound: true` says that a level takes a win it can have at once and, where a safe action exists, prevents a loss: one that its own action would bring at once, or the next move of another side. `false` is for a level that the brief wants weak or random, and for every level where the state holds something a level must not know, such as throws to come from a seed, hidden cards or ships: the verifier sees what really follows, and a fair player cannot.
- `beats: [<level id> | "random", wins, games]` says how many of its games a level wins against another level or against random play. All games of a plan together are at most 20.
- `movems` is the longest time of one move, 50 to 5000 milliseconds of processor time on the verifier. What other processes run meanwhile takes up to half of a measured time off, because two processors may share one core: a busy machine makes no computer player too slow.

Declare `beats` and `movems` only where the brief states them. A strength that the rules do not allow cannot be repaired in the code. The first two actions of every game are random, the sides change from game to game, and a draw is no win. In a game that good play draws, a level that never loses therefore wins 9 of 10 games against random play for about half of all game ids only, and 7 of 10 for nearly all (measured on a board of three by three). Where the brief gives no number, declare at most 7 of 10 in a game that good play draws or that has chance, and no `beats` between two strong levels there.

### What the verifier checks

One sandboxed process plays the game (`scripts/project-game-probe.mjs`): first the registered scenarios, then random games from the initial state and from every position, then the decisions of the computer player in positions of these games, then its games. The seeds are fixed, so a repeated check of the same code sees the same games. Every call and every sample is limited by processor time (`PROBE_LIMITS`). A call that does not return is a failure of the game. A machine that does not give a call its time makes the check inconclusive.

| Codes | What must hold |
| --- | --- |
| `engine-interface`, `engine-threw`, `engine-call-did-not-return`, `engine-uses-chance-or-clock` | the three functions exist, return, and use neither chance nor a clock |
| `model-scenario` | the engine reaches the state that a registered model scenario expects after each step |
| `input-mutated`, `not-deterministic`, `unserializable-state` | a call leaves its input unchanged, gives the same result again, and its state survives as JSON |
| `status-inconsistent`, `duplicate-legal-action`, `legal-action-changed-nothing` | `status` and `legalActions` agree; every listed action is listed once and changes the state |
| `terminal-state-changed`, `unlisted-action-accepted` | a finished game stays as it is, and an action that is not listed changes nothing |
| `opponent-interface`, `opponent-threw`, `opponent-call-did-not-return`, `opponent-reads-clock`, `opponent-illegal-action` | every level answers with a legal action |
| `opponent-missed-win`, `opponent-allowed-loss` | the levels with `sound: true` keep what that says |
| `opponent-beats-not-met`, `opponent-games-unfinished`, `opponent-too-slow` | `beats` and `movems` are kept, and the games end within their time |

A finding names the level, the scenario or position, the action and, where there is one, the better action. The coder runs the same checks with `node scripts/project-game-probe.mjs --local <request file>`. The receipt `project-game-model.json` says for every level how many positions were judged, how many of them held a win or a loss, how many games were played and won, and whether a limit cut the sample.

### What it does not check

- Strength beyond `sound` and `beats`, such as a depth of search that the brief names, and the time of a move on a real phone.
- Whether the page asks the checked module, with the level the player chose. The browser scenarios and the reviewer look at the page.
- A rule that is missing from the engine and from the registered scenarios, a wrong expected state, or a position the game cannot be in.
- Whether a computer player uses something it must not know, such as throws to come, shuffled cards or hidden information. Its levels have `sound: false`, and `beats` is what the plan can ask of them.

## Workflow / authority

1. Identify the correct game edition and user outcome.
2. Research primary evidence, identify unknowns and request decisions only when material.
3. Define the game rules, game-state model, acceptance scenarios, and bounded vertical slices.
4. Write rules separately from UI, networking, persistence and AI so the transition model can be tested deterministically.
5. Implement only authorized scope using existing draft-PR development and independent review.
6. Independently test the actual game. Report runnable preview, supported rules, remaining gaps, and user instructions.
7. Escalate infrastructure failures; do **not** recode a verified game simply because infrastructure crashed. Platform-wide orchestrator and CI ownership remain with other agents.

## The 3×3 regression fixture

`tests/game-rule-contract.test.mjs` demonstrates the contract with the user-approved rules of pilot `a03df077-9cf9-4e26-a819-fd40535b57e3` (historical final game commit `0720c514a14500535cbf50ee956066e237ab4e67`). This fixture checks the framework against **illustrative pure game logic**, not that immutable app's real browser runtime. The original pilot has separate browser acceptance and user verification for movement, reload persistence and reset.

This is **step 2** of [game-development specialist issue #553](https://github.com/mfackrell/katie/issues/553). A later, separate task should validate a new turn/phase mechanic using the dedicated Game Development Agent before attempting Fortress America.