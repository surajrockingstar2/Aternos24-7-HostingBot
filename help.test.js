// End-to-end tests for !help and the Minecraft shortcut commands.
const test = require('node:test');
const assert = require('node:assert');
const { startWorld, until, wait } = require('./testWorld');
const { COMMAND_HELP } = require('./commands');

test('every command has help, and !help explains one', { timeout: 60000 }, async t => {
  const { owner, replies, api } = await startWorld(t);
  assert.deepStrictEqual([...api.commandNames].sort(), Object.keys(COMMAND_HELP).sort(), 'help entries should match the commands exactly');

  const answer = async command => {
    const before = replies.length;
    owner.chat(command);
    assert.ok(await until(() => replies.length > before, 10000), `bot should answer ${command}`);
    return replies[before];
  };
  assert.strictEqual(await answer('!help give'), '!give <item> [count]: Walks to you and hands over items');
  assert.strictEqual(await answer('!help !home'), '!home: Walks to the saved home');
  assert.strictEqual(await answer('!help fly'), 'No command !fly. Type !help for the list.');
});

test('!day, !night and !tphere run their Minecraft commands', { timeout: 60000 }, async t => {
  const { bot, owner, distance, teleportOwner } = await startWorld(t);
  const isNight = () => bot.time.timeOfDay >= 12541 && bot.time.timeOfDay <= 23458;

  owner.chat('!night');
  assert.ok(await until(isNight, 10000), `it should become night, time is ${bot.time.timeOfDay}`);
  owner.chat('!day');
  assert.ok(await until(() => !isNight(), 10000), `it should become day, time is ${bot.time.timeOfDay}`);

  await teleportOwner(12, 0, { botMustSee: false }); // !tphere is done by the server, not by the bot looking
  assert.ok(distance() > 8, 'owner should be away from the bot first');
  owner.chat('!tphere');
  assert.ok(await until(() => distance() < 2, 10000), `bot should teleport to the owner, is ${distance().toFixed(1)} blocks away`);
  await wait(200);
});
