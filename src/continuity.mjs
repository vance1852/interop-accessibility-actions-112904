// 焦点接续：依据上一个面板实际呈现的页面、朗读身份与用户确认，决定可携带焦点。
// 约束：
//   * 记录中的短焦点号只由条目名生成，跨房间会复用；不能拿它当跨房间身份；
//   * 只有同一 mount 内、同一条目的呈现才可携带焦点；
//   * 跨房间时必须重新建立身份（room + name），并且必须已有用户确认；
//   * 迟到的确认回到事件自身的 mount 与 room，不能借用当前屏幕上的同名条目。
import { identityToken, shortToken } from './identity.mjs';
import { itemByName, screenOf } from './model.mjs';

export class ContinuationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ContinuationError';
  }
}

export function mountSessions(events) {
  const sessions = new Map();
  for (const event of events) {
    if (!sessions.has(event.mount)) {
      sessions.set(event.mount, { mount: event.mount, events: [], room: event.room });
    }
    const session = sessions.get(event.mount);
    session.events.push(event);
    if (event.state === 'shown') session.room = event.room;
  }
  return [...sessions.values()].sort((a, b) => a.mount - b.mount);
}

// 在给定房间内，把旧短焦点号还原成条目标题（仅依据该房间自身）。
export function labelForToken(model, room, token) {
  const screen = screenOf(model, room);
  if (!screen || screen.kind !== 'group') return null;
  for (const item of screen.items) {
    if (shortToken(item.name) === token || identityToken(room, item.name) === token) return item.name;
  }
  return null;
}

// 依据上一面板实际呈现决定新面板可携带的焦点。
// previous: { mount, room, token, confirmed }
// next:     { mount, room, items: string[] }
export function carryFocus(model, previous, next) {
  if (!previous || !next) throw new ContinuationError('缺少上一面板或当前面板的呈现信息');
  if (previous.mount === next.mount) {
    throw new ContinuationError('同一 mount 内不能称为接续；接续必须跨实际呈现');
  }
  if (previous.room === next.room) {
    const label = labelForToken(model, previous.room, previous.token);
    if (!label) return { carry: false, reason: '上一呈现的焦点号在当前房间没有对应条目' };
    const present = next.items.includes(label);
    return {
      carry: present,
      focus: present ? { room: next.room, name: label, token: identityToken(next.room, label) } : null,
      reason: present ? '同房间重新呈现，焦点身份一致' : `当前呈现中没有条目 ${label}`
    };
  }
  const label = labelForToken(model, previous.room, previous.token);
  if (!label) {
    return { carry: false, reason: `焦点号 ${previous.token} 无法在房间 ${previous.room} 中还原为朗读身份` };
  }
  if (!previous.confirmed) {
    return {
      carry: false,
      reason: `${previous.room}/${label} 未经用户确认，不能在新房间 ${next.room} 中自动选中`
    };
  }
  if (!next.items.includes(label)) {
    return {
      carry: false,
      reason: `新房间 ${next.room} 没有条目 ${label}；同名也不等于同一身份`
    };
  }
  return {
    carry: false,
    focus: null,
    reason: `即使房间 ${next.room} 有同名条目 ${label}，它也属于另一个呈现，不能作为接续焦点`
  };
}

// 处理迟到的确认：必须回到事件自身的 mount 与 room，并校验该房间确有该条目。
export function replayLateConfirmation(model, sessions, lateEvent) {
  const session = sessions.find(s => s.mount === lateEvent.mount);
  if (!session) {
    return { delivered: false, summary: '失效的呈现', reason: `mount ${lateEvent.mount} 的呈现已不存在` };
  }
  if (session.room !== lateEvent.room) {
    return {
      delivered: false,
      summary: '呈现与房间不符',
      reason: `mount ${lateEvent.mount} 实际呈现的是 ${session.room}，不是 ${lateEvent.room}`
    };
  }
  const screen = screenOf(model, lateEvent.room);
  if (!screen || screen.kind !== 'group') {
    return { delivered: false, summary: '未知房间', reason: `房间 ${lateEvent.room} 不是可聚焦分组` };
  }
  const label = labelForToken(model, lateEvent.room, lateEvent.focusToken);
  if (!label) {
    return {
      delivered: false,
      summary: '焦点身份失效',
      reason: `${lateEvent.room} 中没有与焦点号 ${lateEvent.focusToken} 对应的条目`
    };
  }
  const item = itemByName(model, lateEvent.room, label);
  return {
    delivered: true,
    room: lateEvent.room,
    item: item.name,
    offer: item.offer,
    requiresConfirm: item.requiresConfirm,
    summary: `确认 ${lateEvent.room}/${item.name} 的 ${item.offer}`
  };
}

export function auditRecords(model) {
  const sessions = mountSessions(model.records.events);
  const byToken = new Map();
  for (const event of model.records.events) {
    if (!byToken.has(event.focusToken)) byToken.set(event.focusToken, []);
    byToken.get(event.focusToken).push(event);
  }
  const collisions = [];
  for (const [token, events] of byToken) {
    const rooms = [...new Set(events.map(e => e.room))];
    if (rooms.length > 1) {
      const labels = [...new Set(events.map(e => labelForToken(model, e.room, e.focusToken)).filter(Boolean))];
      collisions.push({ token, rooms, labels, events });
    }
  }
  const confirmations = [];
  for (const event of model.records.events) {
    if (event.state !== 'confirmed') continue;
    confirmations.push({
      mount: event.mount,
      room: event.room,
      focusToken: event.focusToken,
      ...replayLateConfirmation(model, sessions, event)
    });
  }
  return { sessions, collisions, confirmations };
}
