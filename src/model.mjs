// 语义模型：把规程树与记录中的条件、路由、目标面板能力合并成可导航的图。
// 屏幕是遍历单位：面板 -> 可见分组 -> 条目。分组可被路由寻址后成为独立屏幕。
import { RuleSyntaxError } from './parse.mjs';

export class ModelError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModelError';
  }
}

export const TARGET_NAMES = ['touch', 'keys', 'voice'];

function fail(message, node) {
  if (node && typeof node.line === 'number') {
    throw new RuleSyntaxError(message, node.line, node.column ?? 1);
  }
  throw new ModelError(message);
}

export function buildModel(parsed, records) {
  validateRecords(records);

  const conditions = new Map();
  const conditionOrder = [];
  for (const condition of records.conditions) {
    conditions.set(condition.id, condition);
    conditionOrder.push(condition.id);
  }

  const routes = new Map();
  for (const route of records.routes) routes.set(route.id, route);

  const predicates = new Set();
  for (const condition of records.conditions) {
    for (const key of Object.keys(condition)) if (key !== 'id') predicates.add(key);
  }

  const panel = parsed.panel;
  const declared = new Map();
  declared.set(panel.name, { kind: 'panel', node: panel });
  const walkGroups = group => {
    if (declared.has(group.name)) {
      fail(`名称 ${group.name} 与其他屏幕名重复，路由无法区分`, group);
    }
    declared.set(group.name, { kind: 'group', node: group });
    for (const child of group.groups) walkGroups(child);
  };
  for (const group of panel.groups) walkGroups(group);

  for (const group of declared.values()) {
    if (group.kind !== 'group') continue;
    if (!predicates.has(group.node.when)) {
      fail(`分组 ${group.node.name} 引用了未在条件表声明的条件 ${group.node.when}`, group.node);
    }
    for (const item of group.node.items) {
      if (item.when !== null && !predicates.has(item.when)) {
        fail(`条目 ${group.node.name}/${item.name} 引用了未在条件表声明的条件 ${item.when}`, item);
      }
    }
  }

  // 面板与分组的可见条件必须与记录路由一致；没有路由的屏幕保持不可达状态。
  for (const [name, entry] of declared) {
    const route = routes.get(name);
    if (!route) continue;
    if (route.condition !== undefined && route.condition !== entry.node.when) {
      fail(
        `${entry.kind === 'panel' ? '面板' : '分组'} ${name} 的 when ${entry.node.when} 与路由条件 ${route.condition} 不一致`,
        entry.node
      );
    }
  }

  const rootRoute = routes.get(panel.name) ?? null;
  if (rootRoute?.return !== undefined) fail(`起始面板 ${panel.name} 不应声明 return`, panel);
  const backRule = panel.rules.find(r => r.type === 'back');
  if (backRule.target !== panel.name) {
    fail(`起始面板 ${panel.name} 的 back 必须返回自身，实际为 ${backRule.target}`, backRule);
  }

  const groupExit = new Map();
  const visit = (group, parent) => {
    const rule = group.rules.find(r => r.type === 'back');
    const route = routes.get(group.name) ?? null;
    const target = rule ? rule.target : (route?.return ?? parent);
    if (rule && route?.return !== undefined && route.return !== rule.target) {
      fail(`分组 ${group.name} 的 back ${rule.target} 与记录 return ${route.return} 不一致`, rule);
    }
    groupExit.set(group.name, target);
    for (const child of group.groups) visit(child, group.name);
  };
  for (const group of panel.groups) visit(group, panel.name);

  const graph = buildGraph({ panel, routes, groupExit, declared });

  return {
    panel,
    panelName: panel.name,
    conditions,
    conditionOrder,
    routes,
    records,
    graph,
    declared,
    groupExit,
    targetActions: new Map(TARGET_NAMES.map(name => [name, new Set(records.targets[name].actions)])),
    targetDepth: new Map(TARGET_NAMES.map(name => [name, records.targets[name].depth])),
    root: panel.name
  };
}

