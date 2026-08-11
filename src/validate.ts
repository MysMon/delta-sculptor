import { PatchError, PatchErrorCode } from './errors.js';
import { JsonPatch, JsonPatchOperation, Patchable } from './types.js';
import { deepEqual } from './utils.js';

/**
 * Deep equality comparison (single shared implementation).
 * Re-exported here for backwards compatibility.
 */
export { deepEqual };

/**
 * Type guard for JsonPatchOperation
 */
function isJsonPatchOperation(op: any): op is JsonPatchOperation {
  return (
    op &&
    typeof op === 'object' &&
    'op' in op &&
    typeof op.op === 'string' &&
    ['add', 'remove', 'replace', 'move', 'copy', 'test'].includes(op.op)
  );
}

/**
 * Validates a JSON Pointer according to RFC 6901.
 *
 * Note: RFC 6901 places no restriction on '%' or control characters in
 * the JSON string representation of a pointer; only '~' escape sequences
 * are validated.
 */
export function validateJsonPointer(pointer: string): void {
  if (typeof pointer !== 'string') {
    throw PatchError.invalidPointerFormat('Pointer must be a string');
  }

  // 空のポインターは有効（ドキュメントのルートを参照）
  if (pointer === '') {
    return;
  }

  if (!pointer.startsWith('/')) {
    throw PatchError.invalidPointerFormat('Pointer must start with /');
  }

  const segments = pointer.split('/').slice(1);
  for (const segment of segments) {
    // エスケープシーケンスの検証: '~' の後は '0' か '1' のみ有効
    let index = segment.indexOf('~');
    while (index !== -1) {
      if (index === segment.length - 1 || !'01'.includes(segment[index + 1])) {
        throw PatchError.invalidPointerFormat(
          'Invalid escape sequence in pointer'
        );
      }
      index = segment.indexOf('~', index + 2);
    }
  }
}

/**
 * Legacy alias for validateJsonPointer
 * @deprecated Use validateJsonPointer instead
 */
export const validatePath = validateJsonPointer;

/**
 * Creates a deep clone of an object, handling circular references
 */
export function deepClone<T>(obj: T, seen = new WeakMap<object, any>()): T {
  // Handle primitive types
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }

  // Handle circular references
  if (seen.has(obj as object)) {
    const existing = seen.get(obj as object);
    if (existing) {
      return existing;
    }
  }

  // Preserve built-in objects with internal state (a naive property
  // copy would keep the prototype but lose the actual data)
  if (obj instanceof Date) {
    return new Date(obj.getTime()) as unknown as T;
  }
  if (obj instanceof RegExp) {
    return new RegExp(obj.source, obj.flags) as unknown as T;
  }
  if (obj instanceof Map) {
    const result = new Map();
    seen.set(obj as object, result);
    for (const [key, value] of obj) {
      result.set(deepClone(key, seen), deepClone(value, seen));
    }
    return result as unknown as T;
  }
  if (obj instanceof Set) {
    const result = new Set();
    seen.set(obj as object, result);
    for (const value of obj) {
      result.add(deepClone(value, seen));
    }
    return result as unknown as T;
  }

  // Create new instance
  const result = Array.isArray(obj)
    ? []
    : Object.create(Object.getPrototypeOf(obj));

  // Store the clone before recursing to handle circular references
  seen.set(obj as object, result);

  // Clone properties
  for (const [key, value] of Object.entries(obj)) {
    result[key] = deepClone(value, seen);
  }

  return result;
}

/**
 * Detects circular references in an object
 */
export function detectCircular(
  obj: any,
  seen = new WeakSet(),
  path = ''
): string | null {
  // Handle primitive types
  if (obj === null || typeof obj !== 'object') {
    return null;
  }

  // Check for circular references
  if (seen.has(obj)) {
    return path || '/';
  }

  seen.add(obj);

  // Check all properties recursively
  for (const [key, value] of Object.entries(obj)) {
    const nextPath = path ? `${path}/${key}` : `/${key}`;
    const circularPath = detectCircular(value, seen, nextPath);
    if (circularPath) {
      return circularPath;
    }
  }

  seen.delete(obj);
  return null;
}

