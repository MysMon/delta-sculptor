/**
 * LCS (Longest Common Subsequence) implementation
 */

import { deepEqual } from './utils.js';

/**
 * Upper bound on the DP matrix size (cells) for LCS computation.
 * Above this, callers should fall back to a positional diff to avoid
 * excessive memory use (the matrix is O(n*m)).
 */
export const LCS_SIZE_LIMIT = 1_000_000;

/**
 * Returns true when the pair of arrays is small enough for LCS diffing.
 */
export function canUseLCS(
  a: readonly unknown[],
  b: readonly unknown[]
): boolean {
  return (a.length + 1) * (b.length + 1) <= LCS_SIZE_LIMIT;
}

/**
 * Computes the longest common subsequence between two arrays and returns
 * the matched index pairs [indexInArr1, indexInArr2], in ascending order.
 *
 * Elements are compared with deepEqual, memoized per call so each (i, j)
 * pair is compared at most once.
 */
export function findLCSPairs<T>(arr1: T[], arr2: T[]): Array<[number, number]> {
  if (arr1.length === 0 || arr2.length === 0) {
    return [];
  }

  // Memoize comparisons to avoid duplicate deepEqual calls
  const comparisonCache = new Map<number, boolean>();
  const getComparison = (i: number, j: number): boolean => {
    const key = i * arr2.length + j;
    let result = comparisonCache.get(key);
    if (result === undefined) {
      result = deepEqual(arr1[i], arr2[j]);
      comparisonCache.set(key, result);
    }
    return result;
  };

  // Build LCS length matrix
  const matrix: number[][] = Array(arr1.length + 1)
    .fill(0)
    .map(() => Array(arr2.length + 1).fill(0));

  for (let i = 1; i <= arr1.length; i++) {
    for (let j = 1; j <= arr2.length; j++) {
      if (getComparison(i - 1, j - 1)) {
        matrix[i][j] = matrix[i - 1][j - 1] + 1;
      } else {
        matrix[i][j] = Math.max(matrix[i - 1][j], matrix[i][j - 1]);
      }
    }
  }

  // Backtrack to find matched pairs
  const pairs: Array<[number, number]> = [];
  let i = arr1.length;
  let j = arr2.length;

  while (i > 0 && j > 0) {
    if (getComparison(i - 1, j - 1)) {
      pairs.unshift([i - 1, j - 1]);
      i--;
      j--;
    } else if (matrix[i - 1][j] > matrix[i][j - 1]) {
      i--;
    } else {
      j--;
    }
  }

  return pairs;
}

/**
 * Computes the longest common subsequence between two arrays, returning
 * the matched indices of the first array.
 */
export function findLCS<T>(arr1: T[], arr2: T[]): number[] {
  return findLCSPairs(arr1, arr2).map(([i]) => i);
}

/**
 * Previously cleared a module-level LCS result cache. That cache was
 * removed because its lossy, sampling-based keys could return results
 * for the wrong array pair; findLCS is now pure.
 * @deprecated No longer needed; kept for backwards compatibility.
 */
export function clearLCSCache(): void {
  // Intentionally a no-op
}

/**
 * Get similarity score between two arrays (0-1)
 */
export function getArraySimilarity<T>(arr1: T[], arr2: T[]): number {
  if (arr1.length === 0 && arr2.length === 0) return 1;
  if (arr1.length === 0 || arr2.length === 0) return 0;

  const lcs = findLCSPairs(arr1, arr2);
  return lcs.length / Math.max(arr1.length, arr2.length);
}
