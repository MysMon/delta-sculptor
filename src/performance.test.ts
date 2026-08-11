import { describe, it, expect } from 'vitest';

import {
  benchmark,
  BenchmarkStats,
  comparePerformance,
  createPerformanceReport,
  measurePerformance,
  PerformanceOptions,
  PerformanceResult,
} from './performance.js';

describe('Performance Metrics', () => {
  it('should measure execution time', (): void => {
    const operation = (): number => {
      // Simulate some work
      const arr = Array.from({ length: 1000 }, (_, i) => i);
      return arr.reduce((sum, val) => sum + val, 0);
    };

    const result = measurePerformance(operation);

    expect(result.result).toBe(499500); // Sum of 0 to 999
    expect(result.duration).toBeGreaterThan(0);
    expect(result.success).toBe(true);
  });

  it('should handle operation errors', (): void => {
    const operation = (): never => {
      throw new Error('Test error');
    };

    const result = measurePerformance(operation) as any;

    expect(result.success).toBe(false);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.error?.message).toBe('Test error');
    expect(result.duration).toBeGreaterThan(0);
  });

  it('should measure memory usage when enabled', (): void => {
    const operation = (): number => {
      // Create some objects to use memory
      const data = Array.from({ length: 100 }, () => ({ test: 'data' }));
      return data.length;
    };

    const result = measurePerformance(operation, { includeMemory: true });

    expect(result.result).toBe(100);
    expect(result.memoryUsage).toBeTypeOf('object');
    expect(result.memoryUsage?.heapUsed).toBeGreaterThan(0);
    expect(result.memoryUsage?.heapTotal).toBeTypeOf('number');
  });

  it('should calculate operations per second', (): void => {
    const operation = (): number => 42;

    const result = measurePerformance(operation, {
      calculateOpsPerSecond: true,
      iterations: 100,
    });

    expect(result.result).toBe(42);
    expect(result.opsPerSecond).toBeGreaterThan(0);
    expect(result.totalIterations).toBe(100);
  });

  it('should provide detailed timing information', (): void => {
    const operation = (): string => 'test';

    const result = measurePerformance(operation, {
      includeDetailedTiming: true,
    });

    expect(result.result).toBe('test');
    expect(result.detailedTiming).toBeTypeOf('object');
    expect(result.detailedTiming?.startTime).toBeGreaterThan(0);
    expect(result.detailedTiming?.endTime).toBeGreaterThan(0);
    expect(result.detailedTiming?.endTime).toBeGreaterThanOrEqual(
      result.detailedTiming?.startTime || 0
    );
  });

  it('should handle async operations', async (): Promise<void> => {
    const asyncOperation = async (): Promise<string> => {
      await new Promise(resolve => setTimeout(resolve, 10));
      return 'async result';
    };

    const result = await measurePerformance(asyncOperation);

    expect(result.result).toBe('async result');
    expect(result.duration).toBeGreaterThan(9); // At least 10ms
    expect(result.success).toBe(true);
  });

  it('should validate performance options', (): void => {
    const operation = (): string => 'test';

    const invalidOptions: PerformanceOptions = {
      iterations: -1,
    };

    expect(() => measurePerformance(operation, invalidOptions)).toThrow(
      'Invalid iterations count'
    );
  });

  it('should handle complex operations with multiple metrics', (): void => {
    const complexOperation = (): number => {
      const data = Array.from({ length: 1000 }, (_, i) => ({
        id: i,
        name: `Item ${i}`,
        value: Math.random(),
      }));

      return data
        .filter(item => item.value > 0.5)
        .map(item => ({ ...item, processed: true }))
        .reduce((acc, item) => acc + item.value, 0);
    };

    const result = measurePerformance(complexOperation, {
      includeMemory: true,
      calculateOpsPerSecond: true,
      includeDetailedTiming: true,
      iterations: 10,
    });

    expect(result.success).toBe(true);
    expect(result.result).toBeTypeOf('number');
    expect(result.duration).toBeGreaterThan(0);
    expect(result.memoryUsage).toBeTypeOf('object');
    expect(result.opsPerSecond).toBeGreaterThan(0);
    expect(result.detailedTiming).toBeTypeOf('object');
    expect(result.totalIterations).toBe(10);
  });

  it('should provide performance comparison baseline', (): void => {
    const simpleOperation = (): number => 1 + 1;
    const complexOperation = (): number => {
      let sum = 0;
      for (let i = 0; i < 10000; i++) {
        sum += Math.sqrt(i);
      }
      return sum;
    };

    const simpleResult = measurePerformance(simpleOperation, {
      iterations: 1000,
      calculateOpsPerSecond: true,
    });
    const complexResult = measurePerformance(complexOperation, {
      iterations: 100,
      calculateOpsPerSecond: true,
    });

    expect(simpleResult.opsPerSecond).toBeGreaterThan(
      complexResult.opsPerSecond || 0
    );
    expect(complexResult.duration).toBeGreaterThan(simpleResult.duration);
  });
});

