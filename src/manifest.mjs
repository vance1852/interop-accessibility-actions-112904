// 交换资料的读取与核对：清单登记原始字节的 SHA-256，读取时必须逐字节一致。
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';

export const REQUIRED_FILES = ['program.txt', 'records.json'];

export class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
  }
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function readExchange(folder = 'fixtures') {
  const root = resolve(folder);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  } catch (error) {
    throw new InputError(`无法读取清单 manifest.json：${error.message}`);
  }
  const files = {};
  for (const name of REQUIRED_FILES) {
    if (typeof manifest[name] !== 'string') {
      throw new InputError(`清单缺少 ${name} 的指纹`);
    }
    let bytes;
    try {
      bytes = await readFile(join(root, name));
    } catch (error) {
      throw new InputError(`无法读取资料 ${name}：${error.message}`);
    }
    if (sha256(bytes) !== manifest[name]) {
      throw new InputError(`资料原始字节与清单不符 ${name}`);
    }
    files[name] = bytes;
  }
  let records;
  try {
    records = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files['records.json']));
  } catch (error) {
    throw new InputError(`records.json 不是合法 JSON：${error.message}`);
  }
  return { source: files['program.txt'], records, folder: root };
}

export async function buildManifest(folder) {
  const root = resolve(folder);
  const manifest = {};
  for (const name of REQUIRED_FILES) {
    manifest[name] = sha256(await readFile(join(root, name)));
  }
  return manifest;
}
