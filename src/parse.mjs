// 交互规程语言的词法与语法解析。
// 输入是 Uint8Array（直接来自交换目录的原始字节）或字符串，输出带行列位置的语法树。
// 语法错误在这里报告；名称解析、条件一致性等语义问题留给 model.mjs。

const KEYWORDS = new Set([
  'panel', 'group', 'item', 'when', 'confirm', 'instant',
  'back', 'returns', 'to', 'on', 'voice', 'bind', 'focused'
]);

const WORD = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export class RuleSyntaxError extends Error {
  constructor(message, line, column) {
    super(`${message}（第 ${line} 行第 ${column} 列）`);
    this.name = 'RuleSyntaxError';
    this.line = line;
    this.column = column;
  }
}

export function decodeSource(bytes) {
  if (typeof bytes === 'string') return bytes.replace(/^﻿/, '');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
}

function tokenize(source) {
  const tokens = [];
  let index = 0;
  let line = 1;
  let column = 1;

  const advance = (count = 1) => {
    for (let i = 0; i < count; i += 1) {
      if (source[index] === '\n') {
        line += 1;
        column = 1;
      } else {
        column += 1;
      }
      index += 1;
    }
  };
  const fail = message => { throw new RuleSyntaxError(message, line, column); };
  const push = (kind, value, startLine, startColumn) => {
    tokens.push({ kind, value, line: startLine, column: startColumn });
  };

  while (index < source.length) {
    const ch = source[index];
    if (ch === '\n' || ch === ' ' || ch === '\t' || ch === '\r') {
      advance();
      continue;
    }
    if (ch === '#') {
      while (index < source.length && source[index] !== '\n') advance();
      continue;
    }
    if (ch === '{' || ch === '}' || ch === ';') {
      push(ch, ch, line, column);
      advance();
      continue;
    }
    const startLine = line;
    const startColumn = column;
    let value = '';
    while (index < source.length) {
      const c = source[index];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '#' || c === '{' || c === '}' || c === ';') break;
      value += c;
      advance();
    }
    if (value === '') fail(`无法识别的字符 ${JSON.stringify(ch)}`);
    if (KEYWORDS.has(value)) {
      push('keyword', value, startLine, startColumn);
    } else if (WORD.test(value)) {
      push('word', value, startLine, startColumn);
    } else {
      throw new RuleSyntaxError(`标识符不合法 ${JSON.stringify(value)}`, startLine, startColumn);
    }
  }
  tokens.push({ kind: 'eof', value: '', line, column });
  return tokens;
}

