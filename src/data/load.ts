import { readFileSync } from 'node:fs';
import type { Dataset } from '../plan/types.ts';
import { DATA_PATH } from './generate.ts';

let cached: Dataset | undefined;

/** Load the committed dataset (data/fy2027.json). Regenerate with `npm run gen`. */
export function loadDataset(path = DATA_PATH): Dataset {
  if (!cached || path !== DATA_PATH) {
    const ds = JSON.parse(readFileSync(path, 'utf8')) as Dataset;
    if (path !== DATA_PATH) return ds;
    cached = ds;
  }
  return cached;
}
