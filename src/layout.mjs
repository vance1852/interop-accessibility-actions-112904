// 为小面板重排焦点顺序。
// 规则：
//   * 允许省略当前不可用项（不可见分组、未满足条件或目标面板无法执行的条目）；
//   * 不可把“无需确认的快捷操作”和“待确认动作”合并成一项。重排始终一项对一项，
//     任何把两种激活方式压进同一项的结果都会被视为编译错误；
//   * 缺少确认能力时，待确认项不能被降级为快捷项，只能省略并说明。
import { focusables } from './model.mjs';
import { targetProfile } from './targets.mjs';

export class LayoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LayoutError';
  }
}

export function layoutForTarget(model, condition, target, screenId = model.graph.start) {
  const profile = targetProfile(model, target);
  const screen = model.graph.nodes.get(screenId);
  if (!screen) throw new LayoutError(`未知屏幕 ${screenId}`);
  const units = focusables(model, condition, screenId);
  const order = [];
  const omitted = [];

  for (const unit of units) {
    if (unit.kind === 'group') {
      const canEnter = profile.sequential || profile.direct;
      if (!canEnter) {
        omitted.push({ unit: unit.id, reason: `${target} 不能进入子分组` });
        continue;
      }
      order.push({
        id: unit.id,
        kind: 'group',
        label: unit.label,
        room: screenId,
        signature: { activation: 'enter', offer: null }
      });
      continue;
    }
    const item = unit.node;
    const activation = item.requiresConfirm ? 'confirm' : 'instant';
    if (activation === 'confirm' && !profile.canConfirm) {
      omitted.push({
        unit: unit.id,
        reason: `${target} 没有确认动作，${item.name} 的 ${item.offer} 不能执行`
      });
      continue;
    }
    if (!profile.direct && !profile.sequential) {
      omitted.push({ unit: unit.id, reason: `${target} 没有选择或逐项聚焦动作` });
      continue;
    }
    order.push({
      id: unit.id,
      kind: 'item',
      label: item.name,
      room: screenId,
      signature: { activation, offer: item.offer }
    });
  }

  assertNoCollapse(order);
  return {
    target,
    screen: screenId,
    depthLimit: profile.depth,
    order,
    omitted
  };
}

function assertNoCollapse(order) {
  // 一项只能承载一种激活方式；任何同一输出项里同时出现 instant 与 confirm 的情况都不允许。
  const byLabel = new Map();
  for (const unit of order) {
    if (unit.kind !== 'item') continue;
    const key = `${unit.room}/${unit.label}`;
    const existing = byLabel.get(key);
    if (existing && existing.signature.activation !== unit.signature.activation) {
      throw new LayoutError(
        `重排把 ${unit.id} 的 ${existing.signature.activation} 与 ${unit.signature.activation} 合并成同一项`
      );
    }
    byLabel.set(key, unit);
  }
  // 同一屏幕内，同一意图若同时有待确认与快捷条目，重排后必须仍是两项；
  // 这里确认它们没有被压成一项（一个输出项没有两个 sourceId）。
  const seen = new Set();
  for (const unit of order) {
    if (seen.has(unit.id)) throw new LayoutError(`重排结果中 ${unit.id} 重复出现`);
    seen.add(unit.id);
  }
}
