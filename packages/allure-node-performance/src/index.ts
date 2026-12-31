import { randomUUID } from "node:crypto";
import { performance, PerformanceObserver, type PerformanceEntry } from "node:perf_hooks";

import type { AllureMetricResult } from "allure-js-commons";
import { getGlobalTestRuntime } from "allure-js-commons/sdk/runtime";

export type StopPerformanceInstrumentation = () => Promise<void>;

export type PerformanceInstrumentation = StopPerformanceInstrumentation & {
  discard: () => Promise<void>;
};

// Limit the argument count in metrics(...results) and in report readers that spread an entire file into one call.
const METRICS_BATCH_SIZE = 16_384;

let instrumentationActive = false;

const toMetricResult = (entry: PerformanceEntry) => {
  if (
    entry.entryType !== "measure" ||
    entry.name.length === 0 ||
    !Number.isFinite(entry.startTime) ||
    !Number.isFinite(entry.duration) ||
    entry.duration < 0
  ) {
    return undefined;
  }

  const start = performance.timeOrigin + entry.startTime;
  const stop = start + entry.duration;

  if (!Number.isFinite(start) || !Number.isFinite(stop)) {
    return undefined;
  }

  return {
    id: randomUUID(),
    key: entry.name,
    value: entry.duration,
    start,
    stop,
  };
};

export const instrumentPerformance = (): PerformanceInstrumentation => {
  if (instrumentationActive) {
    throw new Error(
      "Performance instrumentation is already active. Call the previous stop function before starting again.",
    );
  }

  let entries: PerformanceEntry[] | undefined = [];

  const observer = new PerformanceObserver((list) => {
    if (entries) {
      for (const entry of list.getEntries()) {
        entries.push(entry);
      }
    }
  });

  observer.observe({ type: "measure" });
  instrumentationActive = true;

  const finish = async (publish: boolean) => {
    if (!entries) {
      return;
    }

    const batch = entries;
    entries = undefined;
    try {
      if (!publish) {
        return;
      }
      for (const entry of observer.takeRecords()) {
        batch.push(entry);
      }
    } finally {
      observer.disconnect();
      instrumentationActive = false;
    }

    const results = batch.reduce<AllureMetricResult[]>((acc, entry) => {
      const result = toMetricResult(entry);

      if (result) {
        acc.push(result);
      }

      return acc;
    }, []);

    if (results.length === 0) {
      return;
    }

    const runtime = getGlobalTestRuntime();

    for (let offset = 0; offset < results.length; offset += METRICS_BATCH_SIZE) {
      await runtime.metrics(...results.slice(offset, offset + METRICS_BATCH_SIZE));
    }
  };

  return Object.assign(() => finish(true), { discard: () => finish(false) });
};
