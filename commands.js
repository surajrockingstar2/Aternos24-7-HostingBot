'use strict';

// Owner chat commands (!come, !follow, !collect, !craft, !attack, !guard, ...), auto-eat
// and fleeing at low health. Loaded by index.js on every (re)connect.

const { Movements, goals } = require('mineflayer-pathfinder');
const collectBlock = require('mineflayer-collectblock').plugin;
const crypto = require('crypto');

// Parses "!cmd args" chat messages; returns null for anything else.
function parseCommand(message) {
  const m = message.trim().match(/^!(\w+)(?:\s+(.*))?$/);
  if (!m) return null;
  const args = m[2] ? m[2].trim().split(/\s+/) : [];
  return { name: m[1].toLowerCase(), args };
}

// Best first: swords beat axes on damage per second since 1.9 (axes hit harder but swing slower).
const MATERIALS = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'];
const WEAPON_RANK = [...MATERIALS.map(m => `${m}_sword`), ...MATERIALS.map(m => `${m}_axe`)];

// Returns the best weapon among inventory items, or undefined if there is none.
function bestWeapon(items) {
  return items
    .filter(i => WEAPON_RANK.includes(i.name))
    .sort((a, b) => WEAPON_RANK.indexOf(a.name) - WEAPON_RANK.indexOf(b.name))[0];
}

// Best first, by armor points. The turtle shell is a helmet worth the same as iron.
const ARMOR_MATERIALS = ['netherite', 'diamond', 'iron', 'turtle', 'chainmail', 'golden', 'leather'];
const ARMOR_SLOTS = { helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet' };
const armorRank = name => {
  const [material, piece] = name === 'turtle_helmet' ? ['turtle', 'helmet'] : name.split(/_(?=[a-z]+$)/);
  return ARMOR_SLOTS[piece] && ARMOR_MATERIALS.includes(material) ? ARMOR_MATERIALS.indexOf(material) : Infinity;
};
// For each armor slot, the best piece among `items` that beats what's `worn` there.
// worn: { head, torso, legs, feet } item names (or undefined). Returns [{ item, slot }].
function armorUpgrades(items, worn) {
  const picks = {};
  for (const item of items) {
    const piece = item.name === 'turtle_helmet' ? 'helmet' : item.name.split('_').pop();
    const slot = ARMOR_SLOTS[piece];
    if (!slot || armorRank(item.name) === Infinity) continue;
    const best = picks[slot] ?? (worn[slot] ? { name: worn[slot] } : null);
    if (!best || armorRank(item.name) < armorRank(best.name)) picks[slot] = item;
  }
  return Object.entries(picks)
    .filter(([slot, item]) => item.name !== worn[slot] && item.slot !== undefined)
    .map(([slot, item]) => ({ item, slot }));
}

// Splits words into chat messages of at most `max` characters (Minecraft's cap is 256).
function chunkWords(words, max = 240) {
  const lines = [''];
  for (const word of words) {
    const line = lines[lines.length - 1];
    if (line && (line + ' ' + word).length > max) lines.push(word);
    else lines[lines.length - 1] = line ? line + ' ' + word : word;
  }
  return lines;
}

// Why a movement packet would get the bot kicked ("invalid_player_movement"), or null if it's fine:
// a value that isn't a finite number, or a position outside the world.
function invalidMovement(packet) {
  for (const key of ['x', 'y', 'z', 'yaw', 'pitch']) {
    if (key in packet && !Number.isFinite(packet[key])) return `${key}=${packet[key]}`;
  }
  if (Math.abs(packet.x) >= 3e7 || Math.abs(packet.z) >= 3e7 || Math.abs(packet.y) >= 2e7) return 'outside the world';
  return null;
}

// Terrain type of a block seen from above, as a one-letter code for the status-page map,
// or null for blocks you see through (air, plants, torches), so the scan keeps going down.
const TERRAIN = {
  g: 'Grass', d: 'Dirt', s: 'Stone', a: 'Sand', w: 'Water', l: 'Lava',
  o: 'Wood', f: 'Leaves', n: 'Snow and ice', b: 'Built', u: 'Not loaded'
};
function terrainCode(block) {
  const name = block.name;
  if (name === 'water' || name === 'bubble_column' || /kelp|seagrass/.test(name)) return 'w';
  if (name === 'lava') return 'l';
  if (/snow|ice$|^ice/.test(name)) return 'n'; // snow layers are thin but still read as snow
  if (block.boundingBox === 'empty') return null;
  if (/leaves$/.test(name)) return 'f';
  if (/(_log|_wood|_stem|_hyphae)$/.test(name)) return 'o';
  if (/^(grass_block|moss_block|mycelium)$/.test(name)) return 'g';
  if (/^(dirt|coarse_dirt|rooted_dirt|podzol|mud|farmland|dirt_path|clay)$/.test(name)) return 'd';
  if (/sand|^gravel$/.test(name)) return 'a';
  if (/^(stone|cobblestone|andesite|diorite|granite|deepslate|cobbled_deepslate|tuff|calcite|bedrock|netherrack|end_stone|basalt|blackstone)$/.test(name) || /_ore$/.test(name)) return 's';
  return 'b';
}

// Chunkbase seed-map link for the world seed, centred on (x, z) in the given dimension.
// The seed stays a string: seeds go past 2^53, where JavaScript numbers lose digits.
function seedMapUrl(seed, x, z, dimension = 'overworld') {
  if (!/^-?\d+$/.test(String(seed))) return null;
  const dim = String(dimension).replace('minecraft:', '').replace('the_', '');
  return `https://www.chunkbase.com/apps/seed-map#seed=${seed}&dimension=${dim}&x=${Math.floor(x)}&z=${Math.floor(z)}&zoom=0`;
}

// Where `!walk <direction> [blocks]` ends up from (x, z), or null for bad input.
// North is -z and east is +x in Minecraft. Distance defaults to 10, capped at 200.
const DIRECTIONS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0], n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };
function walkTarget(x, z, direction, blocksArg) {
  const step = DIRECTIONS[String(direction).toLowerCase()];
  const blocks = blocksArg === undefined ? 10 : Number(blocksArg);
  if (!step || !Number.isInteger(blocks) || blocks < 1) return null;
  const n = Math.min(blocks, 200);
  return { x: Math.floor(x) + step[0] * n, z: Math.floor(z) + step[1] * n, blocks: n };
}

