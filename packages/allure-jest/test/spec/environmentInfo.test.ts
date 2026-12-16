import { describe, expect, it } from "vitest";

import { runJestInlineTest } from "../utils.js";

describe("environment info", () => {
  it("should add environmentInfo", async () => {
    const { envInfo } = await runJestInlineTest({
      "sample.test.js": `
        it("sample test", async () => {});
      `,
    });

    expect(envInfo).toEqual({ "app version": "123.0.1", "some other key": "some other value" });
  });

  it("should merge dynamic environmentInfo with static config", async () => {
    const { envInfo } = await runJestInlineTest({
      "sample.test.js": `
        const allure = require("allure-js-commons");

        it("sample test", async () => {
          await allure.environmentInfo({
            "app version": "2.0.0",
            "service version": "1.5.0",
          });
        });
      `,
    });

    expect(envInfo).toEqual({
      "app version": "2.0.0",
      "some other key": "some other value",
      "service version": "1.5.0",
    });
  });

  it("should write dynamic environmentInfo when static config is not provided", async () => {
    const { envInfo } = await runJestInlineTest({
      "jest.config.js": ({ allureJestNodePath }) => `
        module.exports = {
          bail: false,
          testEnvironment: "${allureJestNodePath}",
        };
      `,
      "sample.test.js": `
        const allure = require("allure-js-commons");

        beforeAll(async () => {
          await allure.environmentInfo({
            "service_a": "1.0.0",
          });
        });

        it("sample test", async () => {
          await allure.environmentInfo({
            "service_b": "2.0.0",
          });
        });
      `,
    });

    expect(envInfo).toEqual({
      service_a: "1.0.0",
      service_b: "2.0.0",
    });
  });

  it("should preserve dynamic environmentInfo across multiple test files in the same worker", async () => {
    const { envInfo } = await runJestInlineTest(
      {
        "a.test.js": `
          const allure = require("allure-js-commons");

          it("sets dynamic env info", async () => {
            await allure.environmentInfo({
              service_a: "1.0.0",
            });
          });
        `,
        "b.test.js": `
          const allureSync = require("allure-js-commons/sync");

          it("adds another dynamic env info", () => {
            allureSync.environmentInfo({
              service_b: "2.0.0",
            });
          });
        `,
        "c.test.js": `
          it("does not set dynamic env info", () => {});
        `,
      },
      undefined,
      ["--runInBand"],
    );

    expect(envInfo).toEqual({
      "app version": "123.0.1",
      "some other key": "some other value",
      "service_a": "1.0.0",
      "service_b": "2.0.0",
    });
  });
});
