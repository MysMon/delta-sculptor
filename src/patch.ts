import { PatchError, PatchErrorCode } from './errors.js';
import { JsonPatch, JsonPatchOperation } from './types.js';
import { parsePointer } from './utils.js';
import {
  validateJsonPointer,
  deepEqual,
  deepClone,
  detectCircular,
} from './validate.js';

export interface PatchOptions {
  /**
   * Validate the patch before applying
   * @default true
   */
  validate?: boolean;

  /**
   * Check for circular references
   * @default true
   */
  checkCircular?: boolean;

  /**
   * Maximum depth for recursive operations
   * @default 100
   */
  maxDepth?: number;
}

const defaultOptions: Required<PatchOptions> = {
  validate: true,
  checkCircular: true,
  maxDepth: 100,
};

/** RFC 6901: array indices are '0' or digits with no leading zero. */
const ARRAY_INDEX_RE = /^(0|[1-9]\d*)$/;

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isNonNullObject(value: any): value is Record<string, any> {
  return value !== null && typeof value === 'object';
}

/**
 * Assigns an own property, guarding against prototype pollution when the
 * key is '__proto__' (a plain assignment would write to the prototype).
 */
function setOwnProperty(obj: any, key: string, value: any): void {
  if (key === '__proto__') {
    Object.defineProperty(obj, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    obj[key] = value;
  }
}

interface ArrayIndexOptions {
  /** Allow '-' (append position) and index === length */
  insert?: boolean;
}

/**
 * Parses and bounds-checks an array index segment per RFC 6901/6902.
 */
function parseArrayIndex(
  arr: any[],
  segment: string,
  path: string,
  { insert = false }: ArrayIndexOptions = {}
): number {
  if (segment === '-') {
    if (insert) {
      return arr.length;
    }
    // For read/remove/replace, '-' refers to a nonexistent element
    throw PatchError.arrayIndexError(path, segment);
  }
  if (!ARRAY_INDEX_RE.test(segment)) {
    throw PatchError.arrayIndexError(path, segment);
  }
  const index = parseInt(segment, 10);
  const limit = insert ? arr.length : arr.length - 1;
  if (index > limit) {
    throw PatchError.arrayIndexError(path, segment);
  }
  return index;
}

/**
 * Resolves the parent container of the location `path` points to.
 * Every intermediate segment must exist (RFC 6902: it is an error if the
 * target location's parent does not exist).
 */
function resolveParent(target: any, segments: string[], path: string): any {
  let current = target;
  for (let i = 0; i < segments.length - 1; i++) {
    const segment = segments[i];
    if (Array.isArray(current)) {
      const index = parseArrayIndex(current, segment, path);
      current = current[index];
    } else if (isNonNullObject(current)) {
      if (!hasOwn(current, segment)) {
        throw PatchError.pathNotFound(path);
      }
      current = current[segment];
    } else {
      throw PatchError.pathNotFound(path);
    }
  }
  return current;
}

/**
 * Strictly resolves the value at `path`, throwing when any segment of the
 * path does not exist.
 */
function getStrictValue(target: any, path: string): any {
  const segments = parsePointer(path);
  let current = target;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      const index = parseArrayIndex(current, segment, path);
      current = current[index];
    } else if (isNonNullObject(current)) {
      if (!hasOwn(current, segment)) {
        throw PatchError.pathNotFound(path);
      }
      current = current[segment];
    } else {
      throw PatchError.pathNotFound(path);
    }
  }
  return current;
}

/**
 * Replaces the contents of the document root in place. Since the caller
 * holds a reference to `target`, the root's container type cannot change;
 * use applyPatchImmutable/tryApplyPatch for root type changes.
 */
function replaceRootContents(target: any, value: any): void {
  if (Array.isArray(target) && Array.isArray(value)) {
    target.length = 0;
    target.push(...value);
    return;
  }
  if (
    isNonNullObject(target) &&
    isNonNullObject(value) &&
    !Array.isArray(target) &&
    !Array.isArray(value)
  ) {
    for (const key of Object.keys(target)) {
      delete target[key];
    }
    for (const key of Object.keys(value)) {
      setOwnProperty(target, key, value[key]);
    }
    return;
  }
  throw new PatchError(
    PatchErrorCode.TYPE_MISMATCH,
    'Cannot replace the document root with a value of a different type in place. ' +
      'Use applyPatchImmutable or tryApplyPatch, which support root type changes.',
    ''
  );
}

function handleAddOperation(
  target: any,
  path: string,
  value: any,
  count?: number
): void {
  const segments = parsePointer(path);
  if (segments.length === 0) {
    replaceRootContents(target, value);
    return;
  }

  const parent = resolveParent(target, segments, path);
  const lastSegment = segments[segments.length - 1];

  if (Array.isArray(parent)) {
    const index = parseArrayIndex(parent, lastSegment, path, { insert: true });
    if (count !== undefined && Array.isArray(value)) {
      // Batch extension: splice the elements of `value` in
      parent.splice(index, 0, ...value);
    } else {
      // RFC 6902: the value (array or not) is inserted as one element
      parent.splice(index, 0, value);
    }
  } else if (isNonNullObject(parent)) {
    setOwnProperty(parent, lastSegment, value);
  } else {
    throw PatchError.typeMismatch(path, 'object or array', typeof parent);
  }
}

