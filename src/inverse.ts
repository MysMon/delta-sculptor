import { expandArrayOperations } from './array-utils.js';
import { PatchError } from './errors.js';
import { applyOperation, restoreContents } from './patch.js';
import {
  JsonPatch,
  JsonPatchOperation,
  BatchRemoveOperation,
} from './types.js';
import { buildPointer, parsePointer } from './utils.js';
import { deepClone, validatePatch } from './validate.js';

/**
 * Resolves the parent container of `path` in `target`, or undefined when
 * any intermediate segment is missing.
 */
function resolveParentLoose(target: any, segments: string[]): any {
  let current = target;
  for (let i = 0; i < segments.length - 1; i++) {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    current = current[segments[i]];
  }
  return current;
}

/**
 * Normalizes array paths by converting a trailing '-' to the actual
 * end-of-array index (handles escaped segments correctly).
 */
function normalizeArrayPath(target: any, path: string): string {
  const segments = parsePointer(path);
  if (segments.length === 0 || segments[segments.length - 1] !== '-') {
    return path;
  }
  const parent = resolveParentLoose(target, segments);
  if (Array.isArray(parent)) {
    segments[segments.length - 1] = String(parent.length);
    return buildPointer(segments);
  }
  return path;
}

export interface InverseOptions {
  batchArrayOps?: boolean;
  validate?: boolean;
  checkCircular?: boolean;
  maxDepth?: number;
  /**
   * Whether to validate the generated inverse patch before returning
   */
  validateInverse?: boolean;
}

const defaultOptions: Required<InverseOptions> = {
  batchArrayOps: true,
  validate: true,
  checkCircular: true,
  maxDepth: 100,
  validateInverse: false,
};

/**
 * Generates the inverse operation(s) for a single patch operation.
 * `currentState` must be the document state BEFORE the operation applies.
 */
function generateInverseOperation(
  currentState: any,
  operation: JsonPatchOperation
): JsonPatchOperation | JsonPatchOperation[] | null {
  switch (operation.op) {
    case 'add': {
      const normalizedPath = normalizeArrayPath(currentState, operation.path);
      const segments = parsePointer(normalizedPath);

      // Adding to the root replaces the whole document
      if (segments.length === 0) {
        return { op: 'replace', path: '', value: deepClone(currentState) };
      }

      const parent = resolveParentLoose(currentState, segments);
      const lastSegment = segments[segments.length - 1];

      if (Array.isArray(parent)) {
        if (operation.count !== undefined && Array.isArray(operation.value)) {
          // Batch insert: remove the same number of elements
          return {
            op: 'remove',
            path: normalizedPath,
            count: operation.value.length,
          };
        }
        return { op: 'remove', path: normalizedPath };
      }

      // Object member: RFC 6902 'add' on an existing member replaces it,
      // so the inverse must restore the previous value
      if (
        parent !== null &&
        typeof parent === 'object' &&
        Object.prototype.hasOwnProperty.call(parent, lastSegment)
      ) {
        return {
          op: 'replace',
          path: normalizedPath,
          value: deepClone(parent[lastSegment]),
        };
      }
      return { op: 'remove', path: normalizedPath };
    }
    case 'remove': {
      const normalizedPath = normalizeArrayPath(currentState, operation.path);
      const segments = parsePointer(normalizedPath);
      if (segments.length === 0) {
        throw PatchError.rootOperationError('remove');
      }
      const parent = resolveParentLoose(currentState, segments);
      const lastSegment = segments[segments.length - 1];

      if (Array.isArray(parent)) {
        const index = parseInt(lastSegment, 10);
        const count = (operation as BatchRemoveOperation).count || 1;
        if (isNaN(index) || index < 0 || index + count > parent.length) {
          throw PatchError.pathNotFound(normalizedPath);
        }
        const values = deepClone(parent.slice(index, index + count));

        if (count > 1) {
          return {
            op: 'add',
            path: normalizedPath,
            value: values,
            count: values.length,
          };
        }
        return { op: 'add', path: normalizedPath, value: values[0] };
      }

      if (
        parent === null ||
        typeof parent !== 'object' ||
        !Object.prototype.hasOwnProperty.call(parent, lastSegment)
      ) {
        throw PatchError.pathNotFound(normalizedPath);
      }
      return {
        op: 'add',
        path: normalizedPath,
        value: deepClone(parent[lastSegment]),
      };
    }
    case 'replace': {
      const normalizedPath = normalizeArrayPath(currentState, operation.path);
      const segments = parsePointer(normalizedPath);
      if (segments.length === 0) {
        return { op: 'replace', path: '', value: deepClone(currentState) };
      }
      const parent = resolveParentLoose(currentState, segments);
      const lastSegment = segments[segments.length - 1];
      if (
        parent === null ||
        typeof parent !== 'object' ||
        (!Array.isArray(parent) &&
          !Object.prototype.hasOwnProperty.call(parent, lastSegment))
      ) {
        throw PatchError.pathNotFound(normalizedPath);
      }
      const oldValue = Array.isArray(parent)
        ? parent[parseInt(lastSegment, 10)]
        : parent[lastSegment];
      if (oldValue === undefined) {
        throw PatchError.pathNotFound(normalizedPath);
      }
      return {
        op: 'replace',
        path: normalizedPath,
        value: deepClone(oldValue),
      };
    }
    case 'move': {
      if (typeof operation.from !== 'string') {
        throw PatchError.missingField('move', 'from');
      }
      if (operation.from === operation.path) {
        return null; // Moving onto itself is a no-op
      }
      const fromPath = normalizeArrayPath(currentState, operation.from);
      let toPath = normalizeArrayPath(currentState, operation.path);

      // A move first removes the value, then inserts it. When both paths
      // point into the SAME array and the destination is '-', the array
      // has already shrunk by one at insert time, so the element lands at
      // length - 1, not length.
      const pathSegs = parsePointer(operation.path);
      if (pathSegs[pathSegs.length - 1] === '-') {
        const fromSegs = parsePointer(operation.from);
        const sameParent =
          fromSegs.length === pathSegs.length &&
          fromSegs.slice(0, -1).every((seg, i) => seg === pathSegs[i]);
        if (sameParent) {
          const toSegs = parsePointer(toPath);
          const landing = parseInt(toSegs[toSegs.length - 1], 10) - 1;
          toSegs[toSegs.length - 1] = String(landing);
          toPath = buildPointer(toSegs);
        }
      }
      const inverseMove: JsonPatchOperation = {
        op: 'move',
        path: fromPath,
        from: toPath,
      };

      // Moving onto an existing object member overwrites it; the inverse
      // must restore the overwritten value after moving back
      const toSegments = parsePointer(toPath);
      if (toSegments.length > 0) {
        const destParent = resolveParentLoose(currentState, toSegments);
        const destKey = toSegments[toSegments.length - 1];
        if (
          destParent !== null &&
          typeof destParent === 'object' &&
          !Array.isArray(destParent) &&
          Object.prototype.hasOwnProperty.call(destParent, destKey)
        ) {
          return [
            inverseMove,
            {
              op: 'add',
              path: toPath,
              value: deepClone(destParent[destKey]),
            },
          ];
        }
      }
      return inverseMove;
    }
    case 'copy': {
      if (typeof operation.from !== 'string') {
        throw PatchError.missingField('copy', 'from');
      }
      // A copy adds a value at `path`; invert it like an add
      return generateInverseOperation(currentState, {
        op: 'add',
        path: operation.path,
        value: undefined,
      });
    }
    case 'test':
      return null; // No inverse needed
    default:
      throw PatchError.invalidOperation(String(operation.op));
  }
}

