import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";

import { MessageHolderTestRuntime, setGlobalTestRuntime } from "allure-js-commons/sdk/runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { instrumentPerformance } from "../../src/index.js";

const count = 165_000;

beforeEach(() => {
  vi.stubGlobal("allureTestRuntime", undefined);
});

afterEach(() => {
  performance.clearMeasures("large");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const recordMeasures = () => {
  const stop = instrumentPerformance();

  for (let index = 0; index < count; index++) {
    performance.measure("large", { start: index, duration: index });
  }

  return stop;
};

it("publishes every measure in order when a session exceeds the argument limit", async () => {
  const runtime = new MessageHolderTestRuntime();
  setGlobalTestRuntime(runtime);
  const stop = recordMeasures();

  await stop();

  const messages = runtime.messages().filter((message) => message.type === "metric_result");
  const results = messages.flatMap((message) => message.data);
  expect(results).toHaveLength(count);
  expect(results.every((result, index) => result.value === index)).toBe(true);
});

it("waits for each batch and stops sending measures when the runtime rejects a batch", async () => {
  let callsWhilePending = 0;
  const error = new Error("publication failed");
  const runtime = new MessageHolderTestRuntime();
  const metrics = vi.spyOn(runtime, "metrics");
  metrics.mockImplementationOnce(async () => {
    setGlobalTestRuntime(new MessageHolderTestRuntime());
    await setImmediate();
    callsWhilePending = metrics.mock.calls.length;
  });
  metrics.mockRejectedValue(error);
  setGlobalTestRuntime(runtime);
  const stop = recordMeasures();

  await expect(stop()).rejects.toBe(error);
  await stop();
  await stop.discard();
  expect(callsWhilePending).toBe(1);
  expect(metrics).toHaveBeenCalledTimes(2);
});
