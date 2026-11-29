import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile } from './compile.mjs';
import { simulate, load } from './simulate.mjs';
import { layoutForTarget, LayoutError } from './src/layout.mjs';
import { parseProgram } from './src/parse.mjs';
import { buildModel } from './src/model.mjs';

async function copied(folder, mutate) {
  const dir = await mkdtemp(join(tmpdir(), 'panel-'));
  await cp(folder, dir, { recursive: true });
  await mutate(dir);
  return dir;
}

async function resign(dir) {
  const { buildManifest } = await import('./src/manifest.mjs');
  const manifest = await buildManifest(dir);
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

test('注入另一份规程：编译与模拟都读取注入目录', async () => {
  const { report } = await compile('examples/broken');
  assert.ok(report.counts.error >= 3);
  const run = await simulate('examples/nested', {
    target: 'touch',
    conditionId: 'both',
    steps: ['enter', 'enter']
  });
  assert.equal(run.room, 'inner');
  assert.ok(run.events.some(e => e.state === 'shown'));
});

test('折叠路径：方向键进入嵌套分组后能退回父屏幕', async () => {
  const run = await simulate('examples/nested', {
    target: 'keys',
    conditionId: 'both',
    steps: ['enter', 'enter', 'back']
  });
  assert.equal(run.room, 'living');
  assert.ok(run.events.some(e => e.state === 'returned' && e.room === 'living'));
});

test('正常路径：触摸从 home 进入 living 并确认 close', async () => {
  const run = await simulate('fixtures', {
    target: 'touch',
    conditionId: 'both',
    steps: ['enter', 'enter', 'confirm']
  });
  const confirmed = run.events.find(e => e.state === 'confirmed');
  assert.equal(confirmed.room, 'living');
  assert.equal(confirmed.offer, 'close');
  assert.equal(confirmed.late, false);
});

test('朗读面板拒绝未朗读过的条目', async () => {
  const run = await simulate('fixtures', {
    target: 'voice',
    conditionId: 'both',
    steps: ['choose:light']
  });
  assert.equal(run.room, 'home');
  assert.match(run.refused[0].reason, /朗读身份中没有 light/);
});

test('朗读面板进入房间后可按朗读身份选择待确认条目', async () => {
  const run = await simulate('fixtures', {
    target: 'voice',
    conditionId: 'both',
    steps: ['choose:living', 'choose:light', 'confirm']
  });
  const confirmed = run.events.find(e => e.state === 'confirmed');
  assert.equal(confirmed.room, 'living');
  assert.equal(confirmed.offer, 'close');
});

test('注入损坏的规程时编译给出源位置', async () => {
  const dir = await copied('fixtures', async target => {
    const file = join(target, 'program.txt');
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('confirm close', 'confirm'));
    await resign(target);
  });
  await assert.rejects(compile(dir), /第 2 行/);
  await rm(dir, { recursive: true, force: true });
});

test('注入未知条件时模型拒绝并指出分组', async () => {
  const dir = await copied('fixtures', async target => {
    const file = join(target, 'program.txt');
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace('when occupied', 'when ghost'));
    await resign(target);
  });
  await assert.rejects(compile(dir), /ghost/);
  await rm(dir, { recursive: true, force: true });
});

test('布局合并检查拒绝把两种激活方式压成一项', async () => {
  const { model } = await load('examples/broken');
  const condition = model.conditions.get('both');
  const touch = layoutForTarget(model, condition, 'touch', 'living');
  const ids = touch.order.map(u => u.id);
  assert.equal(new Set(ids).size, ids.length, '重排结果不能有重复项');
  // lamp 与 bulb 意图相同、激活不同，必须是两项。
  const dim = touch.order.filter(u => u.signature.offer === 'dim');
  assert.equal(dim.length, 2);
  assert.deepEqual(dim.map(u => u.signature.activation).sort(), ['confirm', 'instant']);
});
