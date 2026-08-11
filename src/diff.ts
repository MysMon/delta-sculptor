import { diffArrayWithLCS, diffArraySimple } from './diff-utils.js';
import { PatchError } from './errors.js';
import { JsonPatch } from './types.js';
import { escapePointerSegment } from './utils.js';
import { deepEqual, detectCircular } from './validate.js';

export interface CreateDiffOptions {
  /**
   * Whether to detect and use "move" operations for array elements
   */
  detectMove?: boolean;

  /**
   * Whether to batch sequential array operations into extension
   * operations (see README: not interoperable with plain RFC 6902)
   */
  batchArrayOps?: boolean;

  /**
   * Maximum depth for recursive diff generation
   * Used to prevent stack overflow with deeply nested objects
   */
  maxDepth?: number;

  /**
   * Check for circular references in objects/arrays
   * @default true
   */
  checkCircular?: boolean;

  /**
   * Maximum number of sequential operations to batch
   * Only used when batchArrayOps is true
   * @default 100
   */
  maxBatchSize?: number;

  /**
   * Base path for the current operation
   */
  basePath?: string;

  /**
   * Current depth in the recursion
   */
  currentDepth?: number;
}

interface CreatePatchParams extends CreateDiffOptions {
  basePath?: string;
  currentDepth?: number;
}

interface HandleArrayParams extends CreateDiffOptions {
  basePath: string;
  currentDepth: number;
}

interface CreatePatchArgs {
  oldObj: any;
  newObj: any;
  params?: CreatePatchParams;
}

interface HandlePrimitivesArgs {
  oldObj: any;
  newObj: any;
  basePath: string;
}

function handlePrimitiveValues({
  oldObj,
  newObj,
  basePath,
}: HandlePrimitivesArgs): JsonPatch {
  // basePath '' is the document root pointer (RFC 6901)
  const path = basePath;

  if (deepEqual(oldObj, newObj)) {
    return [];
  }

  if (typeof oldObj === 'undefined') {
    return [{ op: 'add', path, value: newObj }];
  }

  if (typeof newObj === 'undefined') {
    return [{ op: 'remove', path }];
  }

  return [{ op: 'replace', path, value: newObj }];
}

function isObject(obj: any): boolean {
  return obj !== null && typeof obj === 'object';
}

/**
 * Iteratively verifies the document is at most `maxDepth` levels deep
 * (safe for huge documents: no recursion, no argument spreading).
 */
function assertDocumentDepth(obj: any, maxDepth: number, path: string): void {
  const stack: Array<{ value: any; depth: number }> = [
    { value: obj, depth: 0 },
  ];
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!;
    if (!isObject(value)) {
      continue;
    }
    const children = Array.isArray(value)
      ? value
      : Object.keys(value).map(key => value[key]);
    if (children.length > 0 && depth >= maxDepth) {
      throw PatchError.maxDepthExceeded(path, maxDepth);
    }
    for (const child of children) {
      stack.push({ value: child, depth: depth + 1 });
    }
  }
}

function concatPath(basePath: string, key: string | number): string {
  return basePath + '/' + escapePointerSegment(String(key));
}

interface HandleObjectsArgs {
  oldObj: Record<string, any>;
  newObj: Record<string, any>;
  params: HandleArrayParams;
}

function isNestedObjEqual(
  oldVal: any,
  newVal: any,
  _key: string,
  path: string
): boolean {
  if (!isObject(oldVal) || !isObject(newVal)) {
    return false;
  }
  if (Array.isArray(oldVal) !== Array.isArray(newVal)) {
    return false;
  }

  // 浅い階層（2レベル以下）では常に再帰的に処理
  const depth = path.split('/').filter(Boolean).length;
  if (depth <= 2) {
    return true;
  }

  // 深い階層では一部のプロパティのみが変更された場合のみ再帰
  const oldKeys = Object.keys(oldVal);
  const newKeys = Object.keys(newVal);
  const commonKeys = oldKeys.filter(k => newKeys.includes(k));

  if (commonKeys.length === 0) {
    return false;
  }

  const hasUnchanged = commonKeys.some(k => deepEqual(oldVal[k], newVal[k]));
  const hasChanged = commonKeys.some(k => !deepEqual(oldVal[k], newVal[k]));

  return hasUnchanged && hasChanged;
}

