import { LabelName, Stage, Status } from "allure-js-commons";
import { expect, it } from "vitest";

import { runCucumberInlineTest } from "../utils.js";

it("supports Allure annotations, steps, and attachments in Before hooks", async () => {
  const { tests, groups, attachments } = await runCucumberInlineTest(["hooks"], ["beforeHookAnnotations"]);

  expect(tests).toHaveLength(1);
  const [testResult] = tests;

  expect(testResult).toEqual(
    expect.objectContaining({
      name: "Custom Before Display Name",
      description: "Description from Before hook",
      descriptionHtml: "<p>HTML description from Before hook</p>",
      testCaseId: "before-test-case-id",
      historyId: "before-history-id",
      status: Status.PASSED,
      stage: Stage.FINISHED,
      labels: expect.arrayContaining([
        { name: "before-label", value: "before-value" },
        { name: "before-step-label", value: "nested-label-value" },
        { name: LabelName.EPIC, value: "Before Epic" },
        { name: LabelName.FEATURE, value: "Before Feature" },
        { name: LabelName.STORY, value: "Before Story" },
        { name: LabelName.OWNER, value: "before-owner" },
        { name: LabelName.SEVERITY, value: "critical" },
        { name: LabelName.TAG, value: "before-tag" },
        { name: LabelName.ALLURE_ID, value: "101" },
      ]),
      links: expect.arrayContaining([
        { url: "https://example.com/before", name: "Before Link", type: "custom" },
        { url: "https://example.com/issues/ISSUE-1", name: "Issue 1", type: "issue" },
        { url: "https://example.com/tasks/TMS-1", name: "Task 1", type: "tms" },
      ]),
      parameters: expect.arrayContaining([{ name: "before-param", value: "before-param-value" }]),
    }),
  );

  // Runtime feature label from Before hook should prevent duplicating the Gherkin feature name
  expect(testResult.labels.filter((l) => l.name === LabelName.FEATURE)).toEqual([
    { name: LabelName.FEATURE, value: "Before Feature" },
  ]);

  // Hook steps and attachments remain in the Before fixture, not on the test result
  expect(testResult.attachments).toHaveLength(0);
  expect(testResult.steps).toEqual([
    expect.objectContaining({
      name: "Given a passed step",
      status: Status.PASSED,
    }),
  ]);

  expect(groups).toHaveLength(1);
  expect(groups[0].befores).toEqual([
    expect.objectContaining({
      status: Status.PASSED,
      stage: Stage.FINISHED,
      steps: [
        expect.objectContaining({
          name: "before-attachment",
          attachments: [
            expect.objectContaining({
              name: "before-attachment",
              type: "text/plain",
            }),
          ],
        }),
        expect.objectContaining({
          name: "Before parent step",
          status: Status.PASSED,
          parameters: [{ name: "step-param", value: "step-value" }],
          steps: [
            expect.objectContaining({
              name: "Before nested step",
              status: Status.PASSED,
              steps: [
                expect.objectContaining({
                  name: "before-nested-attachment",
                  attachments: [
                    expect.objectContaining({
                      name: "before-nested-attachment",
                      type: "text/plain",
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  ]);
  expect(Object.keys(attachments as object)).toHaveLength(2);
});

it("supports Allure annotations, steps, and attachments in After hooks", async () => {
  const { tests, groups, attachments } = await runCucumberInlineTest(["hooks"], ["afterHookAnnotations"]);

  expect(tests).toHaveLength(1);
  const [testResult] = tests;

  expect(testResult).toEqual(
    expect.objectContaining({
      name: "Custom After Display Name",
      description: "Description from After hook",
      descriptionHtml: "<p>HTML description from After hook</p>",
      testCaseId: "after-test-case-id",
      historyId: "after-history-id",
      status: Status.PASSED,
      stage: Stage.FINISHED,
      labels: expect.arrayContaining([
        { name: "after-label", value: "after-value" },
        { name: "after-step-label", value: "after-nested-label-value" },
      ]),
      links: expect.arrayContaining([
        { url: "https://example.com/after", name: "After Link", type: "custom" },
        { url: "https://example.com/issues/ISSUE-2", name: "Issue 2", type: "issue" },
      ]),
      parameters: expect.arrayContaining([{ name: "after-param", value: "after-param-value" }]),
    }),
  );

  // Hook steps and attachments remain in the After fixture, not on the test result
  expect(testResult.attachments).toHaveLength(0);
  expect(testResult.steps).toEqual([
    expect.objectContaining({
      name: "Given a passed step",
      status: Status.PASSED,
    }),
  ]);

  expect(groups).toHaveLength(1);
  expect(groups[0].afters).toEqual([
    expect.objectContaining({
      status: Status.PASSED,
      stage: Stage.FINISHED,
      steps: [
        expect.objectContaining({
          name: "after-attachment",
          attachments: [
            expect.objectContaining({
              name: "after-attachment",
              type: "text/plain",
            }),
          ],
        }),
        expect.objectContaining({
          name: "After parent step",
          status: Status.PASSED,
          parameters: [{ name: "after-step-param", value: "after-step-value" }],
          steps: [
            expect.objectContaining({
              name: "After nested step",
              status: Status.PASSED,
              steps: [
                expect.objectContaining({
                  name: "after-nested-attachment",
                  attachments: [
                    expect.objectContaining({
                      name: "after-nested-attachment",
                      type: "text/plain",
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  ]);
  expect(Object.keys(attachments as object)).toHaveLength(2);
});

it("supports sync Allure API in Before and After hooks", async () => {
  const { tests, groups } = await runCucumberInlineTest(["hooks"], ["syncHookAnnotations"]);

  expect(tests).toHaveLength(1);
  const [testResult] = tests;

  expect(testResult).toEqual(
    expect.objectContaining({
      status: Status.PASSED,
      labels: expect.arrayContaining([
        { name: "sync-before-label", value: "before" },
        { name: "sync-after-label", value: "after" },
      ]),
      parameters: expect.arrayContaining([
        { name: "sync-before-param", value: "1" },
        { name: "sync-after-param", value: "2" },
      ]),
    }),
  );

  expect(groups).toHaveLength(2);
  expect(groups).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        befores: [
          expect.objectContaining({
            steps: [
              expect.objectContaining({
                name: "Sync before step",
                status: Status.PASSED,
              }),
            ],
          }),
        ],
      }),
      expect.objectContaining({
        afters: [
          expect.objectContaining({
            steps: [
              expect.objectContaining({
                name: "Sync after step",
                status: Status.PASSED,
              }),
            ],
          }),
        ],
      }),
    ]),
  );
});

it("does not crash when Allure API is called in BeforeAll or AfterAll hooks", async () => {
  // Using "z_globalHookAllureCalls" or default file ordering:
  // globalHookAllureCalls.js loads before world.js, and AfterAll always runs after BeforeAll.
  const { tests, globals } = await runCucumberInlineTest(["hooks"], ["globalHookAllureCalls"], {
    parallel: false,
  });

  expect(tests).toHaveLength(1);
  expect(tests[0]).toEqual(
    expect.objectContaining({
      status: Status.PASSED,
      labels: expect.arrayContaining([{ name: "before-all-step-ran", value: "true" }]),
    }),
  );

  const allErrors = Object.values(globals ?? {}).flatMap((info) => info.errors);
  expect(allErrors).toEqual([]);
});
