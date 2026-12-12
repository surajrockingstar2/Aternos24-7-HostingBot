// Shared setup for end-to-end command tests: a local Minecraft server (flying-squid), the bot
// with the commands module, and a second client playing the owner. Not a test file itself.
const mineflayer = require('mineflayer');
const { pathfinder, Movements } = require('mineflayer-pathfinder');
const mcServer = require('flying-squid');
const { commandModule } = require('./commands');

const VERSION = '1.16.5';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const joined = bot => new Promise((resolve, reject) => { bot.once('spawn', resolve); bot.once('error', reject); });

// Polls `check` until it returns true or `ms` passes.
async function until(check, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) if (check()) return true;
  return check();
}

// Starts the world and registers cleanup on the test `t`.
async function startWorld(t) {
  const port = 25600 + Math.floor(Math.random() * 300);
  const server = mcServer.createMCServer({
    motd: 'test', port, 'max-players': 4, 'online-mode': false, logging: false,
    gameMode: 0, difficulty: 0, worldFolder: undefined,
    generation: { name: 'superflat', options: { worldHeight: 80 } },
    kickTimeout: 10000, plugins: {}, modpe: false, 'view-distance': 4,
    'player-list-text': { header: { text: '' }, footer: { text: '' } },
    'everybody-op': true, 'max-entities': 100, version: VERSION
  });
  await new Promise(resolve => server.once('listening', resolve));

  const intervals = [];
  const bot = mineflayer.createBot({ host: 'localhost', port, username: 'TestBot', auth: 'offline', version: VERSION });
  const owner = mineflayer.createBot({ host: 'localhost', port, username: 'Owner', auth: 'offline', version: VERSION });
  t.after(async () => {
    intervals.forEach(clearInterval);
    bot.end(); owner.end();
    await server.quit().catch(() => {});
  });

  bot.loadPlugin(pathfinder);
  await Promise.all([joined(bot), joined(owner)]);
  bot.pathfinder.setMovements(new Movements(bot));
  const api = commandModule(bot, { owner: 'Owner', autoEat: false, addInterval: (fn, ms) => { const id = setInterval(fn, ms); intervals.push(id); return id; } });

  const replies = [];
  owner.on('chat', (username, message) => { if (username === 'TestBot') replies.push(message); });

  const distance = () => bot.entity.position.distanceTo(owner.entity.position);

  // Teleports the owner to the bot's position plus (dx, dz) and waits until both the owner
  // and the bot see it there, so a following command targets the new spot. Pass
  // { botMustSee: false } when the bot doesn't need to see the owner: the test server sometimes
  // never tells the bot about a player who teleported in.
  async function teleportOwner(dx, dz, { botMustSee = true } = {}) {
    // Players spawn slightly in the air; aim from where the bot stands, not mid-fall.
    if (!await until(() => bot.entity.onGround, 10000)) throw new Error('bot never landed');
    const target = bot.entity.position.floored().offset(dx, 0, dz);
    const flat = pos => Math.hypot(pos.x - target.x - 0.5, pos.z - target.z - 0.5); // ignore height
    const arrived = () => flat(owner.entity.position) < 2 &&
      (!botMustSee || (bot.players.Owner?.entity && flat(bot.players.Owner.entity.position) < 2));
    // On a busy machine the test server sometimes drops the first /tp, so send it up to 3 times.
    for (let attempt = 0; attempt < 3; attempt++) {
      owner.chat(`/tp ${target.x} ${target.y} ${target.z}`);
      if (await until(arrived, 5000)) return;
    }
    const seen = bot.players.Owner?.entity?.position;
    throw new Error(`owner did not arrive at ${target}: owner is at ${owner.entity.position.floored()}, bot sees the owner at ${seen ? seen.floored() : 'nowhere'}`);
  }

  return { bot, owner, replies, distance, teleportOwner, api };
}

module.exports = { startWorld, until, wait };
