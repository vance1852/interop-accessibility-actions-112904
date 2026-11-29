import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseProgram } from './src/parse.mjs';
import { buildModel } from './src/model.mjs';
import { analyze, reachDepth, exitReachable } from './src/analyze.mjs';
import { layoutForTarget, LayoutError } from './src/layout.mjs';
import { createPanel, pressNext, pressEnter, pressConfirm, pressBack, shown } from './src/simulate.mjs';
import { carryFocus, auditRecords, replayLateConfirmation, mountSessions } from './src/continuity.mjs';
import { identityToken, shortToken } from './src/identity.mjs';

async function load(folder) {
  const program = await readFile(`${folder}/program.txt`);
  const records = JSON.parse(await readFile(`${folder}/records.json`, 'utf8'));
  return buildModel(parseProgram(program), records);
}

const byCode = report => code => report.findings.filter(f => f.code === code);

test('示例资料：三类检查均无错误，service 路由给出警告', async () => {
  const model = await load('fixtures');
  const report = analyze(model);
  assert.equal(report.counts.error, 0);
  assert.equal(report.counts.warning, 1);
  assert.equal(report.findings[0].code, 'route-without-screen');
  assert.equal(report.root, 'home');
});

test('缺陷资料：找出无法返回的焦点', async () => {
  const model = await load('examples/broken');
  const report = analyze(model);
  const traps = byCode(report)('focus-trap');
  assert.ok(traps.length >= 1);
  const core = traps.find(t => t.screen === 'core' && t.target === 'keys');
  assert.ok(core, '核心分组在方向键面板上应无法返回');
  assert.equal(core.depth, 3);
  assert.equal(core.limit, 2);
});

test('缺陷资料：找出只在特定可见组合下出现的死路', async () => {
  const model = await load('examples/broken');
  const report = analyze(model);
  const dead = byCode(report)('dead-end').find(f => f.screen === 'cellar');
  assert.ok(dead);
  assert.equal(dead.scenario, 'study-only');
  const conditional = byCode(report)('conditional-dead-end').find(f => f.screen === 'cellar');
  assert.ok(conditional, '死路只在部分组合下出现时应单独说明');
});

test('缺陷资料：找出同一动作在同一目标面板上失去区分', async () => {
  const model = await load('examples/broken');
  const report = analyze(model);
  const collapses = byCode(report)('action-collapse');
  const targets = collapses.map(f => f.target).sort();
  assert.deepEqual(targets, ['keys', 'touch', 'voice']);
  for (const finding of collapses) {
    assert.equal(finding.group, 'living');
    assert.match(finding.message, /dim/);
  }
});

test('独立功能组说明哪组功能可独立使用', async () => {
  const model = await load('examples/broken');
  const report = analyze(model);
  assert.ok(report.groups.keys.usable.includes('study'));
  const living = report.groups.keys.blocked.find(b => b.group === 'living');
  assert.ok(living.missing.includes('确认'));
  assert.ok(report.groups.touch.usable.includes('living'));
});

test('重排允许省略不可用项，但不合并快捷与待确认动作', async () => {
  const model = await load('examples/broken');
  const condition = model.conditions.get('both');
  // touch 能确认：lamp（待确认）与 bulb（快捷）必须各自独立成项。
  const layout = layoutForTarget(model, condition, 'touch', 'living');
  const ids = layout.order.map(u => u.id);
  assert.ok(ids.includes('living/lamp'));
  assert.ok(ids.includes('living/bulb'));
  assert.notEqual(ids.indexOf('living/lamp'), ids.indexOf('living/bulb'));
  // keys 不能确认：lamp 被省略，但 bulb 仍保留为独立快捷项，不能被并进 lamp。
  const keys = layoutForTarget(model, condition, 'keys', 'living');
  assert.ok(!keys.order.some(u => u.id === 'living/lamp'));
  assert.ok(keys.order.some(u => u.id === 'living/bulb'));
});

test('重排省略无法执行的待确认项并给出原因', async () => {
  const model = await load('examples/broken');
  const condition = model.conditions.get('both');
  const layout = layoutForTarget(model, condition, 'keys', 'living');
  const lamp = layout.omitted.find(o => o.unit === 'living/lamp');
  assert.ok(lamp);
  assert.match(lamp.reason, /确认/);
});

test('重排遇到不可见分组时直接省略', async () => {
  const model = await load('examples/broken');
  const studyOnly = model.conditions.get('study-only');
  const layout = layoutForTarget(model, studyOnly, 'touch', 'home');
  assert.deepEqual(layout.order.map(u => u.id), ['study', 'cellar']);
});