// Nearest point within `radius` of (cx, cz) whose biome is `name`, sampling every `step`
// blocks; biomeAt(x, z) gives a column's biome name (or undefined where nothing is loaded).
function nearestBiome(cx, cz, name, biomeAt, radius = 160, step = 4) {
  let best = null;
  for (let dx = -radius; dx <= radius; dx += step) {
    for (let dz = -radius; dz <= radius; dz += step) {
      const d = Math.hypot(dx, dz);
      if (d > radius || (best && d >= best.distance) || biomeAt(cx + dx, cz + dz) !== name) continue;
      best = { x: cx + dx, z: cz + dz, distance: Math.round(d) };
    }
  }
  return best;
}

// One line of help per command: shown by "!help <command>" and as buttons on the status page.
// A test checks every command has an entry.
const COMMAND_HELP = {
  come: ['!come', 'Walks to you'],
  follow: ['!follow', 'Follows you until !stop'],
  stop: ['!stop', 'Stops everything and goes back to AFK'],
  goto: ['!goto <x> <z>', 'Walks to coordinates, e.g. !goto 100 200'],
  walk: ['!walk <direction> [blocks]', 'Walks blocks north/south/east/west, e.g. !walk north 20'],
  autowalk: ['!autowalk [direction|biome]', 'Keeps walking until !stop, or to a biome, e.g. !autowalk desert'],
  autorun: ['!autorun [direction]', 'Keeps sprinting until !stop'],
  home: ['!home', 'Walks to the saved home'],
  sethome: ['!sethome', 'Saves where the bot stands as home'],
  sleep: ['!sleep', 'Sleeps in a nearby bed at night'],
  collect: ['!collect <block> [count]', 'Mines blocks, e.g. !collect oak_log 10'],
  craft: ['!craft <item> [count]', 'Crafts an item, e.g. !craft stick 8'],
  attack: ['!attack', 'Fights the nearest hostile mob'],
  guard: ['!guard', 'Guards this spot from mobs'],
  fish: ['!fish', 'Fishes in nearby water until !stop'],
  drop: ['!drop <item> [count]', 'Throws items towards you, or !drop all'],
  give: ['!give <item> [count]', 'Walks to you and hands over items'],
  equip: ['!equip <item>', 'Holds an item, e.g. !equip diamond_pickaxe'],
  eat: ['!eat', 'Eats its best food now'],
  armor: ['!armor', 'Puts on its best armor'],
  deposit: ['!deposit <item> [count]', 'Puts items in the nearest chest, or !deposit all'],
  withdraw: ['!withdraw <item> [count]', 'Takes items from the nearest chest'],
  inv: ['!inv', 'Lists its inventory'],
  where: ['!where', 'Says its coordinates'],
  biome: ['!biome', 'Says which biome it is in'],
  health: ['!health', 'Says its health and food'],
  time: ['!time', 'Says the in-game time'],
  weather: ['!weather', 'Says the weather'],
  players: ['!players', 'Lists who is online'],
  say: ['!say <message>', 'Says something in chat'],
  cmd: ['!cmd <command>', 'Runs a Minecraft command as the bot (needs OP)'],
  day: ['!day', 'Sets the time to day (needs OP)'],
  night: ['!night', 'Sets the time to night (needs OP)'],
  sun: ['!sun', 'Clears the weather (needs OP)'],
  rain: ['!rain', 'Makes it rain (needs OP)'],
  tphere: ['!tphere', 'Teleports the bot to you (needs OP)'],
  help: ['!help [command]', 'Lists commands, or explains one']
};

