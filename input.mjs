// 最小读取入口：读取交换目录并核对原始字节。
// 完整校验逻辑在 src/manifest.mjs；这里保留稳定的 { source, records } 形状。
import { readExchange } from './src/manifest.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function readInput(folder = 'fixtures') {
  const { source, records } = await readExchange(folder);
  return { source, records };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const input = await readInput(process.argv[2]);
  console.log(JSON.stringify({ bytes: input.source.length, fields: Object.keys(input.records).sort() }));
}
