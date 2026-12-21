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
| `firestore.rules` | **The real security.** Every permission is checked here, on Firebase's servers. |
| `js/world.js` | Game data format, plus building the 3D scene from it |
| `js/avatar-model.js` | The blocky character |
| `js/player-controller.js` | Movement, physics, camera, kill/win/bounce logic (used by the player and the editor's play-test) |

**Game format** (saved as a JSON string in each game doc):
```json
{ "version": 2, "sky": "#87ceeb",
  "parts": [ { "id": "ab12", "pos": [0, 0.5, 0], "size": [6, 1, 6], "color": "#d9d9d9",
               "kind": "spawn", "shape": "box", "rot": 0, "material": "plastic", "locked": false,
               "move": { "by": [0, 0, 16], "time": 3 }, "spin": 90 } ] }
```
- `pos` is the center of the part; `size` is before any turning.
- `kind`: `normal`, `spawn`, `checkpoint`, `kill`, `win`, `bounce`.
- `shape`: `box` or `wedge` (a ramp, tall side at the back). `rot` = quarter turns around Y.
- `material`: `plastic`, `neon`, `glass`, `ice` (ice is slippery to walk on).
- `move` (optional): slides back and forth by `by` studs, taking `time` seconds each way.
- `spin` (optional): degrees per second around Y. Spinning parts shove players and can be stood on.
- `locked: true` parts can't be clicked in the editor (handy for the baseplate).

To add a new kind, add it to `KINDS` in `world.js` and handle it in `player-controller.js`.

## Updating the site
Each page loads its files with a version tag (`?v=3`), so when a new version is uploaded,
everyone's browser fetches it right away instead of using an old cached copy. When I send an
update, the version number goes up. If you edit a file yourself, bump the `?v=` numbers in the
`.html` files (search and replace) so your friends get the change straight away.

## Good to know
- The API key in `firebase-config.js` is supposed to be public. Firestore rules are what protect the data.
- There's no password reset (the emails are fake). If someone forgets, delete their account in
  Firebase → Authentication and their doc in `profiles`, and they can sign up again.
- Banned players can still log in and play, but they can't create, edit or report.
- If you change `EMAIL_DOMAIN` in the config, change `@brickhub.local` in `firestore.rules` too.

## Ideas for next steps
Multiplayer (see each other move), more shapes (cylinders, spheres), free rotation,
game thumbnails, favorites, friends, chat.
