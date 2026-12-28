import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  callback: undefined as undefined | ((list: { getEntries: () => unknown[] }) => void),
  constructed: 0,
  disconnect: vi.fn(),
  observe: vi.fn(),
  metrics: vi.fn(),
  getRuntime: vi.fn(),
  records: [] as unknown[],
  takeRecords: vi.fn(),
}));

vi.mock("node:perf_hooks", () => ({
  performance: { timeOrigin: 1_000 },
  PerformanceObserver: class {
    constructor(callback: (list: { getEntries: () => unknown[] }) => void) {
      state.constructed += 1;
      state.callback = callback;
    }

    observe = state.observe;
    disconnect = state.disconnect;
    takeRecords = state.takeRecords;
  },
}));

vi.mock("allure-js-commons/sdk/runtime", () => ({
  getGlobalTestRuntime: state.getRuntime,
}));

import { instrumentPerformance } from "../../src/index.js";

const observersConstructedOnImport = state.constructed;

const entry = (overrides: Partial<{ duration: number; entryType: string; name: string; startTime: number }> = {}) => ({
  duration: 2,
  entryType: "measure",
  name: "valid",
  startTime: 3,
  ...overrides,
});

beforeEach(() => {
  state.callback = undefined;
  state.constructed = 0;
  state.disconnect.mockReset();
  state.observe.mockReset();
  state.metrics.mockReset();
  state.getRuntime.mockReset().mockReturnValue({ metrics: state.metrics });
  state.records = [];
  state.takeRecords.mockReset().mockImplementation(() => state.records.splice(0));
});

describe("observer lifecycle", () => {
  it("performs no observation on import and creates an observer for each sequential instrumentation", async () => {
    expect(observersConstructedOnImport).toBe(0);
    expect(state.constructed).toBe(0);

    const stopFirst = instrumentPerformance();
    await stopFirst();
    const stopSecond = instrumentPerformance();

    expect(state.constructed).toBe(2);
    expect(state.observe).toHaveBeenCalledTimes(2);
    expect(state.observe).toHaveBeenCalledWith({ type: "measure" });

    await stopFirst();
    expect(() => instrumentPerformance()).toThrow("Performance instrumentation is already active");
    await stopSecond();
  });

  it("rejects overlapping instrumentation without creating a second observer or duplicating results", async () => {
    const stop = instrumentPerformance();

    expect(() => instrumentPerformance()).toThrow(
      "Performance instrumentation is already active. Call the previous stop function before starting again.",
    );
    expect(state.constructed).toBe(1);
    state.records.push(entry());
    await stop();

    expect(state.metrics).toHaveBeenCalledTimes(1);
    expect(state.metrics.mock.calls[0]).toHaveLength(1);
  });

  it("allows retrying when observation fails to start", async () => {
    const error = new Error("observation failed");
    state.observe.mockImplementationOnce(() => {
      throw error;
    });

    expect(() => instrumentPerformance()).toThrow(error);
    await instrumentPerformance()();
  });

  it("allows a new session while the previous publication is pending", async () => {
    let resolvePublication!: () => void;
    state.metrics.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePublication = resolve;
        }),
    );
    const stopFirst = instrumentPerformance();
    state.records.push(entry());
    const publication = stopFirst();
    const stopSecond = instrumentPerformance();

    await stopFirst.discard();
    await stopFirst();
    expect(() => instrumentPerformance()).toThrow("Performance instrumentation is already active");
    expect(state.metrics).toHaveBeenCalledTimes(1);
    await stopSecond();
    resolvePublication();
    await publication;
  });

  it("collects callback entries and drains pending records before disconnecting", async () => {
    const stop = instrumentPerformance();
    state.callback?.({ getEntries: () => [entry({ name: "callback" })] });
    state.records.push(entry({ name: "pending", startTime: 5, duration: 7 }));

    await stop();

    expect(state.takeRecords).toHaveBeenCalledTimes(1);
    expect(state.disconnect).toHaveBeenCalledTimes(1);
    expect(state.takeRecords.mock.invocationCallOrder[0]).toBeLessThan(state.disconnect.mock.invocationCallOrder[0]);
    expect(state.disconnect.mock.invocationCallOrder[0]).toBeLessThan(state.metrics.mock.invocationCallOrder[0]);
    expect(state.metrics.mock.calls[0]).toEqual([
      expect.objectContaining({ key: "callback" }),
      expect.objectContaining({ key: "pending" }),
    ]);
  });

  it("discards delivered and pending entries without accessing the runtime", async () => {
    const stop = instrumentPerformance();
    state.callback?.({ getEntries: () => [entry({ name: "delivered" })] });
    state.records.push(entry({ name: "pending" }));

    await Promise.all([stop.discard(), stop()]);
    await stop.discard();

    expect(state.disconnect).toHaveBeenCalledTimes(1);
    expect(state.getRuntime).not.toHaveBeenCalled();
    expect(state.metrics).not.toHaveBeenCalled();
  });

  it.each(["delivered", "pending"])("can discard a large batch of %s entries", async (delivery) => {
    const stop = instrumentPerformance();
    const batch = new Array<ReturnType<typeof entry>>(165_000).fill(entry());

    if (delivery === "delivered") {
      state.callback?.({ getEntries: () => batch });
    } else {
      state.records = batch;
    }

    await stop.discard();

    expect(state.getRuntime).not.toHaveBeenCalled();
    await instrumentPerformance().discard();
  });

  it("filters invalid entries and calculated timestamps", async () => {
    const stop = instrumentPerformance();
    state.records.push(
      entry(),
      entry({ entryType: "mark" }),
      entry({ name: "" }),
      entry({ startTime: Number.POSITIVE_INFINITY }),
      entry({ duration: Number.NaN }),
      entry({ duration: -1 }),
      entry({ startTime: Number.MAX_VALUE, duration: Number.MAX_VALUE }),
    );

    await stop();

    expect(state.metrics).toHaveBeenCalledTimes(1);
    expect(state.metrics.mock.calls[0]).toEqual([
      expect.objectContaining({ key: "valid", value: 2, start: 1_003, stop: 1_005 }),
    ]);
  });

  it("disconnects before a publication failure is surfaced", async () => {
    const error = new Error("publication failed");
    state.metrics.mockRejectedValueOnce(error);
    const stop = instrumentPerformance();
    state.records.push(entry());

    await expect(stop()).rejects.toBe(error);

    expect(state.disconnect).toHaveBeenCalledTimes(1);
    await instrumentPerformance()();
  });
});
