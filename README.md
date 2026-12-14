# ONLY RAID · 孤影试炼

A solo FFXIV-style boss trial built with Three.js / Summer Engine.

## Play

```bash
npm run dev
```

Open the printed local URL. Click or press any key on the title screen.

## Controls

| Input | Action |
| --- | --- |
| `W` / `S` | Move forward / backward relative to character |
| `A` / `D` | Strafe left / right without turning |
| `Q` / `E` | Alternate strafe left / right |
| Left click / `Tab` | Select the boss (click empty ground or `Esc` to deselect) |
| Left drag | Orbit camera without turning the character |
| Right drag | Lock and hide the cursor while orbiting and turning the character; mouse wheel zooms |
| Left + right mouse | Move forward |
| `1` | Three-hit melee combo; selects the boss if none is selected and faces it when attacking |
| `2` | Aether Pulse (self-centred radial burst) |
| `3` / `Space` | Dodge roll (i-frames, 2 charges) |
| `4` | Limit Break when the gauge is full |
| `Shift+1` | Healing potion (example modifier chord) |
| `P` | Pause; `P` or `Esc` resumes |
| `M` | Mute |

The skill bar is also clickable. Bindings are defined in `src/game/input.ts` as exact
chords (e.g. `Ctrl+Digit2` or `Shift+Digit1`); only the listed defaults have actions.
The current boss encounter has one selectable enemy. Its original dodge, radial
skills, cooldowns and progression remain in place rather than duplicating every FFXIV system.

## Loop

1. Enter a trial against **THE WARDEN / 守望者**.
2. Read the cast bar and orange/blue ground telegraphs; dodge or position accordingly.
3. Survive the randomized mechanic order. At 50% HP the Warden enters Phase II.
4. Clear the trial, pick one of three random upgrades, and face the next trial.

Every pull reshuffles the boss's mechanic order. Tier 2+ adds a random trial modifier
(Overclock / Frenzy / Glass). Boss HP grows each tier; upgrades persist across trials and retries.

## Code map

- `src/game/game.ts` – state machine, camera, combat API, trial / upgrade loop
- `src/game/player.ts` – hero movement, combo, dodge, skills, potions
- `src/game/boss.ts` – Warden model, casting, phase transitions, random mechanic queue
- `src/game/mechanics.ts` – telegraph patterns (Rending Arc, Gravity Well, Hollow Ring, …)
- `src/game/telegraph.ts` – ground-zone rendering and hit detection
- `src/game/ui.ts` + `index.html` – HUD, title / death / clear / upgrade screens
- `src/game/audio.ts` – procedural orchestral score + SFX (Web Audio, no asset files)
- `src/game/arena.ts` + `levels/main.level.json` – static arena geometry and lighting

## Notes

All art is procedural geometry and all audio is synthesized, so there are no external
asset dependencies. Custom 3D models / character art / recorded music can be swapped in
later once the feel is locked; see `.summer/GameSoul.md` for the project vision.