function handleObjects({
  oldObj,
  newObj,
  params,
}: HandleObjectsArgs): JsonPatch {
  const {
    basePath,
    currentDepth,
    maxDepth,
    checkCircular,
    detectMove,
    batchArrayOps,
    maxBatchSize,
  } = params;
  const patch: JsonPatch = [];
  // Keys with undefined values are treated as absent (matching
  // JSON.stringify semantics) — emitting ops for them would produce a
  // patch the apply side rightly rejects
  const oldKeys = Object.keys(oldObj).filter(k => oldObj[k] !== undefined);
  const newKeys = Object.keys(newObj).filter(k => newObj[k] !== undefined);

  // Handle removed keys
  for (const key of oldKeys) {
    if (!newKeys.includes(key)) {
      patch.push({
        op: 'remove',
        path: concatPath(basePath, key),
      });
    }
  }

  // Handle added/updated keys
  for (const key of newKeys) {
    const newPath = concatPath(basePath, key);
    const oldVal = oldObj[key];
    const newVal = newObj[key];

    if (!oldKeys.includes(key)) {
      patch.push({
        op: 'add',
        path: newPath,
        value: newVal,
      });
    } else if (!deepEqual(oldVal, newVal)) {
      if (isNestedObjEqual(oldVal, newVal, key, newPath)) {
        const nestedPatch = createPatch({
          oldObj: oldVal,
          newObj: newVal,
          params: {
            basePath: newPath,
            currentDepth: currentDepth + 1,
            maxDepth,
            checkCircular,
            detectMove,
            batchArrayOps,
            maxBatchSize,
          },
        });

        patch.push(...nestedPatch);
      } else {
        // 完全な置換が必要な場合
        patch.push({
          op: 'replace',
          path: newPath,
          value: newVal,
        });
      }
    }
  }

  return patch;
}

export function createPatch({
  oldObj,
  newObj,
  params = {},
}: CreatePatchArgs): JsonPatch {
  const {
    detectMove = true,
    batchArrayOps = true,
    maxDepth = 100,
    checkCircular = true,
    maxBatchSize = 100,
    basePath = '',
    currentDepth = 0,
  } = params;

  // 深さの検証（再帰の進行に伴って currentDepth が増える）
  if (currentDepth > maxDepth) {
    throw PatchError.maxDepthExceeded(basePath, maxDepth);
  }

  // ドキュメント全体を走査する検証（深さ・循環参照）はトップレベルで
  // 一度だけ行えば十分
  if (currentDepth === 0) {
    assertDocumentDepth(oldObj, maxDepth, basePath);
    assertDocumentDepth(newObj, maxDepth, basePath);
    if (checkCircular) {
      if (detectCircular(oldObj) || detectCircular(newObj)) {
        throw PatchError.circularReference(basePath);
      }
    }
  }

  if (!isObject(oldObj) || !isObject(newObj)) {
    return handlePrimitiveValues({ oldObj, newObj, basePath });
  }

  // 配列とオブジェクトの型変化はキー単位の diff では表現できないため
  // 全体置換にする
  if (Array.isArray(oldObj) !== Array.isArray(newObj)) {
    if (deepEqual(oldObj, newObj)) {
      return [];
    }
    return [{ op: 'replace', path: basePath, value: newObj }];
  }

  if (Array.isArray(oldObj) && Array.isArray(newObj)) {
    const internalCreatePatch = (
      localOld: any,
      localNew: any,
      localBasePath: string
    ): JsonPatch => {
      return createPatch({
        oldObj: localOld,
        newObj: localNew,
        params: {
          ...params,
          basePath: localBasePath,
          currentDepth: currentDepth + 1,
        },
      });
    };
    if (!detectMove) {
      return diffArraySimple(
        oldObj,
        newObj,
        { basePath, batchArrayOps },
        internalCreatePatch
      );
    }
    return diffArrayWithLCS(
      oldObj,
      newObj,
      {
        batchArrayOps,
        maxBatchSize,
        basePath,
        // Circular references were already checked once at the top level
        checkCircular: false,
        detectMove,
        maxDepth,
        currentDepth,
      },
      internalCreatePatch
    );
  }

  return handleObjects({
    oldObj,
    newObj,
    params: {
      detectMove,
      batchArrayOps,
      maxDepth,
      checkCircular,
      maxBatchSize,
      basePath,
      currentDepth,
    },
  });
}
