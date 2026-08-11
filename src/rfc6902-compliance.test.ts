/**
 * RFC 6902 conformance suite.
 *
 * The cases in the first describe block mirror RFC 6902 Appendix A
 * (https://www.rfc-editor.org/rfc/rfc6902#appendix-A) one to one; the
 * rest cover well-known tricky cases (pointer escaping, root operations,
 * strict index syntax) from the community json-patch test corpus.
 */
import { describe, it, expect } from 'vitest';

import { PatchError } from './errors.js';
import { applyPatch, applyPatchImmutable } from './patch.js';
import { JsonPatch } from './types.js';

function applied(doc: any, patch: JsonPatch): any {
  return applyPatchImmutable(doc, patch);
}

describe('RFC 6902 Appendix A', () => {
  it('A.1 adding an object member', () => {
    expect(
      applied({ foo: 'bar' }, [{ op: 'add', path: '/baz', value: 'qux' }])
    ).toEqual({ baz: 'qux', foo: 'bar' });
  });

  it('A.2 adding an array element', () => {
    expect(
      applied({ foo: ['bar', 'baz'] }, [
        { op: 'add', path: '/foo/1', value: 'qux' },
      ])
    ).toEqual({ foo: ['bar', 'qux', 'baz'] });
  });

  it('A.3 removing an object member', () => {
    expect(
      applied({ baz: 'qux', foo: 'bar' }, [{ op: 'remove', path: '/baz' }])
    ).toEqual({ foo: 'bar' });
  });

  it('A.4 removing an array element', () => {
    expect(
      applied({ foo: ['bar', 'qux', 'baz'] }, [
        { op: 'remove', path: '/foo/1' },
      ])
    ).toEqual({ foo: ['bar', 'baz'] });
  });

  it('A.5 replacing a value', () => {
    expect(
      applied({ baz: 'qux', foo: 'bar' }, [
        { op: 'replace', path: '/baz', value: 'boo' },
      ])
    ).toEqual({ baz: 'boo', foo: 'bar' });
  });

  it('A.6 moving a value', () => {
    expect(
      applied(
        {
          foo: { bar: 'baz', waldo: 'fred' },
          qux: { corge: 'grault' },
        },
        [{ op: 'move', from: '/foo/waldo', path: '/qux/thud' }]
      )
    ).toEqual({
      foo: { bar: 'baz' },
      qux: { corge: 'grault', thud: 'fred' },
    });
  });

  it('A.7 moving an array element', () => {
    expect(
      applied({ foo: ['all', 'grass', 'cows', 'eat'] }, [
        { op: 'move', from: '/foo/1', path: '/foo/3' },
      ])
    ).toEqual({ foo: ['all', 'cows', 'eat', 'grass'] });
  });

  it('A.8 testing a value: success', () => {
    const doc = { baz: 'qux', foo: ['a', 2, 'c'] };
    expect(
      applied(doc, [
        { op: 'test', path: '/baz', value: 'qux' },
        { op: 'test', path: '/foo/1', value: 2 },
      ])
    ).toEqual(doc);
  });

  it('A.9 testing a value: error', () => {
    expect(() =>
      applied({ baz: 'qux' }, [{ op: 'test', path: '/baz', value: 'bar' }])
    ).toThrow(PatchError);
  });

  it('A.10 adding a nested member object', () => {
    expect(
      applied({ foo: 'bar' }, [
        { op: 'add', path: '/child', value: { grandchild: {} } },
      ])
    ).toEqual({ foo: 'bar', child: { grandchild: {} } });
  });

  it('A.11 ignoring unrecognized elements', () => {
    expect(
      applied({ foo: 'bar' }, [
        { op: 'add', path: '/baz', value: 'qux', xyz: 123 } as any,
      ])
    ).toEqual({ foo: 'bar', baz: 'qux' });
  });

  it('A.12 adding to a nonexistent target is an error', () => {
    expect(() =>
      applied({ foo: 'bar' }, [{ op: 'add', path: '/baz/bat', value: 'qux' }])
    ).toThrow(PatchError);
  });

  it('A.13 a patch operation with an invalid op is an error', () => {
    expect(() =>
      applied({ foo: 'bar' }, [
        { op: 'spam', path: '/baz', value: 'qux' } as any,
      ])
    ).toThrow(PatchError);
  });

  it('A.14 ~ escape ordering', () => {
    const doc = { '/': 9, '~1': 10 };
    expect(applied(doc, [{ op: 'test', path: '/~01', value: 10 }])).toEqual(
      doc
    );
  });

  it('A.15 comparing strings and numbers fails the test', () => {
    expect(() =>
      applied({ '/': 9, '~1': 10 }, [{ op: 'test', path: '/~01', value: '10' }])
    ).toThrow(PatchError);
  });

  it('A.16 adding an array value adds it as a single element', () => {
    expect(
      applied({ foo: ['bar'] }, [
        { op: 'add', path: '/foo/-', value: ['abc', 'def'] },
      ])
    ).toEqual({ foo: ['bar', ['abc', 'def']] });
  });
});

