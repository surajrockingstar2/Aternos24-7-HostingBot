// End-to-end test for !come: a local Minecraft server (flying-squid), the bot with the
// commands module, and a second client playing the owner.
const test = require('node:test');
const assert = require('node:assert');
const mineflayer = require('mineflayer');
const { pathfinder, Movements } = require('mineflayer-pathfinder');
const mcServer = require('flying-squid');
const { commandModule } = require('./commands');

const VERSION = '1.16.5';
const PORT = 25600 + Math.floor(Math.random() * 300);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const joined = bot => new Promise((resolve, reject) => { bot.once('spawn', resolve); bot.once('error', reject); });

// Polls `check` until it returns true or `ms` passes.
async function until(check, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) if (check()) return true;
  return check();
}

test('!come walks the bot to the owner', { timeout: 60000 }, async t => {
  const server = mcServer.createMCServer({
    motd: 'test', port: PORT, 'max-players': 4, 'online-mode': false, logging: false,
    gameMode: 0, difficulty: 0, worldFolder: undefined,
    generation: { name: 'superflat', options: { worldHeight: 80 } },
    kickTimeout: 10000, plugins: {}, modpe: false, 'view-distance': 4,
    'player-list-text': { header: { text: '' }, footer: { text: '' } },
    'everybody-op': true, 'max-entities': 100, version: VERSION
  });
  await new Promise(resolve => server.once('listening', resolve));

  const intervals = [];
  const bot = mineflayer.createBot({ host: 'localhost', port: PORT, username: 'TestBot', auth: 'offline', version: VERSION });
  const owner = mineflayer.createBot({ host: 'localhost', port: PORT, username: 'Owner', auth: 'offline', version: VERSION });
  t.after(async () => {
    intervals.forEach(clearInterval);
    bot.end(); owner.end();
    await server.quit().catch(() => {});
  });

  bot.loadPlugin(pathfinder);
  await Promise.all([joined(bot), joined(owner)]);
  bot.pathfinder.setMovements(new Movements(bot));
  commandModule(bot, { owner: 'Owner', autoEat: false, addInterval: (fn, ms) => { const id = setInterval(fn, ms); intervals.push(id); return id; } });

  // Move the owner 12 blocks from the bot, within its view.
  const target = bot.entity.position.floored().offset(12, 0, 0);
  owner.chat(`/tp ${target.x} ${target.y} ${target.z}`);
  const distance = () => bot.entity.position.distanceTo(owner.entity.position);
  // Wait until the teleport has landed, as both the owner and the bot see it, so !come targets the new spot.
  const arrived = () => owner.entity.position.distanceTo(target) < 2 &&
    bot.players.Owner?.entity && bot.players.Owner.entity.position.distanceTo(target) < 2;
  assert.ok(await until(arrived, 10000), 'owner should have teleported 12 blocks from the bot');
  assert.ok(distance() > 8, `owner should be far from the bot before !come, is ${distance().toFixed(1)}`);

  const replies = [];
  owner.on('chat', (username, message) => { if (username === 'TestBot') replies.push(message); });
  owner.chat('!come');

  assert.ok(await until(() => distance() < 3, 20000), `bot should end up next to the owner, still ${distance().toFixed(1)} blocks away`);
  assert.deepStrictEqual(replies.filter(r => r.startsWith("I can't see you")), [], 'bot should not say it cannot see the owner');
});
