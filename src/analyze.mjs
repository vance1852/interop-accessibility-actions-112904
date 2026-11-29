// 编译期分析：三类必须找出的问题，外加“独立功能组”的说明材料。
//   1. 只能到达但无法返回的焦点
//   2. 只在特定可见组合下出现的死路
//   3. 同一动作在目标面板上失去区分
import { allItems, enterable, screenOf, visibleChildren } from './model.mjs';
import { targetProfile } from './targets.mjs';

export const SEVERITY = { error: 'error', warning: 'warning', info: 'info' };

function diagnostic(severity, code, message, extra = {}) {
  return { severity, code, message, ...extra };
}

// 条件谓词名（awake、occupied…）。记录里的组合是这些谓词取值的一种。
export function predicateNames(model) {
  const names = new Set();
  for (const condition of model.conditions.values()) {
    for (const key of Object.keys(condition)) if (key !== 'id') names.add(key);
  }
  return [...names];
}

// 可见组合：记录中列出的每个组合，外加谓词全真的组合（若记录未列出）。
export function scenarios(model) {
  const list = model.conditionOrder.map(id => ({ id, condition: model.conditions.get(id) }));
  if (list.length === 0) {
    const all = { id: 'all' };
    for (const name of predicateNames(model)) all[name] = true;
    list.push({ id: 'all', condition: all });
  }
  return list;
}

export function reachDepth(model, condition, screenId) {
  if (screenId === model.graph.start) return 0;
  const queue = [[model.graph.start, 0]];
  const seen = new Set([model.graph.start]);
  while (queue.length) {
    const [id, depth] = queue.shift();
    for (const child of enterable(model, condition, id)) {
      if (seen.has(child)) continue;
      if (child === screenId) return depth + 1;
      seen.add(child);
      queue.push([child, depth + 1]);
    }
  }
  return Infinity;
}

export function exitReachable(model, condition, screenId) {
  if (screenId === model.graph.start) return true;
  const seen = new Set();
  const walk = id => {
    if (id === model.graph.start) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const screen = screenOf(model, id);
    if (!screen || screen.kind !== 'group') return false;
    if (condition?.[screen.visibleWhen] !== true) return false;
    if (!screen.returnTarget) return false;
    return walk(screen.returnTarget);
  };
  return walk(screenId);
}

export function screenVisibleIn(model, condition, screenId) {
  const seen = new Set();
  let id = screenId;
  while (id !== null && id !== undefined && !seen.has(id)) {
    seen.add(id);
    const screen = screenOf(model, id);
    if (!screen) return false;
    if (screen.kind === 'group' && condition?.[screen.visibleWhen] !== true) return false;
    if (screen.kind === 'panel') return true;
    id = screen.parent;
  }
  return false;
}

export function analyze(model) {
  const findings = [];
  const targets = [...model.targetActions.keys()];
  findings.push(...focusTrapFindings(model, targets));
  findings.push(...deadEndFindings(model));
  findings.push(...collapsedActionFindings(model, targets));
  findings.push(...recordFindings(model));
  const deduped = dedupe(findings);

  return {
    root: model.graph.start,
    findings: deduped,
    counts: {
      error: deduped.filter(f => f.severity === 'error').length,
      warning: deduped.filter(f => f.severity === 'warning').length,
      info: deduped.filter(f => f.severity === 'info').length
    },
    targets: Object.fromEntries(targets.map(name => {
      const profile = targetProfile(model, name);
      return [name, {
        actions: [...profile.actions],
        depth: profile.depth,
        direct: profile.direct,
        sequential: profile.sequential,
        canConfirm: profile.canConfirm,
        canBack: profile.canBack
      }];
    })),
    groups: independentGroups(model, targets),
    scenarios: scenarios(model).map(s => s.id)
  };
}

