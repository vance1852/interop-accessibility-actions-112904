import test from 'node:test';
import assert from 'node:assert/strict';
import { compile, formatReport } from './compile.mjs';
import { simulate } from './simulate.mjs';
import { analyze, reachDepth, exitReachable, screenVisibleIn } from './src/analyze.mjs';
import { load } from './simulate.mjs';

test('报告结构稳定：findings 带分类与位置，groups 覆盖三个目标', async () => {
  const { report } = await compile('examples/broken');
  for (const finding of report.findings) {
    assert.ok(['error', 'warning', 'info'].includes(finding.severity));
    assert.equal(typeof finding.code, 'string');
    assert.equal(typeof finding.message, 'string');
  }
  assert.deepEqual(Object.keys(report.groups).sort(), ['keys', 'touch', 'voice']);
  for (const entry of Object.values(report.groups)) {
    assert.ok(Array.isArray(entry.usable));
    assert.ok(Array.isArray(entry.blocked));
  }
  const text = formatReport(report);
  assert.match(text, /检查结果/);
  assert.match(text, /独立功能组/);
});

test('焦点陷阱的深度按可进入层数计算', async () => {
  const { model } = await load('examples/broken');
  const both = model.conditions.get('both');
  assert.equal(reachDepth(model, both, 'home'), 0);
  assert.equal(reachDepth(model, both, 'living'), 1);
  assert.equal(reachDepth(model, both, 'inner'), 2);
  assert.equal(reachDepth(model, both, 'core'), 3);
});

test('退出可达性与可见性分开判断', async () => {
  const { model } = await load('examples/broken');
  const both = model.conditions.get('both');
  const studyOnly = model.conditions.get('study-only');
  assert.equal(exitReachable(model, both, 'living'), true);
  assert.equal(exitReachable(model, both, 'core'), true);
  // living 在 study-only 下不可见，因此不适用退出判断。
  assert.equal(screenVisibleIn(model, studyOnly, 'living'), false);
  assert.equal(screenVisibleIn(model, studyOnly, 'cellar'), true);
  assert.equal(exitReachable(model, studyOnly, 'cellar'), true);
});

test('模拟器记录每次拒绝的动作与原因', async () => {
  const run = await simulate('fixtures', {
    target: 'keys',
    conditionId: 'both',
    steps: ['enter', 'enter', 'confirm']
  });
  assert.equal(run.refused.length >= 1, true);
  const confirm = run.refused.find(r => r.action === 'confirm');
  assert.ok(confirm);
});

test('迟到消息缺定位时拒绝且不误认当前条目', async () => {
  const run = await simulate('fixtures', {
    target: 'touch',
    conditionId: 'both',
    steps: ['enter', 'enter', 'back', 'back', 'next', 'enter', 'confirm:living/light']
  });
  // 在 living/light 排队后回到 home 再进 study，最后仍按 living/light 回放
  const confirmed = run.events.find(e => e.state === 'confirmed' && e.room === 'living');
  assert.ok(confirmed, '迟到的确认应回到 living');
  assert.equal(confirmed.offer, 'close');
  assert.equal(confirmed.late, true);
});
