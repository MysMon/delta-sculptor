import { PatchError, PatchErrorCode } from './errors.js';
import {
  JsonPatch,
  BatchAddOperation,
  BatchRemoveOperation,
  ArrayOperation,
} from './types.js';
import { deepEqual, validateArrayIndex } from './utils.js';

function buildArrayPath(basePath: string, index: number | string): string {
  return basePath === '' ? `/${index}` : `${basePath}/${index}`;
}

interface JsonPatchOptions {
  basePath: string;
}

export function toJsonPatch(
  operations: ArrayOperation[],
  options: JsonPatchOptions = { basePath: '' }
): JsonPatch {
  const basePath = options.basePath;
  return operations.map(op => {
    const path = buildArrayPath(basePath, op.index);

    switch (op.type) {
      case 'add':
        return {
          op: 'add',
          path,
          value: op.value,
        };
      case 'remove':
        if (op.count && op.count > 1) {
          return {
            op: 'remove',
            path,
            count: op.count,
          };
        }
        return {
          op: 'remove',
          path,
        };
      case 'move':
        if (op.from === undefined) {
          throw new PatchError(
            PatchErrorCode.MISSING_REQUIRED_FIELD,
            'From path is required for move operation'
          );
        }
        const fromPath = buildArrayPath(basePath, op.from);
        return {
          op: 'move',
          path,
          from: fromPath,
        };
      default:
        throw new PatchError(
          PatchErrorCode.INVALID_OPERATION,
          `Unknown operation type: ${(op as any).type}`
        );
    }
  });
}

/**
 * Validates array indices in patch operations
 */
export { validateArrayIndex };

/**
 * Generates array operations that transform the source array into the
 * target array.
 *
 * The operations are constructed against a live simulation of the array,
 * so each operation's indices are valid at its own point in the sequence
 * (applying the returned operations one by one reproduces `newArr`
 * exactly, including with duplicate and object-valued elements).
 *
 * When `detectMove` is true, elements that exist in both arrays are
 * repositioned with 'move' operations instead of remove/add pairs.
 */
export function generateArrayOperations(
  oldArr: unknown[],
  newArr: unknown[],
  detectMove = true
): ArrayOperation[] {
  const operations: ArrayOperation[] = [];
  const sim = [...oldArr];

  // Fix up positions left to right: after step p, sim[0..p] equals
  // newArr[0..p].
  for (let p = 0; p < newArr.length; p++) {
    if (p < sim.length && deepEqual(sim[p], newArr[p])) {
      continue;
    }

    // Look for the needed value later in the working array
    let q = -1;
    if (detectMove) {
      for (let k = p + 1; k < sim.length; k++) {
        if (deepEqual(sim[k], newArr[p])) {
          q = k;
          break;
        }
      }
    }

    if (q !== -1) {
      operations.push({ type: 'move', from: q, index: p });
      const [moved] = sim.splice(q, 1);
      sim.splice(p, 0, moved);
    } else {
      operations.push({ type: 'add', index: p, value: newArr[p] });
      sim.splice(p, 0, newArr[p]);
    }
  }

  // Everything beyond the target length is surplus
  while (sim.length > newArr.length) {
    operations.push({ type: 'remove', index: newArr.length, count: 1 });
    sim.splice(newArr.length, 1);
  }

  // The simulation should equal the target by construction; if it ever
  // does not, fall back to a full rewrite, which is always correct.
  if (!deepEqual(sim, newArr)) {
    const fallback: ArrayOperation[] = [];
    for (let i = oldArr.length - 1; i >= 0; i--) {
      fallback.push({ type: 'remove', index: i, count: 1 });
    }
    newArr.forEach((value, i) => {
      fallback.push({ type: 'add', index: i, value });
    });
    return fallback;
  }

  return operations;
}

/**
 * Optimizes array operations by converting remove/add pairs with equal
 * values into moves. Operates on operation lists where removes carry
 * their removed value.
 */
