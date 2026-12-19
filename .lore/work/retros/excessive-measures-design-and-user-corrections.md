---
title: "Excessive Measures: design decisions and user corrections"
date: 2026-12-18
status: completed
tags: [game-design, ai-collaboration, finding-the-fun, playtesting, progression, weapons, enemies, bosses, pacing, pathfinding]
modules: [combat, fields, progression]
related: [.lore/work/brainstorm/wave-pacing.md, .lore/work/brainstorm/canyon-field.md]
---

# Excessive Measures: design decisions and user corrections

December 16–18, 2026 · From the three-wave prototype through The Narrows

## What are you asking the AI to generate?

The first question behind this retrospective was how often the AI got the design right without correction. The user challenged that measure: game development is about finding the fun, and getting something wrong can be what leads a designer to ask the right question. **Was the AI asking those questions?**

When asked that, the AI readily produced questions it had rarely asked during development. The user put the distinction this way:

> What are you asking it to generate? If its a game then you get design. If its a retrospective on the right questions then you get the questions.

The user hadn't supplied new playtest evidence between those two answers. What changed was the work the AI was being asked to do. During development, “What's next?” usually produced another feature. During reflection, the same history prompted questions like “When you died, did you immediately want another attempt?” and “Did you change your strategy because of an enemy, or simply because there were more enemies?”

**Being able to ask a good question when prompted is different from recognizing the moment to ask it.** Consider the first playtest. The player died on Wave 3 and was delighted. The AI sensibly preserved that difficulty. It could also have asked, *What did you want to try differently on the next run?* The answer might have told us whether the player was eager to build a different weapon, practice a dodge, or simply beat Wave 3. We moved on without finding out.

That gap ran through the whole process. We built a routine for checking whether the game worked: reproduce failures, run simulations, inspect the visuals, and have another reviewer challenge the implementation. We had no comparable routine for discovering which moments made the game worth playing. The player had to notice those moments and bring them back into the conversation.

The user described this as part of the art of working with AI more generally: **deciding what kind of thinking the work needs next.** Sometimes that meant giving the AI room to invent. Sometimes it meant interrupting a productive stretch of building to ask what we were trying to discover. The retrospective itself followed that pattern. Asked to account for corrections, the AI catalogued them. It took the user questioning the premise of that exercise to turn the conversation toward finding the fun.

## The first playtest and the next three days

The AI got the first playable build surprisingly close. The player died on Wave 3 and called it “the perfect balance point to continue to layer on functionality.” Two days later, the same player was describing how to tune the last 20% of a raid boss on Wave 60. Much of the design work between those points came from discovering what stopped working as the game grew.

**The AI was most independent when inventing mechanics within an established direction. The user made the biggest corrections to how often players would encounter those mechanics, how long they would matter, and what players would actually notice.** The targeting system, unsafe modifications, and the Board of Directors all came from AI proposals the user welcomed. The AI also built enemies that usually died before demonstrating their abilities and an unlock economy the user could exhaust in minutes.

The difference shows up most clearly in three numbers the user brought back from play: **three minutes** to unlock almost everything, **one second** for an enemy to demonstrate its identity, and **thirty seconds** of waiting after a good boss fight.

## Where the AI got the design right without a correction

### The first build gave the player a reason to invent

The original brief already contained the experimental weapons engineer, deliberately assembled weapons, temporary field upgrades, and persistent research. It even suggested gravity, fire, and death-triggered explosions for the prototype. The AI did not invent that premise. It did choose how to make it playable, including the initial difficulty curve.

The user's first substantive response was to preserve the point at which the player usually died. After the prototype, the user explicitly invited the AI to “just surprise me.” The AI built the Engineering Bench with three component slots, eight combinations, and named, saved builds. The first reported problem was that pressing `R` while naming a weapon activated a shortcut. The user accepted the bench itself. [U01–U07]

### The AI proposed a weapon component the user hadn't requested

When asked what should come next, the AI proposed **Targeting Systems** as a fourth component. The first three slots determined what the weapon did. The fourth let the player decide where it should do it: hit the nearest enemy, aim into a crowd, prioritize a threat, or protect the rear.

