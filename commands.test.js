const test = require('node:test');
const assert = require('node:assert');
const { parseCommand, bestWeapon } = require('./commands');

test('parses commands and args', () => {
  assert.deepStrictEqual(parseCommand('!follow'), { name: 'follow', args: [] });
  assert.deepStrictEqual(parseCommand('  !Collect oak_log 5 '), { name: 'collect', args: ['oak_log', '5'] });
  assert.strictEqual(parseCommand('hello'), null);
  assert.strictEqual(parseCommand('! follow'), null);
});

test('picks the best sword, then axes, ignores non-weapons', () => {
  const items = n => n.map(name => ({ name }));
  assert.strictEqual(bestWeapon(items(['stone_sword', 'diamond_sword', 'dirt'])).name, 'diamond_sword');
  assert.strictEqual(bestWeapon(items(['diamond_axe', 'wooden_sword'])).name, 'wooden_sword');
  assert.strictEqual(bestWeapon(items(['iron_axe', 'stick'])).name, 'iron_axe');
  assert.strictEqual(bestWeapon(items(['dirt'])), undefined);
});

test('password check accepts the right password and locks out after 5 wrong ones', () => {
  const { makePasswordCheck } = require('./commands');
  let clock = 0;
  const check = makePasswordCheck('secret', () => clock);
  assert.strictEqual(check('secret'), 'ok');
  for (let i = 0; i < 4; i++) assert.strictEqual(check('nope'), 'wrong');
  assert.strictEqual(check('secret'), 'ok'); // a success resets the count
  for (let i = 0; i < 5; i++) assert.strictEqual(check('nope'), 'wrong');
  assert.strictEqual(check('secret'), 'locked'); // even the right password, while locked
  clock += 15 * 60 * 1000;
  assert.strictEqual(check('secret'), 'ok');
});

test('converts Minecraft ticks to a clock time', () => {
  const { clockTime } = require('./commands');
  assert.strictEqual(clockTime(0), '06:00');
  assert.strictEqual(clockTime(6000), '12:00');
  assert.strictEqual(clockTime(12500), '18:30');
  assert.strictEqual(clockTime(18000), '00:00');
  assert.strictEqual(clockTime(23999), '05:59');
});

test('picks armor upgrades per slot, keeping better pieces already worn', () => {
  const { armorUpgrades } = require('./commands');
  const items = names => names.map((name, slot) => ({ name, slot: 9 + slot }));
  const pick = (inv, worn = {}) => armorUpgrades(items(inv), worn).map(u => `${u.slot}:${u.item.name}`).sort();
  assert.deepStrictEqual(pick(['iron_helmet', 'diamond_helmet', 'leather_boots', 'dirt']), ['feet:leather_boots', 'head:diamond_helmet']);
  assert.deepStrictEqual(pick(['iron_chestplate'], { torso: 'diamond_chestplate' }), []); // worn is better
  assert.deepStrictEqual(pick(['netherite_leggings'], { legs: 'iron_leggings' }), ['legs:netherite_leggings']);
  assert.deepStrictEqual(pick(['turtle_helmet', 'golden_helmet']), ['head:turtle_helmet']);
  assert.deepStrictEqual(pick(['iron_sword', 'shield']), []);
});

test('splits help text into chat-sized messages', () => {
  const { chunkWords } = require('./commands');
  const words = Array.from({ length: 40 }, (_, i) => `!command${i}`);
  const lines = chunkWords(words, 50);
  assert.ok(lines.every(line => line.length <= 50));
  assert.strictEqual(lines.join(' '), words.join(' '));
});

test('flags movement packets the server would kick for', () => {
  const { invalidMovement } = require('./commands');
  assert.strictEqual(invalidMovement({ x: 10.5, y: 64, z: -3, yaw: 90, pitch: 0, onGround: true }), null);
  assert.strictEqual(invalidMovement({ yaw: 45, pitch: -10, onGround: true }), null); // look packet
  assert.strictEqual(invalidMovement({ onGround: true }), null); // ground-only packet
  assert.strictEqual(invalidMovement({ x: NaN, y: 64, z: 0 }), 'x=NaN');
  assert.strictEqual(invalidMovement({ yaw: Infinity, pitch: 0 }), 'yaw=Infinity');
  assert.strictEqual(invalidMovement({ x: 4e7, y: 64, z: 0 }), 'outside the world');
});