function buildGraph({ panel, routes, groupExit, declared }) {
  const nodes = new Map();
  const panelNode = {
    kind: 'panel',
    id: panel.name,
    name: panel.name,
    line: panel.line,
    column: panel.column,
    display: { room: panel.name, item: null },
    items: [],
    groups: panel.groups.map(g => g.name),
    returnTarget: null,
    next: panel.groups.map(g => g.name),
    visibleWhen: null,
    parent: null
  };
  nodes.set(panelNode.id, panelNode);

  const addGroup = (group, parent) => {
    const node = {
      kind: 'group',
      id: group.name,
      name: group.name,
      line: group.line,
      column: group.column,
      display: { room: group.name, item: null },
      items: group.items,
      groups: group.groups.map(g => g.name),
      returnTarget: groupExit.get(group.name),
      next: group.groups.map(g => g.name),
      visibleWhen: group.when,
      parent
    };
    nodes.set(node.id, node);
    if (node.returnTarget !== null && !declared.has(node.returnTarget)) {
      fail(`分组 ${group.name} 的退出目标 ${node.returnTarget} 未声明`, group);
    }
    for (const child of group.groups) addGroup(child, group.name);
  };
  for (const group of panel.groups) addGroup(group, panel.name);

  for (const node of nodes.values()) {
    for (const name of node.next) {
      if (!nodes.has(name)) fail(`${node.id} 的 next 指向未声明的 ${name}`, node);
    }
  }

  const rootRoute = routes.get(panel.name);
  if (rootRoute?.next) {
    const listed = new Set(rootRoute.next);
    for (const name of panelNode.groups) {
      if (!listed.has(name)) fail(`路由 ${panel.name} 的 next 遗漏了分组 ${name}`, panel);
    }
    for (const name of listed) {
      if (!panelNode.groups.includes(name)) fail(`路由 ${panel.name} 的 next 包含非分组 ${name}`, panel);
    }
  }
  return { nodes, start: panel.name };
}

export function screenOf(model, id) {
  return model.graph.nodes.get(id) ?? null;
}

export function visibleChildren(model, condition, screenId) {
  const screen = screenOf(model, screenId);
  if (!screen) return { items: [], groups: [] };
  const items = screen.kind === 'group'
    ? screen.items.filter(item => item.when === null || condition?.[item.when] === true)
    : [];
  const groups = screen.groups
    .map(name => model.graph.nodes.get(name))
    .filter(group => group && condition?.[group.visibleWhen] === true);
  return { items, groups };
}

export function enterable(model, condition, screenId) {
  const screen = screenOf(model, screenId);
  if (!screen) return [];
  return screen.next.filter(name => {
    const node = screenOf(model, name);
    if (!node) return false;
    if (node.kind === 'group' && condition?.[node.visibleWhen] !== true) return false;
    return true;
  });
}

// 一个屏幕上的全部可聚焦单元：可见子分组，随后是本层条目。
export function focusables(model, condition, screenId) {
  const { items, groups } = visibleChildren(model, condition, screenId);
  const units = [];
  for (const group of groups) {
    units.push({ kind: 'group', id: group.id, label: group.name, room: screenId, node: group });
  }
  for (const item of items) {
    units.push({
      kind: 'item',
      id: `${screenId}/${item.name}`,
      label: item.name,
      room: screenId,
      node: item
    });
  }
  return units;
}

export function allScreens(model) {
  return [...model.graph.nodes.values()];
}

export function allItems(model) {
  const result = [];
  for (const node of model.graph.nodes.values()) {
    if (node.kind !== 'group') continue;
    for (const item of node.items) {
      result.push({
        ...item,
        id: `${node.id}/${item.name}`,
        room: node.id,
        screen: node.id,
        where: `${node.id}/${item.name}`
      });
    }
  }
  return result;
}

export function itemByName(model, screenId, name) {
  const screen = screenOf(model, screenId);
  if (!screen || screen.kind !== 'group') return null;
  const item = screen.items.find(i => i.name === name);
  if (!item) return null;
  return { ...item, id: `${screenId}/${item.name}`, room: screenId, where: `${screenId}/${item.name}` };
}