// Minecraft time of day in ticks (0 = 06:00, 24000 per day) as a clock, e.g. 18000 -> "00:00".
function clockTime(ticks) {
  const minutes = Math.floor(((ticks / 1000 + 6) % 24) * 60);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

// Password check for the web command box. After MAX_FAILURES wrong passwords in a row,
// every attempt is refused for LOCKOUT_MS, so the public status page can't be brute-forced.
const MAX_FAILURES = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
function makePasswordCheck(password, now = Date.now) {
  const hash = text => crypto.createHash('sha256').update(String(text)).digest();
  const expected = hash(password);
  let failures = 0;
  let lockedUntil = 0;
  // Returns 'ok', 'wrong' or 'locked'.
  return attempt => {
    if (now() < lockedUntil) return 'locked';
    if (crypto.timingSafeEqual(hash(attempt), expected)) {
      failures = 0;
      return 'ok';
    }
    if (++failures >= MAX_FAILURES) {
      failures = 0;
      lockedUntil = now() + LOCKOUT_MS;
    }
    return 'wrong';
  };
}

const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'chorus_fruit', 'suspicious_stew']);
const GUARD_RADIUS = 16;
const FLEE_HEALTH = 6; // 3 hearts
const SAFE_DISTANCE = 24;
const HEAL_TO = 16; // 8 hearts before going back to guarding
const HEAL_TIMEOUT_MS = 90000; // normal regen from 3 to 8 hearts takes about 40s