describe('JSON Pointer edge cases (RFC 6901)', () => {
  const doc = {
    foo: ['bar', 'baz'],
    '': 0,
    'a/b': 1,
    'c%d': 2,
    'e^f': 3,
    'g|h': 4,
    'i\\j': 5,
    'k"l': 6,
    ' ': 7,
    'm~n': 8,
  };

  it('resolves every special key from the RFC 6901 example document', () => {
    const cases: Array<[string, unknown]> = [
      ['/foo', ['bar', 'baz']],
      ['/foo/0', 'bar'],
      ['/', 0],
      ['/a~1b', 1],
      ['/c%d', 2],
      ['/e^f', 3],
      ['/g|h', 4],
      ['/i\\j', 5],
      ['/k"l', 6],
      ['/ ', 7],
      ['/m~0n', 8],
    ];
    for (const [path, value] of cases) {
      expect(applied(doc, [{ op: 'test', path, value }])).toEqual(doc);
    }
  });

  it('tests the whole document with the root pointer', () => {
    expect(
      applied({ a: 1 }, [{ op: 'test', path: '', value: { a: 1 } }])
    ).toEqual({ a: 1 });
  });
});

describe('Root operations', () => {
  it('replaces the document root (immutable)', () => {
    expect(
      applyPatchImmutable({ a: 1 } as any, [
        { op: 'replace', path: '', value: { b: 2 } },
      ])
    ).toEqual({ b: 2 });
  });

  it('adds to the document root (immutable), replacing it entirely', () => {
    expect(
      applyPatchImmutable({ a: 1 } as any, [
        { op: 'add', path: '', value: { b: 2 } },
      ])
    ).toEqual({ b: 2 });
  });

  it('supports root type changes via applyPatchImmutable', () => {
    expect(
      applyPatchImmutable({ a: 1 } as any, [
        { op: 'replace', path: '', value: [1, 2, 3] },
      ])
    ).toEqual([1, 2, 3]);
  });

  it('replaces root contents in place when the type matches', () => {
    const doc: Record<string, any> = { a: 1, b: 2 };
    applyPatch(doc, [{ op: 'replace', path: '', value: { c: 3 } }]);
    expect(doc).toEqual({ c: 3 });

    const arr = [1, 2, 3];
    applyPatch(arr, [{ op: 'replace', path: '', value: [9] }]);
    expect(arr).toEqual([9]);
  });

  it('rejects in-place root type changes with a helpful error', () => {
    const doc = { a: 1 };
    expect(() =>
      applyPatch(doc, [{ op: 'replace', path: '', value: [1, 2] }])
    ).toThrow(/applyPatchImmutable/);
  });

  it('rejects removing the document root', () => {
    expect(() => applied({ a: 1 }, [{ op: 'remove', path: '' }])).toThrow(
      PatchError
    );
  });
});

