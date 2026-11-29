#!/usr/bin/env node
// 编译工具：读取交换目录，解析规程，构建模型，执行三类检查并输出人类可读或 JSON 报告。
// 用法：
//   node compile.mjs [目录] [--json] [--strict] [--layout <target>] [--condition <组合id>]
import { readExchange } from './src/manifest.mjs';
import { parseProgram, RuleSyntaxError } from './src/parse.mjs';
import { buildModel, ModelError } from './src/model.mjs';
import { analyze } from './src/analyze.mjs';
import { layoutForTarget } from './src/layout.mjs';

export async function compile(folder = 'fixtures') {
  const { source, records } = await readExchange(folder);
  const parsed = parseProgram(source);
  const model = buildModel(parsed, records);
  const report = analyze(model);
  return { model, report };
}

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

const SEVERITY_LABEL = { error: '错误', warning: '警告', info: '提示' };

export function formatReport(report) {
  const lines = [];
  lines.push(`起始面板：${report.root}`);
  lines.push(`可用组合：${report.scenarios.join('、')}`);
  lines.push('');
  lines.push('目标面板能力：');
  for (const [name, target] of Object.entries(report.targets)) {
    const traits = [];
    if (target.direct) traits.push('直接点选');
    if (target.sequential) traits.push('逐项移动');
    traits.push(target.canConfirm ? '可确认' : '无确认');
    traits.push(target.canBack ? '可退出' : '无退出');
    lines.push(`  ${name}: depth=${target.depth} actions=${target.actions.join(',')} （${traits.join('，')}）`);
  }
  lines.push('');
  lines.push(`检查结果：${report.counts.error} 错误，${report.counts.warning} 警告，${report.counts.info} 提示`);
  for (const finding of report.findings) {
    const where = [];
    if (finding.target) where.push(`面板 ${finding.target}`);
    if (finding.screen) where.push(`屏幕 ${finding.screen}`);
    if (finding.group) where.push(`分组 ${finding.group}`);
    if (finding.scenario) where.push(`组合 ${finding.scenario}`);
    if (finding.line) where.push(`第 ${finding.line} 行`);
    const prefix = `[${SEVERITY_LABEL[finding.severity] ?? finding.severity}] ${finding.code}`;
    lines.push(`  ${prefix}${where.length ? `（${where.join('，')}）` : ''}`);
    lines.push(`      ${finding.message}`);
  }
  lines.push('');
  lines.push('独立功能组（只用该面板自身能力时仍可完成导航与确认）：');
  for (const [name, result] of Object.entries(report.groups)) {
    const usable = result.usable.length ? result.usable.join('、') : '（无）';
    lines.push(`  ${name}: 可用 ${usable}`);
    for (const blocked of result.blocked) {
      lines.push(`      不能独立使用 ${blocked.group}：缺少 ${blocked.missing.join('、')}`);
    }
  }
  return lines.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter(a => a.startsWith('--')));
  const values = new Map();
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--layout' || args[i] === '--condition' || args[i] === '--screen') {
      values.set(args[i].slice(2), args[++i]);
    } else if (!args[i].startsWith('--')) {
      positional.push(args[i]);
    }
  }
  const folder = positional[0] ?? 'fixtures';
  try {
    const { model, report } = await compile(folder);
    if (flags.has('--layout')) {
      const target = values.get('layout');
      if (!target) throw new UsageError('--layout 需要目标面板名（touch/keys/voice）');
      if (!model.targetActions.has(target)) {
        throw new UsageError(`未知目标面板 ${target}；可用：${[...model.targetActions.keys()].join('、')}`);
      }
      const conditionId = values.get('condition') ?? report.scenarios[0];
      const condition = model.conditions.get(conditionId);
      if (!condition) throw new UsageError(`未知组合 ${conditionId}；可用：${report.scenarios.join('、')}`);
      const screenId = values.get('screen') ?? model.graph.start;
      if (!model.graph.nodes.has(screenId)) throw new UsageError(`未知屏幕 ${screenId}`);
      const layout = layoutForTarget(model, condition, target, screenId);
      if (flags.has('--json')) {
        console.log(JSON.stringify({ report, layout }, null, 2));
      } else {
        console.log(formatReport(report));
        console.log('');
        console.log(`重排（${target}，组合 ${conditionId}，屏幕 ${layout.screen}）：`);
        for (const unit of layout.order) {
          console.log(`  ${unit.signature.activation} ${unit.label}  [${unit.id}]`);
        }
        for (const omitted of layout.omitted) {
          console.log(`  省略 ${omitted.unit}：${omitted.reason}`);
        }
      }
    } else if (flags.has('--json')) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatReport(report));
    }
    process.exitCode = report.counts.error > 0 ? 1 : 0;
    if (flags.has('--strict') && report.counts.warning > 0) process.exitCode = 2;
  } catch (error) {
    if (error instanceof RuleSyntaxError) {
      console.error(`规程语法错误：${error.message}`);
    } else if (error instanceof ModelError) {
      console.error(`规程语义错误：${error.message}`);
    } else if (error?.name === 'InputError') {
      console.error(`资料错误：${error.message}`);
    } else if (error?.name === 'LayoutError') {
      console.error(`重排错误：${error.message}`);
    } else if (error instanceof UsageError) {
      console.error(`参数错误：${error.message}`);
    } else {
      console.error(error.stack ?? String(error));
    }
    process.exitCode = 3;
  }
}

const invokedDirectly = process.argv[1] && new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname;
if (invokedDirectly) await main();
