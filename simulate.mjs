#!/usr/bin/env node
// 本地模拟面板：对真实资料目录或注入的另一份设备规程运行一次呈现。
// 用法：
//   node simulate.mjs [目录] --target keys --condition both --steps "enter,next,enter,next"
//   node simulate.mjs [目录] --target voice --scenario rejected
//   node simulate.mjs [目录] --target voice --scenario late
//   node simulate.mjs [目录] --list
// 事件流以 JSON 输出，包含每次拒绝的 action 与原因，以及迟到确认实际回到的房间与条目。
import { readExchange } from './src/manifest.mjs';
import { parseProgram, RuleSyntaxError } from './src/parse.mjs';
import { buildModel, ModelError } from './src/model.mjs';
import { createPanel, pressNext, pressEnter, pressChoose, pressConfirm, pressBack, shown, describeScreens } from './src/simulate.mjs';
import { layoutForTarget } from './src/layout.mjs';
import { auditRecords, carryFocus } from './src/continuity.mjs';


export async function simulate(folder, { target, conditionId, steps = [], scenario, mount = 1 }) {
  const { model } = await load(folder);
  const condition = model.conditions.get(conditionId);
  if (!condition) throw new Error(`条件组合 ${conditionId} 不在记录中`);
  if (scenario === 'rejected') return rejectedScenario(model, target, condition);
  if (scenario === 'late') return lateScenario(model, target, condition);

  const state = createPanel(model, { target, condition, mount });
  const trace = [{ step: 'initial', focus: shown(state, model) }];
  for (const raw of steps) {
    const [action, arg] = raw.split(':');
    const before = { room: state.room, mount: state.mount, index: state.focusIndex };
    let result;
    if (action === 'next') result = pressNext(model, state, 1);
    else if (action === 'prev') result = pressNext(model, state, -1);
    else if (action === 'enter') result = pressEnter(model, state);
    else if (action === 'choose') result = pressChoose(model, state, arg);
    else if (action === 'confirm') {
      // confirm 可选 room 或 room/item；迟到消息按队列自身携带的 mount/room 回放。
      if (!arg) result = pressConfirm(model, state);
      else if (arg.includes('/')) {
        const [room, item] = arg.split('/');
        result = pressConfirm(model, state, { room, item });
      } else result = pressConfirm(model, state, { room: arg });
    }
    else if (action === 'back') result = pressBack(model, state);
    else if (action === 'wait') result = { waited: true };
    else throw new Error(`未知步骤 ${raw}`);
    trace.push({ step: raw, before, after: { room: state.room, mount: state.mount, index: state.focusIndex }, result });
  }
  return {
    target,
    condition: conditionId,
    mount,
    room: state.room,
    focus: state.focusIndex,
    pending: state.queue,
    trace,
    events: state.events,
    refused: state.refused
  };
}

function rejectedScenario(model, target, condition) {
  const rows = [];
  for (const node of model.graph.nodes.values()) {
    if (node.kind !== 'group' || condition[node.visibleWhen] !== true) continue;
    const layout = layoutForTarget(model, condition, target, node.id);
    for (const item of node.items) {
      if (!item.requiresConfirm) continue;
      const unit = layout.order.find(u => u.kind === 'item' && u.label === item.name);
      rows.push({
        room: node.id,
        item: item.name,
        offer: item.offer,
        activation: 'confirm',
        presentable: Boolean(unit),
        reason: unit ? null : `${target} 没有确认动作，${node.id}/${item.name} 不能作为可确认对象呈现`
      });
    }
    for (const omitted of layout.omitted) {
      rows.push({ screen: node.id, omitted: omitted.unit, reason: omitted.reason });
    }
  }
  return { target, scenario: 'rejected', condition: condition, seen: rows };
}

// 在房间 A 排入确认，切到房间 B，再用迟到的确认回放；同时演示若按当前屏幕同名条目解读会怎样。
function lateScenario(model, target, condition) {
  const a = findRoomWithConfirm(model, condition);
  if (!a) return { target, scenario: 'late', error: '没有任何可见房间包含待确认条目' };
  const b = [...model.graph.nodes.values()].find(node =>
    node.kind === 'group' && node.id !== a.room && condition[node.visibleWhen] === true &&
    node.items.some(item => item.name === a.item.name));
  const state = createPanel(model, { target, condition, mount: 1 });
  // 呈现 A
  state.room = a.room;
  state.mount = 1;
  const layoutA = layoutForTarget(model, condition, target, a.room);
  state.focusIndex = layoutA.order.findIndex(u => u.label === a.item.name);
  const spoken = pressEnter(model, state);
  const queuedAt = state.mount;
  // 用户切换房间：新的实际呈现
  state.room = b ? b.id : model.graph.start;
  state.mount += 1;
  state.focusIndex = 0;
  const shownB = shown(state, model);
  // 迟到的确认：模拟器必须使用排队时记录的 mount/room，而不是当前屏幕
  const confirmation = pressConfirm(model, state, { mount: queuedAt, room: a.room });
  const naive = naiveConfirmation(model, condition, { mount: state.mount, room: state.room }, a.item.name);
  return {
    target,
    scenario: 'late',
    queuedIn: { room: a.room, item: a.item.name, offer: a.offer, mount: queuedAt },
    switchedTo: { room: state.room, shown: shownB },
    confirmation,
    naive,
    events: state.events,
    refused: state.refused
  };
}

