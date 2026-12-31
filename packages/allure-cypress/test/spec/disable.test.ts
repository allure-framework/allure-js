import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as allure from "allure-js-commons";
import { ContentType } from "allure-js-commons";
import * as allureSync from "allure-js-commons/sync";
import type Cypress from "cypress";
import { afterEach, describe, expect, it, vi } from "vitest";

import { allureCypress } from "../../src/reporter.js";
import { runCypressInlineTest } from "../utils.js";

describe("disabling allure-cypress", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe("node plugin", () => {
    it("does not attach events or write files when disabled via allureConfig.enabled", async () => {
      const tempDir = await mkdtemp(join(tmpdir(), "allure-cypress-disabled-"));
      const resultsDir = join(tempDir, "allure-results");

      try {
        const on = vi.fn() as unknown as Cypress.PluginEvents;
        const config = {
          env: {},
          expose: {},
        } as unknown as Cypress.PluginConfigOptions;

        const reporter = allureCypress(on, config, {
          enabled: false,
          resultsDir,
          environmentInfo: { foo: "bar" },
          categories: [{ name: "Test category" }],
        });

        expect(reporter.enabled).toBe(false);
        expect(on).not.toHaveBeenCalled();
        expect(config.expose.allure).toBe(false);
        expect(config.env.allure).toBe(false);

        // Forwarding hooks and direct lifecycle calls must be safe no-ops
        reporter.attachToCypress(on);
        reporter.onAfterScreenshot({ path: "/non-existent/screenshot.png" } as Cypress.ScreenshotDetails);
        reporter.onAfterSpec({ absolute: "/non-existent/spec.cy.js" } as Cypress.Spec, undefined);
        reporter.onAfterRun(undefined);
        reporter.endSpec("/non-existent/spec.cy.js");
        reporter.endRun();

        expect(on).not.toHaveBeenCalled();
        expect(existsSync(resultsDir)).toBe(false);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it("disables plugin when Cypress expose.allure is false", () => {
      const on = vi.fn() as unknown as Cypress.PluginEvents;
      const config = {
        env: {},
        expose: { allure: false },
      } as unknown as Cypress.PluginConfigOptions;

      const reporter = allureCypress(on, config);

      expect(reporter.enabled).toBe(false);
      expect(on).not.toHaveBeenCalled();
      expect(config.expose.allure).toBe(false);
      expect(config.env.allure).toBe(false);
    });

    it("disables plugin when Cypress env.allure is false or 'false'", () => {
      for (const value of [false, "false", "FALSE"]) {
        const on = vi.fn() as unknown as Cypress.PluginEvents;
        const config = {
          env: { allure: value },
          expose: {},
        } as unknown as Cypress.PluginConfigOptions;

        const reporter = allureCypress(on, config);

        expect(reporter.enabled).toBe(false);
        expect(on).not.toHaveBeenCalled();
        expect(config.expose.allure).toBe(false);
        expect(config.env.allure).toBe(false);
      }
    });

    it("allows explicit allureConfig.enabled: true to override expose/env allure: false", () => {
      const on = vi.fn() as unknown as Cypress.PluginEvents;
      const config = {
        env: { allure: false },
        expose: { allure: false },
      } as unknown as Cypress.PluginConfigOptions;

      const reporter = allureCypress(on, config, { enabled: true });

      expect(reporter.enabled).toBe(true);
      expect(on).toHaveBeenCalled();
      expect(config.expose.allure).toEqual(expect.objectContaining({ initialized: false }));
      expect(config.env.allure).toEqual(expect.objectContaining({ initialized: false }));
    });
  });

  describe("browser initialization", () => {
    it("skips listeners and installs a silent no-op runtime when disabled", async () => {
      vi.resetModules();

      const cypressOn = vi.fn();
      const mochaOn = vi.fn();
      const originalOnAfterScreenshot = vi.fn();
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

      vi.stubGlobal("Cypress", {
        expose: vi.fn((key: string) => (key === "allure" ? false : undefined)),
        on: cypressOn,
        mocha: {
          getRunner: () => ({ on: mochaOn }),
        },
        Screenshot: {
          onAfterScreenshot: originalOnAfterScreenshot,
        },
        Promise,
      });

      const { initializeAllure } = await import("../../src/browser/index.js");
      initializeAllure();

      expect(cypressOn).not.toHaveBeenCalled();
      expect(mochaOn).not.toHaveBeenCalled();
      expect((globalThis as any).Cypress.Screenshot.onAfterScreenshot).toBe(originalOnAfterScreenshot);

      await allure.label("foo", "bar");
      await allure.attachment("note", "hello", ContentType.TEXT);
      const stepValue = await allure.step("my step", (ctx) => {
        ctx.displayName("renamed");
        ctx.parameter("k", "v");
        return 42;
      });
      expect(stepValue).toBe(42);

      allureSync.label("sync", "yes");
      const syncStepValue = allureSync.step("sync step", (ctx) => {
        ctx.displayName("sync renamed");
        ctx.parameter("sk", "sv");
        return "ok";
      });
      expect(syncStepValue).toBe("ok");

      expect(logSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe("cypress integration", () => {
    it("runs tests with Allure APIs and writes no results when disabled via allureConfig.enabled: false", async () => {
      const { exitCode, resultsDirExists, tests, groups, attachments, envInfo, categories } =
        await runCypressInlineTest({
          "cypress.config.js": ({ allureCypressReporterModulePath, supportFilePath, specPattern, allureDirPath }) => `
            const { allureCypress } = require("${allureCypressReporterModulePath}");

            module.exports = {
              e2e: {
                baseUrl: "https://allurereport.org",
                supportFile: "${supportFilePath}",
                specPattern: "${specPattern}",
                viewportWidth: 1240,
                setupNodeEvents: (on, config) => {
                  const reporter = allureCypress(on, config, {
                    enabled: false,
                    resultsDir: "${allureDirPath}",
                    environmentInfo: { foo: "bar" },
                    categories: [{ name: "Custom" }],
                  });

                  on("after:screenshot", (details) => {
                    reporter.onAfterScreenshot(details);
                  });
                  on("after:spec", (spec, results) => {
                    reporter.onAfterSpec(spec, results);
                  });
                  on("after:run", (results) => {
                    reporter.onAfterRun(results);
                  });

                  return config;
                },
                allowCypressEnv: false,
              },
            };
          `,
          "cypress/e2e/sample.cy.js": ({ allureCommonsModulePath, allureCommonsSyncModulePath }) => `
            const allure = require("${allureCommonsModulePath}");
            const allureSync = require("${allureCommonsSyncModulePath}");

            describe("disabled plugin suite", () => {
              it("executes test and Allure API calls cleanly", () => {
                allure.label("custom", "value");
                allure.epic("disabled-epic");
                allure.parameter("p", "1");
                allure.description("some description");
                allure.attachment("text", "content", "text/plain");
                allure.logStep("logged step");

                allureSync.label("syncLabel", "syncValue");
                const syncResult = allureSync.step("sync step", (ctx) => {
                  ctx.displayName("renamed sync step");
                  ctx.parameter("sp", "sv");
                  return 123;
                });
                expect(syncResult).to.eq(123);

                allure
                  .step("outer step", (ctx) => {
                    ctx.displayName("renamed outer");
                    ctx.parameter("op", "ov");
                    allure.step("inner step", () => {
                      cy.wrap(2).should("eq", 2);
                    });
                    return "step-result";
                  })
                  .then((val) => {
                    expect(val).to.eq("step-result");
                  });

                cy.screenshot("disabled-screenshot");
              });
            });
          `,
        });

      expect(exitCode).toBe(0);
      expect(resultsDirExists).toBe(false);
      expect(tests).toHaveLength(0);
      expect(groups).toHaveLength(0);
      expect(attachments).toEqual({});
      expect(envInfo).toBeUndefined();
      expect(categories).toEqual([]);
    });

    it("runs tests and writes no results when disabled via Cypress expose.allure = false", async () => {
      const { exitCode, resultsDirExists, tests } = await runCypressInlineTest({
        "cypress.config.js": ({ allureCypressReporterModulePath, supportFilePath, specPattern, allureDirPath }) => `
          const { allureCypress } = require("${allureCypressReporterModulePath}");

          module.exports = {
            e2e: {
              baseUrl: "https://allurereport.org",
              supportFile: "${supportFilePath}",
              specPattern: "${specPattern}",
              viewportWidth: 1240,
              expose: {
                allure: false,
              },
              setupNodeEvents: (on, config) => {
                allureCypress(on, config, {
                  resultsDir: "${allureDirPath}",
                });

                return config;
              },
              allowCypressEnv: false,
            },
          };
        `,
        "cypress/e2e/sample.cy.js": ({ allureCommonsModulePath }) => `
          const allure = require("${allureCommonsModulePath}");

          it("passes with expose.allure = false", () => {
            allure.label("a", "b");
            allure.step("step", () => {
              cy.wrap(1).should("eq", 1);
            });
          });
        `,
      });

      expect(exitCode).toBe(0);
      expect(resultsDirExists).toBe(false);
      expect(tests).toHaveLength(0);
    });

    it("runs tests and writes no results when disabled via legacy Cypress env.allure = false", async () => {
      const { exitCode, resultsDirExists, tests } = await runCypressInlineTest({
        "cypress.config.js": ({ allureCypressReporterModulePath, supportFilePath, specPattern, allureDirPath }) => `
          const { allureCypress } = require("${allureCypressReporterModulePath}");

          module.exports = {
            e2e: {
              baseUrl: "https://allurereport.org",
              supportFile: "${supportFilePath}",
              specPattern: "${specPattern}",
              viewportWidth: 1240,
              env: {
                allure: false,
              },
              setupNodeEvents: (on, config) => {
                allureCypress(on, config, {
                  resultsDir: "${allureDirPath}",
                });

                return config;
              },
            },
          };
        `,
        "cypress/e2e/sample.cy.js": ({ allureCommonsModulePath }) => `
          const allure = require("${allureCommonsModulePath}");

          it("passes with env.allure = false", () => {
            allure.label("a", "b");
            allure.step("step", () => {
              cy.wrap(1).should("eq", 1);
            });
          });
        `,
      });

      expect(exitCode).toBe(0);
      expect(resultsDirExists).toBe(false);
      expect(tests).toHaveLength(0);
    });
  });
});
