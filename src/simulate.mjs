// 本地模拟面板：使用规程与记录（或注入的另一份）逐键驱动一次呈现。
// 事件流是唯一的事实来源；焦点号在这里同时绑定 mount、room 与条目名。
import { allScreens, itemByName, screenOf, visibleChildren } from './model.mjs';
import { layoutForTarget } from './layout.mjs';
import { identityToken } from './identity.mjs';

function tokenFor(unit, room) {
  if (unit.kind === 'group') return 'g:' + unit.id;
  return identityToken(room, unit.label);
}

export class SimulationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SimulationError';
  }
}

// 一次“实际呈现”的状态机。mount 每次进入新屏幕加一，focusToken 只在本次呈现内有效。
export function createPanel(model, { target, mount = 1, room = model.graph.start, condition = null } = {}) {
  return {
    target,
    mount,
    room,
    condition,
    focusIndex: 0,
    queue: [],
    events: [],
    refused: [],
    lastShown: null
  };
}

export function currentUnits(model, state) {
  const layout = layoutForTarget(model, state.condition, state.target, state.room);
  return layout;
}

export function emit(state, event) {
  const record = { mount: state.mount, room: state.room, ...event };
  state.events.push(record);
  return record;
}

export function shown(state, model) {
  const layout = currentUnits(model, state);
  const unit = layout.order[state.focusIndex] ?? null;
  if (!unit) return null;
  const focusToken = tokenFor(unit, state.room);
  const identity = `${unit.room ?? state.room}/${unit.label}`;
  const last = state.lastShown;
  if (last && last.mount === state.mount && last.identity === identity) {
    // 同一呈现内焦点未移动：不重复播报。
    return last;
  }
  const record = emit(state, {
    state: 'shown',
    focusToken,
    identity,
    item: unit.label,
    kind: unit.kind
  });
  state.lastShown = record;
  return record;
}

// 方向键：在“当前可见且可执行”的项之间移动，跳过被省略项。
export function pressNext(model, state, direction = 1) {
  const layout = currentUnits(model, state);
  if (layout.order.length === 0) {
    state.refused.push({ action: 'next', reason: '当前屏幕没有任何可执行焦点' });
    return null;
  }
  state.focusIndex = (state.focusIndex + direction + layout.order.length) % layout.order.length;
  return shown(state, model);
}

export function pressEnter(model, state) {
  const layout = currentUnits(model, state);
  const unit = layout.order[state.focusIndex];
  if (!unit) {
    state.refused.push({ action: 'enter', reason: '当前没有焦点' });
    return null;
  }
  if (unit.kind === 'group') return enterUnit(model, state, unit);
  return activate(model, state, unit);
}

function enterUnit(model, state, unit) {
  state.room = unit.id;
  state.mount += 1;
  state.focusIndex = 0;
  emit(state, { state: 'entered', room: unit.id });
  return shown(state, model);
}

export function pressChoose(model, state, name) {
  const layout = currentUnits(model, state);
  const unit = layout.order.find(u => u.label === name);
  if (!unit) {
    state.refused.push({ action: 'choose', reason: `当前朗读身份中没有 ${name}` });
    return null;
  }
  state.focusIndex = layout.order.indexOf(unit);
  if (unit.kind === 'group') return enterUnit(model, state, unit);
  return activate(model, state, unit);
}

function activate(model, state, unit) {
  const screen = screenOf(model, state.room);
  const item = screen.kind === 'group' ? screen.items.find(i => i.name === unit.label) : null;
  if (!item) throw new SimulationError(`屏幕 ${state.room} 中没有条目 ${unit.label}`);
  emit(state, {
    state: 'spoken',
    focusToken: tokenFor(unit, state.room),
    identity: `${state.room}/${item.name}`,
    item: item.name,
    activation: item.requiresConfirm ? 'confirm' : 'instant',
    offer: item.offer
  });
  if (item.requiresConfirm) {
    const pending = {
      mount: state.mount,
      room: state.room,
      item: item.name,
      offer: item.offer,
      focusToken: tokenFor(unit, state.room),
      queuedAt: state.events.length
    };
    state.queue.push(pending);
    emit(state, {
      state: 'queued',
      focusToken: tokenFor(unit, state.room),
      identity: `${state.room}/${item.name}`,
      item: item.name
    });
    return pending;
  }
  emit(state, {
    state: 'confirmed',
    focusToken: tokenFor(unit, state.room),
    identity: `${state.room}/${item.name}`,
    item: item.name,
    offer: item.offer
  });
  return { instant: true, item: item.name, offer: item.offer, room: state.room };
}