function findRoomWithConfirm(model, condition) {
  for (const node of model.graph.nodes.values()) {
    if (node.kind !== 'group' || condition[node.visibleWhen] !== true) continue;
    const item = node.items.find(i => i.requiresConfirm);
    if (item) return { room: node.id, item, offer: item.offer };
  }
  return null;
}

// 反例：只按当前屏幕的同名条目解读迟到的确认。
function naiveConfirmation(model, condition, current, name) {
  const node = model.graph.nodes.get(current.room);
  const item = node?.kind === 'group' ? node.items.find(i => i.name === name) : null;
  if (!item) return { delivered: false, reason: `当前屏幕 ${current.room} 没有同名条目 ${name}` };
  return {
    delivered: true,
    room: current.room,
    item: item.name,
    offer: item.offer,
    requiresConfirm: item.requiresConfirm,
    warning: `错误地把 ${name} 在 ${current.room} 的条目当成迟到确认对象`
  };
}

export async function load(folder) {
  const { source, records } = await readExchange(folder);
  const parsed = parseProgram(source);
  const model = buildModel(parsed, records);
  return { model, records, parsed };
}

export async function audit(folder) {
  const { model } = await load(folder);
  return auditRecords(model);
}

export async function continuation(folder, { previousMount, nextMount }) {
  const { model } = await load(folder);
  const sessions = auditRecords(model).sessions;
  const previous = sessions.find(s => s.mount === Number(previousMount));
  const next = sessions.find(s => s.mount === Number(nextMount));
  if (!previous || !next) throw new Error('指定的 mount 不存在');
  const previousShown = [...previous.events].reverse().find(e => e.state === 'shown');
  const nextShown = [...next.events].find(e => e.state === 'shown');
  const targetRoom = nextShown?.room ?? next.room;
  const screen = model.graph.nodes.get(targetRoom);
  const items = screen?.kind === 'group' ? screen.items.map(i => i.name) : [];
  const confirmed = previous.events.some(e => e.state === 'confirmed');
  const result = carryFocus(model,
    {
      mount: previous.mount,
      room: previous.room,
      token: previousShown?.focusToken ?? null,
      confirmed
    },
    { mount: next.mount, room: targetRoom, items });
  return { previous: { mount: previous.mount, room: previous.room }, next: { mount: next.mount, room: targetRoom }, ...result };
}

const invokedDirectly = process.argv[1] && new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname;

if (invokedDirectly) {
  const args = process.argv.slice(2);
  const flags = new Map();
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      if (['list', 'audit', 'continuation'].includes(key)) flags.set(key, true);
      else flags.set(key, args[++i]);
    } else {
      positional.push(args[i]);
    }
  }
  const folder = positional[0] ?? 'fixtures';
  try {
    if (flags.has('list')) {
      const { model } = await load(folder);
      const conditionId = flags.get('condition') ?? model.conditionOrder[0];
      const rows = describeScreens(model, model.conditions.get(conditionId));
      console.log(JSON.stringify({ condition: conditionId, screens: rows }, null, 2));
    } else if (flags.has('audit')) {
      console.log(JSON.stringify(await audit(folder), null, 2));
    } else if (flags.has('continuation')) {
      console.log(JSON.stringify(await continuation(folder, {
        previousMount: flags.get('from'),
        nextMount: flags.get('to')
      }), null, 2));
    } else {
      const steps = (flags.get('steps') ?? '').split(',').map(s => s.trim()).filter(Boolean);
      const result = await simulate(folder, {
        target: flags.get('target') ?? 'keys',
        conditionId: flags.get('condition') ?? 'both',
        steps,
        scenario: flags.get('scenario'),
        mount: Number(flags.get('mount') ?? 1)
      });
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) {
    if (error instanceof RuleSyntaxError) console.error(`规程语法错误：${error.message}`);
    else if (error instanceof ModelError) console.error(`规程语义错误：${error.message}`);
    else if (error?.name === 'InputError') console.error(`资料错误：${error.message}`);
    else console.error(error.stack ?? String(error));
    process.exitCode = 3;
  }
}
