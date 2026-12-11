// End-to-end test for !come.
const test = require('node:test');
const assert = require('node:assert');
const { startWorld, until } = require('./testWorld');

test('!come walks the bot to the owner', { timeout: 60000 }, async t => {
  const { owner, replies, distance, teleportOwner } = await startWorld(t);

  await teleportOwner(12, 0);
  assert.ok(distance() > 8, `owner should be far from the bot before !come, is ${distance().toFixed(1)}`);
  owner.chat('!come');

  assert.ok(await until(() => distance() < 3, 20000), `bot should end up next to the owner, still ${distance().toFixed(1)} blocks away`);
  assert.deepStrictEqual(replies.filter(r => r.startsWith("I can't see you")), [], 'bot should not say it cannot see the owner');
});