/**
 * Validates maximum depth of an object
 */
export function validateMaxDepth(
  obj: any,
  maxDepth: number,
  currentDepth = 0,
  path = ''
): void {
  if (currentDepth > maxDepth) {
    throw new PatchError(
      PatchErrorCode.MAX_DEPTH_EXCEEDED,
      `Maximum depth of ${maxDepth} exceeded at path: ${path || '/'}`
    );
  }

  if (obj !== null && typeof obj === 'object') {
    for (const [key, value] of Object.entries(obj)) {
      const nextPath = path ? `${path}/${key}` : `/${key}`;
      validateMaxDepth(value, maxDepth, currentDepth + 1, nextPath);
    }
  }
}

/**
 * Validates a patch operation
 */
function validateOperation(op: JsonPatchOperation): void {
  if (!isJsonPatchOperation(op)) {
    throw new PatchError(
      PatchErrorCode.INVALID_OPERATION,
      'Operation must be a valid JSON Patch operation'
    );
  }

  // The empty string is the valid root pointer, so only reject
  // missing/non-string paths
  if (typeof op.path !== 'string') {
    throw new PatchError(
      PatchErrorCode.MISSING_REQUIRED_FIELD,
      `${op.op} operation must have a "path" field`
    );
  }

  validateJsonPointer(op.path);

  switch (op.op) {
    case 'add':
    case 'replace':
    case 'test':
      if (!('value' in op)) {
        throw new PatchError(
          PatchErrorCode.MISSING_REQUIRED_FIELD,
          `${op.op} operation must have a "value" field`
        );
      }
      break;

    case 'move':
    case 'copy':
      if (typeof op.from !== 'string') {
        throw new PatchError(
          PatchErrorCode.MISSING_REQUIRED_FIELD,
          `${op.op} operation must have a "from" field`
        );
      }
      validateJsonPointer(op.from);
      if (op.op === 'move' && op.path.startsWith(op.from + '/')) {
        throw new PatchError(
          PatchErrorCode.INVALID_OPERATION,
          `'move' operation: 'from' path cannot be a prefix of 'path'`
        );
      }
      break;

    case 'remove':
      // Remove operation only needs a path, which we've already validated
      break;
  }

  // Batch extension marker validation
  if (op.count !== undefined) {
    if (op.op !== 'add' && op.op !== 'remove') {
      throw new PatchError(
        PatchErrorCode.INVALID_OPERATION,
        `'count' is only supported on batch 'add' and 'remove' operations`
      );
    }
    if (!Number.isInteger(op.count) || op.count < 1) {
      throw new PatchError(
        PatchErrorCode.INVALID_OPERATION,
        `'count' must be a positive integer`
      );
    }
    if (
      op.op === 'add' &&
      (!Array.isArray(op.value) || op.value.length !== op.count)
    ) {
      throw new PatchError(
        PatchErrorCode.INVALID_OPERATION,
        `batch 'add' requires 'value' to be an array whose length equals 'count'`
      );
    }
  }
}

/**
 * Validates an entire JSON Patch
 */
export function validatePatch(patch: JsonPatch): void {
  if (!Array.isArray(patch)) {
    throw new PatchError(
      PatchErrorCode.INVALID_PATCH,
      'Patch must be an array'
    );
  }

  patch.forEach((op, index) => {
    try {
      validateOperation(op);
    } catch (error) {
      throw new PatchError(
        error instanceof PatchError
          ? error.code
          : PatchErrorCode.INVALID_OPERATION,
        `Invalid operation at index ${index}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  });
}

/**
 * Validates an object to ensure it can be patched
 */
export function validatePatchTarget(obj: any): asserts obj is Patchable {
  if (obj === null || typeof obj !== 'object') {
    throw new PatchError(
      PatchErrorCode.INVALID_TARGET,
      'Patch target must be an object or array'
    );
  }
}
