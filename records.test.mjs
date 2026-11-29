import test from 'node:test';
import assert from 'node:assert/strict';
import { readInput } from './input.mjs';

test("不同房间复用短焦点号，确认来自上一面板。", async () => {
  const { records } = await readInput();
  assert.equal(records.events[2].focusToken,records.events[3].focusToken);
  assert.notEqual(records.events[2].mount,records.events[3].mount);
  assert.ok(records.targets.keys.depth<records.targets.touch.depth);
});