export function optimizeArrayOperations(
  operations: ArrayOperation[]
): ArrayOperation[] {
  const optimized: ArrayOperation[] = [];
  let i = 0;

  while (i < operations.length) {
    const current = operations[i];

    // Look ahead for potential move operations
    if (current.type === 'remove' && i + 1 < operations.length) {
      let foundMove = false;

      // Search for a matching add operation within a reasonable window.
      // A remove without a recorded value must never match an add of
      // undefined — that pairing would fabricate a bogus move.
      for (let j = i + 1; j < Math.min(i + 5, operations.length); j++) {
        const addOp = operations[j];
        if (
          addOp.type === 'add' &&
          current.value !== undefined &&
          deepEqual(current.value, addOp.value)
        ) {
          // Found a matching add - convert to move
          optimized.push({
            type: 'move',
            index: addOp.index,
            from: current.index,
            value: addOp.value,
          });

          // Mark both operations as processed
          operations.splice(j, 1); // Remove the add operation
          foundMove = true;
          break;
        }
      }

      if (foundMove) {
        i++;
        continue;
      }
    }

    optimized.push(current);
    i++;
  }

  return optimized;
}

export type BatchedOperation = BatchAddOperation | BatchRemoveOperation;

/**
 * Converts a sequence of array operations into JSON Patch operations,
 * merging runs of adjacent adds/removes into batch operations.
 *
 * Batch operations are a delta-sculptor extension to RFC 6902: batch adds
 * carry `count === value.length`, batch removes carry `count`. See README.
 */
export function batchArrayOperations(
  operations: ArrayOperation[],
  maxBatchSize: number = 100
): JsonPatch {
  const result: JsonPatch = [];
  let i = 0;

  while (i < operations.length) {
    const current = operations[i];

    if (current.type === 'add') {
      // Collect consecutive adds at consecutive indices
      const values = [current.value];
      let j = i + 1;

      while (
        j < operations.length &&
        operations[j].type === 'add' &&
        operations[j].index === current.index + values.length &&
        values.length < maxBatchSize
      ) {
        values.push(operations[j].value);
        j++;
      }

      if (values.length > 1) {
        result.push({
          op: 'add',
          path: `/${current.index}`, // Path is the starting index
          value: values, // Value is the array of items to add
          count: values.length, // Marks this as a batch insert
        });
      } else {
        result.push({
          op: 'add',
          path: `/${current.index}`,
          value: values[0],
        });
      }

      i = j;
      continue;
    }

    if (current.type === 'remove') {
      // Collect consecutive removes: either repeated removes at the same
      // index (each shifting the next element into place) or removes at
      // descending indices.
      let count = current.count || 1;
      let descendingIndex = current.index;
      let pattern: 'same' | 'desc' | null = null;
      let j = i + 1;

      while (j < operations.length && count < maxBatchSize) {
        const next = operations[j];
        if (next.type !== 'remove') break;

        if (
          (pattern === null || pattern === 'same') &&
          next.index === current.index
        ) {
          pattern = 'same';
        } else if (
          (pattern === null || pattern === 'desc') &&
          next.index === descendingIndex - 1
        ) {
          pattern = 'desc';
          descendingIndex = next.index;
        } else {
          break;
        }
        count += next.count || 1;
        j++;
      }

      const startIndex = pattern === 'desc' ? descendingIndex : current.index;
      result.push({
        op: 'remove',
        path: `/${startIndex}`,
        ...(count > 1 ? { count } : {}),
      });

      i = j;
      continue;
    }

    if (current.type === 'move') {
      result.push({
        op: 'move',
        path: `/${current.index}`,
        from: `/${current.from}`,
      });
      i++;
      continue;
    }

    i++;
  }

  return result;
}

/**
 * Optimizes JSON Patch operations by detecting moves
 */
export function optimizeJsonPatch(patch: JsonPatch): JsonPatch {
  const arrayOps = convertJsonPatchToArrayOps(patch);
  const optimizedOps = optimizeArrayOperations(arrayOps);
  return toJsonPatch(optimizedOps, { basePath: '' });
}

