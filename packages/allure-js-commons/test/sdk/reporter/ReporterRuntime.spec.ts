/* eslint-disable */
import { describe, expect, it } from "vitest";

import { type Link, Stage, Status, type TestResult } from "../../../src/model.js";
import { getTestResultHistoryId } from "../../../src/sdk/reporter";
import { ReporterRuntime, ShallowStepsStack } from "../../../src/sdk/reporter/ReporterRuntime.js";
import { mockWriter } from "../../utils/writer.js";

const fixtures = {
  links: [
    {
      url: "1",
      name: "issue-1",
      type: "issue",
    },
    {
      url: "2",
      type: "tms",
    },
    {
      url: "3",
      type: "custom",
    },
  ] as Link[],
};

const randomInt = (max: number) => Math.floor(Math.random() * max);

describe("ReporterRuntime", () => {
  it("should write metrics as a global runtime message", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });
    const results = [{ id: "metric-id", key: "report.generate", value: 12.5, start: 100, stop: 112.5 }];

    runtime.applyGlobalRuntimeMessages([{ type: "metric_result", data: results }]);

    expect(writer.writeMetricResults).toHaveBeenCalledWith(expect.stringMatching(/^.+-metric\.json$/), results);
  });

  it("should write metrics received with scoped runtime messages", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });
    const results = [{ id: "metric-id", key: "report.generate", value: 12.5, start: 100, stop: 112.5 }];

    runtime.applyRuntimeMessages("test-uuid", [{ type: "metric_result", data: results }]);

    expect(writer.writeMetricResults).toHaveBeenCalledWith(expect.stringMatching(/^.+-metric\.json$/), results);
  });

  it("should tolerate writers without metric support", () => {
    const writer = mockWriter();
    delete writer.writeMetricResults;
    const runtime = new ReporterRuntime({ writer });

    expect(() =>
      runtime.applyGlobalRuntimeMessages([
        {
          type: "metric_result",
          data: [{ id: "metric-id", key: "report.generate", value: 12.5, start: 100, stop: 112.5 }],
        },
      ]),
    ).not.toThrow();
  });

  it("should merge environment info from global runtime messages with static config", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({
      writer,
      environmentInfo: { staticKey: "static", sharedKey: "initial" },
    });

    runtime.applyGlobalRuntimeMessages([
      { type: "environment_info", data: { sharedKey: "override", dynamicKey: "dynamic" } },
    ]);
    runtime.writeEnvironmentInfo();

    expect(writer.writeEnvironmentInfo).toHaveBeenCalledWith({
      staticKey: "static",
      sharedKey: "override",
      dynamicKey: "dynamic",
    });
  });

  it("should merge environment info from scoped runtime messages even without static config", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });

    runtime.applyRuntimeMessages("test-uuid", [{ type: "environment_info", data: { first: "1" } }]);
    runtime.applyRuntimeMessages("test-uuid", [{ type: "environment_info", data: { second: "2", first: "updated" } }]);
    runtime.writeEnvironmentInfo();

    expect(writer.writeEnvironmentInfo).toHaveBeenCalledWith({
      first: "updated",
      second: "2",
    });
  });

  it("should set test stop from duration", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });

    const start = randomInt(10_000_000);
    const duration = randomInt(100_000);
    const rootUuid = runtime.startTest({ start });
    runtime.stopTest(rootUuid, { duration });
    runtime.writeTest(rootUuid);

    const [testResult] = writer.writeResult.mock.calls[0];
    expect(testResult.start).toBe(start);
    expect(testResult.stop).toBe(start + duration);
  });
  it("should round timings after stop", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });

    const start = randomInt(10_000_000) + 0.23;
    const duration = randomInt(100_000) + 0.43;
    const rootUuid = runtime.startTest({ start });
    runtime.stopTest(rootUuid, { duration });
    runtime.writeTest(rootUuid);

    const [testResult] = writer.writeResult.mock.calls[0];
    expect(testResult.start).toBe(Math.round(start));
    expect(testResult.stop).toBe(Math.round(start + duration));
  });

  it("should set test stop from stop", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });

    const start = randomInt(10_000_000);
    const duration = randomInt(100_000);
    const rootUuid = runtime.startTest({ start });
    runtime.stopTest(rootUuid, { stop: start + duration });
    runtime.writeTest(rootUuid);

    const [testResult] = writer.writeResult.mock.calls[0];
    expect(testResult.start).toBe(start);
    expect(testResult.stop).toBe(start + duration);
  });

  it("should update test start from stop and duration", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });

    const start = randomInt(10_000_000);
    const stop = randomInt(10_000_000);
    const duration = randomInt(100_000);
    const rootUuid = runtime.startTest({ start });
    runtime.stopTest(rootUuid, { stop, duration });
    runtime.writeTest(rootUuid);

    const [testResult] = writer.writeResult.mock.calls[0];
    expect(testResult.start).toBe(stop - duration);
    expect(testResult.stop).toBe(stop);
  });

  it("should start/stop steps", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });

    const rootUuid = runtime.startTest({});

    const t1 = Date.now();
    const stepUuid = runtime.startStep(rootUuid, undefined, { name: "some name" });
    const t2 = Date.now();
    runtime.stopStep(stepUuid!);
    const t3 = Date.now();

    runtime.stopTest(rootUuid);
    runtime.writeTest(rootUuid);

    const [testResult] = writer.writeResult.mock.calls[0];
    const [step] = testResult.steps;

    expect(step).toEqual(
      expect.objectContaining({
        name: "some name",
        status: undefined,
        stage: Stage.FINISHED,
      }),
    );

    expect(step.start).toBeGreaterThanOrEqual(t1);
    expect(step.start).toBeLessThanOrEqual(t2);
    expect(step.stop).toBeGreaterThanOrEqual(t2);
    expect(step.stop).toBeLessThanOrEqual(t3);
  });

  it("should set start/stop time for steps", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });

    const rootUuid = runtime.startTest({});

    const start = randomInt(10_000_000);
    const stop = randomInt(10_000_000);
    const stepUuid = runtime.startStep(rootUuid, undefined, { name: "some name", start });
    runtime.stopStep(stepUuid!, { stop });

    runtime.stopTest(rootUuid);
    runtime.writeTest(rootUuid);

    const [testResult] = writer.writeResult.mock.calls[0];
    const [step] = testResult.steps;

    expect(step).toEqual(
      expect.objectContaining({
        name: "some name",
        start,
        stop,
      }),
    );
  });

  it("should set start/stop time from duration for steps", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });

    const rootUuid = runtime.startTest({});

    const start = randomInt(10_000_000);
    const duration = randomInt(10_000);
    const stepUuid = runtime.startStep(rootUuid, undefined, { name: "some name", start });
    runtime.stopStep(stepUuid!, { duration });

    runtime.stopTest(rootUuid);
    runtime.writeTest(rootUuid);

    const [testResult] = writer.writeResult.mock.calls[0];
    const [step] = testResult.steps;

    expect(step).toEqual(
      expect.objectContaining({
        name: "some name",
        start,
        stop: start + duration,
      }),
    );
  });

  it("should support concurrent tests", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });
    const test1 = runtime.startTest({ name: "test1" });
    const test2 = runtime.startTest({ name: "test2" });
    runtime.stopTest(test1);
    runtime.stopTest(test2);
    runtime.writeTest(test1);
    runtime.writeTest(test2);

    const [[tr1], [tr2]] = writer.writeResult.mock.calls;

    expect([tr1, tr2]).toEqual([
      expect.objectContaining({ name: "test1" }),
      expect.objectContaining({ name: "test2" }),
    ]);
  });

  it("should support steps in concurrent tests", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });
    const test1 = runtime.startTest({ name: "test1" });
    const test2 = runtime.startTest({ name: "test2" });
    const t2_1 = runtime.startStep(test2, undefined, { name: "test2 > 1" });
    const t1_1 = runtime.startStep(test1, undefined, { name: "test1 > 1" });
    const t2_2 = runtime.startStep(test2, undefined, { name: "test2 > 2" });
    const t2_3 = runtime.startStep(test2, undefined, { name: "test2 > 3" });
    const t1_2 = runtime.startStep(test1, undefined, { name: "test1 > 2" });
    runtime.stopStep(t2_3!);
    runtime.stopStep(t1_2!);
    const t1_3 = runtime.startStep(test1, undefined, { name: "test1 > 3" });
    runtime.stopStep(t2_2!);
    runtime.stopStep(t1_3!);
    runtime.stopStep(t1_1!);
    runtime.stopStep(t2_1!);

    runtime.stopTest(test1);
    runtime.stopTest(test2);
    runtime.writeTest(test1);
    runtime.writeTest(test2);

    const [[tr1], [tr2]] = writer.writeResult.mock.calls;

    expect(tr1.steps).toEqual([
      expect.objectContaining({
        name: "test1 > 1",
        steps: expect.arrayContaining([
          expect.objectContaining({ name: "test1 > 2" }),
          expect.objectContaining({ name: "test1 > 3" }),
        ]),
      }),
    ]);
    expect(tr2.steps).toEqual([
      expect.objectContaining({
        name: "test2 > 1",
        steps: expect.arrayContaining([
          expect.objectContaining({
            name: "test2 > 2",
            steps: expect.arrayContaining([expect.objectContaining({ name: "test2 > 3" })]),
          }),
        ]),
      }),
    ]);
  });

  it("links a previously emitted attachment to the active step without writing it again", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });
    const sourcePath = "screenshots/snapshot.png";
    const reference = runtime.emitAttachment(sourcePath, { contentType: "image/png" });

    expect(writer.writeAttachmentFromPath).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/-attachment\.png$/),
      sourcePath,
    );
    const [[source]] = writer.writeAttachmentFromPath.mock.calls;

    const rootUuid = runtime.startTest({});
    const stepUuid = runtime.startStep(rootUuid, undefined, { name: "screenshot" })!;
    runtime.writeAttachment(rootUuid, undefined, "snapshot", reference, {
      contentType: "image/png",
      wrapInStep: true,
      timestamp: 42,
    });
    runtime.stopStep(stepUuid);
    runtime.stopTest(rootUuid);
    runtime.writeTest(rootUuid);

    const [[result]] = writer.writeResult.mock.calls;
    expect(result.steps[0].steps[0]).toMatchObject({
      name: "snapshot",
      start: 42,
      stop: 42,
      attachments: [{ name: "snapshot", source, type: "image/png" }],
    });
    expect(writer.writeAttachmentFromPath).toHaveBeenCalledTimes(1);
    expect(writer.writeAttachment).not.toHaveBeenCalled();
  });

  it("emits buffer content once and reuses the reference across results", () => {
    const writer = mockWriter();
    const runtime = new ReporterRuntime({ writer });
    const content = Buffer.from("attachment bytes");
    const reference = runtime.emitAttachment(content, { contentType: "text/plain", fileExtension: ".log" });
    const [[source, writtenContent]] = writer.writeAttachment.mock.calls;
    expect(source).toMatch(/-attachment\.log$/);
    expect(writtenContent).toBe(content);

    for (const name of ["first test", "second test"]) {
      const rootUuid = runtime.startTest({ name });
      runtime.writeAttachment(rootUuid, null, "log", reference, { contentType: "text/plain" });
      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);
    }

    expect(writer.writeResult).toHaveBeenCalledTimes(2);
    for (const [result] of writer.writeResult.mock.calls) {
      expect(result.attachments).toEqual([{ name: "log", source, type: "text/plain" }]);
    }
    expect(writer.writeAttachment).toHaveBeenCalledTimes(1);
    expect(writer.writeAttachmentFromPath).not.toHaveBeenCalled();
  });

  it("rejects attachment references created by another runtime", () => {
    const otherRuntime = new ReporterRuntime({ writer: mockWriter() });
    const reference = otherRuntime.emitAttachment(Buffer.from("image"), { contentType: "image/png" });
    const runtime = new ReporterRuntime({ writer: mockWriter() });

    expect(() =>
      runtime.writeAttachment(runtime.startTest({}), undefined, "snapshot", reference, { contentType: "image/png" }),
    ).toThrow("Invalid attachment reference for this reporter runtime");
  });

  describe("writeAttachmentFromPath", () => {
    it("should use extension from fileExtension option if specified", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const rootUuid = runtime.startTest({});

      runtime.writeAttachment(rootUuid, undefined, "some attachment", "some/path/to/file", {
        fileExtension: ".mst",
        contentType: "*/*",
      });

      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      const [attachment] = testResult.attachments;

      expect(attachment.name).to.be.eq("some attachment");
      expect(attachment.source).to.match(/.+\.mst/);
      const [destFileName, from] = writer.writeAttachmentFromPath.mock.calls[0];

      expect(destFileName).to.be.eq(attachment.source);
      expect(from).to.be.eq("some/path/to/file");
    });

    it("should use extension from original file if fileExtension option is not specified", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const rootUuid = runtime.startTest({});

      runtime.writeAttachment(rootUuid, undefined, "some attachment", "some/path/to/file.abc", {
        contentType: "*/*",
      });

      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      const [attachment] = testResult.attachments;

      expect(attachment.name).to.be.eq("some attachment");
      expect(attachment.source).to.match(/.+\.abc/);
      const [destFileName, from] = writer.writeAttachmentFromPath.mock.calls[0];

      expect(destFileName).to.be.eq(attachment.source);
      expect(from).to.be.eq("some/path/to/file.abc");
    });

    it("should detect extension by content type if no option or path specified", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const rootUuid = runtime.startTest({});

      runtime.writeAttachment(rootUuid, undefined, "some other attachment", Buffer.from("attachment content"), {
        contentType: "text/csv",
      });

      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      const [attachment] = testResult.attachments;

      expect(attachment.name).to.be.eq("some other attachment");
      expect(attachment.source).to.match(/.+\.csv/);
      const [destFileName, buffer] = writer.writeAttachment.mock.calls[0];

      expect(destFileName).to.be.eq(attachment.source);
      expect(buffer.toString("utf-8")).to.be.eq("attachment content");
    });
  });

  describe("applyRuntimeMessages", () => {
    it("keeps links as they are when links configuration is not provided", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const rootUuid = runtime.startTest({});
      runtime.applyRuntimeMessages(rootUuid, [
        {
          type: "metadata",
          data: {
            links: fixtures.links,
          },
        },
      ]);
      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(writer.writeResult).toHaveBeenCalledWith(
        expect.objectContaining({
          links: fixtures.links,
        }),
      );
    });

    it("transforms links according the runtime configuration", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({
        writer,
        links: {
          issue: {
            urlTemplate: "https://allurereport.org/issues/%s",
            nameTemplate: "Issue %s",
          },
          tms: {
            urlTemplate: "https://allurereport.org/tasks/%s",
            nameTemplate: "Task %s",
          },
        },
      });

      const rootUuid = runtime.startTest({});

      runtime.applyRuntimeMessages(rootUuid, [
        {
          type: "metadata",
          data: {
            links: fixtures.links,
          },
        },
      ]);
      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(writer.writeResult).toHaveBeenCalledWith(
        expect.objectContaining({
          links: [
            {
              type: "issue",
              url: "https://allurereport.org/issues/1",
              name: "issue-1",
            },
            {
              type: "tms",
              url: "https://allurereport.org/tasks/2",
              name: "Task 2",
            },
            fixtures.links[2],
          ],
        }),
      );
    });

    it("should add step parameters", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const rootUuid = runtime.startTest({});

      const stepUuid = runtime.startStep(rootUuid, undefined, { name: "some name" });
      runtime.applyRuntimeMessages(rootUuid, [
        { type: "step_metadata", data: { parameters: [{ name: "p1", value: "v1" }] } },
      ]);
      runtime.stopStep(stepUuid!);

      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      const [step] = testResult.steps;

      expect(step).toEqual(
        expect.objectContaining({
          name: "some name",
          status: undefined,
          stage: Stage.FINISHED,
          parameters: [expect.objectContaining({ name: "p1", value: "v1" })],
        }),
      );
    });

    it("should not override step status on step_stop event", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const rootUuid = runtime.startTest({});

      const stepUuid = runtime.startStep(rootUuid, undefined, { name: "some name" });
      runtime.updateStep(stepUuid!, (result) => (result.status = Status.BROKEN));
      runtime.applyRuntimeMessages(rootUuid, [
        { type: "step_stop", data: { status: Status.PASSED, stop: Date.now() } },
      ]);

      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      const [step] = testResult.steps;

      expect(step).toEqual(
        expect.objectContaining({
          name: "some name",
          status: Status.BROKEN,
        }),
      );
    });

    it("should keep nested runtime steps in source order when using applyRuntimeMessages only", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });
      const rootUuid = runtime.startTest({ name: "steps" });

      runtime.applyRuntimeMessages(rootUuid, [
        { type: "step_start", data: { name: "1: lambda", start: 10 } },
        { type: "step_start", data: { name: "1.1: log", start: 11 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 11 } },
        { type: "step_start", data: { name: "1.2: lambda", start: 12 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 13 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 14 } },
        { type: "step_start", data: { name: "2: lambda", start: 20 } },
        { type: "step_start", data: { name: "2.1: log", start: 21 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 21 } },
        { type: "step_start", data: { name: "2.2: lambda", start: 22 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 23 } },
        { type: "step_start", data: { name: "2.3: log", start: 24 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 24 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 25 } },
      ]);

      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      const [testResult] = writer.writeResult.mock.calls[0];

      expect(testResult.steps.map((step) => step.name)).toEqual(["1: lambda", "2: lambda"]);
      expect(testResult.steps[0].steps.map((step) => step.name)).toEqual(["1.1: log", "1.2: lambda"]);
      expect(testResult.steps[1].steps.map((step) => step.name)).toEqual(["2.1: log", "2.2: lambda", "2.3: log"]);
    });

    it("should append buffered runtime log steps after already-stopped lambda steps in the hybrid flow", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });
      const rootUuid = runtime.startTest({ name: "steps" });

      const firstLambdaUuid = runtime.startStep(rootUuid, undefined, { name: "1: lambda", start: 10 });
      const firstNestedLambdaUuid = runtime.startStep(rootUuid, firstLambdaUuid, { name: "1.2: lambda", start: 12 });
      runtime.stopStep(firstNestedLambdaUuid!, { stop: 13 });
      runtime.stopStep(firstLambdaUuid!, { stop: 14 });

      const secondLambdaUuid = runtime.startStep(rootUuid, undefined, { name: "2: lambda", start: 20 });
      const secondNestedLambdaUuid = runtime.startStep(rootUuid, secondLambdaUuid, { name: "2.2: lambda", start: 22 });
      runtime.stopStep(secondNestedLambdaUuid!, { stop: 23 });
      runtime.stopStep(secondLambdaUuid!, { stop: 24 });

      runtime.applyRuntimeMessages(rootUuid, [
        { type: "step_start", data: { name: "1.1: log", start: 11 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 11 } },
        { type: "step_start", data: { name: "2.1: log", start: 21 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 21 } },
        { type: "step_start", data: { name: "2.3: log", start: 25 } },
        { type: "step_stop", data: { status: Status.PASSED, stop: 25 } },
      ]);

      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      const [testResult] = writer.writeResult.mock.calls[0];

      expect(testResult.steps.map((step) => step.name)).toEqual([
        "1: lambda",
        "2: lambda",
        "1.1: log",
        "2.1: log",
        "2.3: log",
      ]);
      expect(testResult.steps[0].steps.map((step) => step.name)).toEqual(["1.2: lambda"]);
      expect(testResult.steps[1].steps.map((step) => step.name)).toEqual(["2.2: lambda"]);
    });

    it("should ignore results with ALLURE_TESTPLAN_SKIP label", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const rootUuid = runtime.startTest({});

      runtime.updateTest(rootUuid, (result) => {
        result.labels.push({ name: "ALLURE_TESTPLAN_SKIP", value: "any" });
      });

      runtime.stopTest(rootUuid);
      runtime.writeTest(rootUuid);

      expect(writer.writeResult.mock.calls.length).toBe(0);
    });

    it("should support metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            labels: [
              {
                name: "label 1",
                value: "value 1",
              },
              {
                name: "label 2",
                value: "value 2",
              },
            ],
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const testUuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(testUuid, [
        {
          type: "metadata",
          data: {
            labels: [
              {
                name: "label 3",
                value: "value 3",
              },
            ],
          },
        },
      ]);
      runtime.stopTest(testUuid);
      runtime.writeTest(testUuid);
      runtime.writeScope(scopeUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      expect(testResult.labels).toEqual(
        expect.arrayContaining([
          {
            name: "label 1",
            value: "value 1",
          },
          {
            name: "label 2",
            value: "value 2",
          },
          {
            name: "label 3",
            value: "value 3",
          },
        ]),
      );
    });

    it("should support links metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            links: [
              {
                name: "link 1",
                url: "https://example.com/link1",
              },
              {
                name: "link 2",
                url: "https://example.com/link2",
              },
            ],
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const testUuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(testUuid, [
        {
          type: "metadata",
          data: {
            links: [
              {
                name: "link 3",
                url: "https://example.com/link3",
              },
            ],
          },
        },
      ]);
      runtime.stopTest(testUuid);
      runtime.writeTest(testUuid);
      runtime.writeScope(scopeUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      expect(testResult.links).toEqual(
        expect.arrayContaining([
          {
            name: "link 1",
            url: "https://example.com/link1",
          },
          {
            name: "link 2",
            url: "https://example.com/link2",
          },
          {
            name: "link 3",
            url: "https://example.com/link3",
          },
        ]),
      );
    });

    it("should support parameters metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            parameters: [
              {
                name: "name 1",
                value: "value 1",
              },
              {
                name: "name 2",
                value: "value 2",
              },
            ],
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const testUuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(testUuid, [
        {
          type: "metadata",
          data: {
            parameters: [
              {
                name: "name 3",
                value: "value 3",
              },
            ],
          },
        },
      ]);
      runtime.stopTest(testUuid);
      runtime.writeTest(testUuid);
      runtime.writeScope(scopeUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      expect(testResult.parameters).toEqual(
        expect.arrayContaining([
          {
            name: "name 1",
            value: "value 1",
          },
          {
            name: "name 2",
            value: "value 2",
          },
          {
            name: "name 3",
            value: "value 3",
          },
        ]),
      );
    });

    it("should calculate historyId considering parameters from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            parameters: [
              {
                name: "name 1",
                value: "value 1",
              },
              {
                name: "name 2",
                value: "value 2",
              },
            ],
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const fullName = "full name " + randomInt(1000);
      const testUuid = runtime.startTest({ fullName }, [scopeUuid]);
      runtime.applyRuntimeMessages(testUuid, [
        {
          type: "metadata",
          data: {
            parameters: [
              {
                name: "name 3",
                value: "value 3",
              },
            ],
          },
        },
      ]);
      runtime.stopTest(testUuid);
      runtime.writeTest(testUuid);
      runtime.writeScope(scopeUuid);

      const [testResult] = writer.writeResult.mock.calls[0];
      expect(testResult.historyId).toEqual(
        getTestResultHistoryId({
          fullName,
          parameters: [
            {
              name: "name 1",
              value: "value 1",
            },
            {
              name: "name 2",
              value: "value 2",
            },
            {
              name: "name 3",
              value: "value 3",
            },
          ],
        } as TestResult),
      );
    });

    it("should support description metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            description: "from hook",
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const test1Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(test1Uuid, [
        {
          type: "metadata",
          data: {
            description: "from test",
          },
        },
      ]);
      runtime.stopTest(test1Uuid);
      runtime.writeTest(test1Uuid);

      const test2Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.stopTest(test2Uuid);
      runtime.writeTest(test2Uuid);
      runtime.writeScope(scopeUuid);

      const [[tr1], [tr2]] = writer.writeResult.mock.calls;
      expect(tr1.description).toEqual("from test");
      expect(tr2.description).toEqual("from hook");
    });

    it("should support descriptionHtml metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            descriptionHtml: "from hook",
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const test1Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(test1Uuid, [
        {
          type: "metadata",
          data: {
            descriptionHtml: "from test",
          },
        },
      ]);
      runtime.stopTest(test1Uuid);
      runtime.writeTest(test1Uuid);

      const test2Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.stopTest(test2Uuid);
      runtime.writeTest(test2Uuid);
      runtime.writeScope(scopeUuid);

      const [[tr1], [tr2]] = writer.writeResult.mock.calls;
      expect(tr1.descriptionHtml).toEqual("from test");
      expect(tr2.descriptionHtml).toEqual("from hook");
    });

    it("should support precondition metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            precondition: "from hook",
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const test1Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(test1Uuid, [
        {
          type: "metadata",
          data: {
            precondition: "from test",
          },
        },
      ]);
      runtime.stopTest(test1Uuid);
      runtime.writeTest(test1Uuid);

      const test2Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.stopTest(test2Uuid);
      runtime.writeTest(test2Uuid);
      runtime.writeScope(scopeUuid);

      const [[tr1], [tr2]] = writer.writeResult.mock.calls;
      expect(tr1.precondition).toEqual("from test");
      expect(tr2.precondition).toEqual("from hook");
    });

    it("should support preconditionHtml metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            preconditionHtml: "from hook",
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const test1Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(test1Uuid, [
        {
          type: "metadata",
          data: {
            preconditionHtml: "from test",
          },
        },
      ]);
      runtime.stopTest(test1Uuid);
      runtime.writeTest(test1Uuid);

      const test2Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.stopTest(test2Uuid);
      runtime.writeTest(test2Uuid);
      runtime.writeScope(scopeUuid);

      const [[tr1], [tr2]] = writer.writeResult.mock.calls;
      expect(tr1.preconditionHtml).toEqual("from test");
      expect(tr2.preconditionHtml).toEqual("from hook");
    });

    it("should support expectedResult metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            expectedResult: "from hook",
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const test1Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(test1Uuid, [
        {
          type: "metadata",
          data: {
            expectedResult: "from test",
          },
        },
      ]);
      runtime.stopTest(test1Uuid);
      runtime.writeTest(test1Uuid);

      const test2Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.stopTest(test2Uuid);
      runtime.writeTest(test2Uuid);
      runtime.writeScope(scopeUuid);

      const [[tr1], [tr2]] = writer.writeResult.mock.calls;
      expect(tr1.expectedResult).toEqual("from test");
      expect(tr2.expectedResult).toEqual("from hook");
    });

    it("should support expectedResultHtml metadata messages from before fixtures", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const scopeUuid = runtime.startScope();
      const fixtureUuid = runtime.startFixture(scopeUuid, "before", {})!;
      runtime.applyRuntimeMessages(fixtureUuid, [
        {
          type: "metadata",
          data: {
            expectedResultHtml: "from hook",
          },
        },
      ]);
      runtime.stopFixture(fixtureUuid);
      const test1Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.applyRuntimeMessages(test1Uuid, [
        {
          type: "metadata",
          data: {
            expectedResultHtml: "from test",
          },
        },
      ]);
      runtime.stopTest(test1Uuid);
      runtime.writeTest(test1Uuid);

      const test2Uuid = runtime.startTest({}, [scopeUuid]);
      runtime.stopTest(test2Uuid);
      runtime.writeTest(test2Uuid);
      runtime.writeScope(scopeUuid);

      const [[tr1], [tr2]] = writer.writeResult.mock.calls;
      expect(tr1.expectedResultHtml).toEqual("from test");
      expect(tr2.expectedResultHtml).toEqual("from hook");
    });

    it("should write only the precondition and expected result formats that were set", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      const testUuid = runtime.startTest({});
      runtime.applyRuntimeMessages(testUuid, [
        {
          type: "metadata",
          data: {
            precondition: "A registered user exists and is **signed out**.",
          },
        },
        {
          type: "metadata",
          data: {
            expectedResultHtml: "<p>The user is redirected to the <strong>dashboard</strong>.</p>",
          },
        },
      ]);
      runtime.stopTest(testUuid);
      runtime.writeTest(testUuid);

      const [[tr]] = writer.writeResult.mock.calls;
      expect(tr.precondition).toEqual("A registered user exists and is **signed out**.");
      expect(tr.expectedResultHtml).toEqual("<p>The user is redirected to the <strong>dashboard</strong>.</p>");
      expect(tr).not.toHaveProperty("preconditionHtml");
      expect(tr).not.toHaveProperty("expectedResult");
    });
  });

  describe("load well-known writers", () => {
    it("should load MessageWriter", () => {
      new ReporterRuntime({ writer: "MessageWriter" });
    });
    it("should load FileSystemWriter", () => {
      new ReporterRuntime({ writer: "FileSystemWriter" });
    });
    it("should load InMemoryWriter", () => {
      new ReporterRuntime({ writer: "InMemoryWriter" });
    });
  });

  describe("globals", () => {
    it("should handle global runtime message in applyRuntimeMessages", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      runtime.applyRuntimeMessages("some-root", [
        {
          type: "global_error",
          data: {
            message: "from rooted runtime apply",
          },
        },
      ]);

      expect(writer.writeGlobals).toHaveBeenCalledTimes(1);
      expect(writer.writeGlobals.mock.calls[0][1]).toEqual({
        attachments: [],
        errors: [
          {
            message: "from rooted runtime apply",
            timestamp: expect.any(Number),
          },
        ],
      });
    });

    it("should handle mixed scoped and global messages in applyRuntimeMessages", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });
      const testUuid = runtime.startTest({ name: "test" });

      runtime.applyRuntimeMessages(testUuid, [
        {
          type: "attachment_content",
          data: {
            name: "scoped-attachment",
            content: Buffer.from("scoped-content", "utf-8").toString("base64"),
            encoding: "base64",
            contentType: "text/plain",
          },
        },
        {
          type: "global_error",
          data: {
            message: "global-error",
          },
        },
      ]);

      runtime.stopTest(testUuid);
      runtime.writeTest(testUuid);

      expect(writer.writeAttachment).toHaveBeenCalledTimes(1);
      expect(writer.writeGlobals).toHaveBeenCalledTimes(1);
      expect(writer.writeGlobals.mock.calls[0][1]).toEqual({
        attachments: [],
        errors: [
          {
            message: "global-error",
            timestamp: expect.any(Number),
          },
        ],
      });
      expect(writer.writeResult).toHaveBeenCalledWith(
        expect.objectContaining({
          attachments: [expect.objectContaining({ name: "scoped-attachment", type: "text/plain" })],
        }),
      );
    });

    it("should ignore rootless non-global runtime messages in applyGlobalRuntimeMessages", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      runtime.applyGlobalRuntimeMessages([
        {
          type: "attachment_content",
          data: {
            name: "test-only",
            content: Buffer.from("should-be-ignored", "utf-8").toString("base64"),
            encoding: "base64",
            contentType: "text/plain",
          },
        },
      ]);

      expect(writer.writeAttachment).not.toHaveBeenCalled();
      expect(writer.writeGlobals).not.toHaveBeenCalled();
    });

    it("should ignore rootless non-global runtime messages and keep global ones", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      runtime.applyGlobalRuntimeMessages([
        {
          type: "attachment_content",
          data: {
            name: "test-only",
            content: Buffer.from("should-be-ignored", "utf-8").toString("base64"),
            encoding: "base64",
            contentType: "text/plain",
          },
        },
        {
          type: "global_attachment_content",
          data: {
            name: "global-log",
            content: Buffer.from("hello", "utf-8").toString("base64"),
            encoding: "base64",
            contentType: "text/plain",
          },
        },
        {
          type: "global_error",
          data: {
            message: "global setup failed",
            trace: "stack",
          },
        },
      ]);

      expect(writer.writeAttachment).toHaveBeenCalledTimes(1);
      expect(writer.writeGlobals).toHaveBeenCalledTimes(2);
      const globalsPayloads = writer.writeGlobals.mock.calls.map(([, globals]) => globals);
      expect(globalsPayloads).toEqual(
        expect.arrayContaining([
          {
            attachments: [
              expect.objectContaining({ name: "global-log", type: "text/plain", timestamp: expect.any(Number) }),
            ],
            errors: [],
          },
          {
            attachments: [],
            errors: [
              expect.objectContaining({
                message: "global setup failed",
                trace: "stack",
                timestamp: expect.any(Number),
              }),
            ],
          },
        ]),
      );
    });

    it("should write global attachments and errors", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      runtime.applyGlobalRuntimeMessages([
        {
          type: "global_attachment_content",
          data: {
            name: "setup-log",
            content: Buffer.from("hello", "utf-8").toString("base64"),
            encoding: "base64",
            contentType: "text/plain",
            fileExtension: ".txt",
          },
        },
        {
          type: "global_error",
          data: {
            message: "setup failed",
            trace: "stack",
          },
        },
      ]);

      expect(writer.writeAttachment).toHaveBeenCalledTimes(1);
      expect(writer.writeGlobals).toHaveBeenCalledTimes(2);

      const [[attachmentSource, content]] = writer.writeAttachment.mock.calls;
      expect(attachmentSource).toMatch(/.+\.txt/);
      expect(content.toString("utf-8")).toBe("hello");

      expect(writer.writeGlobals.mock.calls[0][0]).toMatch(/.+-globals\.json/);
      expect(writer.writeGlobals.mock.calls[1][0]).toMatch(/.+-globals\.json/);
      const globalsPayloads = writer.writeGlobals.mock.calls.map(([, globals]) => globals);
      expect(globalsPayloads).toEqual(
        expect.arrayContaining([
          {
            attachments: [
              {
                name: "setup-log",
                source: attachmentSource,
                type: "text/plain",
                timestamp: expect.any(Number),
              },
            ],
            errors: [],
          },
          {
            attachments: [],
            errors: [
              {
                message: "setup failed",
                trace: "stack",
                timestamp: expect.any(Number),
              },
            ],
          },
        ]),
      );
    });

    it("should set global timestamps within message processing window", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });
      const before = Date.now();

      runtime.applyGlobalRuntimeMessages([
        {
          type: "global_attachment_content",
          data: {
            name: "setup-log",
            content: Buffer.from("hello", "utf-8").toString("base64"),
            encoding: "base64",
            contentType: "text/plain",
            fileExtension: ".txt",
          },
        },
        {
          type: "global_error",
          data: {
            message: "setup failed",
            trace: "stack",
          },
        },
      ]);

      const after = Date.now();
      const globalsPayloads = writer.writeGlobals.mock.calls.map(([, globals]) => globals);
      const attachmentTimestamps = globalsPayloads.flatMap((globals) => globals.attachments.map((a) => a.timestamp));
      const errorTimestamps = globalsPayloads.flatMap((globals) => globals.errors.map((e) => e.timestamp));

      expect(attachmentTimestamps).toHaveLength(1);
      expect(errorTimestamps).toHaveLength(1);
      attachmentTimestamps.forEach((timestamp) => {
        expect(timestamp).toBeGreaterThanOrEqual(before);
        expect(timestamp).toBeLessThanOrEqual(after);
      });
      errorTimestamps.forEach((timestamp) => {
        expect(timestamp).toBeGreaterThanOrEqual(before);
        expect(timestamp).toBeLessThanOrEqual(after);
      });
    });

    it("should write global attachment from path", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      runtime.applyGlobalRuntimeMessages([
        {
          type: "global_attachment_path",
          data: {
            name: "setup-log",
            path: "some/path/to/file.txt",
            contentType: "text/plain",
          },
        },
      ]);

      expect(writer.writeAttachmentFromPath).toHaveBeenCalledTimes(1);
      expect(writer.writeGlobals).toHaveBeenCalledTimes(1);
      const [[source, fromPath]] = writer.writeAttachmentFromPath.mock.calls;
      expect(source).toMatch(/.+\.txt/);
      expect(fromPath).toBe("some/path/to/file.txt");

      const [[, globals]] = writer.writeGlobals.mock.calls;
      expect(globals.attachments).toEqual([
        {
          name: "setup-log",
          source,
          type: "text/plain",
          timestamp: expect.any(Number),
        },
      ]);
      expect(globals.errors).toEqual([]);
    });

    it("should create a new globals file for each global message", () => {
      const writer = mockWriter();
      const runtime = new ReporterRuntime({ writer });

      runtime.applyGlobalRuntimeMessages([
        {
          type: "global_error",
          data: {
            message: "first call",
          },
        },
      ]);
      runtime.applyGlobalRuntimeMessages([
        {
          type: "global_error",
          data: {
            message: "second call",
          },
        },
      ]);

      expect(writer.writeGlobals).toHaveBeenCalledTimes(2);
    });
  });

  describe("ShallowStepsStack", () => {
    it("should start and stop single step", () => {
      const stack = new ShallowStepsStack();

      stack.startStep({ name: "step1" });
      stack.updateStep((result) => {
        result.status = Status.PASSED;
        result.stage = Stage.FINISHED;
      });
      stack.stopStep();

      expect(stack.steps).toEqual([
        expect.objectContaining({
          name: "step1",
          steps: [],
        }),
      ]);
    });

    it("should start and stop multiple same level steps", () => {
      const stack = new ShallowStepsStack();

      stack.startStep({ name: "step1" });
      stack.stopStep();
      stack.startStep({ name: "step2" });
      stack.stopStep();
      stack.startStep({ name: "step3" });
      stack.stopStep();

      expect(stack.steps).toEqual([
        expect.objectContaining({
          name: "step1",
          steps: [],
        }),
        expect.objectContaining({
          name: "step2",
          steps: [],
        }),
        expect.objectContaining({
          name: "step3",
          steps: [],
        }),
      ]);
    });

    it("should start and stop nested steps", () => {
      const stack = new ShallowStepsStack();

      stack.startStep({ name: "step1" });
      stack.startStep({ name: "step1.1" });
      stack.startStep({ name: "step1.1.1" });
      stack.stopStep();
      stack.stopStep();
      stack.stopStep();

      expect(stack.steps).toEqual([
        expect.objectContaining({
          name: "step1",
          steps: [
            expect.objectContaining({
              name: "step1.1",
              steps: [
                expect.objectContaining({
                  name: "step1.1.1",
                  steps: [],
                }),
              ],
            }),
          ],
        }),
      ]);
    });

    it("should start and stop nested and same level steps", () => {
      const stack = new ShallowStepsStack();

      stack.startStep({ name: "step1" });
      stack.startStep({ name: "step1.1" });
      stack.startStep({ name: "step1.1.1" });
      stack.stopStep();
      stack.stopStep();
      stack.stopStep();
      stack.startStep({ name: "step2" });
      stack.stopStep();
      stack.startStep({ name: "step3" });
      stack.startStep({ name: "step3.1" });
      stack.startStep({ name: "step3.1.1" });
      stack.stopStep();
      stack.stopStep();
      stack.startStep({ name: "step3.2" });
      stack.stopStep();
      stack.stopStep();

      expect(stack.steps).toEqual([
        expect.objectContaining({
          name: "step1",
          steps: [
            expect.objectContaining({
              name: "step1.1",
              steps: [
                expect.objectContaining({
                  name: "step1.1.1",
                  steps: [],
                }),
              ],
            }),
          ],
        }),
        expect.objectContaining({
          name: "step2",
          steps: [],
        }),
        expect.objectContaining({
          name: "step3",
          steps: [
            expect.objectContaining({
              name: "step3.1",
              steps: [
                expect.objectContaining({
                  name: "step3.1.1",
                  steps: [],
                }),
              ],
            }),
            expect.objectContaining({
              name: "step3.2",
              steps: [],
            }),
          ],
        }),
      ]);
    });
  });
});