// addInterval: index.js's helper, so every loop here is cleared when the bot reconnects.
// Returns isBusy(): true while the owner has the bot doing something, so AFK movement pauses.
function commandModule(bot, { owner, autoEat, addInterval, homeStore }) {
  // Where !sethome saves and !home reads the home; index.js keeps it in a file so it survives
  // reconnects. Falls back to memory (e.g. in tests).
  if (!homeStore) { let saved = null; homeStore = { get: () => saved, set: h => { saved = h; } }; }
  if (!bot.collectBlock) bot.loadPlugin(collectBlock);
  const moves = new Movements(bot); // unlike the AFK movements, these may dig (needed by !collect)

  let commandMode = false; // set by any command except !inv, cleared by !stop
  let eating = false;
  let attackLoop = null;
  let fleeLoop = null;
  let guardPos = null;
  let guardTarget = null;
  let fishing = false;
  let autoMove = null; // { sprint, label } while !autowalk / !autorun is holding "forward"
  let biomeSearch = null; // token of the running !autowalk <biome>; cleared to cancel it

  // Everything the bot answers goes through say(), so the web command box can show the replies too.
  const replies = [];
  function say(message) {
    bot.chat(message);
    replies.push({ time: Date.now(), message });
    if (replies.length > 20) replies.shift();
  }

  // ---------- AUTO-EAT: eat the most filling safe food when hunger drops ----------
  const findFood = () => bot.inventory.items()
    .filter(i => bot.registry.foodsByName[i.name] && !BAD_FOOD.has(i.name))
    .sort((a, b) => bot.registry.foodsByName[b.name].foodPoints - bot.registry.foodsByName[a.name].foodPoints)[0];
  async function eat() {
    const food = findFood();
    if (eating || !food) return;
    eating = true;
    try {
      await bot.equip(food, 'hand');
      await bot.consume();
    } catch (err) {
      console.log('[AutoEat] Error:', err.message);
    } finally {
      eating = false;
    }
  }
  if (autoEat) {
    bot.on('health', () => {
      if (bot.food < 14 && bot.game.gameMode !== 'creative') eat();
    });
  }

  // Called every fight tick because auto-eat swaps food into the hand mid-fight.
  function equipBestWeapon() {
    const weapon = bestWeapon(bot.inventory.items());
    if (weapon && !eating && bot.heldItem?.name !== weapon.name) bot.equip(weapon, 'hand').catch(() => {});
  }

  function endFlee() {
    clearInterval(fleeLoop);
    fleeLoop = null;
  }
  // Ends !attack, !guard and fleeing; any command that moves the bot elsewhere calls this.
  function stopAuto() {
    if (!autoMove) return;
    autoMove = null;
    for (const control of ['forward', 'sprint', 'jump']) bot.setControlState(control, false);
  }
  function stopFighting() {
    stopAuto();
    biomeSearch = null;
    clearInterval(attackLoop);
    endFlee(); // a command given while fleeing overrides the flee
    guardPos = null;
    guardTarget = null;
  }
  const goToGuardPos = () => bot.pathfinder.setGoal(new goals.GoalNear(guardPos.x, guardPos.y, guardPos.z, 1));
  const nearestHostile = range => bot.nearestEntity(e => e.type === 'hostile' &&
    e.position.distanceTo(bot.entity.position) < range);

  const commands = {
    come(player) {
      stopFighting();
      const p = player.position;
      bot.pathfinder.setGoal(new goals.GoalNear(p.x, p.y, p.z, 1));
    },
    follow(player) {
      stopFighting();
      bot.pathfinder.setGoal(new goals.GoalFollow(player, 2), true);
    },
    stop() {
      stopFighting();
      commandMode = false; // AFK movement takes over again
      bot.pathfinder.setGoal(null);
      bot.collectBlock.cancelTask();
      if (bot.isSleeping) bot.wake().catch(() => {});
      if (fishing) { fishing = false; bot.activateItem(); } // reels in, which ends the cast
    },
    async sleep() {
      // Same rule Minecraft uses; checked first so the bot doesn't walk to a bed for nothing.
      const night = bot.time.timeOfDay >= 12541 && bot.time.timeOfDay <= 23458;
      if (!night && !(bot.isRaining && bot.thunderState > 0)) return say('I can only sleep at night or in a thunderstorm.');
      if (bot.isSleeping) return say('Already sleeping.');
      const bed = bot.findBlock({ matching: block => bot.isABed(block), maxDistance: 32 });
      if (!bed) return say('No bed within 32 blocks.');
      stopFighting();
      await bot.pathfinder.goto(new goals.GoalNear(bed.position.x, bed.position.y, bed.position.z, 2));
      await bot.sleep(bed); // throws e.g. "the bed is occupied" or when monsters are nearby
      say('Sleeping. Good night!');
      bot.once('wake', () => { commandMode = false; }); // back to AFK movement in the morning
    },
    async collect(_player, [name, countArg]) {
      stopFighting();
      const type = name && bot.registry.blocksByName[name];
      if (!type) return say(`Unknown block: ${name}`);
      const count = Math.min(Number(countArg) || 1, 64);
      const blocks = bot.findBlocks({ matching: type.id, maxDistance: 64, count })
        .map(pos => bot.blockAt(pos));
      if (!blocks.length) return say(`No ${name} nearby.`);
      await bot.collectBlock.collect(blocks);
      say(`Collected ${blocks.length} ${name}.`);
    },
    attack() {
      const mob = nearestHostile(16);
      if (!mob) return say('No hostile mobs nearby.');
      stopFighting(); // ends guarding; a second !attack replaces the first
      bot.pathfinder.setGoal(new goals.GoalFollow(mob, 2), true);
      attackLoop = addInterval(() => {
        if (!mob.isValid) { clearInterval(attackLoop); bot.pathfinder.setGoal(null); return; }
        equipBestWeapon();
        if (bot.entity.position.distanceTo(mob.position) < 3.5) bot.attack(mob);
      }, 600);
    },
    async craft(_player, [name, countArg]) {
      const item = name && bot.registry.itemsByName[name];
      if (!item) return say(`Unknown item: ${name}`);
      const count = Math.min(Number(countArg) || 1, 64);
      const table = bot.findBlock({ matching: bot.registry.blocksByName.crafting_table.id, maxDistance: 32 });
      const recipe = bot.recipesFor(item.id, null, count, table)[0];
      if (!recipe) return say(`Can't craft ${count} ${name}: missing materials${table ? '' : ' or no crafting table nearby'}.`);
      stopFighting(); // only once crafting will happen, so a typo doesn't drop the guard
      if (recipe.requiresTable) {
        await bot.pathfinder.goto(new goals.GoalNear(table.position.x, table.position.y, table.position.z, 2));
      }
      await bot.craft(recipe, Math.ceil(count / recipe.result.count), recipe.requiresTable ? table : null);
      say(`Crafted ${name}.`);
    },
    guard(player) {
      stopFighting(); // ends a running !attack
      guardPos = (player ?? bot.entity).position.clone();
      guardTarget = null;
      goToGuardPos();
      say(`Guarding ${guardPos.floored()}.`);
    },
    async drop(player, [name, countArg]) {
      const problem = dropProblem(name, 'drop');
      if (problem) return say(problem);
      if (player) await bot.lookAt(player.position.offset(0, 1.6, 0)); // throw it towards the owner
      if (name === 'all') {
        for (const item of bot.inventory.items()) await bot.tossStack(item);
        return say('Dropped everything.');
      }
      const item = bot.registry.itemsByName[name];
      const have = bot.inventory.count(item.id, null);
      const count = Math.min(Number(countArg) || have, have);
      await bot.toss(item.id, null, count);
      say(`Dropped ${count} ${name}.`);
    },
    async give(player, args) {
      const problem = dropProblem(args[0], 'give'); // checked first, so it doesn't walk over for nothing
      if (problem) return say(problem);
      stopFighting();
      await bot.pathfinder.goto(new goals.GoalFollow(player, 2));
      await commands.drop(bot.players[owner]?.entity ?? player, args);
    },
    time() {
      const ticks = bot.time.timeOfDay;
      const night = ticks >= 12541 && ticks <= 23458; // when beds can be used
      say(`It's ${clockTime(ticks)} on day ${bot.time.day} (${night ? 'night, you can sleep' : 'day'}).`);
    },
    cmd(_player, args) {
      if (!args.length) return say('Usage: !cmd <Minecraft command>, e.g. !cmd time set day');
      runMinecraft(args.join(' '));
    },
    day() { runMinecraft('time set day'); },
    night() { runMinecraft('time set night'); },
    sun() { runMinecraft('weather clear'); },
    rain() { runMinecraft('weather rain'); },
    tphere() { runMinecraft(`tp ${bot.username} ${owner}`); },
    weather() {
      if (bot.isRaining && bot.thunderState > 0) return say('Thunderstorm. You can sleep now.');
      say(bot.isRaining ? "It's raining (snowing in cold biomes)." : 'Clear skies.');
    },
    health() {
      say(`Health ${Math.round(bot.health)}/20, food ${bot.food}/20.`);
    },
    where() {
      say(`I'm at ${location()}.`);
    },
    help(_player, [name]) {
      if (name) {
        const help = COMMAND_HELP[name.replace(/^!/, '').toLowerCase()];
        return say(help ? `${help[0]}: ${help[1]}` : `No command !${name.replace(/^!/, '')}. Type !help for the list.`);
      }
      // Built from the command list, so new commands show up here automatically.
      const names = Object.keys(commands).map(n => '!' + n);
      for (const line of chunkWords(['Commands:', ...names])) say(line);
      say('Type !help <command> for details, e.g. !help give');
    },
    say(_player, args) {
      const text = args.join(' ');
      if (!text) return say('Usage: !say <message>');
      if (text.startsWith('/')) return say('Use !cmd to run commands.');
      say(text);
    },
    players() {
      const names = Object.keys(bot.players).filter(name => name !== bot.username);
      say(names.length ? `Online (${names.length}): ${names.join(', ')}` : "No one else is online.");
    },
    async goto(_player, args) {
      const nums = args.map(Number);
      if (!(nums.length === 2 || nums.length === 3) || nums.some(n => !Number.isFinite(n))) {
        return say('Usage: !goto <x> <z>, or !goto <x> <y> <z>');
      }
      stopFighting();
      const goal = nums.length === 2 ? new goals.GoalXZ(nums[0], nums[1]) : new goals.GoalNear(nums[0], nums[1], nums[2], 1);
      say(`On my way to ${nums.join(', ')}.`);
      await bot.pathfinder.goto(goal);
      say(`Arrived at ${location()}.`);
    },
    async walk(_player, [direction, blocks]) {
      const target = walkTarget(bot.entity.position.x, bot.entity.position.z, direction, blocks);
      if (!target) return say('Usage: !walk <north|south|east|west> [blocks], e.g. !walk north 20');
      stopFighting();
      say(`Walking ${target.blocks} blocks ${direction.toLowerCase().replace(/^n$/, 'north').replace(/^s$/, 'south').replace(/^e$/, 'east').replace(/^w$/, 'west')}.`);
      await bot.pathfinder.goto(new goals.GoalXZ(target.x, target.z));
      say(`Arrived at ${location()}.`);
    },
    autowalk(_player, [target]) {
      const name = target && target.toLowerCase();
      if (name && !DIRECTIONS[name] && isBiomeName(name)) return walkToBiome(name);
      return startAuto(target, false);
    },
    biome() {
      say(`I'm in ${biomeLabel(biomeHere()) || 'an unknown biome'}.`);
    },
    autorun(_player, [direction]) { return startAuto(direction, true); },
    sethome() {
      const { x, y, z } = bot.entity.position.floored();
      const dimension = String(bot.game.dimension).replace('minecraft:', '');
      homeStore.set({ x, y, z, dimension });
      say(`Home set at ${x}, ${y}, ${z}.`);
    },
    async home() {
      const home = homeStore.get();
      if (!home) return say('No home set. Use !sethome where you want it.');
      const here = String(bot.game.dimension).replace('minecraft:', '');
      if (home.dimension && home.dimension !== here) return say(`Home is in the ${home.dimension.replace(/_/g, ' ')}, I'm in the ${here.replace(/_/g, ' ')}.`);
      stopFighting();
      say(`Going home to ${home.x}, ${home.y}, ${home.z}.`);
      await bot.pathfinder.goto(new goals.GoalNear(home.x, home.y, home.z, 1));
      say(`Home at ${location()}.`);
    },
    async equip(_player, [name]) {
      const item = name && bot.inventory.items().find(i => i.name === name);
      if (!name) return say('Usage: !equip <item>, e.g. !equip diamond_pickaxe');
      if (!item) return say(`I don't have any ${name}.`);
      await bot.equip(item, 'hand');
      say(`Holding ${name}.`);
    },
    async eat() {
      if (bot.food >= 20) return say("I'm not hungry.");
      if (!findFood()) return say('I have no safe food.');
      await eat();
      say(`Ate. Food ${bot.food}/20.`);
    },
    async armor() {
      const worn = Object.fromEntries(['head', 'torso', 'legs', 'feet'].map(slot =>
        [slot, bot.inventory.slots[bot.getEquipmentDestSlot(slot)]?.name]));
      const upgrades = armorUpgrades(bot.inventory.items(), worn);
      if (!upgrades.length) return say('Already wearing the best armor I have.');
      for (const { item, slot } of upgrades) await bot.equip(item, slot);
      say(`Now wearing ${upgrades.map(u => u.item.name).join(', ')}.`);
    },
    async deposit(_player, [name, countArg]) {
      if (!name) return say('Usage: !deposit <item> [count], or !deposit all');
      const items = name === 'all' ? bot.inventory.items() : bot.inventory.items().filter(i => i.name === name);
      if (!items.length) return say(name === 'all' ? 'Inventory empty.' : `I don't have any ${name}.`);
      const chest = await openNearestChest();
      if (!chest) return;
      try {
        if (name === 'all') {
          for (const item of items) await chest.deposit(item.type, null, item.count);
          say('Put everything in the chest.');
        } else {
          const have = items.reduce((sum, i) => sum + i.count, 0);
          const count = Math.min(Number(countArg) || have, have);
          await chest.deposit(items[0].type, null, count);
          say(`Put ${count} ${name} in the chest.`);
        }
      } finally {
        chest.close();
      }
    },
    async withdraw(_player, [name, countArg]) {
      const item = name && bot.registry.itemsByName[name];
      if (!item) return say(name ? `Unknown item: ${name}` : 'Usage: !withdraw <item> [count]');
      const chest = await openNearestChest();
      if (!chest) return;
      try {
        const have = chest.containerCount(item.id, null);
        if (!have) return say(`The chest has no ${name}.`);
        const count = Math.min(Number(countArg) || have, have);
        await chest.withdraw(item.id, null, count);
        say(`Took ${count} ${name} from the chest.`);
      } finally {
        chest.close();
      }
    },
    async fish() {
      const rod = bot.inventory.items().find(i => i.name === 'fishing_rod');
      if (!rod) return say('I need a fishing_rod.');
      const water = bot.findBlock({ matching: bot.registry.blocksByName.water.id, maxDistance: 8 });
      if (!water) return say('No water within 8 blocks. Bring me next to water first.');
      stopFighting();
      await bot.equip(rod, 'hand');
      await bot.lookAt(water.position.offset(0.5, 0.5, 0.5));
      fishing = true;
      let caught = 0;
      say('Fishing. !stop to stop.');
      while (fishing) {
        try {
          await bot.fish();
          caught++;
        } catch (err) {
          if (fishing) { say(`Stopped fishing: ${err.message}`); fishing = false; }
        }
      }
      say(`Done fishing, caught ${caught}.`);
    },
    inv() {
      const items = bot.inventory.items().map(i => `${i.count} ${i.name}`);
      say(items.length ? items.join(', ') : 'Inventory empty.');
    }
  };

  // ---------- AUTOWALK / AUTORUN: hold "forward" (and sprint) like a player's auto-walk ----------
  async function startAuto(direction, sprint) {
    const step = direction && DIRECTIONS[direction.toLowerCase()];
    const verb = sprint ? 'autorun' : 'autowalk';
    if (direction && !step) return say(`Usage: !${verb} [north|south|east|west]${sprint ? '' : ' or !autowalk <biome>, e.g. !autowalk desert'}`);
    stopFighting();
    bot.pathfinder.setGoal(null);
    if (step) await bot.lookAt(bot.entity.position.offset(step[0] * 100, 1.62, step[1] * 100), true);
    bot.setControlState('sneak', false); // sneaking would slow it down and block sprinting
    bot.setControlState('forward', true);
    bot.setControlState('sprint', sprint);
    autoMove = { sprint };
    const where = direction ? ' ' + { n: 'north', s: 'south', e: 'east', w: 'west' }[direction.toLowerCase()[0]] : '';
    say(`${sprint ? 'Running' : 'Walking'}${where}. !stop to stop.`);
  }
  // Servers send their own biome list on join (1.16.2+) and the bot's registry uses it, so also
  // accept names from Minecraft's built-in data for this version.
  const isBiomeName = name => !!(bot.registry.biomesByName?.[name] || require('minecraft-data')(bot.version)?.biomesByName?.[name]);
  const biomeHere = () => bot.blockAt(bot.entity.position.floored())?.biome?.name;
  const biomeLabel = name => name && name.replace(/_/g, ' ');

  // !autowalk <biome>: walk to the nearest loaded spot in that biome, or explore straight ahead
  // 64 blocks at a time (re-searching after each stretch) for up to 2000 blocks.
  async function walkToBiome(name) {
    const label = biomeLabel(name);
    if (biomeHere() === name) return say(`Already in ${label}.`);
    stopFighting();
    const search = {};
    biomeSearch = search;
    const active = () => biomeSearch === search;
    const dir = { x: -Math.sin(bot.entity.yaw), z: -Math.cos(bot.entity.yaw) };
    const y = Math.floor(bot.entity.position.y);
    const biomeAt = (x, z) => bot.blockAt(new bot.entity.position.constructor(x, y, z))?.biome?.name;
    const walk = async goal => {
      try { await bot.pathfinder.goto(goal); return true; } catch (err) {
        if (active()) { say(`Stopped looking for ${label}: ${err.message}`); biomeSearch = null; }
        return false;
      }
    };
    say(`Looking for ${label}. !stop to stop.`);
    for (let travelled = 0, tries = 0; active();) {
      const pos = bot.entity.position;
      const spot = nearestBiome(Math.floor(pos.x), Math.floor(pos.z), name, biomeAt);
      if (spot && tries < 3) {
        tries++;
        say(`Found ${label} ${spot.distance} blocks away, walking there.`);
        if (!await walk(new goals.GoalXZ(spot.x, spot.z)) || !active()) return;
        if (biomeHere() === name) { biomeSearch = null; return say(`Arrived in ${label} at ${location()}.`); }
        continue;
      }
      if (travelled >= 2000) { biomeSearch = null; return say(`No ${label} within 2000 blocks this way.`); }
      if (!await walk(new goals.GoalXZ(Math.floor(pos.x + dir.x * 64), Math.floor(pos.z + dir.z * 64)))) return;
      travelled += 64;
    }
  }

  // Each tick: jump over one-block steps, and stop before lava or a drop of 3+ blocks.
  addInterval(() => {
    if (!autoMove || !bot.entity) return;
    bot.setControlState('jump', bot.entity.isCollidedHorizontally);
    const ahead = bot.entity.position.offset(-Math.sin(bot.entity.yaw), 0, -Math.cos(bot.entity.yaw)).floored();
    const at = dy => bot.blockAt(ahead.offset(0, dy, 0));
    if ([0, -1].some(dy => at(dy)?.name === 'lava')) { stopAuto(); return say('Stopped: lava ahead.'); }
    const solid = b => b && (b.boundingBox === 'block' || b.name === 'water');
    if (![-1, -2, -3].some(dy => solid(at(dy)))) { stopAuto(); return say('Stopped: drop ahead.'); }
  }, 100);

  // ---------- GUARD: kill hostile mobs within GUARD_RADIUS of guardPos, then walk back ----------
  addInterval(() => {
    if (!guardPos || !bot.entity) return;
    if (!guardTarget?.isValid) {
      const next = bot.nearestEntity(e => e.type === 'hostile' && e.position.distanceTo(guardPos) < GUARD_RADIUS);
      if (next) bot.pathfinder.setGoal(new goals.GoalFollow(next, 2), true);
      else if (guardTarget) goToGuardPos(); // last target just died
      guardTarget = next;
    }
    if (!guardTarget) return;
    equipBestWeapon();
    if (bot.entity.position.distanceTo(guardTarget.position) < 3.5) bot.attack(guardTarget);
  }, 600);

  // ---------- FLEE: at low health, run until no hostile mob is within SAFE_DISTANCE ----------
  bot.on('health', () => {
    if (fleeLoop || bot.health > FLEE_HEALTH || bot.game.gameMode === 'creative') return;
    const mob = nearestHostile(16);
    if (!mob) return;
    const guardSpot = guardPos; // resume guarding here once safe and healed
    commands.stop(); // drop whatever it was doing, including guarding
    bot.pathfinder.setMovements(moves);
    say('Low health, running away!');
    let threat = mob;
    let safeSince = null;
    bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(mob, SAFE_DISTANCE)), true);
    fleeLoop = addInterval(() => {
      const near = nearestHostile(SAFE_DISTANCE);
      if (near) {
        if (near !== threat) bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(near, SAFE_DISTANCE)), true);
        threat = near;
        return;
      }
      if (threat) {
        threat = null;
        safeSince = Date.now(); // restarts each time it has to run again
        bot.pathfinder.setGoal(null);
        say(`Safe now (health ${Math.round(bot.health)}/20).${guardSpot ? ' Healing before going back.' : ''}`);
      }
      if (!guardSpot) return endFlee();
      // Health only regenerates while the hunger bar is at 18+ (9 drumsticks), so eat to full first.
      if (bot.health < HEAL_TO) {
        if (Date.now() - safeSince > HEAL_TIMEOUT_MS) {
          say(`Not healing (health ${Math.round(bot.health)}/20), going back anyway.`);
        } else if (bot.food < 20 && findFood()) {
          return eat();
        } else if (bot.food >= 18) {
          return;
        } else {
          say('Out of food, going back without healing.');
        }
      }
      endFlee();
      say('Back to guarding.');
      commandMode = true;
      guardPos = guardSpot;
      goToGuardPos();
    }, 1000);
  });

  // Runs a Minecraft command as the bot (needs OP for most) and repeats the server's answer.
  function runMinecraft(command) {
    relayUntil = Date.now() + 2000;
    relayed = 0;
    bot.chat('/' + command.replace(/^\//, ''));
  }

  // The server answers a command only to the bot, so repeat its first few answer lines.
  let relayUntil = 0;
  let relayed = 0;
  bot.on('messagestr', (message, position) => {
    if (position !== 'system' || Date.now() > relayUntil || relayed >= 3 || !message.trim()) return;
    relayed++;
    say(message.slice(0, 250)); // chat messages are capped at 256 characters
  });

  // Walks to the nearest chest or barrel within 32 blocks and opens it, or says why it can't.
  async function openNearestChest() {
    const ids = ['chest', 'trapped_chest', 'barrel'].map(n => bot.registry.blocksByName[n]?.id).filter(id => id !== undefined);
    const block = bot.findBlock({ matching: ids, maxDistance: 32 });
    if (!block) { say('No chest or barrel within 32 blocks.'); return null; }
    stopFighting();
    await bot.pathfinder.goto(new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2));
    return bot.openContainer(block);
  }

  // e.g. "120, 64, -35 in the overworld"
  function location() {
    const { x, y, z } = bot.entity.position.floored();
    const dimension = String(bot.game.dimension).replace('minecraft:', '').replace(/_/g, ' ');
    return `${x}, ${y}, ${z} in the ${dimension}`;
  }

  // Why !drop or !give can't hand over `name`, or null if it can.
  function dropProblem(name, command) {
    if (!name) return `Usage: !${command} <item> [count], or !${command} all`;
    if (name === 'all') return bot.inventory.items().length ? null : 'Inventory empty.';
    const item = bot.registry.itemsByName[name];
    if (!item) return `Unknown item: ${name}`;
    return bot.inventory.count(item.id, null) ? null : `I don't have any ${name}.`;
  }

  // Runs "!cmd args" for the owner. Returns false for an unknown command; the command itself
  // runs in the background (it can take minutes, e.g. !collect).
  function run(message) {
    const cmd = parseCommand(message);
    if (!cmd || !commands[cmd.name]) return false;
    execute(cmd);
    return true;
  }
  async function execute(cmd) {
    const player = bot.players[owner]?.entity;
    if (!player && ['come', 'follow', 'give'].includes(cmd.name)) {
      // Servers only send a player's position within ~48 blocks, so say where to find the bot.
      return say(`I can't see you. I'm at ${location()}; come within about 40 blocks.`);
    }
    if (!['inv', 'stop', 'drop', 'help', 'where', 'health', 'time', 'weather', 'cmd', 'say', 'players', 'equip', 'eat', 'armor', 'biome', 'sethome', 'day', 'night', 'sun', 'rain'].includes(cmd.name)) { // these don't move the bot
      commandMode = true;
      bot.pathfinder.setMovements(moves);
    }
    try {
      await commands[cmd.name](player, cmd.args);
    } catch (err) {
      say(`Failed: ${err.message}`);
    }
  }

  // ---------- CHAT: only the owner can command the bot ----------
  bot.on('chat', (username, message) => {
    if (username === owner) run(message);
  });

  console.log(`[Commands] Listening for chat commands from ${owner}`);
  return {
    isBusy: () => commandMode || !!fleeLoop,
    run,
    repliesSince: time => replies.filter(r => r.time >= time).map(r => r.message),
    commandNames: Object.keys(commands)
  };
}

module.exports = { commandModule, parseCommand, bestWeapon, makePasswordCheck, clockTime, armorUpgrades, chunkWords, invalidMovement, terrainCode, TERRAIN, seedMapUrl, walkTarget, nearestBiome, COMMAND_HELP };
