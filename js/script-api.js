import { SOUND_NAMES, LOOP_NAMES } from "./sounds.js";

// Everything scripts can use, with descriptions. The runtime, the editor's autofill and hover
// help, and the docs page are all built from this one list, so they always agree.

// where: "part" = only in a script inside a part; "any" = any script.
export const EVENTS = {
  touch: { args: ["player"], where: "part", desc: "A player starts touching this part.",
    example: 'on touch(player)\n  damage(player, 10)\nend' },
  untouch: { args: ["player"], where: "part", desc: "A player stops touching this part.",
    example: 'on untouch(player)\n  print(player.name .. " stepped off")\nend' },
  click: { args: ["player"], where: "part", desc: "A player clicks this part (from up to 40 studs away). The mouse turns into a hand over clickable parts.",
    example: 'on click(player)\n  part.color = "#ff0000"\nend' },
  sit: { args: ["player"], where: "part", desc: "A player sits down in this seat. (Only for scripts inside a Seat.)",
    example: 'on sit(player)\n  message(player, "W/S to drive, A/D to steer, Space to get out")\nend' },
  getup: { args: ["player"], where: "part", desc: "A player gets out of this seat (jumped out, died or left).",
    example: 'on getup(player)\n  part.velocity = vector(0, 0, 0)\nend' },
  hit: { args: ["other", "speed"], where: "part", desc: "This part bumps into another part. You get the part it hit and how fast they met (studs per second). For players, use on touch.",
    example: 'on hit(other, speed)\n  if speed > 40 then\n    explode(part)\n  end\nend' },
  join: { args: ["player"], where: "any", desc: "A player joins the game. Also runs for everyone already playing when the game starts.",
    example: 'on join(player)\n  message(player, "Welcome, " .. player.name .. "!")\nend' },
  leave: { args: ["player"], where: "any", desc: "A player leaves the game. (You can still read player.name.)",
    example: 'on leave(player)\n  announce(player.name .. " left")\nend' },
  spawn: { args: ["player"], where: "any", desc: "A player comes back to life after dying.",
    example: 'on spawn(player)\n  give(player, "sword")\nend' },
  died: { args: ["player", "killer", "how"], where: "any", desc: 'A player dies. killer is the player who did it, or nil. how is the tool ("sword", "rifle", "smg", "rocket"), or "blast", "script", "fall", "killbrick" or "reset".',
    example: 'showstats("Kills", "Deaths")\non died(player, killer, how)\n  player.stats.Deaths += 1\n  if killer then killer.stats.Kills += 1 end\nend' },
  key: { args: ["player", "key"], where: "any", desc: 'A player presses a key: "a" to "z", "0" to "9", "space", "shift", "ctrl", "up", "down", "left", "right" or a symbol like ",". Keys the game uses itself (like 1-9 and R) still do their normal thing too.',
    example: 'on key(player, key)\n  if key == "f" then\n    sound("horn", player)\n  end\nend' },
  keyup: { args: ["player", "key"], where: "any", desc: "A player lets go of a key.",
    example: 'on keyup(player, key)\n  if key == "shift" then player.speed = 16 end\nend' },
  press: { args: ["player", "button"], where: "any", desc: "A player presses any button made with newbutton(). (Or give a button its own onpress.)",
    example: 'on press(player, button)\n  print(player.name, "pressed", button.text)\nend' },
  teamchange: { args: ["player", "team", "old"], where: "any", desc: "A script moved a player to another team. team or old can be nil (no team).",
    example: 'on teamchange(player, team, old)\n  message(player, "You\'re on team " .. team)\n  respawn(player)\nend' },
  signal: { args: ["name", "value"], where: "any", desc: "A script used signal(). You get its name, then whatever was sent with it.",
    example: 'on signal(name, value)\n  if name == "round start" then print("round", value) end\nend' },
  win: { args: ["player"], where: "any", desc: "A player wins (touched a win pad, or a script called win).",
    example: 'on win(player)\n  announce(player.name .. " finished!")\nend' },
  chat: { args: ["player", "message"], where: "any", desc: "A player sends a chat message.",
    example: 'on chat(player, message)\n  if message == "/reset" then\n    respawn(player)\n  end\nend' },
};