function handleRemoveOperation(target: any, path: string, count?: number): any {
  const segments = parsePointer(path);
  if (segments.length === 0) {
    throw PatchError.rootOperationError('remove');
  }

  const parent = resolveParent(target, segments, path);
  const lastSegment = segments[segments.length - 1];

  if (Array.isArray(parent)) {
    const index = parseArrayIndex(parent, lastSegment, path);
    const removeCount = count ?? 1;
    if (index + removeCount > parent.length) {
      throw PatchError.arrayIndexError(path, String(index + removeCount - 1));
    }
    const removed = parent.splice(index, removeCount);
    return removeCount === 1 ? removed[0] : removed;
  } else if (isNonNullObject(parent)) {
    if (!hasOwn(parent, lastSegment)) {
      throw PatchError.pathNotFound(path);
    }
    const removed = parent[lastSegment];
    delete parent[lastSegment];
    return removed;
  }
  throw PatchError.pathNotFound(path);
}

function handleReplaceOperation(target: any, path: string, value: any): any {
  const segments = parsePointer(path);
  if (segments.length === 0) {
    replaceRootContents(target, value);
    return undefined;
  }

  const parent = resolveParent(target, segments, path);
  const lastSegment = segments[segments.length - 1];

  if (Array.isArray(parent)) {
    const index = parseArrayIndex(parent, lastSegment, path);
    const old = parent[index];
    parent[index] = value;
    return old;
  } else if (isNonNullObject(parent)) {
    if (!hasOwn(parent, lastSegment)) {
      throw PatchError.pathNotFound(path);
    }
    const old = parent[lastSegment];
    setOwnProperty(parent, lastSegment, value);
    return old;
  }
  throw PatchError.pathNotFound(path);
}

function handleMoveOperation(target: any, path: string, from?: string): void {
  if (from === undefined) {
    throw PatchError.missingField('move', 'from');
  }
  validateJsonPointer(from);

  // RFC 6902: a location cannot be moved into one of its children
  if (path.startsWith(from + '/')) {
    throw new PatchError(
      PatchErrorCode.INVALID_OPERATION,
      `'move' operation: 'from' path cannot be a prefix of 'path'`
    );
  }

  if (from === path) {
    // Moving a value onto itself is a valid no-op
    getStrictValue(target, from);
    return;
  }

  const valueToMove = handleRemoveOperation(target, from);
  handleAddOperation(target, path, valueToMove);
}

function handleCopyOperation(target: any, path: string, from?: string): void {
  if (from === undefined) {
    throw PatchError.missingField('copy', 'from');
  }
  validateJsonPointer(from);
  const val = getStrictValue(target, from);
  handleAddOperation(target, path, deepClone(val));
}

function handleTestOperation(target: any, path: string, value: any): void {
  const currentVal = getStrictValue(target, path);
  if (!deepEqual(currentVal, value)) {
    throw PatchError.testFailed(path, value, currentVal);
  }
}

function validatePathDepth(path: string, maxDepth?: number): void {
  if (maxDepth === undefined) return;

  const depth = path.split('/').length - 1;
  if (depth > maxDepth) {
    throw new PatchError(
      PatchErrorCode.MAX_DEPTH_EXCEEDED,
      `Maximum path depth of ${maxDepth} exceeded: ${path}`
    );
  }
}

function validateOperationShape(
  op: JsonPatchOperation,
  maxDepth: number | undefined,
  checkCircular: boolean
): void {
  const { op: operation, path, from, value, count } = op;

  if (!operation) {
    throw PatchError.invalidOperation('undefined');
  }

  if (typeof path !== 'string') {
    throw PatchError.missingField(operation, 'path');
  }

  validateJsonPointer(path);
  validatePathDepth(path, maxDepth);

  if (
    (operation === 'add' || operation === 'replace' || operation === 'test') &&
    !('value' in op)
  ) {
    throw PatchError.missingField(operation, 'value');
  }

  if ((operation === 'move' || operation === 'copy') && from === undefined) {
    throw PatchError.missingField(operation, 'from');
  }

  if ((operation === 'move' || operation === 'copy') && from !== undefined) {
    validateJsonPointer(from);
    validatePathDepth(from, maxDepth);
  }

  if (count !== undefined) {
    if (operation !== 'add' && operation !== 'remove') {
      throw PatchError.invalidPatch(
        `'count' is only supported on batch 'add' and 'remove' operations, got '${operation}'`
      );
    }
    if (!Number.isInteger(count) || count < 1) {
      throw PatchError.invalidPatch(
        `'count' must be a positive integer, got ${String(count)}`
      );
    }
    if (operation === 'add') {
      if (!Array.isArray(value) || value.length !== count) {
        throw PatchError.invalidPatch(
          `batch 'add' requires 'value' to be an array whose length equals 'count'`
        );
      }
    }
  }

  // Check for circular references
  if (checkCircular && value !== undefined && detectCircular(value)) {
    throw PatchError.circularReference(path || '');
  }
}

