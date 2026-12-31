import { Status } from "allure-js-commons";
import { expect, it } from "vitest";

import { runCucumberInlineTest } from "../utils.js";

it("reports configured labels and links from Rule and Examples tags", async () => {
  const { tests } = await runCucumberInlineTest(
    ["inheritedTags"],
    ["inheritedTags"],
    undefined,
    (reporterFilePath) => `
      module.exports = {
        default: {
          paths: ["./**/*.feature"],
          format: ["summary", '"${reporterFilePath}"'],
          formatOptions: {
            labels: [
              { pattern: [/@severity:(.*)/], name: "severity" },
              { pattern: [/@owner:(.*)/], name: "owner" },
            ],
            links: {
              issue: {
                pattern: [/@issue=(.*)/],
                urlTemplate: "https://example.com/issues/%s",
              },
              tms: {
                pattern: [/@tms=(.*)/],
                urlTemplate: "https://example.com/tasks/%s",
              },
            },
          },
        },
      };
    `,
  );

  expect(tests).toHaveLength(4);
  for (const test of tests) {
    expect(test.status).toBe(Status.PASSED);
  }

  const summary = (name: string, value?: string) => {
    const test = tests.find(
      (t) =>
        t.name === name && (value === undefined || t.parameters.some((p) => p.name === "value" && p.value === value)),
    );
    expect(test).toBeDefined();
    return {
      labels: test!.labels
        .filter((l) => ["severity", "owner", "tag"].includes(l.name))
        .sort((a, b) => (a.name + a.value).localeCompare(b.name + b.value)),
      links: test!.links.map(({ type, url }) => ({ type, url })).sort((a, b) => a.url.localeCompare(b.url)),
    };
  };

  expect(summary("scenario under a rule")).toEqual({
    labels: [
      { name: "owner", value: "rule-owner" },
      { name: "severity", value: "normal" },
      { name: "tag", value: "@smoke" },
    ],
    links: [
      { type: "issue", url: "https://example.com/issues/FEATURE-1" },
      { type: "issue", url: "https://example.com/issues/RULE-1" },
    ],
  });

  expect(summary("outline under a rule", "1")).toEqual({
    labels: [
      { name: "owner", value: "rule-owner" },
      { name: "severity", value: "critical" },
      { name: "severity", value: "normal" },
      { name: "tag", value: "@chromium" },
      { name: "tag", value: "@smoke" },
    ],
    links: [
      { type: "issue", url: "https://example.com/issues/FEATURE-1" },
      { type: "issue", url: "https://example.com/issues/RULE-1" },
      { type: "tms", url: "https://example.com/tasks/EXAMPLES-1" },
      { type: "tms", url: "https://example.com/tasks/SCENARIO-1" },
    ],
  });

  expect(summary("outline under a rule", "2")).toEqual({
    labels: [
      { name: "owner", value: "rule-owner" },
      { name: "severity", value: "normal" },
      { name: "tag", value: "@smoke" },
    ],
    links: [
      { type: "issue", url: "https://example.com/issues/EXAMPLES-2" },
      { type: "issue", url: "https://example.com/issues/FEATURE-1" },
      { type: "issue", url: "https://example.com/issues/RULE-1" },
      { type: "tms", url: "https://example.com/tasks/SCENARIO-1" },
    ],
  });

  expect(summary("outline without a rule", "3")).toEqual({
    labels: [
      { name: "owner", value: "examples-owner" },
      { name: "severity", value: "normal" },
    ],
    links: [{ type: "issue", url: "https://example.com/issues/FEATURE-1" }],
  });
});