// Properties you can read (and some you can set) with a dot: player.health, part.color ...
export const PLAYER_PROPS = {
  name: { type: "text", desc: "The player's username." },
  health: { type: "number", set: true, desc: "Health, 0 to 100. Setting it to 0 kills them." },
  speed: { type: "number", set: true, desc: "Walk speed in studs per second (normal: 16)." },
  jump: { type: "number", set: true, desc: "Jump power (normal: 50)." },
  position: { type: "vector", set: true, desc: "Where their feet are. Setting it teleports them." },
  tool: { type: "text", desc: 'The tool they\'re holding, like "sword", or nil.' },
  seated: { type: "boolean", desc: "true while they're sitting in a seat." },
  team: { type: "team", set: true, desc: 'Their team, or nil. You can compare it with a name: player.team == "Red". Set it to a team or a name to move them (use respawn to send them to its spawn).' },
  stats: { type: "table", desc: "Numbers or text shown next to their name in the player list: player.stats.Coins = 5. Up to 6 different ones in a game." },
  alive: { type: "boolean", desc: "false while they're dead and waiting to respawn." },
  data: { type: "table", desc: "Your own notes about this player: player.data.coins = 5. Every script sees the same ones. They're gone when the scripts restart." },
};
export const PART_PROPS = {
  name: { type: "text", set: true, desc: "The part's name (set it in the editor's Properties)." },
  color: { type: "color", set: true, desc: 'A name like "red" or "lightblue", "#ff0000", or rgb(255, 0, 0).' },
  transparency: { type: "number", set: true, desc: "0 = solid, 1 = invisible." },
  collide: { type: "boolean", set: true, desc: "false = players, parts and bullets pass through it." },
  anchored: { type: "boolean", set: true, desc: "false = it falls and can be pushed." },
  position: { type: "vector", set: true, desc: "Where its middle is. Setting it moves it (and anything welded to it)." },
  size: { type: "vector", set: true, desc: "Its size in studs." },
  rotation: { type: "vector", set: true, desc: "How it's turned, in degrees around x, y and z, same as Rotation in the editor. Setting it turns the part (and anything welded to it) around its own middle." },
  data: { type: "table", desc: "Your own notes about this part: part.data.health = 100. Every script sees the same ones." },
  exists: { type: "boolean", desc: "false once it's been destroyed or fell out of the world." },
  team: { type: "team", set: true, desc: "Spawn points only: the team that starts here, or nil for anyone." },
  welded: { type: "boolean", desc: "true if it's welded to anything." },
  attached: { type: "list", desc: "Everything it's welded to, directly or through other parts." },
  group: { type: "text", desc: "The name of its group, or nil." },
  material: { type: "text", desc: '"plastic", "neon", "glass" or "ice".' },
  velocity: { type: "vector", set: true, desc: "How fast it's moving, in studs per second (loose parts only). Set it to drive things." },
  rotvelocity: { type: "vector", set: true, desc: "How fast it's turning, in degrees per second around x, y and z (loose parts only). vector(0, 90, 0) turns left; negative y turns right." },
  forward: { type: "vector", desc: "Which way the part faces (one stud long). For seats, the way the arrow points." },
  right: { type: "vector", desc: "The part's right-hand side, as a direction." },
  up: { type: "vector", desc: "The part's top, as a direction (tilts when it tips)." },
  upright: { type: "boolean", set: true, desc: "true = it can't tip over (it can still turn left and right). Great for cars. Loose parts only." },
  throttle: { type: "number", desc: "Seats only: 1 while the driver holds W, -1 for S, otherwise 0." },
  steer: { type: "number", desc: "Seats only: 1 while the driver holds D, -1 for A, otherwise 0." },
  driver: { type: "player", desc: "Seats only: the player sitting in it, or nil." },
  kind: { type: "text", desc: 'Its type: "normal", "kill", "spawn", "checkpoint", "win", "bounce", "seat" or "tool".' },
  shape: { type: "text", desc: '"box", "wedge", "ball" or "cylinder".' },
};
export const VECTOR_PROPS = {
  x: { type: "number", desc: "Left / right." },
  y: { type: "number", desc: "Up / down." },
  z: { type: "number", desc: "Forward / back." },
};