/** Returns the names of every statistic that is not a finite number */
function nonFiniteStats(stats: BenchmarkStats): string[] {
  return Object.entries(stats)
    .filter(([, value]) => !Number.isFinite(value))
    .map(([name]) => name);
}

/** A counter whose call count is asserted on, plus a little real work */
function makeCountedOperation(): { calls: () => number; run: () => number } {
  let calls = 0;
  return {
    calls: (): number => calls,
    run: (): number => {
      calls += 1;
      return calls;
    },
  };
}

describe('measurePerformance invocation count', () => {
  it('invokes a sync operation exactly once with default options', (): void => {
    const counter = makeCountedOperation();

    const result = measurePerformance(counter.run) as PerformanceResult<number>;

    expect(counter.calls()).toBe(1);
    expect(result.result).toBe(1);
    expect(result.success).toBe(true);
    expect(result.totalIterations).toBe(1);
  });

  it('invokes a sync operation exactly `iterations` times', (): void => {
    const counter = makeCountedOperation();

    const result = measurePerformance(counter.run, {
      iterations: 5,
    }) as PerformanceResult<number>;

    expect(counter.calls()).toBe(5);
    expect(result.result).toBe(5);
    expect(result.totalIterations).toBe(5);
  });

  it('adds warmup invocations on top of the measured iterations', (): void => {
    const counter = makeCountedOperation();

    const result = measurePerformance(counter.run, {
      iterations: 3,
      warmupIterations: 2,
    }) as PerformanceResult<number>;

    expect(counter.calls()).toBe(5);
    expect(result.totalIterations).toBe(3);
  });

  it('invokes an async operation exactly `iterations` times', async (): Promise<void> => {
    let calls = 0;
    const operation = async (): Promise<number> => {
      calls += 1;
      await Promise.resolve();
      return calls;
    };

    const result = await measurePerformance(operation, { iterations: 3 });

    expect(calls).toBe(3);
    expect(result.result).toBe(3);
    expect(result.success).toBe(true);
    expect(result.totalIterations).toBe(3);
  });

  it('treats a plain function returning a promise as asynchronous', async (): Promise<void> => {
    let calls = 0;
    const operation = (): Promise<string> => {
      calls += 1;
      return Promise.resolve('promise result');
    };

    const result = await measurePerformance(operation);

    expect(calls).toBe(1);
    expect(result.result).toBe('promise result');
    expect(result.success).toBe(true);
  });

  it('does not re-run an operation that throws', (): void => {
    let calls = 0;
    const operation = (): never => {
      calls += 1;
      throw new Error('boom');
    };

    const result = measurePerformance(operation, {
      iterations: 3,
    }) as PerformanceResult<never>;

    expect(calls).toBe(1);
    expect(result.success).toBe(false);
    expect(result.error?.message).toBe('boom');
    expect(result.totalIterations).toBeUndefined();
  });

  it('reports the rejection of an async operation without re-running it', async (): Promise<void> => {
    let calls = 0;
    const operation = (): Promise<number> => {
      calls += 1;
      return Promise.reject(new Error('async boom'));
    };

    const result = await measurePerformance(operation, { iterations: 4 });

    expect(calls).toBe(1);
    expect(result.success).toBe(false);
    expect(result.error?.message).toBe('async boom');
  });
});

