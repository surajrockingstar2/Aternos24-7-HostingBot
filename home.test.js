// End-to-end test for !sethome and !home.
const test = require('node:test');
const assert = require('node:assert');
const { startWorld, until } = require('./testWorld');

test('!home walks back to the spot saved with !sethome', { timeout: 90000 }, async t => {
  const { bot, owner, replies } = await startWorld(t);
  assert.ok(await until(() => bot.entity.onGround, 10000), 'bot should land first');
  const answer = async (command, done) => {
    const before = replies.length;
    owner.chat(command);
    assert.ok(await until(() => replies.slice(before).some(done), 25000), `bot should finish ${command}, said: ${JSON.stringify(replies.slice(before))}`);
    return replies.slice(before);
  };

  assert.deepStrictEqual(await answer('!home', () => true), ['No home set. Use !sethome where you want it.']);

  const home = bot.entity.position.floored();
  assert.deepStrictEqual(await answer('!sethome', () => true), [`Home set at ${home.x}, ${home.y}, ${home.z}.`]);

  await answer('!walk east 10', r => r.startsWith('Arrived at'));
  assert.ok(bot.entity.position.distanceTo(home) > 8, 'bot should have walked away from home');

  const said = await answer('!home', r => r.startsWith('Home at'));
  assert.strictEqual(said[0], `Going home to ${home.x}, ${home.y}, ${home.z}.`);
  const distance = bot.entity.position.distanceTo(home.offset(0.5, 0, 0.5));
  assert.ok(distance < 2, `bot should be back home, is ${distance.toFixed(1)} blocks away`);
});