export function parseProgram(input) {
  const text = decodeSource(input);
  const tokens = tokenize(text);
  let cursor = 0;

  const peek = (offset = 0) => tokens[Math.min(cursor + offset, tokens.length - 1)];
  const at = (kind, value) => {
    const token = peek();
    return token.kind === kind && (value === undefined || token.value === value);
  };
  const fail = (message, token = peek()) => {
    throw new RuleSyntaxError(message, token.line, token.column);
  };
  const next = () => {
    const token = peek();
    if (token.kind !== 'eof') cursor += 1;
    return token;
  };
  const skipSeparators = () => {
    while (at(';')) next();
  };
  const expect = (kind, what) => {
    const token = peek();
    if (token.kind !== kind) fail(`缺少 ${what}，实际是 ${describe(token)}`);
    return next();
  };
  const expectWord = what => {
    const token = peek();
    if (token.kind !== 'word') fail(`应为${what}，实际是 ${describe(token)}`);
    return next().value;
  };
  const expectKeyword = word => {
    const token = peek();
    if (token.kind !== 'keyword' || token.value !== word) {
      fail(`应为 ${word}，实际是 ${describe(token)}`);
    }
    return next();
  };

  skipSeparators();
  expectKeyword('panel');
  const nameToken = peek();
  const name = expectWord('面板名');
  expect('{', '{');
  const panel = {
    type: 'panel',
    name,
    line: nameToken.line,
    column: nameToken.column,
    groups: [],
    rules: []
  };
  while (!at('}')) {
    skipSeparators();
    if (at('}')) break;
    if (at('eof')) fail('面板未以 } 结束');
    if (at('keyword', 'group')) {
      panel.groups.push(parseGroup());
    } else if (at('keyword', 'back')) {
      if (panel.rules.some(r => r.type === 'back')) fail('面板只能声明一个 back 规则');
      panel.rules.push(parseBack());
    } else if (at('keyword', 'on')) {
      if (panel.rules.some(r => r.type === 'voice')) {
        fail('面板只能声明一个 on voice confirm bind focused 规则');
      }
      panel.rules.push(parseVoice());
    } else {
      fail(`面板内无法识别 ${describe(peek())}`);
    }
  }
  expect('}', '}');
  skipSeparators();
  if (!at('eof')) fail(`规程只能包含一个 panel，多余内容从 ${describe(peek())} 开始`);
  if (panel.groups.length === 0) fail(`面板 ${name} 没有任何分组`, panel);
  if (!panel.rules.some(r => r.type === 'back')) {
    fail(`面板 ${name} 缺少 back returns to 退出声明`, panel);
  }
  if (!panel.rules.some(r => r.type === 'voice')) {
    fail(`面板 ${name} 缺少 on voice confirm bind focused 声明`, panel);
  }

  return { panel, panels: [panel], lineCount: text.split('\n').length };

  function parseGroup() {
    const start = next(); // group
    const name = expectWord('分组名');
    expectKeyword('when');
    const whenToken = peek();
    const when = expectWord('条件名');
    expect('{', '{');
    const group = {
      type: 'group',
      name,
      when,
      line: start.line,
      column: start.column,
      whenLine: whenToken.line,
      whenColumn: whenToken.column,
      items: [],
      groups: [],
      rules: []
    };
    while (!at('}')) {
      skipSeparators();
      if (at('}')) break;
      if (at('eof')) fail('分组未以 } 结束');
      if (at('keyword', 'item')) {
        group.items.push(parseItem());
      } else if (at('keyword', 'group')) {
        group.groups.push(parseGroup());
      } else if (at('keyword', 'back')) {
        if (group.rules.some(r => r.type === 'back')) {
          fail(`分组 ${group.name} 只能声明一个 back 规则`);
        }
        group.rules.push(parseBack());
      } else {
        fail(`分组内无法识别 ${describe(peek())}`);
      }
    }
    expect('}', '}');
    if (group.items.length === 0 && group.groups.length === 0) {
      fail(`分组 ${group.name} 没有任何可聚焦条目`, start);
    }
    const seen = new Set();
    for (const item of group.items) {
      if (seen.has(item.name)) fail(`分组 ${group.name} 中条目 ${item.name} 重复`, item);
      seen.add(item.name);
    }
    for (const child of group.groups) {
      if (seen.has(child.name)) fail(`分组 ${group.name} 中 ${child.name} 与条目重名`, child);
      seen.add(child.name);
    }
    return group;
  }

  function parseItem() {
    const start = next(); // item
    const name = expectWord('条目名');
    skipSeparators();
    const item = {
      type: 'item',
      name,
      line: start.line,
      column: start.column,
      when: null,
      whenLine: 0,
      whenColumn: 0,
      requiresConfirm: null,
      offer: null,
      keywordLine: 0,
      keywordColumn: 0
    };
    if (at('keyword', 'when')) {
      next();
      const token = peek();
      item.when = expectWord('条目出现条件');
      item.whenLine = token.line;
      item.whenColumn = token.column;
      skipSeparators();
    }
    if (!at('keyword', 'confirm') && !at('keyword', 'instant')) {
      fail(`条目 ${name} 需要紧随其后的 confirm 或 instant 声明操作意图`, start);
    }
    const keyword = next();
    item.requiresConfirm = keyword.value === 'confirm';
    item.keywordLine = keyword.line;
    item.keywordColumn = keyword.column;
    item.offer = expectWord(item.requiresConfirm ? '确认操作意图' : '快捷操作意图');
    skipSeparators();
    if (at('keyword', 'confirm') || at('keyword', 'instant')) {
      fail(`条目 ${name} 只能声明一个 confirm 或 instant`, peek());
    }
    return item;
  }

  function parseBack() {
    const start = next(); // back
    expectKeyword('returns');
    expectKeyword('to');
    const target = expectWord('返回目标');
    return { type: 'back', target, line: start.line, column: start.column };
  }

  function parseVoice() {
    const start = next(); // on
    expectKeyword('voice');
    expectKeyword('confirm');
    expectKeyword('bind');
    expectKeyword('focused');
    return { type: 'voice', line: start.line, column: start.column };
  }
}

function describe(token) {
  if (token.kind === 'eof') return '文件结尾';
  return `${JSON.stringify(token.value)}`;
}
