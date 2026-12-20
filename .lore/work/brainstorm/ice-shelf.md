---
title: The Ice Shelf
date: 2026-12-19
status: draft
tags: [field, ice-shelf, movement]
---

# The Ice Shelf

Momentum and drifting are always in play. Some paths never break, but even those paths are slippery. Most of the shelf is unstable. Movement by the rig and bosses stresses it. Ordinary enemies, including the creatures and Barrage artillery, are too light or spread their weight too evenly to disrupt it.

## Geography and mastery

Handcraft the geography. Roughly 25% of the surface is permanent packed ice and 75% can break. Players should be able to learn the routes, then use what they know about momentum, weight and collapse timing to make better decisions on later runs.

Start with fixed thicknesses as well as fixed routes. Use irregular plates to make fracture boundaries readable. Interest and surprise should come from the way crossings interact with pursuit, not from a hidden roll that changes the rules. Test whether the different paths carved by the rig and bosses already provide enough variation before randomizing any starting thicknesses.

## A crossing worth trying

Two stable routes curve around a two-passage sheet. Cross normally and leave one passage for the return trip, unless the boss follows and breaks it. Dash across and the collapse countdown starts immediately. Can you time it to drop the boss into the water?

## Water and recovery

Falling through leaves the rig under player control. Water slows movement; no extra escape action or forced recovery. Prolonged immersion should cost hull, but the stock rig has only six. A quick crossing should be survivable.

Ice refreezes very slowly. The working rate is about ten waves to restore one passage. Treat a broken shortcut as spent for most deployments, with a remote chance of reuse in a long run.

## Working balance

Packed ice never breaks. Thick shelf, shelf and thin ice start with four, two and one passages respectively. Charge one passage for a rig crossing, two for a dash or a boss crossing, and none for other enemies. Count crossings, not simulation ticks. Restore one passage every ten waves, up to original capacity.

Start the rig at 40% movement speed in water, with rapid momentum loss, dash available, 1.5 seconds before the first hull loss and three seconds between subsequent hits. Living enemies swim slightly slower without damage. Artillery tripods suffer no water penalty. Bosses slow substantially and take periodic hull-scaled damage. Tune these values against play.

## Routing and recovery

Enemies should prefer routes around water. Water is still traversable. A boss can break the ice under itself, drift off its route, or lose its next crossing after the rig passes. Never assume the current position or target is on intact ice.

Use weighted reverse Dijkstra routing. Start with costs of 1 for packed or healthy ice, 1.5 for cracked ice, 2 for critical ice and 8 for water. These are route preferences, not speed multipliers. Bosses can still be baited onto ice that will break under their weight. Recompute routes after a break or refreeze. Navigate from the actual position, including mid-water, toward a useful exit rather than snapping back or reversing to the last waypoint. If the rig is in water, prefer approaching along the shore before entering. Keep unavoidable crossings possible.

Check a break under a moving boss, a lost shortcut ahead, an isolated ice patch, a rig in water, and a refrozen shortcut. Verify pursuit resumes without shore oscillation, teleporting, or stranded enemies blocking wave completion.

## Movement and readability

- Let steering redirect momentum gradually. Countersteering brakes. A dash can redirect a slide, but the rig keeps sliding afterward.
- Give the stable routes long curves and multiple junctions. Make them dependable for escape without making them the shortest path everywhere.
- Telegraph a failing sheet with growing fractures and sound. Preserve enough momentum to skim a narrow break.

## Collapse timing

Consuming the last passage triggers visible fractures and an audible crack. The section holds for about 0.75 seconds, then collapses. A fast rig can clear the section while a slower pursuer falls through. Check section widths against actual crossing speeds so that escape is practical.
