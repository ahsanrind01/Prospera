import fs from 'node:fs';
import path from 'node:path';
import { logger } from './logger';

type CacheRecord = { expiresAt: number; value: unknown };
type CacheFile = { schemaVersion: 1; records: Record<string, CacheRecord> };

const cacheFile = path.join(process.cwd(), 'data', 'persistent_cache.json');
const lockDir = `${cacheFile}.lock`;
const MAX_CACHE_BYTES = 5 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 2000;

function waitBriefly(): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}

function withCacheLock<T>(operation: () => T): T | null {
  let acquired = false;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      fs.mkdirSync(lockDir);
      acquired = true;
      break;
    } catch {
      try {
        const age = Date.now() - fs.statSync(lockDir).mtimeMs;
        if (age > 30_000) fs.rmSync(lockDir, { recursive: true, force: true });
      } catch { /* another writer may have released it */ }
      waitBriefly();
    }
  }
  if (!acquired) return null;
  try { return operation(); } finally { fs.rmSync(lockDir, { recursive: true, force: true }); }
}

function readCache(): CacheFile {
  try {
    if (!fs.existsSync(cacheFile)) return { schemaVersion: 1, records: {} };
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (parsed?.schemaVersion === 1 && parsed.records && typeof parsed.records === 'object') return parsed;
    // Ignore legacy/unversioned data rather than mixing old semantics with
    // current prompt and evidence contracts.
    return { schemaVersion: 1, records: {} };
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, '[Cache] Persistent cache read failed');
    return { schemaVersion: 1, records: {} };
  }
}

function writeCache(cache: CacheFile): void {
  try {
    const serialized = JSON.stringify(cache);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_CACHE_BYTES) return;
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const temporaryFile = `${cacheFile}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryFile, serialized, 'utf8');
    fs.renameSync(temporaryFile, cacheFile);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, '[Cache] Persistent cache write failed');
  }
}

export function getPersistentCache<T>(key: string): T | null {
  const cache = readCache();
  const record = cache.records[key];
  if (!record || record.expiresAt <= Date.now()) {
    if (record) {
      delete cache.records[key];
      withCacheLock(() => writeCache(cache));
    }
    return null;
  }
  return structuredClone(record.value) as T;
}

export function setPersistentCache<T>(key: string, value: T, ttlMs: number): void {
  withCacheLock(() => {
    const cache = readCache();
    const now = Date.now();
    for (const [entryKey, record] of Object.entries(cache.records)) {
      if (record.expiresAt <= now) delete cache.records[entryKey];
    }
    cache.records[key] = { expiresAt: now + Math.max(60_000, ttlMs), value: structuredClone(value) };
    const entries = Object.entries(cache.records);
    if (entries.length > MAX_CACHE_ENTRIES) {
      entries.sort((a, b) => a[1].expiresAt - b[1].expiresAt);
      for (const [entryKey] of entries.slice(0, entries.length - MAX_CACHE_ENTRIES)) delete cache.records[entryKey];
    }
    writeCache(cache);
  });
}
