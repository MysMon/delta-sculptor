import {
  generateArrayOperations,
  batchArrayOperations,
  toJsonPatch,
} from './array-utils.js';
import { PatchError } from './errors.js';
import { canUseLCS } from './lcs.js';
import type { JsonPatch } from './types.js';
import { detectCircular, deepEqual } from './validate.js';

interface DiffArrayOptions {
  checkCircular?: boolean;
  maxBatchSize?: number;
  batchArrayOps?: boolean;
  basePath?: string;
  detectMove?: boolean;
  maxDepth?: number;
  currentDepth?: number;
}

/**
 * Returns true when the two equal-length arrays differ only "in place":
 * no differing element of one array deep-equals an element elsewhere in
 * the other, so move detection cannot help and a positional diff (which
 * can recurse into changed elements) produces the best patch.
 */
function isInPlaceChange(oldArr: any[], newArr: any[]): boolean {
  if (oldArr.length !== newArr.length) {
    return false;
  }
  for (let i = 0; i < oldArr.length; i++) {
    if (deepEqual(oldArr[i], newArr[i])) {
      continue;
    }
    for (let k = 0; k < oldArr.length; k++) {
      if (k !== i && deepEqual(newArr[i], oldArr[k])) {
        return false;
      }
      if (k !== i && deepEqual(oldArr[i], newArr[k])) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Generate a diff for arrays with move detection.
 *
 * Operation indices are sequentially consistent: each operation's indices
 * are correct at its own position in the patch, so applying the patch
 * operation by operation reproduces the target array exactly.
 */
export function diffArrayWithLCS(
  oldArr: any[],
  newArr: any[],
  params: DiffArrayOptions = {},
  recursiveDiffFn?: (oldItem: any, newItem: any, itemPath: string) => JsonPatch
): JsonPatch {
  const {
    checkCircular = true,
    maxBatchSize = 100,
    batchArrayOps = false,
    basePath = '',
  } = params;

  // Check for circular references in new array
  if (checkCircular && detectCircular(newArr)) {
    throw PatchError.circularReference(basePath);
  }

  if (deepEqual(oldArr, newArr)) {
    return [];
  }

  // Very large array pairs skip move detection entirely to bound memory;
  // positional changes (no reordering involved) diff better element by
  // element, which also allows recursing into changed objects.
  if (!canUseLCS(oldArr, newArr) || isInPlaceChange(oldArr, newArr)) {
    return diffArraySimple(
      oldArr,
      newArr,
      { basePath, batchArrayOps, maxBatchSize },
      recursiveDiffFn
    );
  }

  const operations = generateArrayOperations(oldArr, newArr, true);

  let patch: JsonPatch;
  if (batchArrayOps) {
    patch = batchArrayOperations(operations, maxBatchSize);
  } else {
    patch = toJsonPatch(operations, { basePath: '' });
  }

  // Add base path to all operations
  if (basePath === '') {
    return patch;
  }
  return patch.map(op => ({
    ...op,
    path: basePath + op.path,
    ...(op.from !== undefined ? { from: basePath + op.from } : {}),
  }));
}

/**
 * Simple positional array diffing without move detection.
 */
export function diffArraySimple(
  oldArr: any[],
  newArr: any[],
  params: {
    basePath?: string;
    batchArrayOps?: boolean;
    maxBatchSize?: number;
  } = {},
  recursiveDiffFn?: (oldItem: any, newItem: any, itemPath: string) => JsonPatch
): JsonPatch {
  const { basePath = '', batchArrayOps = false, maxBatchSize = 100 } = params;
  const patch: JsonPatch = [];
  const oldLen = oldArr.length;
  const newLen = newArr.length;
  const minLen = Math.min(oldLen, newLen);

  const canRecurse = (a: any, b: any): boolean =>
    recursiveDiffFn !== undefined &&
    typeof a === 'object' &&
    a !== null &&
    typeof b === 'object' &&
    b !== null &&
    !Array.isArray(a) &&
    !Array.isArray(b);

  if (batchArrayOps) {
    for (let i = 0; i < minLen; i++) {
      if (deepEqual(oldArr[i], newArr[i])) {
        continue;
      }

      const currentPath = `${basePath}/${i}`;
      if (canRecurse(oldArr[i], newArr[i])) {
        patch.push(...recursiveDiffFn!(oldArr[i], newArr[i], currentPath));
        continue;
      }

      // Find the end of the differing block
      let j = i;
      while (j < minLen) {
        if (deepEqual(oldArr[j], newArr[j])) {
          break; // End of block if elements are equal
        }
        if (canRecurse(oldArr[j], newArr[j])) {
          break; // End of block if an element needs recursive diffing
        }
        j++;
      }

      const diffBlockLength = j - i;
      if (diffBlockLength === 1) {
        patch.push({
          op: 'replace',
          path: `${basePath}/${i}`,
          value: newArr[i],
        });
      } else if (diffBlockLength > 1) {
        // Emit the block in chunks of at most maxBatchSize. Each chunk's
        // remove+add leaves the chunk's positions final, so the next
        // chunk starts right after it.
        for (let c = i; c < j; c += maxBatchSize) {
          const chunkEnd = Math.min(c + maxBatchSize, j);
          const chunkLength = chunkEnd - c;
          patch.push({
            op: 'remove',
            path: `${basePath}/${c}`,
            ...(chunkLength > 1 ? { count: chunkLength } : {}),
          });
          const valuesToAdd = newArr.slice(c, chunkEnd);
          if (valuesToAdd.length === 1) {
            patch.push({
              op: 'add',
              path: `${basePath}/${c}`,
              value: valuesToAdd[0],
            });
          } else {
            patch.push({
              op: 'add',
              path: `${basePath}/${c}`,
              value: valuesToAdd,
              count: valuesToAdd.length,
            });
          }
        }
      }
      i = j - 1; // Continue iteration after the processed block
    }

    // Handle trailing elements
    if (newLen > oldLen) {
      for (let c = oldLen; c < newLen; c += maxBatchSize) {
        const chunkEnd = Math.min(c + maxBatchSize, newLen);
        const addedValues = newArr.slice(c, chunkEnd);
        if (addedValues.length === 1) {
          patch.push({
            op: 'add',
            path: `${basePath}/${c}`,
            value: addedValues[0],
          });
        } else {
          patch.push({
            op: 'add',
            path: `${basePath}/${c}`,
            value: addedValues,
            count: addedValues.length,
          });
        }
      }
    } else if (oldLen > newLen) {
      // Repeated removes at the same index; chunked by maxBatchSize
      let remaining = oldLen - newLen;
      while (remaining > 0) {
        const chunk = Math.min(remaining, maxBatchSize);
        patch.push({
          op: 'remove',
          path: `${basePath}/${newLen}`,
          ...(chunk > 1 ? { count: chunk } : {}),
        });
        remaining -= chunk;
      }
    }
  } else {
    for (let i = 0; i < minLen; i++) {
      if (!deepEqual(oldArr[i], newArr[i])) {
        const currentPath = `${basePath}/${i}`;
        if (canRecurse(oldArr[i], newArr[i])) {
          patch.push(...recursiveDiffFn!(oldArr[i], newArr[i], currentPath));
        } else {
          patch.push({
            op: 'replace',
            path: currentPath,
            value: newArr[i],
          });
        }
      }
    }

    for (let i = minLen; i < newLen; i++) {
      patch.push({
        op: 'add',
        path: `${basePath}/${i}`,
        value: newArr[i],
      });
    }

    for (let i = oldLen - 1; i >= minLen; i--) {
      patch.push({
        op: 'remove',
        path: `${basePath}/${i}`,
      });
    }
  }
  return patch;
}
