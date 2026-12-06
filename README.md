# Championship Snooker Arena

A Three.js billiards game — snooker, Chinese eight-ball (中式八球) and 9-ball — with a real-world physics model, dimensionally exact tables, a tabletop-miniature studio look, and simple, direct drag-to-shoot controls.
It is a rebuild based on the demo of the same name from [threejs-game-skills](https://github.com/majidmanzarpour/threejs-game-skills) (MIT).

```bash
npm install
npm run dev      # http://127.0.0.1:5190
npm test         # physics, eight-ball rules and computer-opponent tests
npm run build
```

## Physics model (`src/physics`)

| Effect | Model |
| --- | --- |
| Cloth | Sliding friction μs=0.2 with an analytic sliding→rolling transition; rolling resistance μr; pivot (spin) friction |
| Cue strike | Impulse at the true tip contact point (offsets perpendicular to the cue axis), cue mass, tip restitution, cue elevation |
| Squirt | Cue-ball deflection depending on shaft end-mass (Alciatore) |
| Swerve / masse | Elevated cue + side spin produces a curved path naturally |
| Ball–ball | Restitution plus speed-dependent surface friction → cut-induced / spin-induced throw and spin transfer |
| Cushion | Han (2005) impulse model at the regulation nose height |
| Pockets | Angled jaws with rounded knuckles plus physical drop holes (rattles, hanging on the lip) |
| Continuous collision | Adaptive sub-steps (≤5% R travel per step) with time-of-impact back-off, no tunnelling |

Real dimensions: 12 ft snooker table 3569×1778 mm, 52.5 mm balls; 9 ft pool table, 57.15 mm balls.

## Feedback

- **Aim guide** (can be turned off in Settings), drawn from the exact physics prediction and updated live while you pull back (power changes the paths):
  - colour language: white = your cue line, green = goes in, amber = misses, red = foul, pale blue = where the cue ball goes afterwards; every line has a soft dark under-stroke so it reads on any cloth
  - cue line to the ghost ball, through cushions when kicking; ghost ball and contact dot turn red when the first contact would be a foul
  - object-ball line to the pocket, with small ticks where it banks off a cushion (jaw contacts at the pocket mouth don't count); for a combination it follows the next ball; the target pocket lights up
  - cue-ball path after contact (position play): dashed, fading with distance, with a ring where it stops; solid red into the pocket on a scratch
  - a floating tag at the pocket: 进球 (pot) / 翻袋进球 (bank) / 组合进球 (combination) / 解球 · (kick prefix) / 偏 x 厘米 (misses by x cm) / 磕袋角 (hits the jaw) / 母球落袋 (scratch) / 犯规 · 先碰 X (foul) / 空杆 (no contact)
- **Impact feel**: a fast 75 ms accelerating thrust, a short hit-stop scaled with power (18–68 ms), a camera kick, a layered tip sound and vibration on supported devices; a pot triggers a brief slow-motion follow
- **Sound** (`src/audio/Audio.ts`, fully procedural Web Audio, no sample files). Volume, brightness and length follow the collision speed from the physics, every sound is panned by where it happens on the table, and everything goes through a small-room reverb:
  - ball–ball: a phenolic "clack" built from inharmonic resonant bands at 3–7 kHz, plus a body knock
  - cushion: a rubber thud, a wooden rail knock on firm hits, and a cloth brush
  - cue tip: a leather "tock", the ball ringing, and a low punch that grows with power; a miscue scrapes
  - pot: fast pots rattle the jaws, then the ball drops with a thump, followed by a net swish (snooker, 8-ball) or a roll down the leather gully (9-ball)
  - a continuous rolling rumble that follows how much the balls are moving
  - music cues: a soft bell on each legal pot that climbs the scale during a break, a low two-note tone on a foul, and a fanfare when you win
- **Pot feedback**:
  - two gold rings ripple across the cloth from the pocket, and a warm light blooms above it (the light always exists, so a pot never recompiles shaders)
  - special pots get a big gold call-out and a rising chime: 翻袋！(bank), 传球进袋！(combination), 长台！(long pot), 一杆 N 球！(several balls in one shot)
- **Shot camera**:
  - while aiming a bank, combination or kick, the camera rises and pulls back just enough to keep the whole route and the pocket in view
  - once the ball is struck, the camera is fitted to the predicted paths of every ball (higher for banks and combinations) and drifts toward the pocket during the slow-motion finish
- **Layout**: one grid across the HUD.
  - 16 px edge inset
  - the top row is three blocks of equal height (52 px): mode chip, scoreboard and the button group
  - status chips stack under the scoreboard
  - the bottom row sits on one baseline: the spin card, and the hint or power bar
  - a fixed type scale: 11 / 13 / 15 / 26
  - the three menu cards share the same structure (icon, title, two-line description, primary button, row of secondary buttons), so everything lines up
- **Motion and UI**:
  - menu: a gold brand header; the game cards slide in one after another, lift on hover, and their ball icons tilt; buttons have a gold sheen
  - overlays fade in and out
  - scoreboard: a gold bar marks the active player and the score pops when it goes up
  - banners: the letters settle in between gold hairlines; a foul makes the banner shake
  - a ball chip rises out of the pocket on each pot (with +points in snooker)
  - a "×N in a row" chip appears on a run of 3 or more pots
- **Victory screen**:
  - trophy, gold confetti and a count-up of the score, with stats (match score, high break), while the camera orbits the table
  - losing to the computer shows a quieter version without the confetti

## Chinese eight-ball (`src/rules/eightball.ts`)

9 ft Chinese table (57.15 mm balls, tight pockets, blue cloth). Simplified CBSA rules:
- break from behind the head string; a legal break pots a ball or drives at least 4 object balls to a cushion, otherwise it is a foul; an 8 potted on the break is re-spotted;
- the table is open after the break; the first legally potted ball decides solids / stripes;
- every shot must first hit your own group (anything except the 8 on an open table, the 8 once your group is cleared), then pot a ball or send a ball to a cushion;
- a foul gives the opponent ball in hand anywhere;
- potting the 8 after clearing your group wins the rack; potting it early or together with a foul loses;
- **the 8 must be called**: while you are on the 8, a gold tag marks the called pocket (by default the pocket the guide shows the 8 dropping in; click any pocket to change it). Potting the 8 in any other pocket loses the rack. The computer calls the pocket it is aiming at.

## Computer opponent (`src/game/AI.ts`)

The menu has "vs computer" modes for snooker, Chinese eight-ball and 9-ball, with three levels: Amateur / Pro / Master.
The computer plans with the same physics engine the game uses:
1. Geometric ghost-ball search for pottable target–pocket pairs (blocked paths excluded).
2. Each candidate (several tip heights × power levels) is simulated in full, and the outcome is judged by the real rules engine on a copy of the table.
3. Pots are scored by points, success, and how good the next shot will be; if there is no good pot, it searches safeties (thickness × power) for the hardest leave for the opponent.
4. When the shot is played, an aim and power error matching its level is added (Amateur ±0.45°, Master ±0.05°).

The search runs a few milliseconds per frame, so the game doesn't stutter. The top of the screen shows what the computer intends to do (e.g. "电脑：进攻 红球 → 右中袋" — Computer: attack the red → right middle pocket).

## Language

The default is Chinese; the "语言 / LANGUAGE" button in the menu switches to English, and the choice is remembered in the browser.

## Controls

Inspired by the direct pull-to-shoot feel of [pixel-pool](https://github.com/willzhou109/pixel-pool) — there is nothing else to learn:

| Action | Mouse / touch | Keyboard |
| --- | --- | --- |
| Aim | Drag anywhere (a slow drag gets finer automatically; Shift = fine) | ←/→ (Shift fine, Alt ultra-fine) |
| Shoot | **Press on the cue ball and pull back** — the pull length is the power; release to strike (release with no pull cancels) | Hold Space to charge, release to strike |
| Spin | Drag the dot on the small ball, bottom left (double-click to centre) | — |
| Zoom | Mouse wheel | — |
| Ball in hand | Move the cue ball, click to place | Enter |
| Cue elevation (jump / massé) | Drag the slim track beside the spin ball (double-click = level) | Alt + ↑/↓ |
| Replay last shot | Replay button top right, or on the frame-over screen; click anywhere to skip | R |
| Practice: undo last shot / place balls freely | Buttons top right (practice only) | U / B |
| Practice: save / load position | Pause menu | — |
| Top view / mute / menu | Buttons top right | T / M / Esc |

Cue elevation is never below what the table forces (just enough to clear cushions and nearby balls); the player can raise it up to 80°. An elevated stroke drives the ball into the slate, which throws it back up: from ~15° a firm stroke jumps the cue ball (it clears balls in its flight and bounces down), and steep strokes with side make it curve (massé). It resets to level after each shot.

Practice is available for all three games ("练习" on each card).

Settings: aim guide (full / first leg only / off), pot slow-motion, cloth wear marks, vibration, quality (auto / high / low), effects volume and music volume.

## Replay

Every shot is recorded frame by frame (ball positions, rotations and the sound events). The replay plays it back with a slow sweeping camera that follows the moving balls, slows down around each pot, and replays the sounds; it ends on the final position and hands back to the game (or to the frame-over screen).

## Code layout (`src/game`)

- `Game.ts` — game flow, input, states
- `CameraRig.ts` — every camera view, framing and the NaN guards
- `GuideController.ts` — turns a prediction into the aim-guide drawing (lines, ghost ball, verdict tag)
- `Predictor.ts` + `physics/predict.worker.ts` — runs the guide prediction in a Web Worker (falls back to the main thread)
- `ShotTracker.ts` — per-shot bookkeeping for call-outs, and the replay recorder / player
- `shotRules.ts` — pure shot geometry (bank rule, pot call-outs, shot framing), unit-tested
- `Practice.ts` — undo / save / load positions

## Rendering — museum-model look

All three tables share one look: a high-end scale model displayed in a dark gallery (visual direction inspired by [tailuge/billiards](https://github.com/tailuge/billiards); no assets taken from it):
- Dark gallery: the table stands on a low satin plinth in a charcoal room, under a warm spotlight whose soft edge falls off onto the floor; two overhead softboxes light the cloth evenly, a faint cool rim separates the silhouette, and the environment map is built from the same lights, so the glossy balls show matching highlights. The table is always the brightest thing in frame.
- Balls: phenolic-resin clearcoat; number discs and the cue-ball spots are projected onto the sphere per pixel, so they stay perfectly round and crisp.
- Tables: full-depth cloth-covered cushions that run into each pocket jaw; moulded pocket liners (inner wall, rolled lip, flange on the rail) — leather on snooker, black rubber on Chinese 8-ball, leather with a brass edge on 9-ball; layered cabinet (bead, inset apron panels, base moulding); turned legs with lengthwise grain (snooker, 9-ball) or heavy tapered square legs (Chinese 8-ball), all on levelling feet. Polished mahogany / dark walnut satin / honey maple; diamond sights on the pool tables.
- Cues: one lathe-turned mesh with a full-length painted atlas (colour, roughness, metal, clearcoat). Snooker: ash shaft with arrow grain, brass ferrule and 3/4 joint, ebony butt with gold-edged splice points. Pool: maple shaft, white ferrule, steel joint with black rings, bird's-eye forearm with veneered ebony points, Irish-linen wrap, ebony sleeve with pearl inlays. Laminated leather tip with a chalked dome.
- Post-processing: MSAA → GTAO contact shadows → tilt-shift (miniature lens, stronger from high camera angles) → soft bloom → neutral tone mapping → colour grade with vignette and fine grain. "auto" quality sheds passes on slow machines.
- **Cloth** (`src/render/felt.ts`): a shader-level worsted cloth, so it holds up at any distance.
  - fibre fuzz: a tiling field of short hairs lying mostly along the nap, sampled at two scales (5 cm and ~18 cm, rotated) so it never visibly repeats; it varies colour, roughness and a micro-bump normal
  - soft dye mottling
  - nap shading: slightly lighter looking against the nap
  - a velvety sheen at grazing angles
  - the same cloth on the cushions
  - baked into the bed texture: the markings, wear around the spots, chalk specks and faint brushing
  - a used chalk cube rests on the rail; chalk texture on the cue tip
- **Cloth wear** (`src/render/ClothMarks.ts`): chalk dust is left where the cue ball was struck, and faint burnished tracks where balls ran (heavier where they skidded). It builds up over the session and older marks slowly settle. Can be turned off in Settings.
- **Crowd**: synthesized applause for special pots, for 50+ and century breaks in snooker, and on winning a frame.
- **First load**: the page shows a splash at once; three.js, its extras and the game load as separate chunks in parallel (the entry chunk is ~10 KB gzipped). Phones start "auto" quality without AO at a lower resolution, use half-size cloth textures, skip the idle pre-building of other tables, and keep only the current and previous table's textures in GPU memory.
- **Load performance**: textures that take time to build are cached and stay on the GPU for the session (ball textures, cloth markings, environment maps, floor textures). Ball decals are only stamped over the rows they cover. A new table is built before the old one is disposed, so its shader programs are reused rather than recompiled. While the menu is up, the other tables are pre-built in idle time. Switching games went from ~1.4 s to under ~0.1 s.