describe('benchmark', () => {
  it('collects samples and reports finite statistics', (): void => {
    let calls = 0;
    const operation = (): number => {
      calls += 1;
      let sum = 0;
      for (let i = 0; i < 100; i++) {
        sum += i;
      }
      return sum;
    };

    const result = benchmark(operation, { minSamples: 5, maxTime: 20 });

    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.result).toBe(4950);
    expect(result.sampleCount).toBeGreaterThanOrEqual(5);
    expect(result.samples).toHaveLength(result.sampleCount);
    expect(calls).toBeGreaterThanOrEqual(result.sampleCount);
    expect(nonFiniteStats(result.stats)).toEqual([]);
    expect(result.stats.min).toBeLessThanOrEqual(result.stats.max);
    expect(result.stats.median).toBeGreaterThanOrEqual(result.stats.min);
    expect(result.stats.p99).toBeLessThanOrEqual(result.stats.max);
    expect(result.totalTime).toBeGreaterThan(0);
  });

  it('produces finite statistics from a single sample', (): void => {
    const operation = (): number => 42;

    const result = benchmark(operation, { minSamples: 1, maxTime: 0 });

    expect(result.sampleCount).toBe(1);
    expect(result.success).toBe(true);
    expect(nonFiniteStats(result.stats)).toEqual([]);
    expect(result.stats.stdDev).toBe(0);
    expect(result.stats.cv).toBe(0);
    expect(result.stats.marginOfError).toBe(0);
    expect(result.stats.mean).toBe(result.samples[0]);
    expect(result.stats.median).toBe(result.samples[0]);
    expect(result.stats.min).toBe(result.samples[0]);
    expect(result.stats.max).toBe(result.samples[0]);
  });

  it('reports basic statistics when full stats are disabled', (): void => {
    const result = benchmark((): number => 7, {
      minSamples: 3,
      maxTime: 5,
      includeStats: false,
    });

    expect(result.result).toBe(7);
    expect(nonFiniteStats(result.stats)).toEqual([]);
    expect(result.stats.stdDev).toBe(0);
  });

  it('captures a failing operation instead of throwing', (): void => {
    const result = benchmark((): never => {
      throw new Error('benchmark boom');
    });

    expect(result.success).toBe(false);
    expect(result.error?.message).toBe('benchmark boom');
    expect(nonFiniteStats(result.stats)).toEqual([]);
  });
});

describe('comparePerformance', () => {
  const heavy = (): number => {
    let sum = 0;
    for (let i = 0; i < 20000; i++) {
      sum += Math.sqrt(i);
    }
    return sum;
  };

  it('benchmarks every named operation', (): void => {
    const results = comparePerformance(
      {
        light: (): number => 1 + 1,
        heavy,
      },
      { minSamples: 3, maxTime: 10 }
    );

    expect(Object.keys(results).sort()).toEqual(['heavy', 'light']);
    for (const result of Object.values(results)) {
      expect(result.success).toBe(true);
      expect(result.sampleCount).toBeGreaterThanOrEqual(3);
      expect(nonFiniteStats(result.stats)).toEqual([]);
    }
    expect(results.heavy.stats.mean).toBeGreaterThan(results.light.stats.mean);
  });

  it('returns an empty record for no operations', (): void => {
    expect(comparePerformance({})).toEqual({});
  });
});

describe('createPerformanceReport', () => {
  it('reports the fastest operation and the relative cost of the others', (): void => {
    const results = comparePerformance(
      {
        light: (): number => 1 + 1,
        heavy: (): number => {
          let sum = 0;
          for (let i = 0; i < 20000; i++) {
            sum += Math.sqrt(i);
          }
          return sum;
        },
      },
      { minSamples: 3, maxTime: 10 }
    );

    const report = createPerformanceReport(results);

    expect(report).toContain('Performance Benchmark Report');
    expect(report).toContain('light (fastest)');
    expect(report).toContain('heavy (');
    expect(report).toContain('x slower');
    expect(report).toContain('Mean:');
    expect(report).toContain('Ops/sec:');
    expect(report).not.toContain('NaN');
  });

  it('handles an empty set of results', (): void => {
    expect(createPerformanceReport({})).toBe('No benchmark results to report.');
  });
});
