# BrickHub

A tiny Roblox-style site for a small group: accounts, a 3D game maker, a game player,
player profiles, a color-the-body-parts avatar editor, and mod tools.
Plain HTML/JS on GitHub Pages, with Firebase (free plan) for accounts and data.

## Setup (about 15 minutes)

1. **Create a Firebase project** at https://console.firebase.google.com (Analytics not needed).
2. **Add a web app**: Project settings → Your apps → `</>` icon. Copy the `firebaseConfig`
   object into `js/firebase-config.js`.
3. **Turn on logins**: Build → Authentication → Get started → Sign-in method → enable **Email/Password**.
4. **Create the database**: Build → Firestore Database → Create database → *production mode*.
   Then open the **Rules** tab, paste in all of `firestore.rules`, and click **Publish**.
5. **Put it on GitHub**: push this folder to a repo, then Settings → Pages → Deploy from branch → `main` / root.
6. **Allow your site to log in**: Firebase → Authentication → Settings → Authorized domains →
   add `yourname.github.io`.
7. **Make yourself a mod**: sign up on the site, then in Firestore → `profiles` → your doc,
   change `role` from `user` to `mod`. (The site can't do this itself, on purpose.)

8. **Multiplayer + chat** (Realtime Database):
   - Firebase → Realtime Database → create it (locked mode). Its URL goes in `databaseURL` in `js/firebase-config.js`.
   - **Rules** tab → paste all of `database.rules.json` → **Publish**.
   - **Make yourself a chat mod** (needed to delete messages and for bans to reach chat):
     in the **Data** tab, hover the top line → **+** → key `mods`, then inside it add a child
     whose key is **your user ID** and value `true`. Your user ID is in Authentication → Users
     ("User UID"), or it's the name of your document in Firestore → `profiles`.

9. **Shop:** open the Mod page → **Shop** tab → **Add starter items** (10 hats, 10 faces).
   Give people Brickbux from the **Users** tab ("Give / take").

### Testing on your computer
Modules don't work from `file://`, so run a tiny server in this folder:
`python -m http.server 8000` → open http://localhost:8000 (localhost is already authorized).

## How it fits together

| File | What it is |
|---|---|
| `login.html` | Sign up / log in. Usernames become fake emails (`bob@brickhub.local`); no email is ever sent. |
| `games.html` | Browse, search and sort games |
| `create.html` | Game maker (`?id=` to edit one of yours) |
| `play.html?id=…` | Game player |
| `profile.html` | Player list and lookup; `?u=name` for one player |
| `avatar.html` | Color your character |
| `mod.html` | Reports, ban/unban, remove/restore/delete games (mods only) |
| `firestore.rules` | **The real security** for games/profiles/reports/shop/friends, checked on Firebase's servers. |
| `database.rules.json` | The real security for multiplayer + chat (Realtime Database). |
| `js/multiplayer.js` | Other players, name tags, chat bubbles, sending your position, chat sending |
| `js/realtime.js` | Realtime Database setup, chat text cleaning, bans that reach chat |
| `shop.html` / `js/shop-page.js` | Avatar shop: buy and wear hats/faces with Brickbux |
| `friends.html` / `js/friends.js` | Friend requests, friend list, "playing now" + Join |
| `js/cosmetics.js` | Hat designs, face drawings, starter catalog, item pictures |
| `js/world.js` | Game data format, plus building the 3D scene from it |
| `js/avatar-model.js` | The blocky character |
| `js/explosions.js` | Rockets in flight and explosions: damage, knockback, flinging loose objects, breaking welds |
| `js/ui-select.js` | `<bh-select>`: the editor's custom dropdowns (picture + description per choice) |
| `js/editor-thumbs.js` | Little 3D pictures of parts/tools for the editor's tiles and dropdowns |
| `js/player-controller.js` | Movement, physics, camera, kill/win/bounce logic (used by the player and the editor's play-test) |

**Game format** (saved as a JSON string in each game doc). The game-level `outlines: false`
hides the dark edge lines on blocks while playing.
```json
{ "version": 2, "sky": "#87ceeb",
  "parts": [ { "id": "ab12", "pos": [0, 0.5, 0], "size": [6, 1, 6], "color": "#d9d9d9",
               "kind": "spawn", "shape": "box", "rot": 0, "material": "plastic", "locked": false,
               "move": { "by": [0, 0, 16], "time": 3 }, "spin": 90 } ] }
```
- `pos` is the center of the part; `size` is before any turning.
- `kind`: `normal`, `spawn`, `checkpoint`, `kill`, `win`, `bounce`, `tool` (a pickup; `tool` = sword/medkit/rifle/smg).
- `shape`: `box`, `wedge` (a ramp, tall side at the back), `ball` (always round), `cylinder`
  (upright; `tilt: 1` lays it on its side). `rot` = quarter turns around Y.
- `collide` (default `true`): `false` lets players, parts and bullets pass through. Touching still
  counts, so a no-collide kill brick makes an invisible kill zone.
- `transparency`: 0 (solid) to 1 (invisible). Invisible parts are still solid unless `collide` is off.
- `material`: `plastic`, `neon`, `glass`, `ice` (ice is slippery to walk on).
- `move` (optional): slides back and forth by `by` studs, taking `time` seconds each way.
- `spin` (optional): degrees per second around Y. Spinning parts shove players and can be stood on.
- `locked: true` parts can't be clicked in the editor (handy for the baseplate).
- `anchored` (default `true`): anchored parts never move. Unanchored ones fall, tumble and can be pushed.
- `welds: [[idA, idB], ...]` at the game level: welded parts move as one object. If any part of a
  welded object is anchored, the whole object stays put.
- `group` (optional) links parts into a group listed in the game's `groups: { id: { name } }`.
  Grouped parts are selected and moved together in the editor (Ctrl+G / Ctrl+Shift+G).

To add a new kind, add it to `KINDS` in `world.js` and handle it in `player-controller.js`.

## Updating the site
Each page loads its files with a version tag (`?v=29`), so when a new version is uploaded,
everyone's browser fetches it right away instead of using an old cached copy. When I send an
update, the version number goes up. If you edit a file yourself, bump the `?v=` numbers in the
`.html` files (search and replace) so your friends get the change straight away.

## Physics (anchoring and welds)
- In the editor, untick **Anchored** to make parts loose. **Weld (3)** is a tool: click a part, then
  the part to weld it to (clicking a welded pair again removes the weld). Or select parts and click
  **🔗 Weld** (it warns if any are anchored); **Unweld** removes welds on the selection.
  Orange lines show welds (tick "Show all welds" to see every one).
- Nothing moves while editing. Physics runs in play-test and in real games, using the Rapier engine
  (`js/physics.js`, loaded from a CDN the first time you play; it's a few MB).
- The player moves with Rapier's character controller (`js/player-controller.js`): step-ups, ramps,
  riding moving/spinning/loose objects, and pushing loose objects.
- Multiplayer (`js/net-physics.js`): each loose object has one owner who simulates it and sends its
  position ~10×/second while it moves (nothing while it rests). Everyone else follows that.
  Pushing or standing on an object makes you its owner; untouched objects, and objects whose owner
  left, belong to the "host" (the player with the lowest user id in the game). The first player to
  enter an empty game resets loose objects and dropped tools. Stored in `rooms/{game}/objs`.
- The editor shows how many loose objects a game has (welded ones count once) and warns past 50,
  since lots of moving objects use more of the free multiplayer data allowance.

## Tools, health and death
- Place tool pickups in the editor (Sword, Medkit, Rifle, SMG). Players walk into them to pick
  them up; keys 1-9 equip, left-click uses, Backspace drops, R reloads guns.
- 100 HP with slow regeneration. Kill bricks and falling use the same death (break apart, short
  wait, respawn with 2s spawn protection). Tools you carry drop where you die.
- Damage numbers live in `js/tools.js`. **If you change them, also change the matching numbers in
  `database.rules.json`** (the "hits" rule), or those hits will be refused.
- Multiplayer: who holds each pickup is in the Realtime Database (`rooms/{game}/tools`), hits go
  to the victim's inbox (`rooms/{game}/hits/{uid}`), and kills are announced in chat.

## Toolbox
Select parts (or a group) → **Save to toolbox** shares the build with everyone (Firestore
`models`). In the editor's **Toolbox** tab, anyone can **Place** a model: it arrives as a group.
You can delete your own models; mods can delete any.

## Brickbux and the shop
- Brickbux are just for fun: mods give them out (Mod page → Users → "Give / take").
- Shop items are `{ name, type: hat|face, model, colors, price, onSale }` in Firestore `shop`.
  "model" picks one of the ready-made designs in `js/cosmetics.js`; mods mix designs + colors
  on the Mod page → Shop. Hidden (not on sale) items stay with people who already own them.
- `firestore.rules` checks every purchase: exactly one item added, Brickbux drop by exactly
  its price, never below zero. You can only wear items you own. Only mods can change balances.
- Other players' hats/faces are read from their profile, so nobody can fake what they wear.
- Idea for later: earning Brickbux safely, e.g. a daily reward the rules allow once per 24 hours
  (in-game rewards are easy to fake without a server, so they'd need limits like that).

## Multiplayer and chat
- Everyone playing the same game is in one room. Positions are sent ~8×/second only while
  moving; others are smoothed in between. Players pass through each other.
- Moving/spinning parts use the server clock, so everyone sees them in the same place.
- **Chat safety:** messages are only ever shown as plain text (no HTML, links aren't clickable).
  Invisible characters, text-direction tricks and "Zalgo" accent piles are stripped when sending
  *and* when showing. The database rules enforce: 1-200 characters, 1 message per second,
  the name on a message must match the sender's account, banned players can't send,
  only mods can delete. Anyone can report a message (⚑) and mods can delete it (✕);
  open chat (Enter) and hover a message to see these.
- Free plan: about 360 MB/day of multiplayer traffic, enough for a few hours a day with
  everyone in one game. If it runs out, multiplayer pauses until the next day (no charges).

## Good to know
- The API key in `firebase-config.js` is supposed to be public. Firestore rules are what protect the data.
- There's no password reset (the emails are fake). If someone forgets, delete their account in
  Firebase → Authentication and their doc in `profiles`, and they can sign up again.
- Banned players can still log in and play, but they can't create, edit or report.
- If you change `EMAIL_DOMAIN` in the config, change `@brickhub.local` in `firestore.rules`
  and `database.rules.json` too.

## Ideas for next steps
More shapes (cylinders, spheres), free rotation, favorites, emotes, a mute button for chat,
daily Brickbux reward, more cosmetic slots (back items, trails).

## Editor layout
- Top toolbar: Tools (Move 1, Resize 2, Weld 3, Turn R, Tilt T), Snap, Edit (Undo Ctrl+Z, Redo Ctrl+Y,
  Duplicate Ctrl+D, Delete), View, then Play test / Save / Open game / `?` shortcuts.
  Click the game's title for **Game settings** (title, description, sky, outlines, thumbnail, delete).
- Left: Insert panel with Parts, Gameplay, Tools and Toolbox tabs.
- Right: Explorer (searchable parts list) and Properties (Appearance, Behavior, Transform, Motion).
- Camera: WASD or arrow keys fly, Q/E down/up, Shift faster; mouse orbits, pans and zooms as before.

## Rocket launcher and explosions
- The **Rocket launcher** (RPG-7 style) is a tool pickup like the others: 1 rocket, 3 s reload.
- Rockets fly straight and explode on the first thing they hit (no-collide parts and pickups don't count).
- Blast radius 14 studs. Damage is 100 at the middle down to 10 at the edge (a direct hit is 100).
  Your own rockets hurt you half as much, and the blast throws you, so rocket jumps work.
- Loose objects in range get thrown. Welds in range break, so welded builds come apart.
  Anchored parts never move, but a loose part welded to an anchored one is freed if its weld breaks.
  Tuning numbers are at the top of `js/explosions.js` (`BLAST`).
- Multiplayer: the shooter decides what the rocket hits, everyone sees it fly, each player works out
  their own damage, and broken welds are saved in `rooms/<game>/broken` so late joiners see the same
  wreckage. The first player into an empty game resets it all.

## Seats
- Part type **Seat** (editor: Gameplay tab). In the editor a faint arrow on top shows which way you'll face
  (it isn't shown in the game, so build any backrest/look you like around it).
  **Turn (R)** turns a seat for real. Seats can be anchored, or loose and welded to a cart.
- Touch a seat to sit. You're stuck to it and ride along wherever it goes; **Space** gets you up.
  After getting up, a seat won't take you back until you've stepped off it. Dying or resetting also gets you up.
- Multiplayer: one person per seat (`rooms/<game>/seats`), and everyone sees the sitting pose.

## Parts made by scripts (v24)
- `js/script-world.js` handles clone, newpart, destroy, weld, unweld and tween. The script host decides, everyone else copies.
- Room data: `clones/{id}` (JSON), `gone/{part}`, `joints/{weld}`, and `rx, ry, rz` in `sp/{part}`. Needs the v24 `database.rules.json`.
- Freely rotated parts save `ang: [x, y, z]` in degrees (order YXZ). Without it, `rot`/`tilt` are used as before.

## Teams, screens, saves and sounds (v26)
- `js/board.js`: teams, stats and the player list. Game data: `teams`, `teamJoin` ("smallest", "none" or a team id), `teamDamage` (false = teammates can't hurt each other), `playerList`; spawn parts can have `team`.
- `js/script-ui.js`: text, buttons, bars, timers and looping sounds. `js/sounds.js`: all sounds, made with Web Audio.
- `js/saves.js`: `save()`/`load()`. Firestore `saves/{uid}_{game}`, only readable and writable by that player.
- Room data: `board`, `ui`, `saves`. Needs the v26 `database.rules.json` and `firestore.rules`.

## NPCs (v27)
- Saved as parts with `kind: "npc"` and an `npc` object (colors, hat, face, tag, health, speed, jump, respawn). They're not physics parts (`isBlock` in `js/world.js`).
- `js/npc.js`: moves and draws them. Only the script host moves them; others follow `npos/{id}`. `js/pathfind.js`: finds their way in the live physics world.
- Room data: `npcs`, `npos`. Needs the v27 `database.rules.json`.

## NPC fighting, seats and driving (v28)
- `js/npc-act.js`: weapons, fight, sit, driveto, for the script host. It knows nothing about particular vehicles: an NPC in a seat only holds throttle, steer and keys, like a player.
- `js/pathfind.js` takes a size, so vehicles find their way with the same code as people.
- Dropped weapons are `tools/loot…` with a type `k`; rockets fired by NPCs have a credit `c`. Both need the v28 `database.rules.json`.

## Scripting (BrickScript)
- **Who:** mods, plus anyone a mod marks as **Scripter** (Mod page → Users → "Make Scripter").
  The Firestore rules enforce it: only Scripters/mods can save a game's `scripts` field or share
  toolbox models with scripts. Everyone can play scripted games and look at scripts read-only.
- **Where scripts live:** in the Explorer, inside a part (`part` = that part) or in the world.
  Drag a script onto a part (or the World heading) to move it. Copying/deleting a part copies/deletes its scripts.
  Give parts a **Name** (Properties) so scripts can `find("Name")` them.
- **Storage:** game docs have `data` (the world) and `scripts` (a JSON string of `[{id, name, parent, source}]`).
- **Files:** `js/script-lang.js` (tokenizer, parser, interpreter), `js/script-api.js` (every event/function/property
  with descriptions: the docs page and autofill are built from it), `js/script-runtime.js` (runs scripts in play),
  `js/script-editor.js` (CodeMirror editor: colors, autofill, hover help, errors), `js/editor-scripts.js`
  (Explorer rows, tabs, Output), `js/docs-page.js` + `docs.html`, `js/vendor/codemirror.js` (CodeMirror 6, MIT).
- **Safety:** scripts can only touch values the language makes and an allow-list of player/part properties;
  there's no way to reach accounts, chat or Brickbux. A script that runs too long without `wait()` is stopped.
- **Multiplayer:** the player who has been in the server longest is the *script host* (by the join time in
  `rooms/<game>/info/<uid>/j`, the server's clock, so everyone agrees). Only the host runs script code.
  Other players send events (`rooms/<game>/sev`: touch, untouch, click, chat, died, spawn, win); the host
  sends commands to players (`rooms/<game>/cmd`: damage, messages, teleports, tools, explosions) and
  part changes to everyone (`rooms/<game>/sp/<part>`, kept for late joiners). Broken welds are shared live
  through `rooms/<game>/broken`. If the host leaves, the next player starts the scripts again from the top
  (parts stay as they were). Errors on the host are forwarded to the game's owner's Output.

### Brickbux rewards (mods only)
- A mod adds rewards in a game's **Game settings → Brickbux rewards** (name + amount, up to 20).
  They're saved on the game doc as `rewards: { name: amount }` (only mods can set that field).
- Scripts call `reward(player, "name")`. The player's own game claims it with one batch:
  `rewardClaims/{uid}_{game}_{name}` (`at` = server time) + their `bux` going up by the amount
  (and `lastReward` pointing at the claim).
- The Firestore rules check, on Google's servers: the game's owner is a mod, the game isn't removed,
  the amount is exactly what the game lists, and the last claim of that reward was over 24 hours ago
  (server clock, so changing your computer's date does nothing). Copied scripts or toolbox models in
  anyone else's game pay nothing.
- In the editor's play-test, rewards are only previewed (no Brickbux are given).

### Vehicles
- Loose parts: `part.velocity` (studs/s), `part.rotvelocity` (degrees/s), `push(part, v)`, `part.upright`
  (locks tipping, keeps left/right turning), plus read-only `part.forward` / `right` / `up` and `length(v)`.
- Seats: `seat.throttle` (W/S → 1/-1), `seat.steer` (D/A → 1/-1), `seat.driver`; events `on sit` / `on getup`.
- Multiplayer: drivers send their keys to the script host as `seat` events (on change + once a second);
  the host takes over any loose object a script drives, so it's simulated where the script runs.

### Toolbox scripts (for everyone)
- Placing a toolbox model that has scripts gives **locked** scripts: they can't be edited, renamed or
  moved to another part (copying/deleting the part copies/deletes them). Anyone can place these.
- A game stores them as references only, in the `toolScripts` field: `[{ id, parent, model, idx }]`.
  The rules let anyone save that field (it has no code); the `scripts` field (real code) still needs Scripter.
- The code is loaded from `models/<model>` every time the game or editor opens, so deleting a toolbox
  model (Mod page → Toolbox shows every scripted model and its code) switches its scripts off everywhere.
- Scripters can use "Make editable copy" to turn a locked script into a normal one.
- Seats: the camera ignores every part welded to the seat you're in (enclosed cars).

## Importing games
- Mod page → **Import** (mods only): pick or paste a game's JSON. It opens in the editor as a new unsaved game.
- Format: `{ title?, description?, parts, welds?, groups?, scripts?, sky?, outlines? }` (missing part settings
  get their defaults), or a whole game document from Firestore. Everything goes through `parseGame`, like any saved game.
  Brickbux rewards in a file are ignored. Code: `js/game-import.js`.