export const TEAM_PROPS = {
  name: { type: "text", set: true, desc: "The team's name." },
  color: { type: "color", set: true, desc: "Its color in the player list and name tags." },
  players: { type: "list", desc: "Everyone on it." },
  size: { type: "number", desc: "How many players are on it." },
  autojoin: { type: "boolean", set: true, desc: "true = new players always go to this team. Setting it to true switches it off for the others." },
  exists: { type: "boolean", desc: "false once it's been removed." },
  data: { type: "table", desc: "Your own notes about this team: team.data.score = 3." },
};
export const GAME_PROPS = {
  jointeam: { type: "team", set: true, desc: 'Where new players go: a team (or its name), "smallest", or nil for no team.' },
  friendlyfire: { type: "boolean", set: true, desc: "false = teammates can't hurt each other." },
  playerlist: { type: "boolean", set: true, desc: "false hides the player list." },
};
// Things on screen. on: which kinds have it (nothing = all of them).
export const UI_PROPS = {
  text: { type: "text", set: true, desc: "What it says. On a timer: shown in front of the time." },
  player: { type: "player", set: true, desc: "Who sees it: a player, a list of players, a team, or nil for everyone." },
  position: { type: "text", set: true, desc: 'Where on the screen: "top", "topleft", "topright", "left", "center", "right", "bottomleft", "bottom" or "bottomright". Things in the same place stack up.' },
  x: { type: "number", set: true, desc: "Exact place instead: 0 = left edge, 100 = right edge." },
  y: { type: "number", set: true, desc: "Exact place instead: 0 = top edge, 100 = bottom edge." },
  color: { type: "color", set: true, desc: "Text color. On a bar: the bar's color." },
  background: { type: "color", set: true, desc: 'The box behind it. "none" for no box.' },
  textsize: { type: "number", set: true, desc: "8 to 96 (normal: 18)." },
  width: { type: "number", set: true, desc: "In pixels. Leave it out to fit the text." },
  height: { type: "number", set: true, desc: "In pixels." },
  order: { type: "number", set: true, desc: "Lower numbers come first when things stack up." },
  visible: { type: "boolean", set: true, desc: "false hides it." },
  onpress: { type: "function", set: true, desc: "Buttons: runs when someone presses it. It gets the player and the button." },
  value: { type: "number", set: true, desc: "Bars: how full it is." },
  max: { type: "number", set: true, desc: "Bars: the value when it's full (normal: 100)." },
  seconds: { type: "number", set: true, desc: "Timers: how much time is left." },
  running: { type: "boolean", set: true, desc: "Timers: false pauses it." },
  ondone: { type: "function", set: true, desc: "Timers: runs when it reaches 0:00." },
  sound: { type: "text", set: true, desc: "Looping sounds: which one." },
  part: { type: "part", set: true, desc: "Looping sounds: the part it comes from (quieter when you're further away)." },
  volume: { type: "number", set: true, desc: "Looping sounds: 0 to 2 (normal: 1)." },
  pitch: { type: "number", set: true, desc: "Looping sounds: 0.25 to 4. Higher = faster engine." },
  playing: { type: "boolean", set: true, desc: "Looping sounds: false stops it for now." },
  exists: { type: "boolean", desc: "false once it's been destroyed." },
  data: { type: "table", desc: "Your own notes about it." },
};

