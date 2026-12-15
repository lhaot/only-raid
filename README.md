# ONLY RAID · 孤影试炼

A solo FFXIV-style boss trial built with Three.js / Summer Engine.

## Play

```bash
npm run dev
```

Choose Sword (`1`), Starcaster (`2`), 誓卫 (`3`) or 灵愈师 (`4`). Pick a raid from 选择副本 or cycle with `←` / `→`, then press `Enter` to start. The list includes solo trials, built-in encounters and your saved raids. `F8` starts 双星前线 with simulated teammates. `E` opens the raid editor; `F2` switches between the draft and its playtest.

## Browser co-op · 2–4 players

Use Node.js 22.18+ or 24+ and `npm ci`, then `npm run online`. This builds the client and serves it together with the WebSocket room service on port 4173. Open the **same LAN URL printed by the terminal** on all devices, not `localhost` on each machine. Keep the terminal running. `HOST=127.0.0.1 npm run online` restricts access to this computer; `PORT` changes the listen port. Do not expose the development server to the internet.

1. Select a raid, press `L` (联机组队), choose a name and profession and click 创建房间. The single-player ladder maps to 双星前线. Built-in and saved encounters are supported (512 KiB create request, up to 80 expanded zones per skill).
2. Friends open the invitation URL or enter the six-digit code in 联机组队. The host starts when 2–4 players are present. Players replace AI companions; bring enough people for stack/tower mechanics. Saved jobs and raids are local to an origin; export/import the raid when switching from Studio to a LAN URL.
3. `P` opens the team menu without pausing. The host can return everyone to the lobby to retry. Disconnects also return the group to the lobby; the next member inherits leadership. Rooms live in memory and close when empty. There is no mid-fight joining or reconnect.

The service runs a 20 Hz simulation and accepts inputs, not player-reported damage or positions. This is cooperative play among friends: the host supplies the encounter and players can bring custom job stats. For internet play, deploy a single instance with HTTPS and forward WebSocket upgrades on `/raid-ws` with the original Host header. A static web ZIP alone cannot host rooms. Room codes are not accounts or private access control.

## Job editor

Pick a job and press `J` at the title. Edit the selected job or use 另存为新职业 for a separate copy. 保存并使用 writes locally and selects it for both normal play and raid testing. 恢复模板 resets the draft, not the saved job. Slots `1`, `2`, `4` accept any of seven effects; `3` uses the dash settings. Limit skills also require a full limit gauge. Costs and cooldowns start when casts finish.

Base damage and healing use power × attack / 100. Defense reduces incoming damage by defense / (100 + defense). Custom raids scale HP by their configured player HP / 120; solo trials use the job's base HP before modifiers. For overlapping party and personal defenses the stronger buff applies.

## Raid library

Click 保存 (`Ctrl/Cmd+S`) to name a draft. A different name creates a copy; 确认覆盖 replaces a matching name. The library is local to this browser and origin. Use 导出 to download a `.raid.json` backup or copy its JSON. In 导入, select or drop a file, or paste JSON (up to 5 MB). Imported drafts are not added to the library until saved.

## Controls

| Input | Action |
| --- | --- |
| `W` / `S` | Move forward / backward relative to character |
| `A` / `D` | Strafe left / right without turning |
| `Q` / `E` | Alternate strafe left / right |
| Left click / `Tab` | Select or cycle living enemies (click empty ground to deselect) |
| Left drag | Orbit camera without turning the character |
| Right drag | Lock and hide the cursor while orbiting and turning the character; mouse wheel zooms |
| Left + right mouse | Move forward |
| `1` | Sword: melee combo. Starcaster: stationary 1.35s cast, 25m range |
| `2` | Sword: mobile 0.65s radial burst. Starcaster: instant ranged strike |
| `3` / `Space` | Dodge roll (i-frames, 2 charges) |
| `4` | Limit Break when the gauge is full |
| `Shift+1` | Healing potion (example modifier chord) |
| `P` / `Esc` | Open or close the combat menu. `R` restarts the current tier while paused or after defeat |
| `H` | Return to title from pause, results, or upgrades; ends the run |
| `M` | Mute |

