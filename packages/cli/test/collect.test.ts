import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UsageError } from '../src/args';
import { collectIacFiles } from '../src/collect';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'opsdraw-collect-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (p: string, text: string | Buffer) => {
  mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
  writeFileSync(path.join(dir, p), text);
};

describe('collectIacFiles', () => {
  it('reads named files and files found in directories, sorted', async () => {
    write('infra/b.tf', 'resource "aws_vpc" "b" {}\n');
    write('infra/a.tf', 'resource "aws_vpc" "a" {}\n');
    write('infra/notes.txt', 'not iac\n');
    write('one.yaml', 'kind: Service\n');
    const files = await collectIacFiles(['infra', 'one.yaml'], { cwd: dir });
    expect(files).toEqual([
      { path: 'infra/a.tf', content: 'resource "aws_vpc" "a" {}\n' },
      { path: 'infra/b.tf', content: 'resource "aws_vpc" "b" {}\n' },
      { path: 'one.yaml', content: 'kind: Service\n' },
    ]);
  });

  it('rejects files larger than 5 MB', async () => {
    write('big.tf', Buffer.alloc(5 * 1024 * 1024 + 1, 0x20));
    await expect(collectIacFiles(['big.tf'], { cwd: dir })).rejects.toThrow(
      'big.tf is larger than 5 MB',
    );
  });

  it('reports a missing source as a usage error', async () => {
    const result = collectIacFiles(['nowhere'], { cwd: dir });
    await expect(result).rejects.toBeInstanceOf(UsageError);
    await expect(collectIacFiles(['nowhere'], { cwd: dir })).rejects.toThrow(
      'Source "nowhere" not found',
    );
  });
});