function validateRecords(records) {
  if (!records || typeof records !== 'object') throw new ModelError('records.json 根必须是对象');
  for (const key of ['targets', 'conditions', 'events', 'controls', 'routes']) {
    if (!(key in records)) throw new ModelError(`records.json 缺少 ${key} 字段`);
  }
  for (const name of TARGET_NAMES) {
    if (!(name in records.targets)) throw new ModelError(`records.targets 缺少 ${name}`);
    const target = records.targets[name];
    if (!Number.isInteger(target.depth) || target.depth < 1) {
      throw new ModelError(`目标面板 ${name} 的 depth 必须是正整数`);
    }
    if (!Array.isArray(target.actions) || target.actions.length === 0) {
      throw new ModelError(`目标面板 ${name} 的 actions 必须是非空数组`);
    }
    for (const action of target.actions) {
      if (typeof action !== 'string') throw new ModelError(`目标面板 ${name} 的 actions 必须是字符串`);
    }
  }
  if (!Array.isArray(records.conditions) || records.conditions.length === 0) {
    throw new ModelError('records.conditions 必须是非空数组');
  }
  const ids = new Set();
  const conditionNames = new Set();
  for (const condition of records.conditions) {
    if (typeof condition.id !== 'string') throw new ModelError('条件缺少 id');
    if (ids.has(condition.id)) throw new ModelError(`条件 ${condition.id} 重复`);
    ids.add(condition.id);
    for (const [key, value] of Object.entries(condition)) {
      if (key === 'id') continue;
      if (typeof value !== 'boolean') {
        throw new ModelError(`条件 ${condition.id} 的 ${key} 必须是布尔值`);
      }
      conditionNames.add(key);
    }
  }
  const routeIds = new Set();
  for (const route of records.routes) {
    if (typeof route.id !== 'string') throw new ModelError('路由缺少 id');
    if (routeIds.has(route.id)) throw new ModelError(`路由 ${route.id} 重复`);
    routeIds.add(route.id);
    if (!('return' in route) && !('next' in route)) {
      throw new ModelError(`路由 ${route.id} 既没有 next 也没有 return`);
    }
    if (route.next !== undefined && (!Array.isArray(route.next) || route.next.length === 0)) {
      throw new ModelError(`路由 ${route.id} 的 next 必须是非空数组`);
    }
    if (route.condition !== undefined && !conditionNames.has(route.condition)) {
      throw new ModelError(`路由 ${route.id} 的 condition 必须是条件表中出现过的谓词名`);
    }
    for (const key of Object.keys(route)) {
      if (['id', 'next', 'return', 'condition'].includes(key)) continue;
      if (!conditionNames.has(key)) {
        throw new ModelError(`路由 ${route.id} 的条件键 ${key} 不在条件表里`);
      }
    }
  }
  if (!Array.isArray(records.events)) throw new ModelError('records.events 必须是数组');
  if (!Array.isArray(records.controls)) throw new ModelError('records.controls 必须是数组');
  for (const event of records.events) {
    if (!['shown', 'queued', 'confirmed', 'rejected', 'spoken', 'cancelled'].includes(event.state)) {
      throw new ModelError(`事件状态 ${JSON.stringify(event.state)} 不受支持`);
    }
    if (!Number.isInteger(event.mount)) throw new ModelError('事件 mount 必须是整数');
    if (typeof event.room !== 'string') throw new ModelError('事件 room 必须是字符串');
    if (typeof event.focusToken !== 'string') throw new ModelError('事件 focusToken 必须是字符串');
  }
  for (const control of records.controls) {
    if (typeof control.room !== 'string' || typeof control.action !== 'string') {
      throw new ModelError('controls 需要 room 与 action');
    }
    if (typeof control.confirm !== 'boolean') throw new ModelError('controls 的 confirm 必须是布尔值');
  }
}