test('直接点选面板可以精确切换房间', async () => {
  const model = await load('fixtures');
  const condition = model.conditions.get('both');
  const state = createPanel(model, { target: 'voice', condition });
  const before = shown(state, model);
  assert.equal(before.item, 'living');
  pressNext(model, state);
  const second = shown(state, model);
  assert.equal(second.item, 'study');
});

test('方向键模拟：新版焦点号同时绑定房间与条目', async () => {
  const model = await load('fixtures');
  const condition = model.conditions.get('both');
  const state = createPanel(model, { target: 'touch', condition });
  pressNext(model, state); // 选中 study
  pressEnter(model, state); // 进入 study
  const focus = shown(state, model);
  assert.equal(focus.identity, 'study/light');
  assert.equal(focus.focusToken, identityToken('study', 'light'));
  assert.notEqual(focus.focusToken, identityToken('living', 'light'));
});

test('迟到确认回到原房间与操作，不借用当前屏幕同名条目', async () => {
  const model = await load('fixtures');
  const condition = model.conditions.get('both');
  const state = createPanel(model, { target: 'touch', condition });

  // 进入 living，排入 light close
  pressEnter(model, state);
  const queued = pressEnter(model, state);
  assert.equal(queued.room, 'living');
  assert.equal(queued.offer, 'close');
  const originalMount = queued.mount;

  // 切到 study，当前屏幕也有 light（open）
  state.room = 'study';
  state.mount += 1;
  state.focusIndex = 0;
  const current = shown(state, model);
  assert.equal(current.item, 'light');

  // 迟到的确认必须回到 living 的 close
  const confirmed = pressConfirm(model, state, { mount: originalMount, room: 'living' });
  assert.equal(confirmed.state, 'confirmed');
  assert.equal(confirmed.room, 'living');
  assert.equal(confirmed.offer, 'close');
  assert.equal(confirmed.late, true);
});

test('迟到确认在信号缺失时被拒绝，而不是猜测当前条目', async () => {
  const model = await load('fixtures');
  const condition = model.conditions.get('both');
  const state = createPanel(model, { target: 'touch', condition });
  pressEnter(model, state);
  pressEnter(model, state);
  state.room = 'study';
  state.mount += 1;
  const result = pressConfirm(model, state, { mount: 99, room: 'study' });
  assert.equal(result, null);
  assert.match(state.refused.at(-1).reason, /队列中没有匹配/);
});

test('审计识别跨房间复用的短焦点号并回放原操作', async () => {
  const model = await load('fixtures');
  const audit = auditRecords(model);
  const collision = audit.collisions.find(c => c.token === 't7');
  assert.ok(collision);
  assert.deepEqual(collision.rooms.sort(), ['living', 'study']);
  assert.deepEqual(collision.labels, ['light']);
  const confirmation = audit.confirmations[0];
  assert.equal(confirmation.delivered, true);
  assert.equal(confirmation.room, 'living');
  assert.equal(confirmation.offer, 'close');
});

test('接续：未经确认且跨房间不携带焦点', async () => {
  const model = await load('fixtures');
  const sessions = mountSessions(model.records.events);
  const result = carryFocus(model, {
    mount: 1,
    room: 'living',
    token: 't7',
    confirmed: false
  }, { mount: 2, room: 'study', items: ['light'] });
  assert.equal(result.carry, false);
  assert.match(result.reason, /未经用户确认/);
});

test('接续：同房间同身份才可携带焦点', async () => {
  const model = await load('fixtures');
  const result = carryFocus(model, {
    mount: 1,
    room: 'living',
    token: 't7',
    confirmed: true
  }, { mount: 2, room: 'living', items: ['light'] });
  assert.equal(result.carry, true);
  assert.equal(result.focus.name, 'light');
  assert.equal(result.focus.token, identityToken('living', 'light'));
});

test('接续：同 mount 不构成接续', async () => {
  const model = await load('fixtures');
  assert.throws(() => carryFocus(model,
    { mount: 1, room: 'living', token: 't7', confirmed: true },
    { mount: 1, room: 'study', items: ['light'] }), /同一 mount/);
});

test('短焦点号确实只由标题决定，跨房间复用', () => {
  assert.equal(shortToken('light'), 't7');
  assert.notEqual(identityToken('living', 'light'), identityToken('study', 'light'));
});

test('迟到确认的呈现校验拒绝房间不符的消息', async () => {
  const model = await load('fixtures');
  const sessions = mountSessions(model.records.events);
  const result = replayLateConfirmation(model, sessions, {
    mount: 2, room: 'living', focusToken: 't7', state: 'confirmed'
  });
  assert.equal(result.delivered, false);
  assert.equal(result.summary, '呈现与房间不符');
});
