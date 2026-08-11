/**
 * Randomized round-trip properties, the core guarantees of the library:
 *
 * 1. applyPatch(old, createPatch(old, new)) deep-equals new — for every
 *    combination of detectMove / batchArrayOps.
 * 2. Applying a patch and then its inverse restores the original.
 *
 * A deterministic seeded PRNG keeps failures reproducible: every failing
 * case prints its seed.
 */
import { describe, it, expect } from 'vitest';

import { createPatch } from './diff.js';
import { createInversePatch } from './inverse.js';
import { applyPatchImmutable } from './patch.js';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomScalar(rnd: () => number): unknown {
  const pool = [0, 1, 2, 'a', 'b', 'c', true, false, null, 3.5, ''];
  return pool[Math.floor(rnd() * pool.length)];
}

function randomValue(rnd: () => number, depth: number): unknown {
  const r = rnd();
  if (depth <= 0 || r < 0.6) {
    return randomScalar(rnd);
  }
  if (r < 0.8) {
    return randomArray(rnd, depth - 1);
  }
  const obj: Record<string, unknown> = {};
  const keys = Math.floor(rnd() * 3);
  for (let i = 0; i < keys; i++) {
    obj[`k${Math.floor(rnd() * 4)}`] = randomValue(rnd, depth - 1);
  }
  return obj;
}

function randomArray(rnd: () => number, depth = 2): unknown[] {
  const length = Math.floor(rnd() * 8);
  const arr: unknown[] = [];
  for (let i = 0; i < length; i++) {
    arr.push(randomValue(rnd, depth));
  }
  return arr;
}

/** Mutates a copy of the array: shuffles, inserts, removes, replaces. */
function deriveArray(rnd: () => number, source: unknown[]): unknown[] {
  const result = source.map(v => JSON.parse(JSON.stringify(v ?? null)));
  const mutations = Math.floor(rnd() * 4) + 1;
  for (let m = 0; m < mutations; m++) {
    const kind = rnd();
    if (kind < 0.25 && result.length > 1) {
      // Move an element
      const from = Math.floor(rnd() * result.length);
      const to = Math.floor(rnd() * result.length);
      const [v] = result.splice(from, 1);
      result.splice(to, 0, v);
    } else if (kind < 0.5) {
      // Insert
      const at = Math.floor(rnd() * (result.length + 1));
      result.splice(at, 0, randomValue(rnd, 1));
    } else if (kind < 0.75 && result.length > 0) {
      // Remove
      result.splice(Math.floor(rnd() * result.length), 1);
    } else if (result.length > 0) {
      // Replace
      result[Math.floor(rnd() * result.length)] = randomValue(rnd, 1);
    }
  }
  return result;
}

const CONFIGS = [
  { detectMove: false, batchArrayOps: false },
  { detectMove: true, batchArrayOps: false },
  { detectMove: false, batchArrayOps: true },
  { detectMove: true, batchArrayOps: true },
];

describe('array diff round-trip fuzz', () => {
  for (const config of CONFIGS) {
    it(`reproduces the target array (detectMove=${config.detectMove}, batchArrayOps=${config.batchArrayOps})`, () => {
      for (let seed = 1; seed <= 150; seed++) {
        const rnd = mulberry32(seed * 7919);
        const oldArr = randomArray(rnd);
        const newArr =
          rnd() < 0.5 ? deriveArray(rnd, oldArr) : randomArray(rnd);

        const patch = createPatch({
          oldObj: oldArr,
          newObj: newArr,
          params: { ...config },
        });
        const result = applyPatchImmutable(oldArr, patch);
        expect(
          result,
          `seed=${seed} old=${JSON.stringify(oldArr)} new=${JSON.stringify(
            newArr
          )} patch=${JSON.stringify(patch)}`
        ).toEqual(newArr);
      }
    });
  }
});

describe('object diff round-trip fuzz', () => {
  function randomObject(
    rnd: () => number,
    depth: number
  ): Record<string, unknown> {
    const obj: Record<string, unknown> = {};
    const keys = Math.floor(rnd() * 5);
    for (let i = 0; i < keys; i++) {
      obj[`k${Math.floor(rnd() * 6)}`] = randomValue(rnd, depth);
    }
    return obj;
  }

  for (const config of CONFIGS) {
    it(`reproduces the target object (detectMove=${config.detectMove}, batchArrayOps=${config.batchArrayOps})`, () => {
      for (let seed = 1; seed <= 150; seed++) {
        const rnd = mulberry32(seed * 104729);
        const oldObj = randomObject(rnd, 3);
        const newObj = randomObject(rnd, 3);

        const patch = createPatch({
          oldObj,
          newObj,
          params: { ...config },
        });
        const result = applyPatchImmutable(oldObj, patch);
        expect(
          result,
          `seed=${seed} old=${JSON.stringify(oldObj)} new=${JSON.stringify(
            newObj
          )} patch=${JSON.stringify(patch)}`
        ).toEqual(newObj);
      }
    });
  }
});

describe('inverse patch round-trip fuzz', () => {
  for (const batchArrayOps of [true, false]) {
    it(`applying patch then inverse restores the original (batchArrayOps=${batchArrayOps})`, () => {
      for (let seed = 1; seed <= 150; seed++) {
        const rnd = mulberry32(seed * 15485863);
        const original = { data: randomArray(rnd), meta: randomValue(rnd, 2) };
        const target = {
          data:
            rnd() < 0.5 ? deriveArray(rnd, original.data) : randomArray(rnd),
          meta: randomValue(rnd, 2),
        };

        const patch = createPatch({
          oldObj: original,
          newObj: target,
          params: { detectMove: false, batchArrayOps },
        });

        const inverse = createInversePatch(original, patch, { batchArrayOps });
        const patched = applyPatchImmutable(original, patch);
        const restored = applyPatchImmutable(patched, inverse);
        expect(
          restored,
          `seed=${seed} original=${JSON.stringify(
            original
          )} patch=${JSON.stringify(patch)} inverse=${JSON.stringify(inverse)}`
        ).toEqual(original);
      }
    });
  }
});
