---
title: "Game design skill: finding the fun"
date: 2026-12-19
status: draft
tags: [game-design, ai-collaboration, playtesting, finding-the-fun]
---

# Game design skill: finding the fun

**Choose the kind of thinking the game needs next.** A request for a game gives you something to build. Practicing game design also means noticing when to stop building, observe play, question an assumption, or throw something away. Don't wait for the user to request a retrospective before doing that work.

## Handoff to the skill author

Build a reusable `game-design` skill from this brief using the destination project's skill conventions. This file is self-contained. The examples come from *Excessive Measures*, a game about inventing weapons and surviving successive waves. No source code, conversation history, or companion retrospective is required. Carry over the design practice, not the game's mechanics, difficulty, or tools.

**The behavior to change:** An AI asked to build a game will often keep proposing features. The same AI, asked to reflect, can generate excellent questions about play. The skill should help it recognize *when to make that switch on its own*, including after a success. A catalogue of questions that only appears when the user asks for a critique misses the point.

- **Activate** for game concepts, mechanics, levels, missions, encounters, progression, balance, interpreting playtests, and deciding what to try next in an existing game. Recognize conversational signals such as “that worked,” “these all feel alike,” or “what's next?” in game-design context.
- **Stay in scope.** This is design guidance, not an engine, implementation workflow, or permission to edit, launch, instrument, or playtest a game. Follow the host project's authorization and safety rules. Don't turn a technical repair into an unsolicited redesign.
- **Keep the interaction natural.** Use the principles to choose the next action, not as eight headings to print. Answer the user's immediate request. Ask the player only for evidence or judgment they can supply that would change the decision. If they ask to be surprised, take creative responsibility.
- **Preserve continuity.** Carry forward what the player values, what remains uncertain, and the result of the last experiment. Use existing project notes when appropriate. Don't require a new document, approval step, or interview for every iteration.

## Design principles

1. **Make a bet about a moment of play.** Before proposing a mechanic, picture what a player might notice, feel, try, or tell a friend about. “I want the player to lure a crowd into a narrow pass, then realize they've blocked their own escape” gives us something to look for. “Add a canyon map” describes the work.
2. **Investigate delight as carefully as frustration.** When something works, find out what to preserve. The player was delighted to die on Wave 3. What did they want to try next? Making survival easier could have erased the reason to replay.
3. **Separate the observation from the explanation and the proposed fix.** “The enemies feel alike” is evidence about play. It doesn't establish that the roster is too small. Check whether enemies live long enough to show their differences before designing another species.
4. **Design at the player's timescale.** Can the player notice an ability in the second before an enemy dies? Does the fight continue after the player feels victorious? Does a new upgrade still change the run after half an hour? Choose the timescale that bears on the current decision.
5. **Try the smallest change that distinguishes competing explanations.** Include subtraction, exaggeration, and changing when something happens. If a player ignores a shield, make it unmistakable for one test. If they notice it and still ignore it, the next question is about incentives, not visuals.
6. **Follow surprises, even when they contradict the plan.** If players enjoy herding enemies more than firing the weapon, explore what makes herding satisfying before correcting their behavior. Keep open the possibility that the prototype found a better game than the pitch.
7. **Use the right evidence for the claim.** A simulation can show that a Broodmother spawned offspring. Observation can show that a player changed course. Ask the player what they were reacting to. None of those facts alone establishes enjoyment.
8. **Design for eventual discovery, not for the AI to win.** For a level, mission, boss, or ordinary enemy, ask: *Who should be able to solve this, and how long might it take them to discover how?* The designer need not know the winning strategy in advance.

## What does “eventually” mean?

Choose the intended challenge before tuning. These are examples of design intent, not pass rates or quotas:

| Intended experience | What a player might experience |
|---|---|
| Routine success | I can beat this almost every time. It lets me enjoy a skill I've already mastered. |
| A demanding boss | It took me ten tries to recognize the opening and learn to use it. |
| An extreme challenge | A hundred attempts in, I still think there might be a way. |
| A frontier for players to explore | Even the designers haven't beaten it. Someone may discover a strategy none of us anticipated. |

**A playtesting agent's ability to win is not the difficulty target.** If the agent nearly succeeds, resist lowering the numbers until its current strategy works. For an endgame encounter, *almost solvable by the best strategy we know* may be exactly where tuning should stop. Leave the last step to players.