describe('Strict array index syntax (RFC 6902)', () => {
  it('rejects leading zeros', () => {
    expect(() =>
      applied({ foo: ['a', 'b'] }, [{ op: 'add', path: '/foo/01', value: 'x' }])
    ).toThrow(PatchError);
  });

  it('rejects non-numeric indices', () => {
    expect(() =>
      applied({ foo: ['a', 'b'] }, [
        { op: 'add', path: '/foo/1e0', value: 'x' },
      ])
    ).toThrow(PatchError);
    expect(() =>
      applied({ foo: ['a', 'b'] }, [
        { op: 'add', path: '/foo/bar', value: 'x' },
      ])
    ).toThrow(PatchError);
  });

  it('rejects out-of-bounds adds (index > length)', () => {
    expect(() =>
      applied({ foo: ['a'] }, [{ op: 'add', path: '/foo/2', value: 'x' }])
    ).toThrow(PatchError);
  });

  it('allows add at index === length (append)', () => {
    expect(
      applied({ foo: ['a'] }, [{ op: 'add', path: '/foo/1', value: 'x' }])
    ).toEqual({ foo: ['a', 'x'] });
  });

  it("rejects '-' for remove/replace/test", () => {
    expect(() =>
      applied({ foo: ['a'] }, [{ op: 'remove', path: '/foo/-' }])
    ).toThrow(PatchError);
    expect(() =>
      applied({ foo: ['a'] }, [{ op: 'replace', path: '/foo/-', value: 'x' }])
    ).toThrow(PatchError);
  });
});

describe('Operation semantics', () => {
  it('remove of a nonexistent member is an error', () => {
    expect(() => applied({ a: 1 }, [{ op: 'remove', path: '/b' }])).toThrow(
      PatchError
    );
  });

  it('replace of a nonexistent member is an error', () => {
    expect(() =>
      applied({ a: 1 }, [{ op: 'replace', path: '/b', value: 2 }])
    ).toThrow(PatchError);
  });

  it('move into its own child is an error', () => {
    expect(() =>
      applied({ a: { b: {} } }, [{ op: 'move', from: '/a', path: '/a/b/c' }])
    ).toThrow(PatchError);
  });

  it('move onto itself is a valid no-op', () => {
    expect(applied({ a: 1 }, [{ op: 'move', from: '/a', path: '/a' }])).toEqual(
      { a: 1 }
    );
  });

  it('add on an existing object member replaces its value', () => {
    expect(applied({ a: 1 }, [{ op: 'add', path: '/a', value: 2 }])).toEqual({
      a: 2,
    });
  });

  it('copy deep-clones the source value', () => {
    const result = applied({ a: { x: 1 } }, [
      { op: 'copy', from: '/a', path: '/b' },
    ]);
    expect(result).toEqual({ a: { x: 1 }, b: { x: 1 } });
    result.a.x = 99;
    expect(result.b.x).toBe(1);
  });

  it('tests null values correctly', () => {
    expect(
      applied({ a: null }, [{ op: 'test', path: '/a', value: null }])
    ).toEqual({ a: null });
    expect(() =>
      applied({ a: 0 }, [{ op: 'test', path: '/a', value: null }])
    ).toThrow(PatchError);
  });

  it('distinguishes arrays from objects in test', () => {
    expect(() =>
      applied({ a: { 0: 'x' } }, [{ op: 'test', path: '/a', value: ['x'] }])
    ).toThrow(PatchError);
    expect(() =>
      applied({ a: ['x'] }, [{ op: 'test', path: '/a', value: { 0: 'x' } }])
    ).toThrow(PatchError);
  });

  it('allows repeated operations on the same path in one patch', () => {
    expect(
      applied({ foo: [1, 2, 3] }, [
        { op: 'remove', path: '/foo/0' },
        { op: 'remove', path: '/foo/0' },
      ])
    ).toEqual({ foo: [3] });
  });

  it('does not read inherited properties through the prototype chain', () => {
    expect(() =>
      applied({ a: 1 }, [{ op: 'test', path: '/toString', value: 'x' }])
    ).toThrow(PatchError);
  });

  it('does not pollute Object.prototype via __proto__ paths', () => {
    const result = applied({ a: 1 }, [
      { op: 'add', path: '/__proto__', value: { polluted: true } },
    ]);
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(result, '__proto__')).toBe(
      true
    );
  });
});
