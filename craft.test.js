// End-to-end test for !craft. The test server (flying-squid) can't run Minecraft's crafting
// grid, so bot.craft is replaced by a recorder: everything up to the craft itself is real
// (item names, recipes, the bot's inventory from /give, finding and walking to a table).
const test = require('node:test');
const assert = require('node:assert');
const { startWorld, until, wait } = require('./testWorld');

test('!craft picks the recipe, the repeat count and the table', { timeout: 120000 }, async t => {
  const { bot, owner, replies } = await startWorld(t);
  const crafts = [];
  bot.craft = async (recipe, times, table) => {
    crafts.push({ item: bot.registry.items[recipe.result.id].name, times, table: table ? table.name : null });
  };
  const ask = async (command, expected) => {
    const before = replies.length;
    owner.chat(command);
    assert.ok(await until(() => replies.length > before, 30000), `bot should answer ${command}`);
    assert.strictEqual(replies[before], expected, `answer to ${command}`);
  };
  const give = async (item, count) => {
    owner.chat(`/give TestBot ${item} ${count}`);
    assert.ok(await until(() => bot.inventory.items().some(i => i.name === item), 10000), `bot should receive ${item}`);
  };

  await ask('!craft not_an_item', 'Unknown item: not_an_item');
  await ask('!craft oak_planks 4', "Can't craft 4 oak_planks: missing materials or no crafting table nearby.");
  assert.strictEqual(crafts.length, 0, 'nothing should be crafted without materials');

  // 2x2 recipe from the inventory grid: 1 log makes 4 planks, so 8 planks means doing it twice.
  await give('oak_log', 2);
  await ask('!craft oak_planks 8', 'Crafted oak_planks.');
  assert.deepStrictEqual(crafts.pop(), { item: 'oak_planks', times: 2, table: null });

  // 3x3 recipe: refused with no table nearby, then crafted at a placed table after walking to it.
  await give('oak_planks', 3);
  await give('stick', 2);
  await ask('!craft wooden_pickaxe', "Can't craft 1 wooden_pickaxe: missing materials or no crafting table nearby.");

  assert.ok(await until(() => bot.entity.onGround, 10000), 'bot should land first');
  const spot = bot.entity.position.floored().offset(8, 0, 0);
  owner.chat(`/setblock ${spot.x} ${spot.y} ${spot.z} crafting_table`);
  assert.ok(await until(() => bot.blockAt(spot)?.name === 'crafting_table', 10000), 'the table should appear for the bot');
  await wait(500);

  await ask('!craft wooden_pickaxe', 'Crafted wooden_pickaxe.');
  assert.deepStrictEqual(crafts.pop(), { item: 'wooden_pickaxe', times: 1, table: 'crafting_table' });
  const tableDistance = bot.entity.position.distanceTo(spot.offset(0.5, 0, 0.5));
  assert.ok(tableDistance < 4, `bot should walk to the table, is ${tableDistance.toFixed(1)} blocks away`);
});
