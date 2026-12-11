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
function commandModule(bot, { owner, autoEat, addInterval }) {
  if (!bot.collectBlock) bot.loadPlugin(collectBlock);
  const moves = new Movements(bot); // unlike the AFK movements, these may dig (needed by !collect)

  let commandMode = false; // set by any command except !inv, cleared by !stop
  let eating = false;
  let attackLoop = null;
  let fleeLoop = null;
  let guardPos = null;
  let guardTarget = null;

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
  function stopFighting() {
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
      relayUntil = Date.now() + 2000;
      relayed = 0;
      bot.chat('/' + args.join(' ').replace(/^\//, '')); // runs with the bot's permissions (needs OP for most)
    },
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
    help() {
      // Built from the command list, so new commands show up here automatically.
      say(`Commands: ${Object.keys(commands).map(name => '!' + name).join(' ')}. Example: !give oak_log 16`);
    },
    inv() {
      const items = bot.inventory.items().map(i => `${i.count} ${i.name}`);
      say(items.length ? items.join(', ') : 'Inventory empty.');
    }
  };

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

  // The server answers a command only to the bot, so repeat its first few answer lines.
  let relayUntil = 0;
  let relayed = 0;
  bot.on('messagestr', (message, position) => {
    if (position !== 'system' || Date.now() > relayUntil || relayed >= 3 || !message.trim()) return;
    relayed++;
    say(message.slice(0, 250)); // chat messages are capped at 256 characters
  });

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
    if (!['inv', 'stop', 'drop', 'help', 'where', 'health', 'time', 'weather', 'cmd'].includes(cmd.name)) { // these don't move the bot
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
    repliesSince: time => replies.filter(r => r.time >= time).map(r => r.message)
  };
}

module.exports = { commandModule, parseCommand, bestWeapon, makePasswordCheck, clockTime };
