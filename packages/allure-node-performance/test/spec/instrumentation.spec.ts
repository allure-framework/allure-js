import { performance } from "node:perf_hooks";

import { afterEach, describe, expect, it, vi } from "vitest";

const { metricsMock } = vi.hoisted(() => ({
  metricsMock: vi.fn(),
}));

vi.mock("allure-js-commons/sdk/runtime", () => ({
  getGlobalTestRuntime: () => ({ metrics: metricsMock }),
}));

import { instrumentPerformance } from "../../src/index.js";

afterEach(() => {
  performance.clearMarks();
  performance.clearMeasures();
  metricsMock.mockReset();
});

describe("instrumentPerformance", () => {
  it("reports only measures created after instrumentation starts", async () => {
    performance.measure("before", { start: 1, duration: 2 });
    const stop = instrumentPerformance();
    const startTime = performance.now();

    performance.mark("ignored-mark");
    performance.measure("report.generate", { start: startTime, duration: 12.5 });
    await stop();

    expect(metricsMock).toHaveBeenCalledTimes(1);
    const [result] = metricsMock.mock.calls[0];
    expect(result).toEqual({
      id: expect.any(String),
      key: "report.generate",
      // Node.js 20 derives the duration from start and end, which adds float rounding.
      value: expect.closeTo(12.5, 6),
      start: performance.timeOrigin + startTime,
      stop: performance.timeOrigin + startTime + 12.5,
    });
    expect(result.id).not.toBe("");
  });

  it("keeps repeated measure names as separate results", async () => {
    const stop = instrumentPerformance();

    performance.measure("duplicate", { start: 1, duration: 2 });
    performance.measure("duplicate", { start: 3, duration: 4 });
    await stop();

    expect(metricsMock).toHaveBeenCalledTimes(1);
    expect(metricsMock.mock.calls[0]).toEqual([
      expect.objectContaining({ key: "duplicate", value: 2 }),
      expect.objectContaining({ key: "duplicate", value: 4 }),
    ]);
  });

  it("does not publish an empty batch", async () => {
    const stop = instrumentPerformance();

    performance.mark("mark-only");
    await stop();

    expect(metricsMock).not.toHaveBeenCalled();
  });

  it("stops and publishes only once", async () => {
    const stop = instrumentPerformance();

    performance.measure("one", { start: 1, duration: 2 });
    await Promise.all([stop(), stop()]);
    performance.measure("two", { start: 3, duration: 4 });
    await stop();

    expect(metricsMock).toHaveBeenCalledTimes(1);
    expect(metricsMock.mock.calls[0]).toEqual([expect.objectContaining({ key: "one" })]);
  });

  it("keeps the next session independent of a discarded session", async () => {
    const first = instrumentPerformance();
    performance.measure("discarded", { start: 1, duration: 2 });
    const discarded = first.discard();
    const second = instrumentPerformance();

    await discarded;
    await first();
    await first.discard();
    performance.measure("kept", { start: 3, duration: 4 });
    await second();

    expect(metricsMock.mock.calls).toEqual([[expect.objectContaining({ key: "kept", value: 4 })]]);
  });

  it("does not retry a failed publication", async () => {
    const publicationError = new Error("publication failed");
    metricsMock.mockRejectedValueOnce(publicationError);
    const stop = instrumentPerformance();

    performance.measure("one", { start: 1, duration: 2 });

    await expect(stop()).rejects.toBe(publicationError);
    await expect(stop.discard()).resolves.toBeUndefined();
    await expect(stop()).resolves.toBeUndefined();
    expect(metricsMock).toHaveBeenCalledTimes(1);
  });
});
