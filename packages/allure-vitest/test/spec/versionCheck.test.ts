import { createRequire } from "node:module";

import AllureVitestReporter from "allure-vitest/reporter";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Vitest } from "vitest/node";

import { resolvePackageVersion, warnOnPackageVersionMismatch } from "../../src/versionCheck.js";

const installedVitestVersion = (createRequire(import.meta.url)("vitest/package.json") as { version: string }).version;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("package version mismatch check", () => {
  it("does not warn when vitest and @vitest/runner versions match", () => {
    const warn = vi.fn();
    const versions: Record<string, string | undefined> = {
      "vitest": "3.2.4",
      "@vitest/runner": "3.2.4",
    };

    warnOnPackageVersionMismatch({
      resolveVersion: (name) => versions[name],
      warn,
      warned: new Set(),
    });

    expect(warn).not.toHaveBeenCalled();
  });

  it("warns once when vitest and @vitest/runner versions do not match", () => {
    const warn = vi.fn();
    const warned = new Set<string>();
    const versions: Record<string, string | undefined> = {
      "vitest": "3.2.4",
      "@vitest/runner": "3.1.0",
    };

    warnOnPackageVersionMismatch({
      resolveVersion: (name) => versions[name],
      warn,
      warned,
    });
    warnOnPackageVersionMismatch({
      resolveVersion: (name) => versions[name],
      warn,
      warned,
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("[allure-vitest]"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"vitest" (3.2.4)'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"@vitest/runner" (3.1.0)'));
  });

  it("uses console.warn by default when a mismatch is detected", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const versions: Record<string, string | undefined> = {
      "vitest": "4.0.18",
      "@vitest/runner": "3.2.4",
    };

    warnOnPackageVersionMismatch({
      resolveVersion: (name) => versions[name],
      warned: new Set(),
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Detected version mismatch between "vitest" (4.0.18) and "@vitest/runner" (3.2.4)'),
    );
  });

  it("does not throw or warn when @vitest/runner is not installed", () => {
    const warn = vi.fn();
    const versions: Record<string, string | undefined> = {
      "vitest": "5.1.0",
      "@vitest/runner": undefined,
    };

    expect(() =>
      warnOnPackageVersionMismatch({
        resolveVersion: (name) => versions[name],
        warn,
        warned: new Set(),
      }),
    ).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not throw or warn when vitest version cannot be resolved", () => {
    const warn = vi.fn();
    const versions: Record<string, string | undefined> = {
      "vitest": undefined,
      "@vitest/runner": "3.2.4",
    };

    expect(() =>
      warnOnPackageVersionMismatch({
        resolveVersion: (name) => versions[name],
        warn,
        warned: new Set(),
      }),
    ).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it("swallows resolver errors without throwing or warning", () => {
    const warn = vi.fn();

    expect(() =>
      warnOnPackageVersionMismatch({
        resolveVersion: () => {
          throw new Error("cannot resolve");
        },
        warn,
        warned: new Set(),
      }),
    ).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it("checks multiple pairs independently and warns once per mismatched pair", () => {
    const warn = vi.fn();
    const warned = new Set<string>();
    const versions: Record<string, string | undefined> = {
      "pkg-a": "1.0.0",
      "pkg-b": "2.0.0",
      "pkg-c": "3.0.0",
      "pkg-d": "3.0.0",
      "pkg-e": "4.0.0",
    };

    warnOnPackageVersionMismatch({
      resolveVersion: (name) => versions[name],
      warn,
      warned,
      pairs: [
        ["pkg-a", "pkg-b"],
        ["pkg-c", "pkg-d"],
        ["pkg-e", "pkg-missing"],
      ],
    });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"pkg-a" (1.0.0)'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"pkg-b" (2.0.0)'));
  });

  it("resolves installed package versions and returns undefined for missing packages", () => {
    expect(resolvePackageVersion("vitest")).toBe(installedVitestVersion);
    expect(resolvePackageVersion("@vitest/nonexistent-allure-test-pkg")).toBeUndefined();
  });

  it("does not warn during AllureVitestReporter.onInit when @vitest/runner is absent", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const reporter = new AllureVitestReporter({});

    expect(() => reporter.onInit({ projects: [] } as unknown as Vitest)).not.toThrow();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