test('sorts blocks into map terrain types, seeing through plants and air', () => {
  const { terrainCode } = require('./commands');
  const code = (name, boundingBox = 'block') => terrainCode({ name, boundingBox });
  assert.strictEqual(code('grass_block'), 'g');
  assert.strictEqual(code('dirt'), 'd');
  assert.strictEqual(code('deepslate'), 's');
  assert.strictEqual(code('iron_ore'), 's');
  assert.strictEqual(code('red_sand'), 'a');
  assert.strictEqual(code('water', 'empty'), 'w');
  assert.strictEqual(code('seagrass', 'empty'), 'w');
  assert.strictEqual(code('lava', 'empty'), 'l');
  assert.strictEqual(code('oak_log'), 'o');
  assert.strictEqual(code('birch_leaves'), 'f');
  assert.strictEqual(code('snow', 'empty'), 'n');
  assert.strictEqual(code('packed_ice'), 'n');
  assert.strictEqual(code('oak_planks'), 'b');
  assert.strictEqual(code('air', 'empty'), null);
  assert.strictEqual(code('short_grass', 'empty'), null);
  assert.strictEqual(code('torch', 'empty'), null);
});

test('builds a Chunkbase seed-map link without losing seed digits', () => {
  const { seedMapUrl } = require('./commands');
  assert.strictEqual(seedMapUrl('856192297105983400', 120.7, -35.2, 'minecraft:overworld'),
    'https://www.chunkbase.com/apps/seed-map#seed=856192297105983400&dimension=overworld&x=120&z=-36&zoom=0');
  assert.match(seedMapUrl('-42', 0, 0, 'the_nether'), /seed=-42&dimension=nether/);
  assert.strictEqual(seedMapUrl('', 0, 0), null);
  assert.strictEqual(seedMapUrl('not a seed', 0, 0), null);
});

test('works out where !walk goes', () => {
  const { walkTarget } = require('./commands');
  assert.deepStrictEqual(walkTarget(10.7, -5.2, 'north', '20'), { x: 10, z: -26, blocks: 20 });
  assert.deepStrictEqual(walkTarget(0, 0, 'East'), { x: 10, z: 0, blocks: 10 }); // default distance
  assert.deepStrictEqual(walkTarget(0, 0, 'w', '5'), { x: -5, z: 0, blocks: 5 });
  assert.deepStrictEqual(walkTarget(0, 0, 'south', '999'), { x: 0, z: 200, blocks: 200 }); // capped
  assert.strictEqual(walkTarget(0, 0, 'up', '5'), null);
  assert.strictEqual(walkTarget(0, 0, undefined), null);
  assert.strictEqual(walkTarget(0, 0, 'north', '-3'), null);
  assert.strictEqual(walkTarget(0, 0, 'north', 'far'), null);
});

test('finds the nearest spot in a biome among the loaded columns', () => {
  const { nearestBiome } = require('./commands');
  // A desert east of x=40 and a smaller desert patch at (-20, -20); nothing loaded beyond 100.
  const biomeAt = (x, z) => Math.hypot(x, z) > 100 ? undefined
    : x >= 40 ? 'desert' : (Math.abs(x + 20) <= 4 && Math.abs(z + 20) <= 4) ? 'desert' : 'plains';
  assert.deepStrictEqual(nearestBiome(0, 0, 'desert', biomeAt), { x: -16, z: -16, distance: 23 });
  assert.deepStrictEqual(nearestBiome(30, 0, 'desert', biomeAt), { x: 42, z: 0, distance: 12 });
  assert.strictEqual(nearestBiome(0, 0, 'jungle', biomeAt), null);
});