/**
 * Creates an inverse patch that will undo the effects of the original
 * patch. `originalState` is not modified.
 */
export function createInversePatch(
  originalState: any,
  patch: JsonPatch,
  options: InverseOptions = {}
): JsonPatch {
  const { batchArrayOps = true, validateInverse = false } = options;
  const inverse: JsonPatch = [];

  if (!Array.isArray(patch)) {
    throw PatchError.invalidPatch('Patch must be an array of operations');
  }

  // Apply the patch to a working copy, capturing each operation's inverse
  // (relative to the state just before that operation) as we go. The
  // inverse patch is the reversed sequence of those inverses.
  const workingState = deepClone(originalState);

  for (const operation of patch) {
    const inverseOp = generateInverseOperation(workingState, operation);
    if (inverseOp) {
      if (Array.isArray(inverseOp)) {
        inverse.unshift(...inverseOp);
      } else {
        inverse.unshift(inverseOp);
      }
    }

    applyOperation(workingState, operation, { validate: false });
  }

  let result = inverse;
  if (batchArrayOps) {
    mergeAdjacentArrayOperations(result);
  } else {
    // Expand any batch (extension) operations into plain RFC 6902 ones
    result = expandArrayOperations(result);
  }

  if (validateInverse) {
    validatePatch(result);
  }

  return result;
}

function isArrayIndexSegment(segment: string | undefined): boolean {
  return segment !== undefined && /^\d+$/.test(segment);
}

function parentPathOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}

function lastSegmentOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * Merges adjacent batchable array operations in place (batch extension).
 */
function mergeAdjacentArrayOperations(patch: JsonPatch): void {
  for (let i = patch.length - 1; i > 0; i--) {
    const current = patch[i];
    const prev = patch[i - 1];

    if (current.op === 'remove' && prev.op === 'remove') {
      // Repeated removes at the same array index collapse into one
      if (
        current.path === prev.path &&
        isArrayIndexSegment(lastSegmentOf(current.path))
      ) {
        const currentCount = current.count || 1;
        const prevCount = prev.count || 1;
        prev.count = prevCount + currentCount;
        patch.splice(i, 1);
      }
      continue;
    }

    if (current.op === 'add' && prev.op === 'add') {
      const currentParent = parentPathOf(current.path);
      const prevParent = parentPathOf(prev.path);
      const currentSeg = lastSegmentOf(current.path);
      const prevSeg = lastSegmentOf(prev.path);
      if (
        currentParent !== prevParent ||
        !isArrayIndexSegment(currentSeg) ||
        !isArrayIndexSegment(prevSeg)
      ) {
        continue;
      }

      const prevValues =
        prev.count !== undefined && Array.isArray(prev.value)
          ? prev.value
          : [prev.value];
      const currentValues =
        current.count !== undefined && Array.isArray(current.value)
          ? current.value
          : [current.value];

      // Merge when `current` continues directly after everything `prev`
      // inserts
      if (
        parseInt(currentSeg, 10) ===
        parseInt(prevSeg, 10) + prevValues.length
      ) {
        prev.value = [...prevValues, ...currentValues];
        prev.count = prevValues.length + currentValues.length;
        patch.splice(i, 1);
      }
    }
  }
}

/**
 * Applies a patch and returns its inverse patch. On failure the target
 * is restored to its original state before the error is rethrown.
 */
export function applyPatchWithInverse(
  target: any,
  patch: JsonPatch,
  options: InverseOptions = {}
): JsonPatch {
  const opts = { ...defaultOptions, ...options };
  const original = deepClone(target);
  const inversePatch = createInversePatch(target, patch, opts);

  try {
    for (const op of patch) {
      applyOperation(target, op, opts);
    }
  } catch (error) {
    restoreContents(target, original);
    throw error;
  }

  return inversePatch;
}
