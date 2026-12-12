// End-to-end tests for !autowalk and !autorun.
const test = require('node:test');
const assert = require('node:assert');
const { startWorld, until, wait } = require('./testWorld');

test('!autowalk and !autorun keep moving until !stop', { timeout: 90000 }, async t => {
  const { bot, owner, replies } = await startWorld(t);
  assert.ok(await until(() => bot.entity.onGround, 10000), 'bot should land first');

  let start = bot.entity.position.clone();
  owner.chat('!autowalk north');
  await wait(3000);
  assert.ok(replies.includes('Walking north. !stop to stop.'), `bot should confirm, said: ${JSON.stringify(replies)}`);
  assert.ok(start.z - bot.entity.position.z > 5, `bot should walk north (z down), moved ${(start.z - bot.entity.position.z).toFixed(1)}`);
  assert.ok(Math.abs(bot.entity.position.x - start.x) < 1, 'bot should keep a straight line');

  owner.chat('!stop');
  await wait(1000);
  const stopped = bot.entity.position.clone();
  await wait(1500);
  assert.ok(bot.entity.position.distanceTo(stopped) < 0.5, 'bot should stand still after !stop');

  start = bot.entity.position.clone();
  owner.chat('!autorun east');
  await wait(2500);
  assert.ok(bot.getControlState('sprint'), 'bot should be sprinting');
  assert.ok(bot.entity.position.x - start.x > 8, `bot should run east, moved ${(bot.entity.position.x - start.x).toFixed(1)}`);
  owner.chat('!stop');
});

test('!autowalk stops before a drop and before lava', { timeout: 90000 }, async t => {
  const { bot, owner, replies } = await startWorld(t);
  assert.ok(await until(() => bot.entity.onGround, 10000), 'bot should land first');
  const p = bot.entity.position.floored(); // feet; ground is the block below

  // A 4-deep pit 4 blocks east, 3 wide so the bot can't slip past diagonally.
  for (let dz = -1; dz <= 1; dz++) for (let y = p.y - 4; y < p.y; y++) owner.chat(`/setblock ${p.x + 4} ${y} ${p.z + dz} air`);
  assert.ok(await until(() => bot.blockAt(p.offset(4, -1, 0))?.name === 'air', 10000), 'the pit should appear');
  owner.chat('!autowalk east');
  assert.ok(await until(() => replies.includes('Stopped: drop ahead.'), 10000), `bot should stop at the pit, said: ${JSON.stringify(replies)}`);
  await wait(800);
  assert.ok(Math.floor(bot.entity.position.y) === p.y, `bot should not fall in, y is ${bot.entity.position.y.toFixed(1)}`);

  // Lava 4 blocks west of where the bot now stands.
  const q = bot.entity.position.floored();
  for (let dz = -1; dz <= 1; dz++) owner.chat(`/setblock ${q.x - 4} ${q.y - 1} ${q.z + dz} lava`);
  assert.ok(await until(() => bot.blockAt(q.offset(-4, -1, 0))?.name === 'lava', 10000), 'the lava should appear');
  owner.chat('!autowalk west');
  assert.ok(await until(() => replies.includes('Stopped: lava ahead.'), 10000), `bot should stop before lava, said: ${JSON.stringify(replies)}`);
  assert.ok(bot.entity.position.x > q.x - 4, 'bot should not reach the lava');
});

test('!biome and !autowalk <biome>', { timeout: 90000 }, async t => {
  const { bot, owner, replies } = await startWorld(t);
  assert.ok(await until(() => bot.entity.onGround, 10000), 'bot should land first');
  const answer = async command => {
    const before = replies.length;
    owner.chat(command);
    assert.ok(await until(() => replies.length > before, 10000), `bot should answer ${command}`);
    return replies[before];
  };

  // The test server (flying-squid) doesn't assign biomes, so its world reports no biome name.
  const here = bot.blockAt(bot.entity.position.floored()).biome.name;
  if (here) {
    assert.strictEqual(await answer('!biome'), `I'm in ${here.replace(/_/g, ' ')}.`);
    assert.strictEqual(await answer(`!autowalk ${here}`), `Already in ${here.replace(/_/g, ' ')}.`);
  } else {
    assert.strictEqual(await answer('!biome'), "I'm in an unknown biome.");
  }
  assert.match(await answer('!autowalk not_a_biome'), /^Usage: !autowalk/);

  // A biome that isn't nearby: the bot starts exploring, and !stop cancels the search.
  const target = here === 'desert' ? 'jungle' : 'desert';
  const start = bot.entity.position.clone();
  assert.strictEqual(await answer(`!autowalk ${target}`), `Looking for ${target}. !stop to stop.`);
  await wait(3000);
  assert.ok(bot.entity.position.distanceTo(start) > 3, 'bot should be exploring');
  owner.chat('!stop');
  await wait(1000);
  const stopped = bot.entity.position.clone();
  const count = replies.length;
  await wait(2000);
  assert.ok(bot.entity.position.distanceTo(stopped) < 0.5, 'bot should stand still after !stop');
  assert.strictEqual(replies.length, count, `no more search messages after !stop, got: ${JSON.stringify(replies.slice(count))}`);
});
