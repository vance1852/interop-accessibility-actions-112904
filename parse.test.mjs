import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProgram, RuleSyntaxError } from './src/parse.mjs';
import { readInput } from './input.mjs';

const source = `
panel home {
 group living when awake {
   item light when awake; confirm close
   item lamp; instant brighten
   group inner when occupied {
     item shelf; instant open
   }
 }
 group study when occupied {
   item light; instant open
 }
 back returns to home
 on voice confirm bind focused
}
`;

test('解析分组、条目、动态条件与分组规则', () => {
  const { panel } = parseProgram(source);
  assert.equal(panel.name, 'home');
  assert.deepEqual(panel.groups.map(g => g.name), ['living', 'study']);
  const living = panel.groups[0];
  assert.equal(living.when, 'awake');
  assert.equal(living.items[0].when, 'awake');
  assert.equal(living.items[0].requiresConfirm, true);
  assert.equal(living.items[0].offer, 'close');
  assert.equal(living.items[1].requiresConfirm, false);
  assert.equal(living.groups[0].name, 'inner');
  assert.equal(living.groups[0].items[0].name, 'shelf');
  assert.equal(panel.rules.find(r => r.type === 'back').target, 'home');
  assert.ok(panel.rules.find(r => r.type === 'voice'));
});

test('原有分号分隔的写法保持不变', async () => {
  const { source: fixture } = await readInput();
  const { panel } = parseProgram(fixture);
  assert.equal(panel.groups[0].items[0].name, 'light');
  assert.equal(panel.groups[0].items[0].requiresConfirm, true);
});

test('语法错误带行列位置', () => {
  assert.throws(
    () => parseProgram('panel home { group g when awake { item x; confirm }\n back returns to home\n on voice confirm bind focused\n}'),
    error => error instanceof RuleSyntaxError && /第 1 行/.test(error.message)
  );
  assert.throws(
    () => parseProgram('panel home { group g when awake { item x; confirm y } }'),
    /缺少 back returns to/
  );
  assert.throws(
    () => parseProgram('panel home { group g when awake { item x; confirm y } back returns to home }'),
    /缺少 on voice confirm bind focused/
  );
});

test('条目必须恰好声明一种激活方式', () => {
  assert.throws(
    () => parseProgram('panel home { group g when awake { item x; confirm a; instant b } back returns to home; on voice confirm bind focused }'),
    /只能声明一个/
  );
});

test('拒绝多余面板与未知关键字', () => {
  assert.throws(
    () => parseProgram('panel a { group g when c { item x; confirm y } back returns to a; on voice confirm bind focused } panel b { }'),
    /只能包含一个 panel/
  );
  assert.throws(
    () => parseProgram('panel a { group g when c { item x; toggle y } back returns to a; on voice confirm bind focused }'),
    /需要紧随其后的 confirm 或 instant/
  );
});

test('同一父级下的重复子分组由模型层拒绝', async () => {
  const { buildModel } = await import('./src/model.mjs');
  const { records } = await readInput();
  const parsed = parseProgram('panel home { group living when awake { item x; confirm y } group living when awake { item z; confirm y } back returns to home; on voice confirm bind focused }');
  assert.throws(() => buildModel(parsed, records), /重复|重名/);
});