The user replied, “This is a great next step love it.” The correction that followed concerned unlock costs, not targeting. This is one of the strongest examples of independent design in the session: the AI identified an unexplored player decision, proposed it without being asked for that feature, and got approval on the first presentation. [U14–U15]

### Unsafe modifications and the Research Department

The brief called for temporary upgrades and persistent discoveries. The AI gave them distinct forms: a choice of three unsafe modifications tailored to the current invention, and research earned by demonstrating particular effects in combat. The user loved the unsafe modifications and asked to continue past Wave 3. The user also approved the research proposal and specifically asked to see the disciplines before the next weapon expansion. [U07–U11]

The initial concepts survived. Their scale, costs, and relationship to one another needed considerably more direction.

## Weapons and progression: three different meanings of variety

The user's objection to the early arsenal was that “fire is always fire.” More fire upgrades could make a weapon stronger without giving its inventor a meaningfully different choice. The user described three ways to earn variety:

| Player question | User's proposed source of variety | What the game gained |
|---|---|---|
| What can I discover by using this build? | Achievement-based research | Disciplines and permanent protocols |
| What can I work toward regardless of build? | Generic purchasing power | Field credits and a component catalog |
| How will this particular run get strange? | Temporary experiments | Run-specific choices and evolutions |

The user also asked for equipment to change the player's appearance, pointing to the visible difference between gravity and rail as a starting point. The AI implemented the purchases, expanded the catalog, and extended the visual feedback. The division between achievement, purchasing, and temporary choice came from the user. [U10–U12]

**The initial economy was a clear miss.** The user reported that one or two runs could exhaust the rewards: “Basically the entire game is complete in 3 minutes.” The brief had floated a 20–40 hour campaign as a hypothesis. Even allowing for a prototype with little content, the available unlocks gave the player very little reason to return. The user suggested doubling, tripling, or quintupling costs. The AI raised the research thresholds while preserving prior progress. That fixed the immediate complaint; the session did not establish a 20-hour campaign. [U15, `1f50dd6`]

**The AI also chose the wrong next project.** With 135 possible weapon combinations, it proposed a laboratory firing range with live editing and performance telemetry. The user declined. The priority was more weapon variety, then enough room and enough experiments for a 30-minute run to keep changing. The AI expanded the arsenal to 1,728 nominal combinations. That number describes possible configurations, not 1,728 distinct experiences. [U17–U19]

### “More offers” was a direct misunderstanding

The AI planned to add ranks in overtime. The user said, “need more offers too.” The AI promptly announced four choices per wave instead of three.

> **User:** that's not what I meant
>
> **User, after clarification:** correct unique experimental upgrades not just ranks

The AI had changed the size of the menu. The user wanted more things worth putting on it. Once corrected, the AI proposed 18 additional experiments and retained three choices. The user then worked backward from a 30-minute run: one-minute waves, 29 upgrade opportunities, six distinct experiments, enough ranks to keep developing them, and fixed rarity based on effectiveness. The resulting system had 38 experiments, six slots, and ten ranks. [U22–U27, `8c0c1ac`]

This exchange separates two kinds of intervention. The user had to correct an avoidable interpretation of “offers.” The subsequent arithmetic was new design work the user contributed, not a bug the AI should have known how to fix.

## Enemies: a design can be correct on paper and invisible in play

The AI proposed enemy diversity before the user asked for it. Its reasoning was that a more capable mech needed enemies that made engineering choices matter. The user supplied a balance problem: almost every setup could clear Wave 1 without moving, but simply spawning faster would make later waves ridiculous. The response combined new enemy roles with threat-based wave composition. [U29–U31, `4c405b3`]

After playing, the user asked for a list of ordinary enemies and what distinguished them. The list made sense. That changed the diagnosis. There were enough different behaviors in the design, but the player rarely got to see some of them.

> Typically something is in range of me for about 1 second.

The user singled out two changes: the Broodmother should spawn much sooner, and regeneration should have no initial delay. The AI extended that observation to other abilities, kept warnings on dangerous attacks, and proposed measuring whether an enemy used its defining ability before dying. [U44–U47]

| Ability | Before | After |
|---|---:|---:|
| Broodmother spawned offspring | 33.5% | 96.1% |
| Regeneration activated | 5.5% | 89.4% |