/**
 * Applies a single operation to the target object
 */
export function applyOperation(
  target: any,
  op: JsonPatchOperation,
  options: PatchOptions = {}
): void {
  const {
    checkCircular = true,
    maxDepth,
    validate = true,
  } = {
    ...defaultOptions,
    ...options,
  };

  try {
    // Read inside the guarded block: accessing the operation's fields can
    // itself throw (e.g. a getter on `value`), and such failures must be
    // reported as a PatchError carrying the original error.
    const { op: operation, path, from, value, count } = op;

    if (validate) {
      validateOperationShape(op, maxDepth, checkCircular);
    }

    switch (operation) {
      case 'add':
        handleAddOperation(target, path, value, count);
        break;

      case 'remove':
        handleRemoveOperation(target, path, count);
        break;

      case 'replace':
        handleReplaceOperation(target, path, value);
        break;

      case 'move':
        handleMoveOperation(target, path, from);
        break;

      case 'copy':
        handleCopyOperation(target, path, from);
        break;

      case 'test':
        handleTestOperation(target, path, value);
        break;

      default:
        if (validate) {
          throw PatchError.invalidOperation(String(operation));
        }
    }
  } catch (error) {
    if (error instanceof PatchError) {
      throw error;
    }
    throw new PatchError(
      PatchErrorCode.INTERNAL_ERROR,
      `Internal error: ${error instanceof Error ? error.message : String(error)}`,
      undefined,
      undefined,
      error
    );
  }
}

/**
 * Applies multiple operations sequentially, mutating `target` in place.
 *
 * Note: application is NOT atomic — if an operation fails, earlier
 * operations remain applied. Use applyPatchWithRollback or tryApplyPatch
 * for atomic behavior.
 */
export function applyPatch(
  target: any,
  patch: JsonPatch,
  options: PatchOptions = {}
): void {
  const opts = { ...defaultOptions, ...options };

  if (!Array.isArray(patch)) {
    throw new PatchError(
      PatchErrorCode.INVALID_PATCH,
      'Patch must be an array of operations'
    );
  }

  for (const op of patch) {
    applyOperation(target, op, opts);
  }
}

/**
 * Applies a patch immutably, returning a new document and leaving the
 * original untouched. Unlike in-place application, this supports every
 * root operation including type changes (e.g. replacing the root object
 * with an array or primitive).
 */
export function applyPatchImmutable<T>(
  target: T,
  patch: JsonPatch,
  options: PatchOptions = {}
): T {
  if (!Array.isArray(patch)) {
    throw new PatchError(
      PatchErrorCode.INVALID_PATCH,
      'Patch must be an array of operations'
    );
  }

  const hasRootOp = patch.some(
    op => op != null && (op.path === '' || op.from === '')
  );

  if (!hasRootOp) {
    const clone = deepClone(target);
    applyPatch(clone, patch, options);
    return clone;
  }

  // Wrap the document so root operations become ordinary child operations,
  // which allows the root to change type or be replaced wholesale.
  const opts = { ...defaultOptions, ...options };
  const wrapper: { root: T } = { root: deepClone(target) };
  for (const op of patch) {
    // Removing the document root is invalid even when the root is
    // otherwise addressable through the wrapper
    if (op != null && op.op === 'remove' && op.path === '') {
      throw PatchError.rootOperationError('remove');
    }
    const wrapped: JsonPatchOperation = {
      ...op,
      path: '/root' + (op.path ?? ''),
      ...(op.from !== undefined ? { from: '/root' + op.from } : {}),
    };
    applyOperation(wrapper, wrapped, opts);
  }
  return wrapper.root;
}

/**
 * Restores `target`'s contents from a snapshot taken before patching.
 * The snapshot's children are already clones, so no aliasing can occur.
 * Exported for internal reuse (rollback / inverse application).
 */
export function restoreContents(target: any, snapshot: any): void {
  if (Array.isArray(target) && Array.isArray(snapshot)) {
    target.length = 0;
    target.push(...snapshot);
    return;
  }
  for (const key of Object.keys(target)) {
    delete target[key];
  }
  Object.assign(target, snapshot);
}

/**
 * Applies a patch with automatic rollback on failure: either every
 * operation applies, or `target` is restored to its exact original state.
 */
export function applyPatchWithRollback(
  target: any,
  patch: JsonPatch,
  options: PatchOptions = {}
): void {
  if (target === null || typeof target !== 'object') {
    throw PatchError.invalidTarget('Patch target must be an object or array');
  }
  const snapshot = deepClone(target);
  try {
    applyPatch(target, patch, options);
  } catch (error) {
    restoreContents(target, snapshot);
    throw error;
  }
}
