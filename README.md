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
| `WASD` / arrows | Move |
| Mouse | Aim |
| Left mouse (hold) | Three-hit melee combo |
| `Space` | Dodge roll (i-frames, 2 charges) |
| `E` | Aether Pulse (radial burst) |
| `R` | Limit Break when the gauge is full |
| `F` | Healing potion |
| `P` / `Esc` | Pause |
| `M` | Mute |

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