These are the simulation rates reported in the original conversation, not fresh measurements. They explain how a roster that sounded varied could feel repetitive. Before the change, roughly nineteen out of twenty regenerating enemies died without demonstrating regeneration.

The user also wanted stronger effects and warned that enemies with separate objectives might get lost on the large field. The AI gave Shepherds allies to escort, Broodmothers a short standoff, and Splitters a brief flank followed by a committed approach. It added distinct ability effects and checked that enabling the effects did not change combat outcomes. The user responded first with “That feels much better” after the timing changes, then “those really help” after movement and effects. [U45–U49, `9f5c4e8`, `2f7ad33`]

This was the clearest case where the player found a flaw that the AI's own tests had not been asking about. Once the user supplied the relevant timescale, the AI could measure the problem and extend the fix beyond the two examples.

## Waves: the user proposed both the mechanism and the payoff

The Wave 5 boss died in about 30 seconds. That felt right. Sparse escorts then filled the remaining half-minute. In the very first message about it, the user proposed a budget and faster deployment when enemies died quickly. **The budget idea was already in the user's diagnosis.** [U35]

The AI correctly resisted making the boss tougher just to fill time. Its [hybrid proposal](../brainstorm/wave-pacing.md) still allowed victory on boss death or survival to the timer. The user explained why both shortcuts missed the point:

> there is accomplishment in seeing an empty screen, even if its for a second.

The user specified a growing finite budget, a minimum deployment rate that would spend it over 60 seconds, and an advance on the next deployment based on threat just defeated. The AI translated that into a concrete rule using half the defeated threat, front-loaded escorts, and a HUD that switched from deployment progress to survivors. Only an exhausted budget and an empty field ended the wave. [U36–U37, `152cc8a`]

The distinction mattered again in The Narrows. Once victory required every enemy to die, an enemy stranded in a canyon could prevent the entire run from progressing.

## Bosses: who designed what?

The first three bosses worked. The user said so explicitly. Three bosses encountered every fifth wave only covered 15 waves before repetition, though, and the user wanted to balance around 60. That was an expansion of a successful design, not a rejection of the fights. [U41]

| Decision | Origin in the conversation |
|---|---|
| Target 60 waves, expand to 15+ bosses, organize them into tiers, randomize every fifth wave, and avoid repeats | User |
| Keep the original three, add fifteen, and distribute eighteen bosses across three six-boss tiers | AI |
| Progress from learning attacks to managing the battlefield to adapting as fights change | AI |
| Give Wave 60 a dedicated nineteenth boss, **The Board of Directors**, and use paired bosses in overtime | AI proposed both and asked the user to choose |
| Accept paired bosses and make Wave 60 part reward, part exceptional challenge | User |
| Use the last 20% as the point where players must figure out how to finish the fight | User, drawing on prior MMO raid design |
| Turn that philosophy into five named phases with escalating combinations of mechanics | AI |

The most interesting part of the exchange came after the AI had a plausible roster. The user described raid designers tuning a boss until the team could get it down to 20% health and then wipe. The final stretch was for players to solve. The AI translated that into a five-phase encounter using the game's corporate humor, beginning with **Performance Review**. [U41–U43, `9c6507f`]

The conversation supports crediting the AI with the encounter concept and phase design. It does not show that human players reached Wave 60 and found the final 20% as difficult or rewarding as intended. Approval of the pitch and validation of the tuning are different claims.

## Fields: the player questioned what the scenery promised

The user proposed a scrolling map, then suggested keeping the original arena and making the larger field a second environment. The AI built Relay Flats. Two follow-up exchanges changed how it played. [U18–U21, U50–U53]

- **Spawning.** The player saw enemies appear in the middle of the screen. The AI proposed deferring spawns if no hidden position was available. The user spotted a possible corner exploit and suggested that only the player should be bounded by the field. Enemies could then approach from outside it. The AI implemented that asymmetry and tested attacks in both directions across the boundary.
- **Landmarks.** The player asked whether the mast, drums, and gantry did anything. They were scenery. The AI suggested electrical discharges, explosions, and defensive benefits. The user added the five-wave drum replenishment rule, then asked to preserve the spacing but make the route “more than a triangle.” The AI designed a six-stop circuit with an optional seventh stop.