function dedupe(findings) {
  const seen = new Set();
  return findings.filter(finding => {
    const key = `${finding.code}|${finding.target ?? ''}|${finding.screen ?? ''}|${finding.scenario ?? ''}|${finding.group ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function focusTrapFindings(model, targets) {
  const findings = [];
  for (const { id: scenarioId, condition } of scenarios(model)) {
    for (const screen of model.graph.nodes.values()) {
      if (!screenVisibleIn(model, condition, screen.id)) continue;
      const depth = reachDepth(model, condition, screen.id);
      if (!Number.isFinite(depth)) continue;
      for (const target of targets) {
        const profile = targetProfile(model, target);
        if (!profile.canNavigate) continue;
        if (depth > profile.depth) {
          findings.push(diagnostic(SEVERITY.error, 'focus-trap',
            `${target} 可进入 ${depth} 层，${screen.id} 位于第 ${depth} 层；进入后无法在不重启的情况下返回`, {
              target, screen: screen.id, scenario: scenarioId, depth, limit: profile.depth, line: screen.line
            }));
        } else if (screen.kind === 'group' && !exitReachable(model, condition, screen.id)) {
          findings.push(diagnostic(SEVERITY.error, 'focus-trap',
            `${target} 在组合 ${scenarioId} 下进入 ${screen.id} 后没有可用退出路径`, {
              target, screen: screen.id, scenario: scenarioId, line: screen.line
            }));
        }
      }
    }
  }
  return findings;
}

function deadEndFindings(model) {
  const findings = [];
  const list = scenarios(model);
  const emptyIn = new Map();
  for (const { id: scenarioId, condition } of list) {
    for (const screen of model.graph.nodes.values()) {
      if (screen.kind !== 'group') continue;
      if (!screenVisibleIn(model, condition, screen.id)) continue;
      const { items, groups } = visibleChildren(model, condition, screen.id);
      const empty = items.length === 0 && groups.length === 0;
      if (empty) {
        emptyIn.set(screen.id, (emptyIn.get(screen.id) ?? 0) + 1);
        findings.push(diagnostic(SEVERITY.error, 'dead-end',
          `组合 ${scenarioId} 下 ${screen.id} 没有任何可聚焦条目或可进入子分组`, {
            screen: screen.id, scenario: scenarioId, line: screen.line
          }));
      }
      if (!screen.returnTarget) {
        findings.push(diagnostic(SEVERITY.error, 'dead-end',
          `${screen.id} 没有退出目标，进入后无法返回`, { screen: screen.id, line: screen.line }));
      }
      if (!empty && items.length === 0 && groups.length > 0) {
        findings.push(diagnostic(SEVERITY.warning, 'no-landing-item',
          `组合 ${scenarioId} 下 ${screen.id} 只有子分组，本层没有条目作为退出前的落点`, {
            screen: screen.id, scenario: scenarioId, line: screen.line
          }));
      }
    }
  }
  for (const [screenId, count] of emptyIn) {
    if (count > 0 && count < list.length) {
      const screen = screenOf(model, screenId);
      findings.push(diagnostic(SEVERITY.warning, 'conditional-dead-end',
        `${screenId} 的死路只在 ${count}/${list.length} 个可见组合下出现，其他组合掩盖了它`, {
          screen: screenId, line: screen?.line
        }));
    }
  }
  return findings;
}

function collapsedActionFindings(model, targets) {
  const findings = [];
  const items = allItems(model);
  for (const target of targets) {
    for (const room of new Set(items.map(i => i.screen))) {
      const roomItems = items.filter(i => i.screen === room);
      const byOffer = new Map();
      for (const item of roomItems) {
        if (!byOffer.has(item.offer)) byOffer.set(item.offer, []);
        byOffer.get(item.offer).push(item);
      }
      for (const [offer, list] of byOffer) {
        if (list.length < 2) continue;
        const confirm = list.filter(i => i.requiresConfirm);
        const instant = list.filter(i => !i.requiresConfirm);
        if (confirm.length > 0 && instant.length > 0) {
          findings.push(diagnostic(SEVERITY.error, 'action-collapse',
            `${target} 上 ${room} 的同一意图 ${offer} 同时有待确认与无需确认条目（${list.map(i => i.name).join('、')}），重排焦点时会并成一项`, {
              target, group: room, offer, items: list.map(i => i.where),
              line: list[0].line, column: list[0].column
            }));
        } else if (list.length > 1) {
          findings.push(diagnostic(SEVERITY.warning, 'action-ambiguous',
            `${target} 上 ${room} 有 ${list.length} 个意图同为 ${offer} 的条目（${list.map(i => i.name).join('、')}），必须靠标题区分`, {
              target, group: room, offer, items: list.map(i => i.where),
              line: list[0].line, column: list[0].column
            }));
        }
      }
    }
  }
  return findings;
}

function recordFindings(model) {
  const findings = [];
  for (const [name] of model.routes) {
    if (!model.declared.has(name)) {
      findings.push(diagnostic(SEVERITY.warning, 'route-without-screen',
        `记录中的路由 ${name} 在规程里没有对应屏幕，运行时不可进入`, { route: name }));
    }
  }
  for (const [name, route] of model.routes) {
    const entry = model.declared.get(name);
    if (!entry) continue;
    if (route.next) {
      for (const target of route.next) {
        if (!model.declared.has(target)) {
          findings.push(diagnostic(SEVERITY.warning, 'route-target-missing',
            `路由 ${name} 的 next 项 ${target} 在规程中没有对应屏幕`, { route: name, target }));
        }
      }
    }
  }
  return findings;
}

// 独立功能组：在只使用某目标面板自身能力时，哪些分组仍能完成导航与确认。
export function independentGroups(model, targets = [...model.targetActions.keys()]) {
  const scenariosList = scenarios(model);
  const result = {};
  for (const target of targets) {
    const profile = targetProfile(model, target);
    const usable = [];
    const blocked = [];
    for (const group of model.graph.nodes.values()) {
      if (group.kind !== 'group') continue;
      const needed = [];
      if (!profile.canNavigate) needed.push('逐项导航');
      if (!profile.canBack) needed.push('退出');
      if (group.items.some(i => i.requiresConfirm) && !profile.canConfirm) needed.push('确认');
      const depth = Math.max(0, ...scenariosList
        .filter(({ condition }) => screenVisibleIn(model, condition, group.id))
        .map(({ condition }) => reachDepth(model, condition, group.id))
        .filter(Number.isFinite));
      if (depth > profile.depth) needed.push(`深度 ${depth} 超出 ${profile.depth}`);
      if (needed.length) blocked.push({ group: group.id, missing: needed });
      else usable.push(group.id);
    }
    result[target] = { usable, blocked };
  }
  return result;
}
