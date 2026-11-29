#!/usr/bin/env node
// 重新计算 fixtures/ 中原始资料的 SHA-256 并写回清单。
// 资料内容由人核对后才会运行此脚本；运行它会改变交换约定中的字节指纹。
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const folder = resolve(process.argv[2] ?? 'fixtures');
const manifestPath = resolve(folder, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
for (const name of Object.keys(manifest)) {
  const bytes = await readFile(resolve(folder, name));
  manifest[name] = createHash('sha256').update(bytes).digest('hex');
}
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
