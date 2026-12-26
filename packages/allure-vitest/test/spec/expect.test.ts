import { beforeAll, describe, expect, it } from "vitest";

import { type TestFileAccessor, createVitestBrowserConfig, createVitestConfig, runVitestInlineTest } from "../utils.js";

const testEnvironments = [
  ["node", createVitestConfig, true],
  ["browser", createVitestBrowserConfig, false],
] as const;

describe("expect", () => {
  describe.each(testEnvironments)('for "%s"', (_env, createConfig, supportsConcurrentMatcherSteps) => {
    let configFileAccessor: TestFileAccessor;

    beforeAll(() => {
      configFileAccessor = ({ allureResultsPath }) => createConfig(allureResultsPath);
    });

    it("should report vitest expect matchers as steps by default", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { test, expect } from "vitest";

    test("pass test", async () => {
      expect(1).toBe(1);
      expect(1).not.toBe(2);
      expect([1]).toHaveLength(1);
      await expect(Promise.resolve(1)).resolves.toBe(1);
      await expect(Promise.reject("boom")).rejects.toBe("boom");
    });

  `,
      });

      expect(tests).toHaveLength(1);
      expect(tests[0].steps.map((s) => s.name)).toEqual([
        "expect(1).toBe(1)",
        "expect(1).not.toBe(2)",
        "expect([1]).toHaveLength(1)",
        "expect(1).resolves.toBe(1)",
        'expect("boom").rejects.toBe("boom")',
      ]);
      expect(tests[0].steps.find((s) => s.name === "expect([1]).toHaveLength(1)")?.steps).toEqual([]);
      expect(tests[0].steps.every((s) => s.status === "passed")).toBe(true);
    });

    // Browser projects don't install the concurrency-aware runner/current-test
    // recovery used by Node yet, so matcher steps are not attached correctly
    // across awaited gaps in concurrent browser tests.
    it.skipIf(!supportsConcurrentMatcherSteps)(
      "should keep matcher steps attached to the correct concurrent test",
      async () => {
        const { tests } = await runVitestInlineTest({
          "vitest.config.ts": configFileAccessor,
          "sample.test.ts": `
    import { describe, test, expect } from "vitest";

    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    describe.concurrent("dummy", () => {
      test("first", async () => {
        expect("first sync").toBe("first sync");
        await delay(200);
        expect("first async").toBe("first async");
      });

      test("second", async () => {
        expect("second sync").toBe("second sync");
        await delay(100);
        expect("second async").toBe("second async");
      });
    });

  `,
        });

        expect(tests).toHaveLength(2);
        const first = tests.find(({ name }) => name === "first");
        const second = tests.find(({ name }) => name === "second");

        expect(first?.steps.map(({ name }) => name)).toEqual([
          'expect("first sync").toBe("first sync")',
          'expect("first async").toBe("first async")',
        ]);
        expect(second?.steps.map(({ name }) => name)).toEqual([
          'expect("second sync").toBe("second sync")',
          'expect("second async").toBe("second async")',
        ]);
      },
    );

    it("should format asymmetric matcher arguments", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { test, expect } from "vitest";

    test("pass test", () => {
      expect([{ name: "foo", value: "bar", extra: "baz" }]).toContainEqual(
        expect.objectContaining({ name: "foo", value: "bar" }),
      );
    });

  `,
      });

      expect(tests).toHaveLength(1);
      expect(tests[0].steps.map((s) => s.name)).toEqual([
        'expect([{"name":"foo","value":"bar","extra":"baz"}]).toContainEqual(expect.objectContaining({"name":"foo","value":"bar"}))',
      ]);
    });

    it("should format callable proxies whose name is not a string", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { test, expect } from "vitest";

    test("pass test", () => {
      // Like Angular signal forms' FieldTree: a callable proxy that returns a nested object for every property
      const field = new Proxy(() => {}, { get: () => Object.create(null) });

      expect(field).toBe(field);
      expect({ field }).toEqual({ field });
    });

  `,
      });

      expect(tests).toHaveLength(1);
      expect(tests[0].status).toBe("passed");
      expect(tests[0].steps.map((s) => s.name)).toEqual([
        "expect([Function]).toBe([Function])",
        'expect({"field":"[Function]"}).toEqual({"field":"[Function]"})',
      ]);
    });

    it("should add actual and expected values when using expect", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { test, expect } from "vitest";

    test("fail test", () => {
      expect("a value").toEqual("the other one");
    });

  `,
      });

      expect(tests).toHaveLength(1);
      expect(tests).toMatchObject([
        {
          name: "fail test",
          status: "failed",
          statusDetails: {
            message: "expected 'a value' to deeply equal 'the other one'",
            expected: "the other one",
            actual: "a value",
          },
          steps: [
            {
              name: 'expect("a value").toEqual("the other one")',
              status: "failed",
              statusDetails: {
                expected: "the other one",
                actual: "a value",
              },
            },
          ],
        },
      ]);
    });

    it("should report multiple soft assertion failures as matcher steps", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { test, expect } from "vitest";

    test("multiple soft failures", () => {
      expect.soft(1 + 1).toBe(3);
      expect.soft("a").toBe("b");
    });

  `,
      });

      expect(tests).toHaveLength(1);
      expect(tests[0].steps).toHaveLength(2);
      expect(tests).toMatchObject([
        {
          name: "multiple soft failures",
          status: "failed",
          steps: [
            {
              name: "expect(2).toBe(3)",
              status: "failed",
              statusDetails: {
                message: expect.stringContaining("expected 2 to be 3"),
              },
            },
            {
              name: 'expect("a").toBe("b")',
              status: "failed",
              statusDetails: {
                message: expect.stringContaining("expected 'a' to be 'b'"),
              },
            },
          ],
        },
      ]);
    });

    it("should add actual and expected values when using expect with match object", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { test, expect } from "vitest";

    test("fail test", () => {
      expect({ nested: { obj: "value", n: 123}}).toMatchObject({ nested: { obj: "some"} });
    });

  `,
      });

      expect(tests).toHaveLength(1);
      expect(tests).toMatchObject([
        {
          name: "fail test",
          status: "failed",
          statusDetails: {
            expected: expect.toBeOneOf([
              // Vitest < 4.1
              "Object {\n" + '  "nested": Object {\n' + '    "obj": "some",\n' + "  },\n" + "}",
              // Vitest 4.1+
              "{\n" + '  "nested": {\n' + '    "obj": "some",\n' + "  },\n" + "}",
            ]),
            actual: expect.toBeOneOf([
              "Object {\n" + '  "nested": Object {\n' + '    "obj": "value",\n' + "  },\n" + "}",
              "{\n" + '  "nested": {\n' + '    "obj": "value",\n' + "  },\n" + "}",
            ]),
          },
        },
      ]);
    });

    it("should add actual and expected values when regular exception is thrown", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { test, expect } from "vitest";

    test("fail test", () => {
      throw new Error("fail!")
    });
  `,
      });

      expect(tests).toHaveLength(1);

      const [{ name, status, statusDetails }] = tests;

      expect(name).toBe("fail test");
      expect(status).toBe("broken");
      expect(statusDetails.message).toBe("fail!");
      expect(statusDetails.trace).toContain("Error: fail!");
      expect(statusDetails.expected).toBeUndefined();
      expect(statusDetails.actual).toBeUndefined();
    });

    it("should disable matcher reporting when reportMatchers is false", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": ({ allureResultsPath }) => createConfig(allureResultsPath, { reportMatchers: false }),
        "sample.test.ts": `
    import { test, expect } from "vitest";
    import * as allure from "allure-js-commons";

    test("pass test", async () => {
      expect(1).toBe(1);
      await allure.step("manual step", async () => {
        expect(2).toBe(2);
      });
    });

  `,
      });

      expect(tests).toHaveLength(1);
      expect(tests[0].steps.map((s) => s.name)).toEqual(["manual step"]);
    });

    it("should allow multiple toMatchInlineSnapshot calls in one file with setup enabled", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { describe, test, expect } from "vitest";

    describe("inline snapshots", () => {
      test("first", () => {
        expect("hello").toMatchInlineSnapshot('"hello"');
      });

      test("second", () => {
        expect("hello").toMatchInlineSnapshot('"hello"');
      });

      test("third", () => {
        expect("hello").toMatchInlineSnapshot('"hello"');
      });
    });

  `,
      });

      expect(tests).toHaveLength(3);
      expect(tests.every((t) => t.status === "passed")).toBe(true);
      expect(tests.every((t) => t.steps.length === 0)).toBe(true);
    });

    it("should not report raw chai assertions as vitest matcher steps", async () => {
      const { tests } = await runVitestInlineTest({
        "vitest.config.ts": configFileAccessor,
        "sample.test.ts": `
    import { chai, test } from "vitest";

    test("pass test", () => {
      chai.expect(1).to.equal(1);
    });

  `,
      });

      expect(tests).toHaveLength(1);
      expect(tests[0].steps).toEqual([]);
    });
  });
});
