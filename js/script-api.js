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
  died: { args: ["player"], where: "any", desc: "A player dies (any reason).",
    example: 'on died(player)\n  announce(player.name .. " died!")\nend' },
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
  alive: { type: "boolean", desc: "false while they're dead and waiting to respawn." },
  data: { type: "table", desc: "Your own notes about this player: player.data.coins = 5. Every script sees the same ones. They're gone when the scripts restart." },
};
export const PART_PROPS = {
  name: { type: "text", set: true, desc: "The part's name (set it in the editor's Properties)." },
  color: { type: "text", set: true, desc: 'Color as "#rrggbb", like "#ff0000" for red.' },
  transparency: { type: "number", set: true, desc: "0 = solid, 1 = invisible." },
  collide: { type: "boolean", set: true, desc: "false = players, parts and bullets pass through it." },
  anchored: { type: "boolean", set: true, desc: "false = it falls and can be pushed." },
  position: { type: "vector", set: true, desc: "Where its middle is. Setting it moves it (and anything welded to it)." },
  size: { type: "vector", set: true, desc: "Its size in studs." },
  rotation: { type: "vector", set: true, desc: "How it's turned, in degrees around x, y and z, same as Rotation in the editor. Setting it turns the part (and anything welded to it) around its own middle." },
  data: { type: "table", desc: "Your own notes about this part: part.data.health = 100. Every script sees the same ones." },
  exists: { type: "boolean", desc: "false once it's been destroyed or fell out of the world." },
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
  kill: { cat: "Players", args: ["player"], desc: "Kills the player.", example: "kill(player)" },
  damage: { cat: "Players", args: ["player", "amount"], desc: "Takes away health. Players have 100.", example: "damage(player, 25)" },
  heal: { cat: "Players", args: ["player", "amount"], desc: "Gives back health (up to 100).", example: "heal(player, 50)" },
  win: { cat: "Players", args: ["player"], desc: "Makes the player win, like touching a win pad.", example: "win(player)" },
  respawn: { cat: "Players", args: ["player"], desc: "Sends the player back to their spawn or last checkpoint.", example: "respawn(player)" },
  teleport: { cat: "Players", args: ["player", "where"], desc: "Moves the player on top of a part, or to a position.", example: 'teleport(player, find("Lobby"))' },
  give: { cat: "Players", args: ["player", "tool"], desc: 'Gives a tool: "sword", "medkit", "rifle", "smg" or "rocket".', example: 'give(player, "sword")' },
  take: { cat: "Players", args: ["player", "tool"], desc: "Takes a tool away (leave out the tool to take all of them).", example: 'take(player, "sword")' },
  has: { cat: "Players", args: ["player", "tool"], desc: "true if the player has that tool.", example: 'if has(player, "key") then ... end' },
  players: { cat: "Players", args: [], desc: "A list of everyone in the game.", example: "for p in players() do\n  heal(p, 100)\nend" },
  // Messages
  print: { cat: "Messages", args: ["..."], desc: "Writes to the Output panel (for testing).", example: 'print("score is", score)' },
  message: { cat: "Messages", args: ["player", "text", "seconds"], desc: "Shows text in the middle of one player's screen (3 seconds unless you say).", example: 'message(player, "You found the key!")' },
  announce: { cat: "Messages", args: ["text", "seconds"], desc: "Shows text on everyone's screen.", example: 'announce("Round starting!", 5)' },
  // Parts
  find: { cat: "Parts", args: ["name"], desc: "The first part with that name (nil if there isn't one).", example: 'local door = find("Door")' },
  findall: { cat: "Parts", args: ["name"], desc: "A list of every part with that name.", example: 'for lava in findall("Lava") do\n  lava.color = "#ff4400"\nend' },
  explode: { cat: "Parts", args: ["where"], desc: "Makes an explosion at a part, a player, or a position. Hurts players, throws loose parts and breaks welds.", example: "explode(part)" },
  breakwelds: { cat: "Parts", args: ["part"], desc: "Breaks every weld on a part.", example: "breakwelds(part)" },
  push: { cat: "Parts", args: ["part", "velocity"], desc: "Gives a loose part (and everything welded to it) a burst of speed, in studs per second.", example: "push(part, vector(0, 80, 0)) -- launch it upward" },
  // Making things
  clone: { cat: "Making things", args: ["what", "where"], desc: 'Makes a copy, with its scripts. "what" can be a part, a list of parts, or a name: a name copies a whole group, or the part with that name, the way it looked when the game started (even if the original has been destroyed). "where" is the middle of the copy: a position, part or player. Leave it out to copy it in place. You get the new part back; for a group, a list of its parts that you can also ask by name.',
    example: 'local tank = clone("Tank", vector(0, 10, 0))\ntank.Seat.color = "#ff0000"' },
  newpart: { cat: "Making things", args: ["settings"], desc: "Makes a brand new part. Settings you can use: name, position, rotation, size, color, transparency, collide, anchored, shape, material, kind.",
    example: 'local ball = newpart({\n  shape = "ball", size = vector(3, 3, 3),\n  position = part.position + vector(0, 5, 0),\n  color = "#ff0000", anchored = false\n})' },
  destroy: { cat: "Making things", args: ["what", "seconds"], desc: "Removes a part, a list of parts, or everything with a name (parts and groups). Add seconds to do it later. Scripts inside a destroyed part stop.",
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
  // Lists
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
};

export const TOOL_NAMES = ["sword", "medkit", "rifle", "smg", "rocket"];
export const KEYWORDS_LIST = ["if", "then", "elseif", "else", "end", "while", "do", "for", "in", "repeat", "until",
  "function", "local", "return", "break", "continue", "and", "or", "not", "true", "false", "nil", "on"];

export const signature = (name) => {
  const f = FUNCTIONS[name];
  return f ? `${name}(${f.args.join(", ")})` : name;
};