The user's next field idea deliberately removed those advantages: the same footprint, no buffs, a maze of canyons. The AI's [first sketch](../brainstorm/canyon-field.md) raised line of sight as an open question. The user made pathfinding and line of sight explicit priorities. [U54–U55]

The AI then worked through interactions the user had not specified. A drone can see around a corner the rig cannot. One blade of Twin Cut can stop at rock while its sister keeps going. A large boss needs a reachable attack position even when the rig fits into a corner the boss cannot enter.

That required little further user direction, but several rounds of AI correction. A moving-player replay exposed a crash where two ridges met. Review found that Event Horizon could repeatedly aim inside rock, that the Director's test bypassed the live attack scheduler, and that a visually clipped blade could still inflict damage beyond its endpoint. All four were corrected before delivery. The user did not have to find them. [U55–U56, `27a3401`]

## Corrections outside the game design

The player also caught the `R` shortcut while naming weapons, reported a ResizeObserver error, asked for centered warnings, and explained that a dodge input could skip the failure screen and start another run. The AI changed retry to require a fresh Enter press or deliberate button activation. The user also requested persistence of the last deployed field. These were concrete usability and reliability changes, not disagreements about the core design. [U06, U16, U32–U33, U53]

One operational correction was more serious. The AI kept launching the game for testing. The user explained that a disconnected monitor behind the KVM could cause desktop crashes and explicitly told it to stop. Subsequent verification was restricted to headless checks. That protected the desktop but left the player as the source of evidence about how the game actually felt. [U13]

## How independent was the AI?

The record supports a more specific answer than a percentage of features accepted on the first try.

**When asked “what's next?”, the AI repeatedly proposed something the user wanted.** Unsafe modifications, persistent research, targeting, and enemy diversity all advanced that way. The firing range was the clearest counterexample. The user explicitly preferred deeper runs to a better place to test builds.

**The user often changed the unit the AI was designing around.** The AI counted weapon combinations; the user separated three reasons to keep earning them. The AI counted choices on a screen; the user counted distinct upgrades over half an hour. The AI listed enemy abilities; the user counted the second in which one had to become visible. The AI looked for a way to end a wave sooner; the user wanted the battlefield empty.

**The AI did more than implement corrections.** Given one second of enemy exposure, it found a way to measure how often abilities mattered. Given a raid-design anecdote, it built a five-phase executive showdown. Given a demand for cover, it worked out firing origins, warning geometry, and what to do when a boss could not fit where the player stood.

The user did not need to design every weapon, encounter, or interaction. The user did repeatedly have to play the game and explain the gap between what the system contained and what a run delivered. The most consequential feedback was often a sentence about a specific moment in play.

## A different question after the next playtest

The change we discussed was small. Keep the AI's freedom to propose what comes next, but before it pitches another feature, ask the player:

> What happened during that run that surprised you, delighted you, or made you lose interest?

Then follow the particular moment. If an enemy stood out, ask what it made the player do differently. If a weapon combination was a delight, ask when the player first realized what it could do. If a fight dragged, ask when it had felt finished. On Wave 5, the answer was thirty seconds before the timer expired.

We did not try this as a regular practice during these three days. It came out of the conversation afterward. Its purpose is to give a successful playtest as much attention as a failed one, while the player can still remember what made it work.

## Evidence and limits

The opening reflection and proposed playtest practice come from the follow-up conversation about this retrospective, outside the numbered development turns.

This revision uses the original OpenCode session **Game design brief implementation**, the attached exploratory brief, the two linked design notes, and repository history through `27a3401`. References `U01`–`U56` count user messages in chronological order, starting with the brief attachment. They exclude assistant, system, and automation messages. The marketing clip discussion at U38–U40 is outside this retrospective.

The original session is `ses_d7dd8345dffeE6B4hWfibN6VuN`. To locate the referenced turns locally, use `opencode api get '/api/session/ses_d7dd8345dffeE6B4hWfibN6VuN/message?limit=100&order=asc&type=user'`. The attached brief is a starting input; the session does not establish who originally wrote it.

The final canyon build passed 279 automated tests and 10 opt-in headless browser checks. Those results establish specific behaviors, not player enjoyment or long-run balance. The conversation contains explicit approval of some features, requests to expand others, and corrections after play. Silence is not counted as approval, and a request for more content is not counted as a failed first attempt.
