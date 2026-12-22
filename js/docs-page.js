// Scripting docs, built from the same list the editor's autofill uses.
import { initPage, $, el } from "./common.js";
import { EVENTS, FUNCTIONS, PLAYER_PROPS, PART_PROPS, VECTOR_PROPS, HIT_PROPS, NPC_PROPS, TEAM_PROPS, GAME_PROPS, UI_PROPS, VALUES, signature } from "./script-api.js";

const code = (text) => el("pre", { class: "doc-code" }, el("code", {}, text));

const GUIDES = [
  {
    id: "start", title: "Getting started",
    body: () => [
      el("p", {}, "Scripts make your game do things: doors that open, traps, scores, messages. Only Scripters can write them (a mod can make you one on the Mod page). Anyone can play scripted games."),
      el("h4", {}, "Adding a script"),
      el("ul", {},
        el("li", {}, "In the editor, select a part and click ", el("b", {}, "＋ Script"), " at the top of the Explorer. The script goes inside that part, and in the script ", el("code", {}, "part"), " means that part."),
        el("li", {}, "With nothing selected, ＋ Script makes a world script, for game-wide things like timers and welcome messages."),
        el("li", {}, "Drag scripts in the Explorer to move them into another part (or onto \"World\")."),
        el("li", {}, "Scripts open in a tab above the 3D view. Click 🌐 World to go back."),
        el("li", {}, "Press ▶ Play test to run them. Errors and print() show up in the Output panel; click an error to jump to that line.")),
      el("h4", {}, "Scripts from the toolbox"),
      el("p", {}, "Anyone (not just Scripters) can place toolbox models that have scripts, like cars. Their scripts come in 🔒 locked: they can't be edited, renamed or moved to another part, but they work, and copying the part copies them. Their code always comes from the toolbox, so if a mod removes a model, its scripts stop working everywhere. Scripters can click \"Make editable copy\" on a locked script to change it."),
      el("h4", {}, "How a script runs"),
      el("p", {}, "The code at the top of a script runs once when the game starts. Code inside ", el("code", {}, "on"), " blocks runs every time that event happens:"),
      code(`-- runs once at the start
print("Game started!")

-- runs every time someone touches this part
on touch(player)
  damage(player, 20)
end`),
      el("p", {}, "To use other parts, give them a ", el("b", {}, "Name"), " in the Properties panel, then ", el("code", {}, 'find("Name")'), " them."),
      el("h4", {}, "In multiplayer"),
      el("p", {}, "One player's game runs the scripts for everyone: whoever has been in the server longest (like Roblox's server). Everyone else's game tells it when they touch, click, chat, die or win, and it sends back what should happen. Part changes show for everyone (and for people who join later), and things like damage, messages and teleports reach the right player."),
      el("p", {}, "If that player leaves, the next one takes over and the scripts start again from the top. Parts keep however the scripts left them, but variables (like a score you were counting) start over. There can be a short delay (a fraction of a second) between touching something and the script reacting for players who aren't running the scripts."),
      el("h4", {}, "Typing help"),
      el("p", {}, "While typing, the editor suggests functions, events, properties, your part names and tool names (Ctrl+Space shows suggestions any time). Hover over a function to see what it does. Mistakes get a red underline with a plain-English explanation."),
    ],
  },
  {
    id: "basics", title: "Language basics",
    body: () => [
      el("p", {}, "BrickScript looks a lot like Lua (what Roblox uses)."),
      code(`-- a comment
local coins = 0              -- a variable
local name = "Bob"           -- text goes in quotes
local alive = true           -- true / false

coins = coins + 5            -- or: coins += 5
print("Hi " .. name)         -- .. joins text

if coins >= 10 and alive then
  print("rich!")
elseif coins > 0 then
  print("some coins")
else
  print("broke")
end

for i = 1, 3 do               -- 1, 2, 3
  print(i)
end

while coins > 0 do
  coins -= 1
  wait(0.5)                  -- loops that keep going need wait()
end

local function double(n)     -- your own function
  return n * 2
end
print(double(21))            -- 42`),
      el("h4", {}, "Lists and tables"),
      code(`local fruits = {"apple", "pear"}
insert(fruits, "plum")
print(fruits[1])             -- "apple" (lists start at 1)
print(#fruits)               -- 3

for fruit in fruits do
  print(fruit)
end

local scores = {}            -- a table with names
scores["Bob"] = 10
scores.Alice = 7
for name, score in scores do
  print(name, score)
end`),
      el("h4", {}, "Comparing"),
      el("p", {}, el("code", {}, "=="), " equal, ", el("code", {}, "~="), " (or ", el("code", {}, "!="), ") not equal, ", el("code", {}, "< > <= >="), ", plus ", el("code", {}, "and"), ", ", el("code", {}, "or"), ", ", el("code", {}, "not"), ". Only ", el("code", {}, "nil"), " and ", el("code", {}, "false"), " count as false."),
      el("h4", {}, "Limits"),
      el("p", {}, "A script can't run forever without pausing: if a loop never calls wait(), it gets stopped with an error so the game doesn't freeze. Scripts only see the game, never anyone's account."),
    ],
  },
  {
    id: "vehicles", title: "Vehicles",
    body: () => [
      el("p", {}, "Cars work like old Roblox: a seat tells the script which keys the driver holds, and the script sets the car's velocity."),
      el("h4", {}, "Build it"),
      el("ol", {},
        el("li", {}, "Make the body: a flat block, ", el("b", {}, "Anchored off"), " (it has to be loose to move). Ice material makes it glide."),
        el("li", {}, "Put a ", el("b", {}, "Seat"), " on top (Gameplay tab). Its arrow shows the front. Turn it with R."),
        el("li", {}, "Select the seat and the body and click ", el("b", {}, "🔗 Weld"), ". Add anything else (wheels, walls) and weld it on too. Decoration wheels work best with Collides off."),
        el("li", {}, "Select the seat and click ＋ Script. Paste this:")),
      code(`part.upright = true  -- don't tip over

while true do
  local speed = part.throttle * 50   -- W / S
  local turn = -part.steer * 120     -- A / D
  local fall = part.velocity.y       -- keep falling normally
  part.velocity = part.forward * speed + vector(0, fall, 0)
  part.rotvelocity = vector(0, turn, 0)
  wait()
end`),
      el("p", {}, "Because the seat is welded to the body, moving the seat moves the whole car. ", el("code", {}, "wait()"), " with nothing in it waits one frame, so this runs smoothly."),
      el("h4", {}, "Ideas"),
      code(`-- speed up slowly instead of instantly
local speed = 0
while true do
  speed = speed + (part.throttle * 60 - speed) * 0.05
  part.velocity = part.forward * speed + vector(0, part.velocity.y, 0)
  part.rotvelocity = vector(0, -part.steer * 120, 0)
  wait()
end`),
      code(`-- a launch pad (script inside the pad): flings loose things up
on touch(player)
  push(find("Crate"), vector(0, 100, 0))
end`),
      code(`-- greet the driver
on sit(player)
  message(player, "W/S drive, A/D steer, Space to hop out")
end`),
      el("p", {}, "In multiplayer the car is simulated by the game running the scripts, so drivers who aren't running them may feel a little delay. Velocity only works on loose parts; for anchored ones, change their position instead."),
    ],
  },
  {
    id: "making", title: "Making and moving parts",
    body: () => [
      el("h4", {}, "Smooth doors with tween"),
      code(`-- script inside the door
local closed = part.position
on click(player)
  tween(part, { position = closed + vector(0, 9, 0) }, 1)
  wait(4)
  tween(part, { position = closed }, 1)
end`),
      el("p", {}, "A door that swings: put a thin see-through part where the hinge is, weld the door to it, and put this in the hinge. Turning a part turns everything welded to it, around that part's middle."),
      code(`local open = false
on click(player)
  open = not open
  if open then
    tween(part, { rotation = vector(0, 90, 0) }, 0.8)
  else
    tween(part, { rotation = vector(0, 0, 0) }, 0.8)
  end
end`),
      el("h4", {}, "Spawning copies"),
      el("p", {}, "Give a group or part a name, then clone it. Scripts inside the copy run too, each with their own ", el("code", {}, "part"), "."),
      code(`-- a car spawner: script inside a button
on click(player)
  local car = clone("Car", part.position + vector(12, 4, 0))
  message(player, "Here's your car!")
end`),
      code(`-- it's raining balls (world script)
while true do
  local ball = newpart({
    shape = "ball", size = vector(3, 3, 3), color = "#ff5a36",
    position = vector(random(-40, 40), 60, random(-40, 40)),
    anchored = false
  })
  destroy(ball, 10)
  wait(0.5)
end`),
      el("p", {}, "There can be 1000 cloned parts at once, so destroy the ones you're done with. Copies that fall out of the world are cleaned up by themselves. Every loose copy is synced in multiplayer, so a few dozen moving at a time is a good limit."),
      el("h4", {}, "A turret that aims and shoots"),
      code(`-- script inside the barrel (anchored). Its front is where the shots come out.
while true do
  local target = nil
  for p in players() do
    if p.alive and distance(p, part) < 80 then target = p end
  end
  if target then
    lookat(part, target)
    local hit = raycast(part, target, 80)
    if hit and hit.player then          -- nothing in the way
      local shot = newpart({
        name = "Shot", size = vector(0.6, 0.6, 2), color = "#ffd60a", material = "neon",
        position = part.position + part.forward * 6, rotation = part.rotation, anchored = false
      })
      shot.velocity = part.forward * 120
      destroy(shot, 2)
      damage(hit.player, 8)
    end
  end
  wait(0.5)
end`),
      el("h4", {}, "Crash damage"),
      code(`-- script inside a car's body
part.data.health = 100
on hit(other, speed)
  if speed > 30 then
    part.data.health -= speed / 2
    if part.data.health <= 0 then
      explode(part)
      breakwelds(part)
    end
  end
end`),
      el("h4", {}, "A magnet that picks things up"),
      code(`-- script inside the magnet
local holding = nil
on click(player)
  if holding then
    unweld(part, holding)
    holding = nil
  else
    for p in partsnear(part, 6) do
      if p.name == "Crate" and not holding then
        weld(part, p)
        holding = p
      end
    end
  end
end`),
    ],
  },
  {
    id: "rounds", title: "Teams, scores and screens",
    body: () => [
      el("h4", {}, "Kills and deaths"),
      code(`-- world script
showstats("Kills", "Deaths")

on died(player, killer, how)
  player.stats.Deaths += 1
  if killer then
    killer.stats.Kills += 1
    sound("ding", killer)
  end
end`),
      el("h4", {}, "Coins that stay for next time"),
      code(`-- world script
showstats("Coins")
on join(player)
  player.stats.Coins = load(player, "coins", 0)
end`),
      code(`-- script inside each coin
on touch(player)
  if not part.collide then return end
  part.collide = false
  part.transparency = 1
  sound("coin", part)
  player.stats.Coins += 1
  save(player, "coins", player.stats.Coins)
  wait(10)
  part.collide = true
  part.transparency = 0
end`),
      el("h4", {}, "Team rounds with a timer"),
      el("p", {}, "Make two teams in Game settings, and give each a spawn point (select the spawn, then pick its Team in Properties)."),
      code(`-- world script
showstats("Kills")
game.friendlyfire = false

on died(player, killer)
  if killer then killer.stats.Kills += 1 end
end

while true do
  for p in players() do
    p.stats.Kills = 0
    respawn(p)
    give(p, "sword")
  end
  sound("go")
  local clock = newtimer({ text = "Round ends in", seconds = 120 })
  wait(120)
  destroy(clock)

  local best, most = nil, -1
  for t in teams() do
    local total = 0
    for p in t.players do total += p.stats.Kills end
    if total > most then best = t most = total end
  end
  if best then announce(best.name .. " wins!", 5) end
  sound("win")
  wait(6)
end`),
      el("h4", {}, "Teams as obby stages"),
      el("p", {}, "Make a team per stage (Stage 1, Stage 2…), each with its own spawn point. Set \"New players join\" to Stage 1. Then put this inside the first part of each stage, and change the number:"),
      code(`local stage = 2
on touch(player)
  if player.team == "Stage " .. (stage - 1) then
    player.team = "Stage " .. stage
    sound("powerup", player)
    save(player, "stage", stage)
  end
end`),
      el("h4", {}, "A shop button"),
      code(`on join(player)
  newbutton({
    text = "Rocket launcher (10 coins)", player = player, position = "bottomright",
    onpress = function(player)
      if player.stats.Coins >= 10 then
        player.stats.Coins -= 10
        give(player, "rocket")
      else
        message(player, "Not enough coins")
      end
    end
  })
end`),
      el("h4", {}, "Sprinting with Shift"),
      code(`on key(player, key)
  if key == "shift" then player.speed = 30 end
end
on keyup(player, key)
  if key == "shift" then player.speed = 16 end
end`),
      el("h4", {}, "An engine sound for a car"),
      code(`-- script inside the seat
local engine = newsound({ sound = "engine", part = part, volume = 0.6, playing = false })
on sit(player) engine.playing = true end
on getup(player) engine.playing = false end
while true do
  engine.pitch = 0.8 + length(part.velocity) / 40
  wait(0.1)
end`),
      el("p", {}, "Saves are kept separately for each game, and they're stored by the player's own computer, so someone who really tries could change theirs. Fine for coins and levels, but don't treat them as unbreakable. Play tests have their own saves, only in your browser."),
    ],
  },
  {
    id: "npcs", title: "NPCs",
    body: () => [
      el("p", {}, "NPCs are characters your scripts control. Place one from the Gameplay tab, then pick its look, health and speed in Properties. Hats and faces are free for them, including everything in the shop."),
      el("p", {}, "Select the NPC and click ", el("b", {}, "＋ Script"), ". In that script, ", el("code", {}, "npc"), " is the NPC, and commands like ", el("code", {}, "walkto"), " are about it. To control one from another script, put it in front: ", el("code", {}, 'find("Bob").walkto(part)'), "."),
      el("h4", {}, "A villager who strolls around and chats"),
      code(`on click(player)
  look(player)
  say("Hello " .. player.name .. "!")
  wait(3)
  look(nil)
end

while true do
  wander(25)
  wait(random(1, 5))
end`),
      el("h4", {}, "A guard on patrol"),
      code(`-- put parts named Post1, Post2 and Post3 on the ground
local posts = { find("Post1"), find("Post2"), find("Post3") }
local chasing = nil

while true do
  local target = nearest("player", { range = 60, visible = true })
  if target then
    if target ~= chasing then say("Stop right there!") end
    chasing = target
    follow(target, 3)
    wait(0.5)
  else
    chasing = nil
    for post in posts do
      walkto(post)
      wait(1)
      if nearest("player", { range = 60, visible = true }) then break end
    end
  end
end`),
      el("h4", {}, "Zombies in waves"),
      el("p", {}, "Make one NPC called Zombie, with \"Comes back after dying\" off, and give it this script. Copies get the script too."),
      code(`follow("player")
on touch(player)
  while npc.alive and distance(npc, player) < 5 do
    damage(player, 15, npc)
    wait(1)
  end
end`),
      el("p", {}, "Then a world script that keeps them coming:"),
      code(`showstats("Kills")
on npcdied(who, killer)
  if killer then killer.stats.Kills += 1 end
end

destroy("Zombie")               -- the original was only an example to copy
local wave = 0
while true do
  wave += 1
  announce("Wave " .. wave)
  for i = 1, 3 + wave * 2 do
    local z = clone("Zombie", pick(findall("ZombieSpawn")))
    z.speed = 8 + wave
    wait(0.5)
  end
  while #npcs("Zombie") > 0 do wait(1) end
end`),
      el("h4", {}, "Fighting"),
      el("p", {}, "Give it a weapon with ", el("b", {}, "Holds"), " in Properties (or with equip), then one line does the rest. It chases, aims, shoots, reloads and keeps its distance. Without a weapon it punches."),
      code(`fight({"player", "Zombie"}, { range = 60, visible = true })

on spot(target)
  if target.kind == "player" then say("Stop right there!") else say("Zombie!") end
end

while true do      -- what it does when there's nobody to fight
  wander(30)
  wait(2)
end`),
      el("p", {}, "Too hard or too easy? Change ", el("code", {}, "npc.accuracy"), ", ", el("code", {}, "npc.attackdamage"), ", ", el("code", {}, "npc.attackspeed"), " and ", el("code", {}, "npc.speed"), ". Its aim is a little off on purpose, and a bullet that misses hits whatever is behind you. For full control, use ", el("code", {}, "attack"), " yourself."),
      el("h4", {}, "Seats and driving"),
      code(`sit("Taxi")
while true do
  driveto("Hotel")
  wait(5)
  driveto("Airport")
  wait(5)
end`),
      el("p", {}, "An NPC drives like a player does: it holds W, A, S and D in the seat, and your vehicle's own script does the moving. So it works with any vehicle that uses ", el("code", {}, "seat.throttle"), " and ", el("code", {}, "seat.steer"), ". Set ", el("code", {}, "npc.throttle"), " and ", el("code", {}, "npc.steer"), " to do it by hand, and use ", el("code", {}, 'presskey("f")'), " for vehicles with keys. In vehicle scripts, the \"player\" from on sit or on key can be an NPC: check ", el("code", {}, 'player.kind == "npc"'), " if that matters."),
      el("h4", {}, "Choosing who to go after"),
      code(`nearest("player")                         -- any player
nearest("npc")                            -- any NPC
nearest("part")                           -- any brick
nearest("Apple")                          -- anything named Apple
nearest({"player", "Guard"})              -- players or NPCs named Guard
nearest(team("Red"))                      -- anyone on a team
nearest("player", { enemy = true })       -- players not on my team
nearest("player", { filter = function(p) return p.health < 50 end })`),
      el("p", {}, "follow, walkto and look take these too: ", el("code", {}, 'follow("Apple")'), " goes for the nearest Apple."),
      el("p", {}, "NPCs find their own way: around walls, up stairs and ramps, over gaps they can jump, down ledges, and through doors once they're open. They stay off kill bricks. There can be 60 at once."),
    ],
  },
  {
    id: "examples", title: "Examples",
    body: () => [
      el("h4", {}, "A door that opens when clicked (script inside the door)"),
      code(`on click(player)
  part.transparency = 0.7
  part.collide = false
  wait(3)
  part.transparency = 0
  part.collide = true
end`),
      el("h4", {}, "A key and a locked door"),
      el("p", {}, "Script inside the key part. ", el("code", {}, "shared"), " is a table every script can see, so the door can check it:"),
      code(`on touch(player)
  shared[player.name .. " has key"] = true
  message(player, "You found the key!")
  part.transparency = 1
  part.collide = false
end`),
      el("p", {}, "Script inside the door:"),
      code(`on touch(player)
  if shared[player.name .. " has key"] then
    part.collide = false
    part.transparency = 0.8
  else
    message(player, "Locked. Find the key!")
  end
end`),
      el("h4", {}, "A disappearing platform"),
      code(`on touch(player)
  wait(0.5)
  part.transparency = 0.8
  part.collide = false
  wait(3)
  part.transparency = 0
  part.collide = true
end`),
      el("h4", {}, "Lava that changes color (world script)"),
      code(`local lava = findall("Lava")
while true do
  for l in lava do
    l.color = "#ff3b00"
  end
  wait(0.5)
  for l in lava do
    l.color = "#ffa000"
  end
  wait(0.5)
end`),
      el("h4", {}, "A speed pad"),
      code(`on touch(player)
  player.speed = 40
  wait(5)
  player.speed = 16
end`),
      el("h4", {}, "A trap that blows up"),
      code(`on touch(player)
  part.color = "#ff0000"
  wait(1)
  explode(part)
end`),
      el("h4", {}, "A moving platform with a script (world script)"),
      code(`local p = find("Elevator")
local bottom = p.position
while true do
  for i = 1, 40 do
    p.position = bottom + vector(0, i * 0.5, 0)
    wait(0.05)
  end
  wait(2)
  for i = 40, 0, -1 do
    p.position = bottom + vector(0, i * 0.5, 0)
    wait(0.05)
  end
  wait(2)
end`),
    ],
  },
];