function getIndexFromPath(path: string): number {
  const lastSlashIndex = path.lastIndexOf('/');
  const indexStr = path.slice(lastSlashIndex + 1);
  return parseInt(indexStr, 10);
}

function convertJsonPatchToArrayOps(patch: JsonPatch): ArrayOperation[] {
  const result: ArrayOperation[] = [];

  for (const op of patch) {
    const index = getIndexFromPath(op.path);

    switch (op.op) {
      case 'add':
        result.push({
          type: 'add',
          index,
          value: op.value,
        });
        break;
      case 'remove':
        result.push({
          type: 'remove',
          index,
          count: (op as BatchRemoveOperation).count || 1,
        });
        break;
      case 'move':
        if (!op.from) {
          throw new PatchError(
            PatchErrorCode.MISSING_REQUIRED_FIELD,
            'From path is required for move operation'
          );
        }
        const fromIndex = getIndexFromPath(op.from);
        result.push({
          type: 'move',
          index,
          from: fromIndex,
          value: undefined,
        });
        break;
      default:
        result.push({
          type: 'add',
          index,
          value: 'value' in op ? op.value : undefined,
        });
        break;
    }
  }

  return result;
}

/**
 * Gets array path information from a JSON Pointer path
 */
export function getArrayPath(
  path: string
): { basePath: string; index: string } | null {
  const match = /^(.*?)\/(-|\d+)$/.exec(path);
  if (!match) return null;

  return {
    basePath: match[1],
    index: match[2],
  };
}

/**
 * Gets the base path for an array and its index
 */
export function getArrayBasePath(path: string): string {
  const lastSlash = path.lastIndexOf('/');
  return lastSlash >= 0 ? path.slice(0, lastSlash) : '';
}

/**
 * Checks if a path refers to an array element
 */
export function isArrayPath(path: string): boolean {
  const lastSegment = path.split('/').pop();
  return lastSegment === '-' || /^\d+$/.test(lastSegment ?? '');
}

/**
 * Splits batched (extension) array operations into individual
 * RFC 6902-compliant operations. Standard operations pass through
 * unchanged; a plain 'add' whose value happens to be an array is NOT
 * expanded (only batch adds marked with 'count' are).
 */
export function expandArrayOperations(patch: JsonPatch): JsonPatch {
  const expanded: JsonPatch = [];

  for (const op of patch) {
    if (op.op === 'remove' && typeof op.count === 'number' && op.count > 1) {
      // Expand batch remove into individual removes
      const arrayPath = getArrayPath(op.path);
      if (!arrayPath) {
        expanded.push(op);
        continue;
      }

      const { basePath, index } = arrayPath;
      const startIndex = parseInt(index, 10);

      for (let i = 0; i < op.count; i++) {
        expanded.push({
          op: 'remove',
          path: `${basePath}/${startIndex}`,
        });
      }
    } else if (
      op.op === 'add' &&
      typeof op.count === 'number' &&
      Array.isArray(op.value)
    ) {
      // Expand batch add into individual adds
      const arrayPath = getArrayPath(op.path);
      if (!arrayPath) {
        expanded.push(op);
        continue;
      }

      const { basePath, index } = arrayPath;
      if (index === '-') {
        // Sequential appends preserve order
        for (const item of op.value) {
          expanded.push({ op: 'add', path: `${basePath}/-`, value: item });
        }
      } else {
        const startIndex = parseInt(index, 10);
        op.value.forEach((item, i) => {
          expanded.push({
            op: 'add',
            path: `${basePath}/${startIndex + i}`,
            value: item,
          });
        });
      }
    } else if (op.op === 'remove' && typeof op.count === 'number') {
      // count === 1: equivalent to a standard remove
      expanded.push({ op: 'remove', path: op.path });
    } else {
      expanded.push(op);
    }
  }

  return expanded;
}

export type { ArrayOperation };
