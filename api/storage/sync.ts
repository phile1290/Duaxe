import fs from 'fs';
import os from 'os';
import path from 'path';

interface PersistentStorageDB {
  entries: Record<string, string>;
  updatedAt: string;
}

const TMP_DB_PATH = path.join(os.tmpdir(), 'knowledge_race_persistent_db.json');

let memoryEntries: Record<string, string> = {};

function loadDB(): PersistentStorageDB {
  try {
    if (fs.existsSync(TMP_DB_PATH)) {
      const raw = fs.readFileSync(TMP_DB_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as PersistentStorageDB;
      if (parsed && parsed.entries && typeof parsed.entries === 'object') {
        memoryEntries = { ...parsed.entries, ...memoryEntries };
      }
    }
  } catch {}
  return {
    entries: memoryEntries,
    updatedAt: new Date().toISOString(),
  };
}

function saveDB(entries: Record<string, string>): void {
  memoryEntries = entries;
  try {
    fs.writeFileSync(
      TMP_DB_PATH,
      JSON.stringify({ entries, updatedAt: new Date().toISOString() }, null, 2),
      'utf-8'
    );
  } catch {}
}

function isEffectivelyEmptyValue(val: string): boolean {
  const trimmed = (val || '').trim();
  return trimmed === '' || trimmed === '[]' || trimmed === '{}';
}

export default async function handler(req: any, res: any) {
  if (req.method === 'GET') {
    const db = loadDB();
    return res.status(200).json({
      success: true,
      entries: db.entries,
      updatedAt: db.updatedAt,
    });
  }

  if (req.method === 'POST') {
    const { entries = {}, deletedKeys = [], forceOverwriteKeys = [] } = req.body || {};
    const db = loadDB();
    const currentEntries = { ...db.entries };
    const forceSet = new Set<string>(Array.isArray(forceOverwriteKeys) ? forceOverwriteKeys : []);

    if (Array.isArray(deletedKeys)) {
      for (const k of deletedKeys) {
        if (typeof k === 'string') delete currentEntries[k];
      }
    }

    if (entries && typeof entries === 'object') {
      for (const [k, v] of Object.entries(entries)) {
        if (typeof k !== 'string' || typeof v !== 'string') continue;
        const existing = currentEntries[k];
        if (
          existing &&
          !isEffectivelyEmptyValue(existing) &&
          isEffectivelyEmptyValue(v) &&
          !forceSet.has(k)
        ) {
          continue;
        }
        currentEntries[k] = v;
      }
    }

    saveDB(currentEntries);
    return res.status(200).json({
      success: true,
      entries: currentEntries,
      updatedAt: new Date().toISOString(),
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