async function main() {
  const { profile } = await initPage();
  const isMod = profile.role === "mod";
  const main = $("main");
  main.classList.add("docs");

  const search = el("input", { class: "docs-search", placeholder: "Search functions, events, properties…", type: "search" });
  const toc = el("nav", { class: "docs-toc" });
  const body = el("div", { class: "docs-body" });
  const sections = [];
  const section = (id, title, ...kids) => {
    const s = el("section", { id, class: "docs-sec" }, el("h2", {}, title), ...kids);
    sections.push({ id, title, el: s });
    return s;
  };
  // One entry per function/event/property (searchable).
  const entry = (name, sig, desc, example, extra) => el("div", { class: "docs-entry", "data-name": name.toLowerCase(), "data-text": `${name} ${desc}`.toLowerCase() },
    el("div", { class: "docs-sig" }, el("code", {}, sig), extra || null),
    el("p", {}, desc),
    example ? code(example) : null);

  for (const g of GUIDES) body.append(section(g.id, g.title, ...g.body()));

  body.append(section("events", "Events",
    el("p", {}, "Write ", el("code", {}, "on name(…) … end"), " at the top level of a script. Events marked ", el("span", { class: "badge" }, "part script"), " only work in a script inside a part."),
    ...Object.entries(EVENTS).map(([name, e]) => entry(name, `on ${name}(${e.args.join(", ")})`, e.desc, e.example,
      e.where === "part" ? el("span", { class: "badge" }, "part script") : e.where === "npc" ? el("span", { class: "badge" }, "NPC script") : null))));

  const cats = {};
  for (const [name, f] of Object.entries(FUNCTIONS)) {
    if (f.mod && !isMod) continue;
    (cats[f.cat] ||= []).push([name, f]);
  }
  for (const [cat, list] of Object.entries(cats)) {
    body.append(section(`fn-${cat.toLowerCase()}`, cat,
      ...list.map(([name, f]) => entry(name, signature(name), f.desc, f.example, f.mod ? el("span", { class: "badge warn-badge" }, "mods only") : f.npc && !f.any ? el("span", { class: "badge" }, "NPC script") : null))));
  }

  const propTable = (props, owner) => Object.entries(props).map(([name, p]) =>
    entry(name, `${owner}.${name}`, p.desc, null, el("span", { class: "badge" }, p.set ? `${p.type} · can set` : `${p.type} · read only`)));
  body.append(section("players", "Player properties",
    el("p", {}, "Every event gives you the ", el("code", {}, "player"), " it's about."),
    ...propTable(PLAYER_PROPS, "player")));
  body.append(section("parts", "Part properties",
    el("p", {}, "Get parts with ", el("code", {}, "part"), " (in a part script), ", el("code", {}, 'find("Name")'), " or ", el("code", {}, 'findall("Name")'), "."),
    ...propTable(PART_PROPS, "part")));
  body.append(section("vectors", "Vectors",
    el("p", {}, "Positions and sizes are vectors. Make one with ", el("code", {}, "vector(x, y, z)"), ". You can add and subtract them, and multiply or divide by a number."),
    ...propTable(VECTOR_PROPS, "position")));
  body.append(section("npcprops", "NPC properties",
    el("p", {}, "In an NPC's own scripts, ", el("code", {}, "npc"), " is that NPC. Get others with ", el("code", {}, 'find("Bob")'), ", ", el("code", {}, "npcs()"), " or ", el("code", {}, 'nearest("npc")'), "."),
    ...propTable(NPC_PROPS, "npc")));
  body.append(section("teamprops", "Team properties",
    el("p", {}, "Get teams with ", el("code", {}, 'team("Red")'), ", ", el("code", {}, "teams()"), " or ", el("code", {}, "player.team"), "."),
    ...propTable(TEAM_PROPS, "team")));
  body.append(section("gameprops", "Game properties", ...propTable(GAME_PROPS, "game")));
  body.append(section("screenprops", "Screen and sound settings",
    el("p", {}, "Give these to newtext, newbutton, newbar, newtimer and newsound, and change them any time after: ", el("code", {}, "score.text = \"5\""), "."),
    ...Object.entries(UI_PROPS).map(([name, p]) => entry(name, name, p.desc, null, el("span", { class: "badge" }, p.set ? `${p.type} · can set` : `${p.type} · read only`)))));
  body.append(section("rayhit", "What raycast finds",
    el("p", {}, code('local hit = raycast(part, part.forward, 100)\nif hit then print(hit.distance) end')),
    ...propTable(HIT_PROPS, "hit")));
  body.append(section("values", "Built-in values",
    ...Object.entries(VALUES).map(([name, v]) => entry(name, name, v.desc))));

  toc.append(...sections.map((s) => el("a", { href: `#${s.id}` }, s.title)));
  const none = el("p", { class: "muted", hidden: true }, "Nothing matches that.");
  body.append(none);

  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    let any = false;
    for (const s of sections) {
      const entries = [...s.el.querySelectorAll(".docs-entry")];
      if (!q) { s.el.hidden = false; entries.forEach((e) => { e.hidden = false; }); continue; }
      let hit = false;
      if (entries.length) {
        for (const e of entries) { const m = e.dataset.text.includes(q); e.hidden = !m; hit ||= m; }
      } else hit = s.el.textContent.toLowerCase().includes(q);
      s.el.hidden = !hit;
      any ||= hit;
    }
    none.hidden = !q || any;
  });

  main.replaceChildren(
    el("div", { class: "docs-head" }, el("h1", {}, "📜 Scripting"), search),
    el("div", { class: "docs-layout" }, toc, body));
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}
main();