The skill bar is also clickable. Bindings are defined in `src/game/input.ts` as exact
chords (e.g. `Ctrl+Digit2` or `Shift+Digit1`); only the listed defaults have actions.

誓卫 has 40% more HP and generates 5× damage threat. `1` melee combo, `2` forces both enemies to attack you and halves incoming damage for 5s, `4` protects the party for 8s (75% reduction). 灵愈师 has a ranged `1`, stationary `2` heals the living party for 50 base HP, and `4` revives downed allies and restores everyone. Effective healing generates 60% threat per enemy, not counting overheal.

In 场地与角色, enable 仇恨与平 A to activate simulated ally combat and set attack timing, power, HP and horizontal patrol distance. Each boss attacks the highest living threat outside casts. A 第一仇恨 layer snapshots that position when casting; aimed lines face that target. 普通范围伤害 and periodic traps also hit active allies. Drag red hexagons to place traps. Set the support boss HP above zero for an independently targetable enemy; both must fall to win. Zero or omitted HP preserves the original untargetable support mode.

## Loop

`F7` loads **双星交响**. Add a fixed support boss under 场地与角色. Only the primary boss is attackable and determines victory. Each phase step can schedule up to eight additional casts from either source, starting 0–120 seconds after the base cast begins. Drag event sliders or enter times; click the overview bars to preview impacts. Random base alternatives retain the step's events. Conditions and targets are sampled separately at each event start. The next step waits for every event to finish.

接触传印 follows the player until contact with a simulated ally; failure deals damage at cast completion. Only the latest recipient holds the seal. Target 持印队友 or use 队友持印 / 队友未持印 to branch. The preview selector assumes the chosen holder for the entire step, not simulated movement. In the demo, touch the ally straight ahead during 星火交接, then move away before 循印坠星.

`F6` in the editor loads **共鸣演习场**. Drag up to seven stationary simulated allies in 场地与角色. Stack and spread follow the player and count centers at impact. Stack shares damage if the minimum is met; spread fails near any ally. Towers punish insufficient occupancy, even if the player is elsewhere. Tethers break permanently at the configured distance. Knockback stops at the boundary. Marks increase incoming damage by 50% and refresh without stacking.

Each layer can require all or any of up to eight conditions (mark presence/absence, distance, boss HP, time), sampled at cast start. The editor shows all layers for authoring; combat skips ineligible layers. A phase can scale the arena and ally positions to 50–100% of the original; fixed skill coordinates stay in world meters. Reset restores phase one.

In the editor, `F4` loads the **流星试验场** example. Use the phase inspector to randomize whole steps or add equally likely alternatives to one step. The no-repeat option excludes the previous skill when a valid alternative exists. Each layer can lock random centers at cast start across the arena or within a radius of the player or boss. Drops can be simultaneous or staggered. Warning modes affect the ground display only: preview, impact flash, or hidden. The boss cast remains visible. Scrub the preview to see individual hits; **全览** reveals hidden hitboxes for editing. **重抽** changes the preview sample, not the saved draft.

1. Enter a trial against **THE WARDEN / 守望者**.
2. Read the cast bar and orange/blue ground telegraphs; dodge or position accordingly.
3. Survive the randomized mechanic order. At 50% HP the Warden enters Phase II.
4. Clear the trial, pick one of three random upgrades, and face the next trial.

Every pull reshuffles the boss's mechanic order. Tier 2+ adds a random trial modifier
(Overclock / Frenzy / Glass). Boss HP grows each tier; upgrades persist across trials and retries.

## Code map

- `src/game/game.ts` – state machine, camera, combat API, trial / upgrade loop
- `src/game/player.ts` + `src/game/jobs.ts` – job definitions, casting, movement, combo, dodge, skills, potions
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
