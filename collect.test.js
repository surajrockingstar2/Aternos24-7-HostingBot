// End-to-end test for !collect: the bot digs placed logs and picks up the drops.
const test = require('node:test');
const assert = require('node:assert');
const { startWorld, until } = require('./testWorld');

test('!collect digs the blocks and picks up the drops', { timeout: 90000 }, async t => {
  const { bot, owner, replies } = await startWorld(t);

  // Place three oak logs in a row at the bot's feet height, 3 to 5 blocks east of it.
  assert.ok(await until(() => bot.entity.onGround, 10000), 'bot should land first');
  const base = bot.entity.position.floored();
  const spots = [3, 4, 5].map(dx => base.offset(dx, 0, 0));
  for (const p of spots) owner.chat(`/setblock ${p.x} ${p.y} ${p.z} oak_log`);
  const blockAt = p => bot.blockAt(p)?.name;
  assert.ok(await until(() => spots.every(p => blockAt(p) === 'oak_log'), 10000), 'the logs should appear for the bot');

  const logs = () => bot.inventory.items().filter(i => i.name === 'oak_log').reduce((n, i) => n + i.count, 0);
  assert.strictEqual(logs(), 0, 'the bot should start without logs');

  owner.chat('!collect oak_log 3');

  assert.ok(await until(() => replies.includes('Collected 3 oak_log.'), 45000), `bot should report the collection, said: ${JSON.stringify(replies)}`);
  assert.strictEqual(logs(), 3, 'the bot should carry the 3 logs');
  assert.ok(spots.every(p => blockAt(p) === 'air'), `the logs should be gone from the world, found: ${spots.map(blockAt)}`);
});

test('!collect answers when it cannot', { timeout: 60000 }, async t => {
  const { owner, replies } = await startWorld(t);

  owner.chat('!collect not_a_block');
  owner.chat('!collect diamond_ore');

  assert.ok(await until(() => replies.length >= 2, 10000), `bot should answer both, said: ${JSON.stringify(replies)}`);
  assert.deepStrictEqual(replies.slice(0, 2), ['Unknown block: not_a_block', 'No diamond_ore nearby.']);
});
