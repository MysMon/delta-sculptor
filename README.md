# Delta Sculptor

[![CI](https://github.com/MysMon/delta-sculptor/actions/workflows/ci.yml/badge.svg)](https://github.com/MysMon/delta-sculptor/actions/workflows/ci.yml)

A robust TypeScript implementation of JSON Patch ([RFC 6902](https://www.rfc-editor.org/rfc/rfc6902)) and JSON Pointer ([RFC 6901](https://www.rfc-editor.org/rfc/rfc6901)) with efficient diffing, move detection, inverse patches, and atomic rollback.

## Warning

This repository is an alpha release. It is not yet ready for production use. Please use at your own risk.

## Features

- 🔄 **RFC 6902-compliant by default** — verified against the RFC's Appendix A test cases
- 🔍 **Efficient diff generation** — similarity-based array diffing with optional `move` detection, verified by construction (every generated patch is simulated against the target before being returned)
- 🧊 **Immutable application** — `applyPatchImmutable` never touches the input, and supports every root operation including type changes
- ↩️ **Inverse patches** — generate an undo patch, with or without applying
- ⏮️ **Atomic rollback** — `applyPatchWithRollback` restores the exact original state on failure
- 📦 **Opt-in batch extension** — compact `remove`+`count` / batch `add` operations for large array edits (clearly marked, convertible back to plain RFC 6902)
- 💪 **Strong TypeScript types**, dual ESM/CJS packaging, zero runtime dependencies
- 🛡️ **Robust by design** — strict JSON Pointer validation, circular-reference detection, prototype-pollution-safe (`__proto__` never leaks into the prototype chain)

## Installation

```bash
npm install delta-sculptor
# or
yarn add delta-sculptor
# or
pnpm add delta-sculptor
```

Works with both `import` (ESM) and `require` (CommonJS).

## Usage

Every capability is available two ways: as static methods on the `DeltaSculptor` class, or as standalone tree-shakeable functions (`import { createPatch, applyPatch } from 'delta-sculptor'`).

### Basic Example

```typescript
import { DeltaSculptor } from 'delta-sculptor';

// Generate a patch
const oldObj = { a: 1, b: 2 };
const newObj = { a: 1, b: 3, c: 4 };

const patch = DeltaSculptor.createPatch(oldObj, newObj);
console.log(patch);
// [
//   { op: 'replace', path: '/b', value: 3 },
//   { op: 'add', path: '/c', value: 4 }
// ]

// Apply the patch (in place)
DeltaSculptor.applyPatch(oldObj, patch);
console.log(oldObj); // { a: 1, b: 3, c: 4 }
```

### Move Detection

With `detectMove: true`, elements that exist in both arrays are repositioned with RFC 6902 `move` operations instead of being removed and re-added:

```typescript
const patch = DeltaSculptor.createPatch([1, 2, 3, 4], [4, 2, 3, 1], {
  detectMove: true,
});
console.log(patch);
// [
//   { op: 'move', path: '/0', from: '/3' },
//   { op: 'move', path: '/1', from: '/2' },
//   { op: 'move', path: '/2', from: '/3' }
// ]
```

Move operations are standard RFC 6902 — patches generated with `detectMove` remain interoperable with any compliant implementation.

### Batch Array Operations (extension, opt-in)

For large array edits, `batchArrayOps: true` produces compact extension operations:

```typescript
const patch = DeltaSculptor.createPatch([1, 2, 3, 4, 5], [1, 6, 7, 8, 5], {
  batchArrayOps: true,
});
console.log(patch);
// [
//   { op: 'remove', path: '/1', count: 3 },
//   { op: 'add', path: '/1', value: [6, 7, 8], count: 3 }
// ]
```

> **⚠️ Interoperability note**: `count` is a delta-sculptor extension to RFC 6902.
>
> - A `remove` with `count: n` removes `n` consecutive elements.
> - An `add` with `count: n` splices the `n` elements of `value` into the array. The `count` marker is what distinguishes a batch insert from a standard `add` whose value happens to be an array (which inserts the array itself as a single element, per RFC 6902 Appendix A.16).
> - Only this library understands `count`. Don't send batched patches to other RFC 6902 implementations — either generate patches without `batchArrayOps` (the default), or convert them with `expandArrayOperations`:
>
> ```typescript
> import { expandArrayOperations } from 'delta-sculptor';
> const rfcPatch = expandArrayOperations(batchedPatch); // plain RFC 6902 ops
> ```

### Immutable Operations

```typescript
const original = { a: 1, b: { c: 2 } };
const patch = [{ op: 'replace', path: '/b/c', value: 3 }];

const result = DeltaSculptor.applyPatchImmutable(original, patch);
console.log(original); // { a: 1, b: { c: 2 } }
console.log(result); // { a: 1, b: { c: 3 } }
```

`applyPatchImmutable` also supports **root operations with type changes**, which in-place application cannot express:

```typescript
const doc = { a: 1 };
const next = DeltaSculptor.applyPatchImmutable(doc, [
  { op: 'replace', path: '', value: [1, 2, 3] },
]);
console.log(next); // [1, 2, 3]
console.log(doc); // { a: 1 } — untouched
```

(In-place `applyPatch` supports root `add`/`replace` only when the new value has the same container type — an object root can be replaced by another object, an array root by another array. Type changes throw a descriptive error pointing you to `applyPatchImmutable`.)

### Inverse Patch Generation

```typescript
const obj = { a: 1, b: 2 };
const patch = [
  { op: 'replace', path: '/a', value: 3 },
  { op: 'remove', path: '/b' },
];

const inversePatch = DeltaSculptor.applyPatchWithInverse(obj, patch);
console.log(obj); // { a: 3 }
console.log(inversePatch);
// [
//   { op: 'add', path: '/b', value: 2 },
//   { op: 'replace', path: '/a', value: 1 }
// ]

// Undo changes by applying the inverse patch
DeltaSculptor.applyInversePatch(obj, inversePatch);
console.log(obj); // { a: 1, b: 2 }
```

Inverse generation handles the tricky cases correctly: `copy` inverts to a `remove`, an `add`/`copy`/`move` that overwrites an existing object member restores the overwritten value, and batch operations invert to batch operations (or to plain RFC 6902 operations with `batchArrayOps: false`).

### Safe Patching with Rollback

```typescript
const obj = { a: 1 };
const patch = [
  { op: 'replace', path: '/a', value: 2 },
  { op: 'replace', path: '/nonexistent', value: 3 }, // This will fail
];

try {
  DeltaSculptor.applyPatchWithRollback(obj, patch);
} catch (error) {
  console.log(obj); // { a: 1 } — original state is fully restored
}
```

Rollback restores the exact original state — including removed keys, array lengths, and nested structures.

Note: plain `applyPatch` follows RFC 6902 sequential semantics and is **not** atomic; if an operation fails, earlier operations remain applied. Use `applyPatchWithRollback` or `tryApplyPatch` when you need all-or-nothing behavior.

### Safe Patching with `tryApplyPatch`

```typescript
import { DeltaSculptor, JsonPatch } from 'delta-sculptor';

const oldDoc = { a: 1, b: 2 };
const invalidPatch: JsonPatch = [{ op: 'add', path: '/a/b/c', value: 3 }]; // Invalid path for 'add' on a number

const patchResult = DeltaSculptor.tryApplyPatch(oldDoc, invalidPatch);

if (patchResult.success) {
  console.log('Patch applied:', patchResult.result);
} else {
  console.error('Patch failed:', patchResult.error?.message);
  console.log('Original document:', patchResult.result); // oldDoc remains unchanged
}
```

### Generating an Inverse Patch (without applying)

```typescript
import { DeltaSculptor, JsonPatch } from 'delta-sculptor';

const originalDoc = { x: 10, y: 20 };
const forwardPatch: JsonPatch = [
  { op: 'replace', path: '/x', value: 100 },
  { op: 'add', path: '/z', value: 300 },
];

// Create an inverse patch without modifying originalDoc
const inversePatch = DeltaSculptor.createInversePatch(originalDoc, forwardPatch);
console.log(originalDoc); // { x: 10, y: 20 } — untouched
console.log(inversePatch);
// [
//   { op: 'remove', path: '/z' },
//   { op: 'replace', path: '/x', value: 10 }
// ]
```

### Typed Error Handling

All failures throw `PatchError` with a machine-readable `code`:

```typescript
import { DeltaSculptor, PatchError, PatchErrorCode } from 'delta-sculptor';

try {
  DeltaSculptor.applyPatch({ a: 1 }, [{ op: 'remove', path: '/b' }]);
} catch (error) {
  if (error instanceof PatchError) {
    console.log(error.code); // 'PATH_NOT_FOUND'
    console.log(error.path); // '/b'
  }
}
```

Codes include `INVALID_POINTER`, `PATH_NOT_FOUND`, `TEST_OPERATION_FAILED`, `ARRAY_INDEX_ERROR`, `TYPE_MISMATCH`, `CIRCULAR_REFERENCE`, `MAX_DEPTH_EXCEEDED`, and more.

### Performance Monitoring

```typescript
import { DeltaSculptor } from 'delta-sculptor';

const result = DeltaSculptor.measurePerformance(
  () => DeltaSculptor.applyPatch(largeObj, patch),
  { includeMemory: true }
);

console.log(`Operation took ${result.duration}ms`);
console.log(`Memory usage: ${result.memoryUsage?.heapUsed} bytes`);
```

### Debugging Support

```typescript
import { DeltaSculptor } from 'delta-sculptor';

const debugInfo = DeltaSculptor.debugPatch(patch, {
  validatePaths: true,
  analyzeComplexity: true,
});

console.log(debugInfo.analysis); // operation counts, paths, depth, ...
console.log(debugInfo.warnings); // potential issues
console.log(debugInfo.complexity); // heuristic complexity score
```

## API Reference

### `createPatch(oldObj, newObj, options?): JsonPatch`

Generates a JSON Patch that transforms `oldObj` into `newObj`. Also available as `DeltaSculptor.createPatch`.

Options (`CreateDiffOptions`):

| Option | Default | Description |
| --- | --- | --- |
| `detectMove` | `false` | Represent array element reordering with RFC 6902 `move` operations |
| `batchArrayOps` | `false` | Emit compact batch extension operations (`count` marker; see interoperability note) |
| `maxBatchSize` | `100` | Maximum elements per batch operation |
| `maxDepth` | `50` | Maximum document depth (throws `MAX_DEPTH_EXCEEDED` beyond it) |
| `checkCircular` | `true` | Detect circular references before diffing |

Guarantee: for JSON-serializable inputs, `applyPatch(oldObj, createPatch(oldObj, newObj))` always reproduces `newObj` (property-tested across all option combinations).

### `applyPatch(target, patch, options?): void`

Applies a patch to the target, mutating it in place. Sequential, not atomic (per RFC 6902 semantics); see `applyPatchWithRollback` for atomicity. Root `add`/`replace` require the same container type in place.

Options (`PatchOptions`): `validate` (default `true`), `checkCircular` (default `true`), `maxDepth` (default `100`).

### `applyPatchImmutable<T>(target, patch, options?): T`

Applies a patch and returns a new document, leaving the original unchanged. Fully supports root operations, including type changes.

### `applyPatchWithRollback(target, patch, options?): void`

Applies a patch atomically: on any failure the target is restored to its exact original state and the error is rethrown.

### `tryApplyPatch<T>(target, patch, options?): PatchResult<T>`

Never throws. Returns `{ result, success, appliedPatch?, error? }`; on failure `result` is the untouched original.

### `applyPatchWithInverse(target, patch, options?): JsonPatch`

Applies a patch in place and returns the inverse patch that undoes it. On failure the target is restored and the error rethrown.

Options (`InversePatchOptions`): `PatchOptions` plus `batchArrayOps` (default `true` — set `false` for an RFC 6902-pure inverse) and `validateInverse` (default `false`).

### `createInversePatch(prePatchObj, patch, options?): JsonPatch`

Computes the inverse patch without modifying `prePatchObj`.

### `applyInversePatch(target, inversePatch, options?): void`

Applies an inverse patch in place (alias for applying it with `applyPatch`).

### `validatePatch(patch): void`

Validates RFC 6902 structure (plus the batch extension's invariants: `count` only on `add`/`remove`, positive integer, and `value.length === count` for batch adds). Throws `PatchError` on the first invalid operation.

### Utilities

All exported from the package root:

- `expandArrayOperations(patch)` — convert batch extension operations into plain RFC 6902 operations
- `escapePointerSegment` / `unescapePointerSegment` / `parsePointer` / `buildPointer` / `getValueByPointer` — RFC 6901 JSON Pointer helpers
- `deepEqual(a, b)` / `deepClone(value)` — the same structural equality/cloning used internally
- `measurePerformance(operation, options?)` — timing/memory metrics
- `debugPatch(patch, options?)` — static patch analysis

## RFC 6902 conformance

The apply engine is tested one-to-one against RFC 6902 Appendix A (A.1–A.16), the RFC 6901 example document (all special-key pointers), strict array-index syntax (no leading zeros, no `-` for reads/removes), and error semantics (missing parents, out-of-bounds indices, `move` into own child, failed `test`). Patches generated with default options contain only standard operations.

Additional hardening beyond the RFC:

- `__proto__` / prototype-chain keys never pollute `Object.prototype`; inherited properties are never read through pointers
- Circular references are rejected up front with `CIRCULAR_REFERENCE`
- Document depth is bounded (`maxDepth`) to protect against stack exhaustion

## Development

```bash
pnpm install

pnpm test           # run tests (vitest)
pnpm test:coverage  # run tests with coverage
pnpm build          # build dist/esm + dist/cjs
pnpm lint           # eslint
pnpm format         # prettier
```

## License

MIT @MysMon
Please see the [License File](LICENSE) for more information.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.