// What raycast() gives back.
export const HIT_PROPS = {
  part: { type: "part", desc: "The part it hit (nil if it hit a player)." },
  player: { type: "player", desc: "The player it hit (nil if it hit a part)." },
  position: { type: "vector", desc: "Exactly where it hit." },
  distance: { type: "number", desc: "How far away that is, in studs." },
  normal: { type: "vector", desc: "Which way the surface it hit is facing." },
};

// Built-in functions. cat = section in the docs.
export const FUNCTIONS = {
  // Players
  kill: { cat: "Players", args: ["player", "by"], desc: "Kills the player. by (optional) is the player who gets the credit.", example: "kill(player)" },
  damage: { cat: "Players", args: ["player", "amount", "by"], desc: "Takes away health. Players have 100. by (optional) is the player who gets the credit if it kills them.", example: "damage(player, 25)" },
  heal: { cat: "Players", args: ["player", "amount"], desc: "Gives back health (up to 100).", example: "heal(player, 50)" },
  win: { cat: "Players", args: ["player"], desc: "Makes the player win, like touching a win pad.", example: "win(player)" },
  respawn: { cat: "Players", args: ["player"], desc: "Sends the player back to their spawn or last checkpoint.", example: "respawn(player)" },
  teleport: { cat: "Players", args: ["player", "where"], desc: "Moves the player on top of a part, or to a position.", example: 'teleport(player, find("Lobby"))' },
  give: { cat: "Players", args: ["player", "tool"], desc: 'Gives a tool: "sword", "medkit", "rifle", "smg" or "rocket".', example: 'give(player, "sword")' },
  take: { cat: "Players", args: ["player", "tool"], desc: "Takes a tool away (leave out the tool to take all of them).", example: 'take(player, "sword")' },
  has: { cat: "Players", args: ["player", "tool"], desc: "true if the player has that tool.", example: 'if has(player, "key") then ... end' },
  keydown: { cat: "Players", args: ["player", "key"], desc: "true while the player holds that key.", example: 'if keydown(player, "shift") then player.speed = 30 else player.speed = 16 end' },
  players: { cat: "Players", args: ["team"], desc: "A list of everyone in the game, or just the players on a team.", example: "for p in players() do\n  heal(p, 100)\nend" },
  // Teams and stats
  team: { cat: "Teams and stats", args: ["name"], desc: "The team with that name (nil if there isn't one). Make teams in Game settings, or with newteam.", example: 'team("Red").color = "darkblue"' },
  teams: { cat: "Teams and stats", args: [], desc: "A list of every team.", example: "for t in teams() do\n  print(t.name, t.size)\nend" },
  newteam: { cat: "Teams and stats", args: ["name", "color"], desc: "Makes a team. If there's already one with that name, you get that one.", example: 'local zombies = newteam("Zombies", "green")\nplayer.team = zombies' },
  removeteam: { cat: "Teams and stats", args: ["team"], desc: "Removes a team. Its players end up without one.", example: 'removeteam("Zombies")' },
  showstats: { cat: "Teams and stats", args: ["name", "..."], desc: "Picks which stats the player list shows, and in what order (up to 6). Everyone starts at 0, and the list is sorted by the first one.", example: 'showstats("Kills", "Deaths")' },
  // Saving
  save: { cat: "Saving", args: ["player", "name", "value"], desc: "Remembers something about a player for the next time they play this game. Numbers, text, true/false and tables of those. nil forgets it. Save when something changes, not every frame.", example: 'save(player, "coins", player.stats.Coins)' },
  load: { cat: "Saving", args: ["player", "name", "default"], desc: "Gets something you saved. Gives the default if there's nothing yet. The script waits a moment if the player's saves are still arriving.", example: 'on join(player)\n  player.stats.Coins = load(player, "coins", 0)\nend' },
  // Screen
  newtext: { cat: "On the screen", args: ["settings"], desc: "Puts text on the screen. Keep what it gives you to change it later, and destroy() it when you're done.", example: 'local score = newtext({ text = "Score: 0", position = "top", textsize = 28 })\nscore.text = "Score: 1"' },
  newbutton: { cat: "On the screen", args: ["settings"], desc: "Puts a button on the screen.", example: 'newbutton({\n  text = "Get a sword", player = player, position = "bottomright",\n  onpress = function(player, button)\n    give(player, "sword")\n    destroy(button)\n  end\n})' },
  newbar: { cat: "On the screen", args: ["settings"], desc: "Puts a bar on the screen, for boss health, fuel, progress…", example: 'local boss = newbar({ text = "Boss", value = 500, max = 500, color = "red" })\nboss.value -= 50' },
  newtimer: { cat: "On the screen", args: ["settings"], desc: "Puts a countdown on the screen. It starts right away unless you say running = false.", example: 'newtimer({\n  text = "Round ends in", seconds = 60,\n  ondone = function() announce("Time\'s up!") end\n})' },
  // Sounds
  sound: { cat: "Sounds", args: ["name", "where", "settings"], desc: "Plays a sound once. where: a part or position (quieter further away), a player or team (only they hear it), or nothing for everyone. settings: { volume = 1, pitch = 1 }. Sounds: SOUNDLIST.", example: 'sound("explosion", part)\nsound("coin", player, { pitch = 1.2 })' },
  newsound: { cat: "Sounds", args: ["settings"], desc: "Starts a sound that keeps playing until you destroy it. Looping sounds: LOOPLIST.", example: 'local engine = newsound({ sound = "engine", part = part, volume = 0.6 })\nengine.pitch = 1 + abs(part.throttle)' },
  // Background
  signal: { cat: "Signals and background", args: ["name", "..."], desc: "Tells every script that something happened. Send any values along.", example: 'signal("round start", 3)' },
  onsignal: { cat: "Signals and background", args: ["name", "function"], desc: "Runs a function whenever that signal is sent. (Or use the event: on signal.)", example: 'onsignal("round start", function(number)\n  announce("Round " .. number)\nend)' },
  run: { cat: "Signals and background", args: ["function", "..."], desc: "Runs a function in the background, so the script carries on without waiting for it.", example: "run(function()\n  while true do\n    part.color = hsv(time() * 60)\n    wait()\n  end\nend)" },
  after: { cat: "Signals and background", args: ["seconds", "function"], desc: "Runs a function later, without waiting.", example: 'after(5, function() destroy(part) end)' },
  every: { cat: "Signals and background", args: ["seconds", "function"], desc: "Runs a function over and over. Return false to stop.", example: 'every(1, function()\n  for p in players() do heal(p, 1) end\nend)' },
  cancel: { cat: "Signals and background", args: ["task"], desc: "Stops something started with run, after or every.", example: "local t = every(1, beep)\ncancel(t)" },
  // Messages
  print: { cat: "Messages", args: ["..."], desc: "Writes to the Output panel (for testing).", example: 'print("score is", score)' },
  message: { cat: "Messages", args: ["player", "text", "seconds"], desc: "Shows text in the middle of one player's screen (3 seconds unless you say).", example: 'message(player, "You found the key!")' },
  announce: { cat: "Messages", args: ["text", "seconds"], desc: "Shows text on everyone's screen.", example: 'announce("Round starting!", 5)' },
  // Parts
  find: { cat: "Parts", args: ["name"], desc: "The first part with that name (nil if there isn't one).", example: 'local door = find("Door")' },
  findall: { cat: "Parts", args: ["name"], desc: "A list of every part with that name.", example: 'for lava in findall("Lava") do\n  lava.color = "#ff4400"\nend' },
  explode: { cat: "Parts", args: ["where", "by"], desc: "Makes an explosion at a part, a player, or a position. Hurts players, throws loose parts and breaks welds. by (optional) is the player who gets the credit for kills.", example: "explode(part)" },
  breakwelds: { cat: "Parts", args: ["part"], desc: "Breaks every weld on a part.", example: "breakwelds(part)" },
  push: { cat: "Parts", args: ["part", "velocity"], desc: "Gives a loose part (and everything welded to it) a burst of speed, in studs per second.", example: "push(part, vector(0, 80, 0)) -- launch it upward" },
  // Making things
  clone: { cat: "Making things", args: ["what", "where"], desc: 'Makes a copy, with its scripts. "what" can be a part, a list of parts, or a name: a name copies a whole group, or the part with that name, the way it looked when the game started (even if the original has been destroyed). "where" is the middle of the copy: a position, part or player. Leave it out to copy it in place. You get the new part back; for a group, a list of its parts that you can also ask by name.',
    example: 'local tank = clone("Tank", vector(0, 10, 0))\ntank.Seat.color = "#ff0000"' },
  newpart: { cat: "Making things", args: ["settings"], desc: "Makes a brand new part. Settings you can use: name, position, rotation, size, color, transparency, collide, anchored, shape, material, kind.",
    example: 'local ball = newpart({\n  shape = "ball", size = vector(3, 3, 3),\n  position = part.position + vector(0, 5, 0),\n  color = "#ff0000", anchored = false\n})' },
  destroy: { cat: "Making things", args: ["what", "seconds"], desc: "Removes a part, a list of parts, or everything with a name (parts and groups). Also removes things from the screen (text, buttons…) and stops looping sounds. Add seconds to do it later. Scripts inside a destroyed part stop.",
    example: 'destroy(bullet, 3) -- in 3 seconds' },
  weld: { cat: "Making things", args: ["a", "b"], desc: "Sticks two parts together right where they are (or a whole list of parts). If one of them is anchored, both stay put.", example: "weld(part, other)" },
  unweld: { cat: "Making things", args: ["a", "b"], desc: "Undoes the weld between two parts. With one part: all its welds.", example: "unweld(part, other)" },
  // Moving and aiming
  tween: { cat: "Moving and aiming", args: ["part", "changes", "seconds", "style", "after"], desc: 'Smoothly changes position, rotation, size, color or transparency over some seconds. The script carries on right away; use wait() to wait for it. style: "smooth" (normal), "linear", "in", "out" or "bounce". after: a function to run when it\'s done. Works on lists too. Rotation takes the shortest way round, unless you add a full 360.',
    example: 'tween(part, { position = part.position + vector(0, 10, 0) }, 2)\nwait(2)\ntween(part, { rotation = part.rotation + vector(0, 360, 0) }, 1, "linear")' },
  stoptween: { cat: "Moving and aiming", args: ["part"], desc: "Stops whatever tween() is doing to it, right where it is.", example: "stoptween(part)" },
  lookat: { cat: "Moving and aiming", args: ["part", "where"], desc: "Turns a part so its front points at something: a part, a player or a position.", example: "lookat(part, player)" },
  angles: { cat: "Moving and aiming", args: ["direction"], desc: "The rotation that faces along a direction. Good for turning smoothly with tween.", example: "tween(part, { rotation = angles(player.position - part.position) }, 0.3)" },
  raycast: { cat: "Moving and aiming", args: ["from", "direction", "distance", "ignore"], desc: "Looks along a straight line and tells you the first thing it hits (nil if nothing). direction can also be a part or player to look toward. Distance is 200 unless you say. It skips whatever it starts from and anything you ignore (a part, player or list), including everything welded to them.",
    example: 'local hit = raycast(part, part.forward, 100)\nif hit and hit.player then\n  damage(hit.player, 10)\nend' },
  partsnear: { cat: "Moving and aiming", args: ["where", "radius"], desc: "A list of every part within some studs of a part, player or position.", example: 'for p in partsnear(part, 20) do\n  p.color = "#ff0000"\nend' },
  normalize: { cat: "Moving and aiming", args: ["vector"], desc: "The same direction, but exactly 1 long.", example: "part.velocity = normalize(player.position - part.position) * 30" },
  dot: { cat: "Moving and aiming", args: ["a", "b"], desc: "How much two directions agree: 1 = same way, 0 = sideways, -1 = opposite (for vectors 1 long).", example: "if dot(part.forward, normalize(player.position - part.position)) > 0.7 then ... end" },
  length: { cat: "Parts", args: ["vector"], desc: "How long a vector is. length(part.velocity) is its speed.", example: "if length(part.velocity) > 50 then ... end" },
  vector: { cat: "Parts", args: ["x", "y", "z"], desc: "A position or size. You can add and subtract them, and multiply by a number.", example: "part.position = part.position + vector(0, 5, 0)" },
  distance: { cat: "Parts", args: ["a", "b"], desc: "How far apart two things are (parts, players or positions), in studs.", example: "if distance(player, part) < 10 then ... end" },
  // Time
  wait: { cat: "Time", args: ["seconds"], desc: "Pauses this script for a while. Use it inside loops that keep going.", example: "wait(1)" },
  time: { cat: "Time", args: [], desc: "Seconds since the game started.", example: "local start = time()" },
  // Math
  random: { cat: "Math", args: ["min", "max"], desc: "A random whole number from min to max. With nothing: a random number from 0 to 1.", example: "local roll = random(1, 6)" },
  round: { cat: "Math", args: ["n", "decimals"], desc: "Rounds a number.", example: "round(3.14159, 2) -- 3.14" },
  floor: { cat: "Math", args: ["n"], desc: "Rounds down.", example: "floor(2.7) -- 2" },
  ceil: { cat: "Math", args: ["n"], desc: "Rounds up.", example: "ceil(2.1) -- 3" },
  abs: { cat: "Math", args: ["n"], desc: "Without the minus sign.", example: "abs(-5) -- 5" },
  min: { cat: "Math", args: ["a", "b", "..."], desc: "The smallest.", example: "min(3, 7) -- 3" },
  max: { cat: "Math", args: ["a", "b", "..."], desc: "The biggest.", example: "max(3, 7) -- 7" },
  clamp: { cat: "Math", args: ["n", "min", "max"], desc: "Keeps a number between min and max.", example: "clamp(150, 0, 100) -- 100" },
  sqrt: { cat: "Math", args: ["n"], desc: "Square root.", example: "sqrt(16) -- 4" },
  sin: { cat: "Math", args: ["angle"], desc: "Sine (angle in radians). Handy for things that bob up and down.", example: "sin(time())" },
  cos: { cat: "Math", args: ["angle"], desc: "Cosine (angle in radians).", example: "cos(time())" },
  tan: { cat: "Math", args: ["angle"], desc: "Tangent (angle in radians).", example: "tan(0.5)" },
  atan2: { cat: "Math", args: ["y", "x"], desc: "The angle of a direction, in radians.", example: "atan2(1, 1) * 180 / pi -- 45" },
  sign: { cat: "Math", args: ["n"], desc: "1, 0 or -1: whether a number is above, at or below zero.", example: "sign(-8) -- -1" },
  lerp: { cat: "Math", args: ["a", "b", "amount"], desc: "Something between two numbers or vectors. 0 = a, 1 = b, 0.5 = halfway.", example: "lerp(10, 20, 0.5) -- 15" },
  // Text
  tostring: { cat: "Text", args: ["value"], desc: "Turns anything into text.", example: 'tostring(42) -- "42"' },
  tonumber: { cat: "Text", args: ["text"], desc: "Turns text into a number (nil if it isn't one).", example: 'tonumber("42") -- 42' },
  upper: { cat: "Text", args: ["text"], desc: "CAPITAL LETTERS.", example: 'upper("hi") -- "HI"' },
  lower: { cat: "Text", args: ["text"], desc: "small letters.", example: 'lower("HI") -- "hi"' },
  sub: { cat: "Text", args: ["text", "from", "to"], desc: "Part of the text (letters counted from 1).", example: 'sub("Hello", 1, 3) -- "Hel"' },
  split: { cat: "Text", args: ["text", "separator"], desc: "Splits text into a list.", example: 'split("a,b,c", ",")' },
  join: { cat: "Text", args: ["list", "separator"], desc: "Joins a list into text.", example: 'join({"a", "b"}, ", ") -- "a, b"' },
  // Colors
  rgb: { cat: "Colors", args: ["red", "green", "blue"], desc: "A color from three numbers, 0 to 255.", example: "part.color = rgb(255, 120, 0)" },
  hsv: { cat: "Colors", args: ["hue", "saturation", "brightness"], desc: "A color from its place on the rainbow (0 to 360). Great for color cycling. The other two go from 0 to 1.", example: "part.color = hsv(time() * 60)" },
  // Lists
  sort: { cat: "Lists", args: ["list", "by", "direction"], desc: 'Sorts a list. by can be a property name or a function(a, b) that returns true if a goes first. direction: "up" (normal) or "down".', example: 'local top = sort(players(), function(a, b)\n  return a.stats.Kills > b.stats.Kills\nend)\nprint("Best:", top[1].name)' },
  shuffle: { cat: "Lists", args: ["list"], desc: "Mixes up a list.", example: "for p in shuffle(players()) do print(p.name) end" },
  keys: { cat: "Lists", args: ["table"], desc: "A list of a table's keys.", example: "keys(scores)" },
  indexof: { cat: "Lists", args: ["list or text", "value"], desc: "Where something is in a list (or text), or nil.", example: 'indexof({"a", "b"}, "b") -- 2' },
  insert: { cat: "Lists", args: ["list", "value"], desc: "Adds to the end of a list.", example: 'insert(names, player.name)' },
  remove: { cat: "Lists", args: ["list", "index"], desc: "Removes from a list (the last one if you leave out the index) and gives it back.", example: "local last = remove(names)" },
  count: { cat: "Lists", args: ["table"], desc: "How many things are in a list or table.", example: "count(names)" },
  contains: { cat: "Lists", args: ["list or text", "value"], desc: "true if it's in the list (or the text contains it).", example: 'if contains(winners, player.name) then ... end' },
  // Mods only
  reward: { cat: "Mods only", mod: true, args: ["player", "name"],
    desc: 'Gives the player a Brickbux reward you set up in this game\'s Game settings (Rewards). Each player can get each reward once a day. Only works in games made by a mod; anywhere else it does nothing, so copied code can\'t be abused.',
    example: 'on touch(player)\n  reward(player, "finish")\nend' },
  pick: { cat: "Lists", args: ["list"], desc: "A random thing from a list.", example: 'teleport(player, pick(findall("Spawn")))' },
};

// Built-in values (not functions).
export const VALUES = {
  part: { desc: "In a script inside a part: that part. (nil in world scripts.)" },
  script: { desc: "This script (script.name)." },
  shared: { desc: "A table every script in the game shares. Use it to pass things between scripts." },
  pi: { desc: "3.14159…" },
  game: { desc: "The whole game's settings: game.jointeam, game.friendlyfire, game.playerlist." },
};

FUNCTIONS.sound.desc = FUNCTIONS.sound.desc.replace("SOUNDLIST", SOUND_NAMES.join(", "));
FUNCTIONS.newsound.desc = FUNCTIONS.newsound.desc.replace("LOOPLIST", LOOP_NAMES.join(", "));
export const TOOL_NAMES = ["sword", "medkit", "rifle", "smg", "rocket"];
export const KEYWORDS_LIST = ["if", "then", "elseif", "else", "end", "while", "do", "for", "in", "repeat", "until",
  "function", "local", "return", "break", "continue", "and", "or", "not", "true", "false", "nil", "on"];

export const signature = (name) => {
  const f = FUNCTIONS[name];
  return f ? `${name}(${f.args.join(", ")})` : name;
};
