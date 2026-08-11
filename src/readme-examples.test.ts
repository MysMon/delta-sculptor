/**
 * Every code example in README.md, verified. If one of these tests fails,
 * the README is lying — update the docs together with the behavior.
 */
import { describe, it, expect } from 'vitest';

import {
  DeltaSculptor,
  PatchError,
  expandArrayOperations,
  createPatch,
  tryApplyPatch,
  JsonPatch,
} from './index.js';

describe('README examples', () => {
  it('Basic Example', () => {
    const oldObj: Record<string, any> = { a: 1, b: 2 };
    const newObj = { a: 1, b: 3, c: 4 };

    const patch = DeltaSculptor.createPatch(oldObj, newObj);
    expect(patch).toEqual([
      { op: 'replace', path: '/b', value: 3 },
      { op: 'add', path: '/c', value: 4 },
    ]);

    DeltaSculptor.applyPatch(oldObj, patch);
    expect(oldObj).toEqual({ a: 1, b: 3, c: 4 });
  });

  it('Move Detection', () => {
    const patch = DeltaSculptor.createPatch([1, 2, 3, 4], [4, 2, 3, 1], {
      detectMove: true,
    });
    expect(patch).toEqual([
      { op: 'move', path: '/0', from: '/3' },
      { op: 'move', path: '/1', from: '/2' },
      { op: 'move', path: '/2', from: '/3' },
    ]);
    expect(DeltaSculptor.applyPatchImmutable([1, 2, 3, 4], patch)).toEqual([
      4, 2, 3, 1,
    ]);
  });

  it('Batch Array Operations', () => {
    const patch = DeltaSculptor.createPatch([1, 2, 3, 4, 5], [1, 6, 7, 8, 5], {
      batchArrayOps: true,
    });
    expect(patch).toEqual([
      { op: 'remove', path: '/1', count: 3 },
      { op: 'add', path: '/1', value: [6, 7, 8], count: 3 },
    ]);

    // expandArrayOperations converts to plain RFC 6902 ops
    const rfcPatch = expandArrayOperations(patch);
    expect(rfcPatch.every(op => op.count === undefined)).toBe(true);
    expect(
      DeltaSculptor.applyPatchImmutable([1, 2, 3, 4, 5], rfcPatch)
    ).toEqual([1, 6, 7, 8, 5]);
  });

  it('Immutable Operations', () => {
    const original = { a: 1, b: { c: 2 } };
    const patch: JsonPatch = [{ op: 'replace', path: '/b/c', value: 3 }];

    const result = DeltaSculptor.applyPatchImmutable(original, patch);
    expect(original).toEqual({ a: 1, b: { c: 2 } });
    expect(result).toEqual({ a: 1, b: { c: 3 } });
  });

  it('Immutable root type change', () => {
    const doc = { a: 1 };
    const next = DeltaSculptor.applyPatchImmutable(doc as any, [
      { op: 'replace', path: '', value: [1, 2, 3] },
    ]);
    expect(next).toEqual([1, 2, 3]);
    expect(doc).toEqual({ a: 1 });
  });

  it('Inverse Patch Generation', () => {
    const obj: Record<string, any> = { a: 1, b: 2 };
    const patch: JsonPatch = [
      { op: 'replace', path: '/a', value: 3 },
      { op: 'remove', path: '/b' },
    ];

    const inversePatch = DeltaSculptor.applyPatchWithInverse(obj, patch);
    expect(obj).toEqual({ a: 3 });
    expect(inversePatch).toEqual([
      { op: 'add', path: '/b', value: 2 },
      { op: 'replace', path: '/a', value: 1 },
    ]);

    DeltaSculptor.applyInversePatch(obj, inversePatch);
    expect(obj).toEqual({ a: 1, b: 2 });
  });

  it('Safe Patching with Rollback', () => {
    const obj = { a: 1 };
    const patch: JsonPatch = [
      { op: 'replace', path: '/a', value: 2 },
      { op: 'replace', path: '/nonexistent', value: 3 },
    ];

    expect(() => DeltaSculptor.applyPatchWithRollback(obj, patch)).toThrow();
    expect(obj).toEqual({ a: 1 });
  });

  it('tryApplyPatch', () => {
    const oldDoc = { a: 1, b: 2 };
    const invalidPatch: JsonPatch = [{ op: 'add', path: '/a/b/c', value: 3 }];

    const patchResult = DeltaSculptor.tryApplyPatch(oldDoc, invalidPatch);
    expect(patchResult.success).toBe(false);
    expect(patchResult.result).toEqual({ a: 1, b: 2 });
    expect(patchResult.error).toBeInstanceOf(Error);

    // Standalone form
    expect(tryApplyPatch(oldDoc, invalidPatch).success).toBe(false);
  });

  it('createInversePatch (without applying)', () => {
    const originalDoc = { x: 10, y: 20 };
    const forwardPatch: JsonPatch = [
      { op: 'replace', path: '/x', value: 100 },
      { op: 'add', path: '/z', value: 300 },
    ];

    const inversePatch = DeltaSculptor.createInversePatch(
      originalDoc,
      forwardPatch
    );
    expect(originalDoc).toEqual({ x: 10, y: 20 });
    expect(inversePatch).toEqual([
      { op: 'remove', path: '/z' },
      { op: 'replace', path: '/x', value: 10 },
    ]);
  });

  it('Typed Error Handling', () => {
    try {
      DeltaSculptor.applyPatch({ a: 1 }, [{ op: 'remove', path: '/b' }]);
      expect.fail('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(PatchError);
      expect((error as PatchError).code).toBe('PATH_NOT_FOUND');
      expect((error as PatchError).path).toBe('/b');
    }
  });

  it('functional createPatch defaults to pure RFC 6902 output', () => {
    const patch = createPatch([1, 2, 3], [4, 5, 6, 7]);
    expect(patch.every(op => op.count === undefined)).toBe(true);
    expect(DeltaSculptor.applyPatchImmutable([1, 2, 3], patch)).toEqual([
      4, 5, 6, 7,
    ]);
  });

  it('debugPatch', () => {
    const debugInfo = DeltaSculptor.debugPatch(
      [
        { op: 'replace', path: '/a', value: 3 },
        { op: 'add', path: '/b/c', value: 4 },
      ],
      { validatePaths: true, analyzeComplexity: true }
    );
    expect(debugInfo.success).toBe(true);
    expect(debugInfo.analysis.operationCount).toBe(2);
    expect(Array.isArray(debugInfo.warnings)).toBe(true);
    expect(typeof debugInfo.complexity).toBe('number');
  });
});