// 确认必须使用待确认消息自身的 room 与 mount；迟到时按原呈现回放，绝不借用当前屏幕同名条目。
// 不传参数时确认队首（当前房间最早排入）的消息。
// 确认必须使用待确认消息自身的 room 与 mount；迟到时按原呈现回放，绝不借用当前屏幕同名条目。
// 不传 room 时：先找当前房间最早的待确认消息；当前房间没有，再取队首（迟到消息）。
export function pressConfirm(model, state, { mount, room, item } = {}) {
  const matches = pending =>
    (mount === undefined || pending.mount === mount) &&
    (room === undefined || pending.room === room) &&
    (item === undefined || pending.item === item);
  let index = -1;
  if (room === undefined) {
    index = state.queue.findIndex(pending => pending.room === state.room && matches(pending));
    if (index === -1) index = state.queue.findIndex(matches);
  } else {
    index = state.queue.findIndex(matches);
  }
  if (index === -1) {
    state.refused.push({
      action: 'confirm',
      reason: state.queue.length === 0
        ? '没有待确认对象'
        : `队列中没有匹配 mount=${mount ?? '*'} room=${room ?? '*'} item=${item ?? '*'} 的待确认消息`
    });
    return null;
  }
  const original = state.queue[index];
  state.queue.splice(index, 1);
  const late = original.mount !== state.mount || original.room !== state.room;
  const delivered = deliver(model, original, late);
  if (!delivered) {
    state.refused.push({
      action: 'confirm',
      reason: `迟到的确认无法回到原呈现 ${original.mount}/${original.room}/${original.item}`
    });
    return null;
  }
  state.events.push(delivered);
  return delivered;
}

function deliver(model, original, late) {
  const screen = screenOf(model, original.room);
  if (!screen || screen.kind !== 'group') return null;
  const item = itemByName(model, original.room, original.item);
  if (!item) return null;
  const base = {
    mount: original.mount,
    room: original.room,
    identity: `${original.room}/${original.item}`,
    item: original.item,
    offer: item.offer,
    focusToken: original.focusToken,
    late
  };
  if (identityToken(original.room, original.item) !== original.focusToken) {
    return { ...base, state: 'rejected', reason: '焦点号与朗读身份不符' };
  }
  return { ...base, state: 'confirmed' };
}

export function pressBack(model, state) {
  const screen = screenOf(model, state.room);
  if (!screen) return null;
  const target = screen.kind === 'group' ? screen.returnTarget : model.graph.start;
  if (!target) {
    state.refused.push({ action: 'back', reason: `${state.room} 没有退出目标` });
    return null;
  }
  state.room = target;
  state.mount += 1;
  state.focusIndex = 0;
  emit(state, { state: 'returned', room: target });
  return shown(state, model);
}

// 可见屏幕清单，用于模拟器的 --list。
export function describeScreens(model, condition) {
  const rows = [];
  for (const node of allScreens(model)) {
    const { items, groups } = visibleChildren(model, condition, node.id);
    rows.push({
      screen: node.id,
      kind: node.kind,
      when: node.visibleWhen,
      parent: node.parent ?? null,
      returnTarget: node.returnTarget,
      items: items.map(i => i.name),
      groups: groups.map(g => g.id),
      enterable: node.next.filter(name => {
        const child = model.graph.nodes.get(name);
        return child && (child.kind !== 'group' || condition?.[child.visibleWhen] === true);
      })
    });
  }
  return rows;
}