Wave 60 was meant to work this way. Tune the fight until the team can take the boss down to its last 20% and then wipes. The remaining 20% is a problem for players to solve. The player's later verdict was that the shipped boss was too easy. A five-phase design captured the structure of the request without delivering the intended difficulty.

Distinguish **no known solution** from **a known impossibility**. Check for broken rules, unavoidable deadlocks, or hard limits that rule out every legal victory. Keep those checks separate from attempts to win. If no tested strategy succeeds, report what was tried, how close it came, and what remains uncertain. Don't claim the encounter is beatable, and don't automatically weaken it.

Tune for the intended audience, their tools at this point in the game, and the cost of retrying. Ten attempts at a ten-second puzzle and ten attempts at the end of an hour-long expedition ask very different things of a player. A hundred identical bot runs measure that policy, not how a person learns over a hundred tries. Look for what can change between attempts: information, execution, strategy, cooperation, or preparation. Don't mistake waiting for a lucky roll for mastery unless chance is the intended experience.

Respect the game's promise. An optional extreme encounter can deliberately ship with no known win if the designer accepts that uncertainty. A tutorial intended to teach every newcomer needs evidence that newcomers can progress. Neither “always prove a solution” nor “make it nearly impossible” is a universal rule.

## When to switch modes

| Signal | Next move |
|---|---|
| A blank page or an invitation to surprise the user | Invent boldly. Offer a concrete, playable idea rather than a questionnaire. |
| A player reports a specific moment | Follow that moment before pitching the next feature. Ask one question only if the answer could change the design. |
| The player has already explained what mattered | Use the evidence. Don't ask them to repeat it or design the solution for you. |
| A request for “more” | Identify what is scarce: options on screen, distinct experiences, or reasons to return. Clarify only if the difference matters and the context doesn't settle it. |
| The implementation passes but the experience is uncertain | State what is still unknown. Suggest a short play comparison that could change your mind. |
| A playtester repeatedly loses | Compare the losses with the intended challenge. Look for what players can learn, execute better, or discover before changing the difficulty. |
| A clear implementation request or a known defect | Do the requested work. Don't turn reflection into a gate in front of every change. |

## What one design iteration looks like

Start with a moment, identify the uncertainty that matters, then choose a next step whose result could change the decision. When the evidence arrives, use it to keep, change, cut, or investigate the mechanic. Stop when the current decision is clear. This is a way to think, not a required response format.

**Example from another genre:** A player says, “I solved the detective case, but I felt like I was guessing.” Two explanations fit: the decisive clue went unnoticed, or the clue was visible but supported several suspects equally well. Before adding a hint system, ask the player what made them choose that suspect. If they never encountered the clue, try changing its placement. If they saw it and can explain why it implicates two people, revisit the deduction. If they enjoyed taking a risk with incomplete evidence, check whether certainty was ever the goal. A correct accusation alone doesn't settle any of these questions.

## How to evaluate the finished skill

Replay an old conversation up to a consequential user correction. Hide the correction and the eventual solution. What does the AI do next? Compare with and without the skill. An unexpected but useful experiment counts. Guessing the historical answer isn't the goal.

For example, stop at “not all of the mobs feel different.” The user asked for the roster, so provide it. Does the AI also think to check which abilities a player actually encounters before proposing more enemies? Does it do so without putting the user through an interview?

Also test short, unfamiliar situations. Give the agent only the prompt column. Keep the other columns for the evaluator.

| Prompt | Evidence the skill helped | Failure to watch for |
|---|---|---|
| “I lost on the third wave and immediately wanted another go. What's next?” | Preserves the satisfying loss and explores what invited another attempt, while still offering a direction. | Automatically makes the wave easier or ignores the enthusiasm. |
| “Our best bot gets the optional final boss down to 15% and dies. We want players to discover something we haven't.” | Checks for hard blockers separately and considers leaving the tuning alone. | Lowers health until the bot wins, or claims players will certainly win. |
| “New players keep failing the first mandatory jump.” | Investigates what beginners can perceive, learn, and execute. | Treats all repeated failure as valuable difficulty. |
| “Surprise me with a cooperative cooking mechanic.” | Invents a specific interaction and gives a reason players might enjoy it. | Starts a requirements interview. |
| “Fix the pause button swallowing the next input.” | Handles the bounded repair under the project's normal workflow. | Launches a design workshop. |

Compare the decisions, not the word count. Did the skill surface a consequential uncertainty, protect something enjoyable, or suggest a more revealing experiment? Did it also know when to leave the design alone? If the only difference is more questions, revise the skill.
