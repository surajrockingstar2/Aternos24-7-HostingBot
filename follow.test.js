// End-to-end test for !follow and !stop.
const test = require('node:test');
const assert = require('node:assert');
const { startWorld, until, wait } = require('./testWorld');

test('!follow keeps the bot near the owner until !stop', { timeout: 90000 }, async t => {
  const { owner, replies, distance, teleportOwner } = await startWorld(t);

  await teleportOwner(12, 0);
  owner.chat('!follow');
  assert.ok(await until(() => distance() < 4, 20000), `bot should reach the owner, still ${distance().toFixed(1)} blocks away`);

  // The owner moves again; a follower catches up without a new command.
  await teleportOwner(0, 12);
  assert.ok(await until(() => distance() < 4, 20000), `bot should follow the owner's move, still ${distance().toFixed(1)} blocks away`);

  // After !stop the bot stays where it is when the owner moves away.
  owner.chat('!stop');
  await wait(1000);
  await teleportOwner(-12, 0);
  await wait(4000);
  assert.ok(distance() > 8, `bot should stay put after !stop, but is ${distance().toFixed(1)} blocks from the owner`);
  assert.deepStrictEqual(replies.filter(r => r.startsWith("I can't see you")), [], 'bot should not say it cannot see the owner');
});
