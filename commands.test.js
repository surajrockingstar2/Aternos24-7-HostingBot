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
