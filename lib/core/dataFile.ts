import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let testFolder: string | undefined;

/**
 * The path of a small file that the app keeps between two starts. Tests get a
 * folder of their own, so a test run never uses up the real monthly credits.
 */
export function dataFile(name: string): string {
  if (process.env.NODE_ENV === 'test') return path.join(testFolder ??= fs.mkdtempSync(path.join(os.tmpdir(), 'prospera-test-')), name);
  const folder = path.join(process.cwd(), 'data');
  fs.mkdirSync(folder, { recursive: true });
  return path.join(folder, name);
}
