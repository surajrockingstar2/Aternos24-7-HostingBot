// End-to-end test for !walk.
const test = require('node:test');
const assert = require('node:assert');
const { startWorld, until } = require('./testWorld');

test('!walk moves the bot the given blocks in a direction', { timeout: 60000 }, async t => {
  const { bot, owner, replies } = await startWorld(t);
  assert.ok(await until(() => bot.entity.onGround, 10000), 'bot should land first');
  const start = bot.entity.position.floored();

  owner.chat('!walk east 8');
  assert.ok(await until(() => replies.some(r => r.startsWith('Arrived at')), 20000), `bot should arrive, said: ${JSON.stringify(replies)}`);
  assert.strictEqual(replies[0], 'Walking 8 blocks east.');
  const end = bot.entity.position.floored();
  assert.strictEqual(end.x, start.x + 8, `x should go from ${start.x} to ${start.x + 8}, is ${end.x}`);
  assert.ok(Math.abs(end.z - start.z) <= 1, `z should stay about ${start.z}, is ${end.z}`);

  owner.chat('!walk up');
  assert.ok(await until(() => replies.some(r => r.startsWith('Usage: !walk')), 10000), 'bot should explain the usage');
});
