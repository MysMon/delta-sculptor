/**
 * Regression tests for defects found in the multi-agent audit that were
 * not covered by existing suites.
 */
import { describe, it, expect } from 'vitest';

import { optimizeJsonPatch } from './array-utils.js';
import { createPatch } from './diff.js';
import { applyPatchWithInverse } from './inverse.js';
import { applyPatchImmutable } from './patch.js';
import { deepEqual } from './utils.js';
import { deepClone } from './validate.js';

describe('NaN handling', () => {
  it('treats identical NaN values as equal (no spurious ops)', () => {
    expect(deepEqual(NaN, NaN)).toBe(true);
    expect(deepEqual({ a: NaN }, { a: NaN })).toBe(true);
    expect(createPatch({ oldObj: { a: NaN }, newObj: { a: NaN } })).toEqual([]);
  });

  it('still distinguishes NaN from numbers', () => {
    expect(deepEqual(NaN, 0)).toBe(false);
    expect(createPatch({ oldObj: { a: NaN }, newObj: { a: 1 } })).toEqual([
      { op: 'replace', path: '/a', value: 1 },
    ]);
  });
});

describe('undefined-valued properties', () => {
  it('treats keys with undefined values as absent', () => {
    expect(
      createPatch({ oldObj: { a: 1 }, newObj: { a: 1, b: undefined } })
    ).toEqual([]);
    expect(
      createPatch({ oldObj: { a: 1, b: undefined }, newObj: { a: 1 } })
    ).toEqual([]);
  });

  it('emits a remove when a value becomes undefined', () => {
    const patch = createPatch({
      oldObj: { a: 1, b: 2 },
      newObj: { a: 1, b: undefined },
    });
    expect(patch).toEqual([{ op: 'remove', path: '/b' }]);
    expect(applyPatchImmutable({ a: 1, b: 2 }, patch)).toEqual({ a: 1 });
  });

  it('generated patches for undefined-containing objects are applicable', () => {
    const oldObj = { x: { a: 1 } };
    const newObj = { x: { a: 1, ghost: undefined }, y: 2 };
    const patch = createPatch({ oldObj, newObj });
    const result = applyPatchImmutable(oldObj, patch);
    expect(JSON.parse(JSON.stringify(result))).toEqual(
      JSON.parse(JSON.stringify(newObj))
    );
  });
});

describe('inverse of move to end-of-array', () => {
  it('same-array move to /- round-trips', () => {
    const obj = { arr: [1, 2, 3] };
    const inv = applyPatchWithInverse(obj, [
      { op: 'move', path: '/arr/-', from: '/arr/0' },
    ]);
    expect(obj.arr).toEqual([2, 3, 1]);
    applyPatchWithInverse(obj, inv);
    expect(obj.arr).toEqual([1, 2, 3]);
  });

  it('cross-array move to /- round-trips', () => {
    const obj = { a: [1, 2], b: [9] };
    const inv = applyPatchWithInverse(obj, [
      { op: 'move', path: '/b/-', from: '/a/0' },
    ]);
    expect(obj).toEqual({ a: [2], b: [9, 1] });
    applyPatchWithInverse(obj, inv);
    expect(obj).toEqual({ a: [1, 2], b: [9] });
  });
});

describe('deepClone preserves built-in object state', () => {
  it('clones Date with its timestamp', () => {
    const date = new Date('2024-06-01T12:34:56Z');
    const clone = deepClone({ when: date }).when;
    expect(clone).toBeInstanceOf(Date);
    expect(clone.getTime()).toBe(date.getTime());
    expect(clone).not.toBe(date);
  });

  it('clones RegExp with source and flags', () => {
    const clone = deepClone({ re: /ab+c/gi }).re;
    expect(clone).toBeInstanceOf(RegExp);
    expect(clone.source).toBe('ab+c');
    expect(clone.flags).toBe('gi');
  });

  it('clones Map and Set contents deeply', () => {
    const map = new Map<string, any>([['k', { nested: 1 }]]);
    const set = new Set([1, 2, 3]);
    const clone = deepClone({ map, set });
    expect(clone.map).toBeInstanceOf(Map);
    expect(clone.map.get('k')).toEqual({ nested: 1 });
    expect(clone.map.get('k')).not.toBe(map.get('k'));
    expect(clone.set).toBeInstanceOf(Set);
    expect([...clone.set]).toEqual([1, 2, 3]);
  });
});

describe('optimizeJsonPatch move fabrication guard', () => {
  it('does not convert a remove plus unrelated add into a move', () => {
    const patch = [
      { op: 'remove' as const, path: '/2' },
      { op: 'add' as const, path: '/0', value: undefined },
    ];
    const optimized = optimizeJsonPatch(patch);
    expect(optimized.some(op => op.op === 'move')).toBe(false);
  });
});

describe('numeric-string object keys vs arrays', () => {
  it('diffs an object-with-numeric-keys to array as a replace', () => {
    const oldObj = { list: { '0': 'a', '1': 'b' } };
    const newObj = { list: ['a', 'b'] };
    const patch = createPatch({ oldObj, newObj });
    expect(patch).toEqual([
      { op: 'replace', path: '/list', value: ['a', 'b'] },
    ]);
    const result = applyPatchImmutable(oldObj, patch);
    expect(Array.isArray((result as any).list)).toBe(true);
  });
});
