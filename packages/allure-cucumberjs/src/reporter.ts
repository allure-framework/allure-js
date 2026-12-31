import { extname } from "node:path";

import type { IFormatterOptions, TestCaseHookDefinition } from "@cucumber/cucumber";
import { Formatter, World } from "@cucumber/cucumber";
import type * as messages from "@cucumber/messages";
import { TimeConversion } from "@cucumber/messages";
import {
  AttachmentContentEncoding,
  type PickleTag,
  StepDefinitionPatternType,
  type Tag,
  type TestStepResult,
  TestStepResultStatus,
} from "@cucumber/messages";
import type { Label, Link, TestResult } from "allure-js-commons";
import { ContentType, LabelName, Stage, Status } from "allure-js-commons";
import {
  type RuntimeMessage,
  getMessageAndTraceFromError,
  getStatusFromError,
  hasLabel,
  toGlobalErrorMessage,
} from "allure-js-commons/sdk";
import {
  ALLURE_RUNTIME_MESSAGE_CONTENT_TYPE,
  ReporterRuntime,
  applyLinkTemplate,
  createDefaultWriter,
  createStepResult,
  getEnvironmentLabels,
  getFallbackTestCaseIdLabel,
  getFrameworkLabel,
  getHostLabel,
  getLanguageLabel,
  getPackageLabel,
  getProjectName,
  getThreadLabel,
  getWorstTestStepResult,
  isUrl,
  md5,
} from "allure-js-commons/sdk/reporter";

import { AllureCucumberWorld } from "./legacy.js";
import type { AllureCucumberLinkConfig, AllureCucumberReporterConfig, LabelConfig } from "./model.js";
import { getPathRelativeToProjectRoot, getPosixPathRelativeToProjectRoot, serializeCsvRow } from "./utils.js";

type TestRunHookDefinition = {
  readonly id: string;
  readonly code: Function;
};

type MutableTestRunHookDefinition = Omit<TestRunHookDefinition, "code"> & {
  code: Function;
};

const UNDEFINED_STEP_MESSAGE = "The step doesn't have an implementation.";
const UNDEFINED_TEST_MESSAGE = "The test doesn't have an implementation.";
const PENDING_STEP_MESSAGE = "The step is pending.";
const AMBIGUOUS_STEP_MESSAGE = "The step is ambiguous.";

export default class AllureCucumberReporter extends Formatter {
  private readonly afterHooks: Record<string, TestCaseHookDefinition> = {};
  private readonly beforeHooks: Record<string, TestCaseHookDefinition> = {};

  private linksConfigs: AllureCucumberLinkConfig = {};
  private labelsConfigs: LabelConfig[] = [];
  private allureRuntime: ReporterRuntime;

  private readonly documentMap: Map<string, messages.GherkinDocument> = new Map();
  private readonly scenarioMap: Map<string, messages.Scenario> = new Map();
  private readonly stepMap: Map<string, messages.Step> = new Map();
  private readonly testStepMap: Map<string, messages.TestStep> = new Map();
  private readonly stepDefinitionMap: Map<string, messages.StepDefinition> = new Map();
  private readonly pickleStepMap: Map<string, messages.PickleStep> = new Map();
  private readonly pickleMap: Map<string, messages.Pickle> = new Map();
  private readonly testCaseMap: Map<string, messages.TestCase> = new Map();
  private readonly featureNamesByTestCaseStartedId = new Map<string, string>();
  private readonly testResultUuids: Map<string, string> = new Map();
  private readonly scopeUuids: Map<string, string> = new Map();
  private readonly fixtureUuids: Map<string, string> = new Map();
  private readonly testRunHookTypes: Map<string, messages.HookType | undefined> = new Map();
  private readonly testRunHookStartedMap: Map<string, string> = new Map();
  // executions of test run hooks running in this process, by hook id
  private readonly runningTestRunHooks: Map<string, string> = new Map();
  private readonly reportedTestRunHookStartedIds: Set<string> = new Set();

  constructor(options: IFormatterOptions) {
    super(options);

    const { resultsDir, links, labels, ...rest } = options.parsedArgvOptions as AllureCucumberReporterConfig;

    this.allureRuntime = new ReporterRuntime({
      writer: createDefaultWriter({ resultsDir }),
      links,
      ...rest,
    });
    this.linksConfigs = links || {};
    this.labelsConfigs = labels || [];

    options.eventBroadcaster.on("envelope", this.parseEnvelope.bind(this));

    this.beforeHooks = options.supportCodeLibrary.beforeTestCaseHookDefinitions.reduce(
      (acc, hook) => Object.assign(acc, { [hook.id]: hook }),
      {},
    );
    this.afterHooks = options.supportCodeLibrary.afterTestCaseHookDefinitions.reduce(
      (acc, hook) => Object.assign(acc, { [hook.id]: hook }),
      {},
    );
    this.installTestRunHookGlobalErrorSupport(options.supportCodeLibrary.beforeTestRunHookDefinitions, "before");
    this.installTestRunHookGlobalErrorSupport(options.supportCodeLibrary.afterTestRunHookDefinitions, "after");
    // set AllureCucumberWorld for single thread mode
    if (options.supportCodeLibrary.World === World) {
      // @ts-ignore
      // noinspection JSConstantReassignment
      options.supportCodeLibrary.World = AllureCucumberWorld;
    }
  }

  private get tagsIgnorePatterns(): RegExp[] {
    const { labelsConfigs, linksConfigs } = this;
    const linkConfigEntries = Object.entries(linksConfigs).map(([, v]) => v);
    return [...labelsConfigs, ...linkConfigEntries].flatMap(({ pattern }) => pattern);
  }

  private getHookName(hookId: string) {
    return this.beforeHooks[hookId]?.name ?? this.afterHooks[hookId]?.name ?? "hook";
  }

  private installTestRunHookGlobalErrorSupport(hooks: readonly TestRunHookDefinition[], type: "before" | "after") {
    hooks.forEach((hook) => {
      const originalCode = hook.code;
      const hookName = type === "before" ? "BeforeAll hook" : "AfterAll hook";
      const runTestRunHook = this.runTestRunHook.bind(this);
      const runCallbackTestRunHook = this.runCallbackTestRunHook.bind(this);

      (hook as MutableTestRunHookDefinition).code =
        originalCode.length > 0
          ? function (this: unknown, callback: (error?: unknown, result?: unknown) => void) {
              return runCallbackTestRunHook(hook.id, hookName, originalCode, this, callback);
            }
          : function (this: unknown) {
              return runTestRunHook(hook.id, hookName, () => originalCode.call(this));
            };
    });
  }

  private runTestRunHook<T>(hookId: string, name: string, runHook: () => T): T {
    try {
      const result = runHook();

      if (isPromiseLike(result)) {
        return result.then(
          (value) => value,
          (error) => {
            this.emitTestRunHookGlobalError(hookId, name, error);
            return deferReject(error);
          },
        ) as T;
      }

      return result;
    } catch (error) {
      this.emitTestRunHookGlobalError(hookId, name, error);
      return deferReject(error) as T;
    }
  }

  private runCallbackTestRunHook(
    hookId: string,
    name: string,
    originalCode: Function,
    thisArg: unknown,
    callback: (error?: unknown, result?: unknown) => void,
  ) {
    let finished = false;
    const finish = (error?: unknown, result?: unknown) => {
      if (!finished) {
        finished = true;
        if (error) {
          this.emitTestRunHookGlobalError(hookId, name, error);
        }
      }
      if (error) {
        setImmediate(() => callback(error, result));
        return;
      }

      callback(error, result);
    };

    try {
      const result = originalCode.call(thisArg, finish);

      if (isPromiseLike(result)) {
        result.catch((error) => finish(error));
      }

      return result;
    } catch (error) {
      finish(error);
      throw error;
    }
  }

  private emitTestRunHookGlobalError(hookId: string, name: string, error: unknown): void {
    // the same execution is reported again with the testRunHookFinished message (Cucumber 12.3+)
    const testRunHookStartedId = this.runningTestRunHooks.get(hookId);
    if (testRunHookStartedId) {
      this.reportedTestRunHookStartedIds.add(testRunHookStartedId);
    }
    this.allureRuntime.applyGlobalRuntimeMessages([
      toGlobalErrorMessage({
        name,
        details: getMessageAndTraceFromError(this.toError(error)),
        status: getStatusFromError(error),
      }),
    ]);
  }

  private toError(error: unknown): Error {
    if (error instanceof Error) {
      return error;
    }

    return new Error(String(error));
  }

  private parseEnvelope(envelope: messages.Envelope) {
    switch (true) {
      case !!envelope.stepDefinition:
        this.stepDefinitionMap.set(envelope.stepDefinition.id, envelope.stepDefinition);
        break;
      case !!envelope.hook:
        this.testRunHookTypes.set(envelope.hook.id, envelope.hook.type);
        break;
      case !!envelope.testRunHookStarted:
        this.testRunHookStartedMap.set(envelope.testRunHookStarted.id, envelope.testRunHookStarted.hookId);
        this.runningTestRunHooks.set(envelope.testRunHookStarted.hookId, envelope.testRunHookStarted.id);
        break;
      case !!envelope.testRunHookFinished:
        this.onTestRunHookFinished(envelope.testRunHookFinished);
        break;
      case !!envelope.gherkinDocument:
        this.onGherkinDocument(envelope.gherkinDocument);
        break;
      case !!envelope.pickle:
        this.onPickle(envelope.pickle);
        break;
      case !!envelope.testCase:
        this.onTestCase(envelope.testCase);
        break;
      case !!envelope.testCaseStarted:
        this.onTestCaseStarted(envelope.testCaseStarted);
        break;
      case !!envelope.testCaseFinished:
        this.onTestCaseFinished(envelope.testCaseFinished);
        break;
      case !!envelope.attachment:
        this.onAttachment(envelope.attachment);
        break;
      case !!envelope.testStepStarted:
        this.onTestStepStarted(envelope.testStepStarted);
        break;
      case !!envelope.testStepFinished:
        this.onTestStepFinished(envelope.testStepFinished);
        break;
      case !!envelope.testRunFinished:
        this.onTestRunFinished();
        break;
    }
  }

  private parseTagsLabels(tags: readonly (Tag | PickleTag)[]): Label[] {
    const labels: Label[] = [];

    if (this.labelsConfigs.length === 0) {
      return labels;
    }

    this.labelsConfigs.forEach((matcher) => {
      const matchedTags = tags.filter((tag) => matcher.pattern.some((pattern) => pattern.test(tag.name)));
      const matchedLabels = matchedTags.map((tag) => {
        const tagValue = tag.name.replace(/^@\S+:/, "");

        return {
          name: matcher.name,
          value: tagValue,
        };
      });

      labels.push(...matchedLabels);
    });

    return labels;
  }

  private parsePickleTags(tags: readonly PickleTag[]): Label[] {
    return tags
      .filter((tag) => !this.tagsIgnorePatterns.some((pattern) => pattern.test(tag.name)))
      .map((tag) => ({
        name: LabelName.TAG,
        value: tag.name,
      }));
  }

  private parseTagsLinks(tags: readonly (Tag | PickleTag)[]): Link[] {
    const tagKeyRe = /^@\S+=/;
    const links: Link[] = [];

    if (Object.keys(this.linksConfigs).length === 0) {
      return links;
    }

    Object.entries(this.linksConfigs).forEach(([type, matcher]) => {
      const matchedTags = tags.filter((tag) => matcher.pattern.some((pattern) => pattern.test(tag.name)));
      const matchedLinks = matchedTags.map((tag) => {
        const tagValue = tag.name.replace(tagKeyRe, "");

        if (isUrl(tagValue)) {
          return { url: tagValue, type };
        }

        return {
          url: applyLinkTemplate(matcher.urlTemplate, tagValue) || tagValue,
          type,
          name: matcher.nameTemplate !== undefined ? applyLinkTemplate(matcher.nameTemplate, tagValue) : undefined,
        };
      });

      links.push(...matchedLinks);
    });

    return links;
  }

  private parseStatus(stepResult: TestStepResult): Status | undefined {
    const error = this.exceptionToError(stepResult.message, stepResult.exception);
    switch (stepResult.status) {
      case TestStepResultStatus.FAILED:
        return error ? getStatusFromError(error) : Status.FAILED;
      case TestStepResultStatus.PASSED:
        return Status.PASSED;
      case TestStepResultStatus.SKIPPED:
        return Status.SKIPPED;
      // Cucumber's definition statuses fail strict runs. Since this reporter
      // derives scenario status from steps, they must outrank passed steps.
      case TestStepResultStatus.AMBIGUOUS:
      case TestStepResultStatus.PENDING:
      case TestStepResultStatus.UNDEFINED:
      case TestStepResultStatus.UNKNOWN:
        return Status.BROKEN;
      default:
        return undefined;
    }
  }

  private onRule(data: messages.Rule): void {
    data.children?.forEach((c) => {
      if (c.scenario) {
        this.onScenario(c.scenario);
      }
    });
  }

  private onGherkinDocument(data: messages.GherkinDocument): void {
    if (data.uri) {
      this.documentMap.set(data.uri, data);
    }

    data.feature?.children?.forEach((c) => {
      if (c.rule) {
        this.onRule(c.rule);
      } else if (c.scenario) {
        this.onScenario(c.scenario);
      } else if (c.background) {
        c.background.steps.forEach((step) => this.stepMap.set(step.id, step));
      }
    });
  }

  private onScenario(data: messages.Scenario): void {
    this.scenarioMap.set(data.id, data);
    data.steps.forEach((step) => this.stepMap.set(step.id, step));
  }

  private onPickle(data: messages.Pickle): void {
    this.pickleMap.set(data.id, data);
    data.steps.forEach((ps) => this.pickleStepMap.set(ps.id, ps));
  }

  private onTestCase(data: messages.TestCase): void {
    this.testCaseMap.set(data.id, data);
    data.testSteps.forEach((ts) => this.testStepMap.set(ts.id, ts));
  }

  private onTestCaseStarted(data: messages.TestCaseStarted) {
    const testCase = this.testCaseMap.get(data.testCaseId)!;
    const pickle = this.pickleMap.get(testCase.pickleId)!;
    const doc = this.documentMap.get(pickle.uri)!;
    const [scenarioId, ...astIds] = pickle.astNodeIds;
    const scenario = this.scenarioMap.get(scenarioId);

    const projectName = getProjectName();
    const posixPath = getPosixPathRelativeToProjectRoot(pickle);
    const fullNameBase = projectName ? `${projectName}:${posixPath}` : posixPath;
    const fullName = `${fullNameBase}#${pickle.name}`;
    const testCaseId = md5(`${fullNameBase}#${scenario?.name ?? pickle.name}`);
    const legacyTestCaseId = md5(`${posixPath}#${scenario?.name ?? pickle.name}`);
    const result: Partial<TestResult> = {
      name: pickle.name,
      description: (scenario?.description || doc?.feature?.description || "").trim(),
      labels: [],
      links: [],
      start: TimeConversion.timestampToMillisecondsSinceEpoch(data.timestamp),
      testCaseId,
      fullName,
    };

    result.labels!.push(...getEnvironmentLabels());
    result.labels!.push(
      getLanguageLabel(),
      getFrameworkLabel("cucumberjs"),
      getPackageLabel(getPathRelativeToProjectRoot(pickle)),
      getFallbackTestCaseIdLabel(legacyTestCaseId),
      getHostLabel(),
      getThreadLabel(data.workerId),
    );

    const pickleLabels = this.parsePickleTags(pickle.tags || []);
    const featureLabels = this.parseTagsLabels(doc?.feature?.tags || []);
    const featureLinks = this.parseTagsLinks(doc?.feature?.tags || []);
    const scenarioLabels = this.parseTagsLabels(scenario?.tags || []);
    const scenarioLinks = this.parseTagsLinks(scenario?.tags || []);

    // remove feature file name from the title path
    const titlePath = posixPath
      .split("/")
      .slice(0, -1)
      .concat([doc?.feature?.name].filter(Boolean) as string[]);
    result.titlePath = projectName ? [projectName, ...titlePath] : titlePath;
    // Cucumber pickles also inherit tags from Rules and the applicable Examples block.
    // Configured metadata tags are excluded from the generic tag labels.
    const alreadyParsedTagIds = new Set(
      [...(doc?.feature?.tags || []), ...(scenario?.tags || [])].map((tag) => tag.id),
    );
    const inheritedTags = (pickle.tags || []).filter((tag) => !alreadyParsedTagIds.has(tag.astNodeId));
    const inheritedLabels = this.parseTagsLabels(inheritedTags);
    const inheritedLinks = this.parseTagsLinks(inheritedTags);

    result.labels!.push(...featureLabels, ...scenarioLabels, ...inheritedLabels, ...pickleLabels);
    result.links!.push(...featureLinks, ...scenarioLinks, ...inheritedLinks);

    const scopeUuid = this.allureRuntime.startScope();

    this.scopeUuids.set(data.id, scopeUuid);

    const testUuid = this.allureRuntime.startTest(result, [scopeUuid]);

    this.testResultUuids.set(data.id, testUuid);

    if (doc?.feature) {
      this.featureNamesByTestCaseStartedId.set(data.id, doc.feature.name);
    }

    if (!scenario?.examples) {
      return;
    }

    for (const example of scenario.examples) {
      const exampleName = example?.name ? `Examples: ${example.name}` : "Examples";
      const parameterNames = example?.tableHeader?.cells.map((cell) => cell.value);
      const csvDataTableHeader = parameterNames ? serializeCsvRow(parameterNames) : "";

      const currentRow = example?.tableBody?.find((tb) => astIds.includes(tb.id));
      if (currentRow) {
        const parameters = currentRow.cells.map((cell, index) => {
          const paramName = parameterNames && parameterNames.length > index ? parameterNames[index] : `arg${index}`;
          const paramValue = cell.value;
          return {
            name: paramName,
            value: paramValue,
          };
        });

        this.allureRuntime.updateTest(testUuid, (tr) => (tr.parameters = [...tr.parameters, ...parameters]));
      }

      const csvDataTableBody =
        example?.tableBody.map((row) => serializeCsvRow(row.cells.map((cell) => cell.value))).join("\n") || "";

      if (!csvDataTableHeader && !csvDataTableBody) {
        continue;
      }

      const csvDataTable = `${csvDataTableHeader}\n${csvDataTableBody}\n`;

      this.allureRuntime.writeAttachment(testUuid, null, exampleName, Buffer.from(csvDataTable, "utf-8"), {
        contentType: ContentType.CSV,
        fileExtension: ".csv",
      });
    }
  }

  private onTestCaseFinished(data: messages.TestCaseFinished) {
    const testUuid = this.testResultUuids.get(data.testCaseStartedId);
    if (!testUuid) {
      return;
    }

    this.allureRuntime.updateTest(testUuid, (result) => {
      const step = getWorstTestStepResult(result.steps);
      result.status = step?.status ?? Status.PASSED;
      result.stage = Stage.FINISHED;

      if (step) {
        if (step.statusDetails?.message === UNDEFINED_STEP_MESSAGE) {
          result.statusDetails = {
            message: UNDEFINED_TEST_MESSAGE,
          };
        } else if (step.status === undefined) {
          result.statusDetails = {
            message: UNDEFINED_TEST_MESSAGE,
          };
        } else {
          result.statusDetails = {
            ...result.statusDetails,
            ...step.statusDetails,
          };
        }
      }
    });
    this.allureRuntime.stopTest(testUuid, { stop: TimeConversion.timestampToMillisecondsSinceEpoch(data.timestamp) });
    const featureName = this.featureNamesByTestCaseStartedId.get(data.testCaseStartedId);
    if (featureName !== undefined) {
      this.featureNamesByTestCaseStartedId.delete(data.testCaseStartedId);
      // Runtime and global metadata can supply the feature before the result is written.
      this.allureRuntime.updateTest(testUuid, (result) => {
        if (!hasLabel(result, LabelName.FEATURE)) {
          result.labels.push({ name: LabelName.FEATURE, value: featureName });
        }
      });
    }
    this.allureRuntime.writeTest(testUuid);
    this.testResultUuids.delete(data.testCaseStartedId);

    const scopeUuid = this.scopeUuids.get(data.testCaseStartedId);
    if (scopeUuid) {
      this.allureRuntime.writeScope(scopeUuid);
      this.scopeUuids.delete(data.testCaseStartedId);
    }
  }

  private onTestStepStarted(data: messages.TestStepStarted) {
    const testUuid = this.testResultUuids.get(data.testCaseStartedId)!;
    const step = this.testStepMap.get(data.testStepId)!;
    if (step.hookId) {
      const scopeUuid = this.scopeUuids.get(data.testCaseStartedId);
      if (!scopeUuid) {
        return;
      }

      const beforeHook = step.hookId && this.beforeHooks[step.hookId];
      const afterHook = step.hookId && this.afterHooks[step.hookId];

      const type = beforeHook ? "before" : afterHook ? "after" : undefined;
      if (!type) {
        return;
      }
      const name = beforeHook ? beforeHook.name : afterHook ? afterHook.name : "hook";
      if (name === "ALLURE_FIXTURE_IGNORE") {
        return;
      }

      const fixtureUuid = this.allureRuntime.startFixture(scopeUuid, type, {
        name,
        stage: Stage.RUNNING,
        start: TimeConversion.timestampToMillisecondsSinceEpoch(data.timestamp),
      });
      if (fixtureUuid) {
        this.fixtureUuids.set(data.testCaseStartedId, fixtureUuid);
      }
      return;
    }

    if (!step.pickleStepId) {
      return;
    }

    const stepPickle = this.pickleStepMap.get(step.pickleStepId)!;

    if (!stepPickle) {
      return;
    }

    const stepKeyword =
      stepPickle.astNodeIds
        .map((astNodeId) => this.stepMap.get(astNodeId))
        .map((stepAstNode) => stepAstNode?.keyword)
        .find((keyword) => keyword !== undefined) || "";

    const stepUuid = this.allureRuntime.startStep(testUuid, undefined, {
      ...createStepResult(),
      name: `${stepKeyword}${stepPickle.text}`,
      start: TimeConversion.timestampToMillisecondsSinceEpoch(data.timestamp),
    });

    if (!stepPickle.argument?.dataTable) {
      return;
    }

    const csvDataTable = stepPickle.argument.dataTable.rows.reduce(
      (acc, row) => `${acc + serializeCsvRow(row.cells.map((cell) => cell.value))}\n`,
      "",
    );

    this.allureRuntime.writeAttachment(testUuid, stepUuid, "Data table", Buffer.from(csvDataTable, "utf-8"), {
      contentType: ContentType.CSV,
      fileExtension: ".csv",
    });
  }

  private onTestStepFinished(data: messages.TestStepFinished) {
    const step = this.testStepMap.get(data.testStepId);
    if (!step) {
      return;
    }

    const status = this.parseStatus(data.testStepResult);
    const stage = status !== Status.SKIPPED ? Stage.FINISHED : Stage.PENDING;
    const error = this.exceptionToError(data.testStepResult.message, data.testStepResult.exception);

    if (step.hookId) {
      const fixtureUuid = this.fixtureUuids.get(data.testCaseStartedId);
      if (!fixtureUuid) {
        return;
      }

      this.allureRuntime.updateFixture(fixtureUuid, (r) => {
        r.stage = stage;
        r.status = status;

        if (error) {
          r.statusDetails = {
            ...r.statusDetails,
            ...getMessageAndTraceFromError(error),
          };
        }
      });
      if (error) {
        this.allureRuntime.applyGlobalRuntimeMessages([
          toGlobalErrorMessage({
            name: this.getHookName(step.hookId),
            details: getMessageAndTraceFromError(error),
            status: status ?? getStatusFromError(error),
          }),
        ]);
      }
      this.allureRuntime.stopFixture(fixtureUuid, {
        stop: TimeConversion.timestampToMillisecondsSinceEpoch(data.timestamp),
      });
      this.fixtureUuids.delete(data.testCaseStartedId);
      return;
    }

    const testUuid = this.testResultUuids.get(data.testCaseStartedId)!;
    const currentStep = this.allureRuntime.currentStep(testUuid);

    if (!currentStep) {
      return;
    }

    this.allureRuntime.updateStep(currentStep, (r) => {
      r.status = status;
      r.stage = stage;

      if (data.testStepResult.status === TestStepResultStatus.UNDEFINED || status === undefined) {
        r.statusDetails = {
          message: UNDEFINED_STEP_MESSAGE,
        };
        return;
      }

      if (data.testStepResult.status === TestStepResultStatus.PENDING) {
        r.statusDetails = {
          message: data.testStepResult.message ?? PENDING_STEP_MESSAGE,
        };
        return;
      }

      if (data.testStepResult.status === TestStepResultStatus.AMBIGUOUS) {
        r.statusDetails = {
          message: data.testStepResult.message ?? this.getAmbiguousStepMessage(step),
        };
        return;
      }

      if (error) {
        r.statusDetails = {
          ...r.statusDetails,
          ...getMessageAndTraceFromError(error),
        };
      }
    });

    this.allureRuntime.stopStep(currentStep, {
      stop: TimeConversion.timestampToMillisecondsSinceEpoch(data.timestamp),
    });
  }

  private onAttachment(message: messages.Attachment): void {
    const fixtureUuid = message.testCaseStartedId ? this.fixtureUuids.get(message.testCaseStartedId) : undefined;
    const testUuid = message.testCaseStartedId ? this.testResultUuids.get(message.testCaseStartedId) : undefined;
    const rootUuid = fixtureUuid ?? testUuid;

    if (message.mediaType === "application/vnd.allure.skipcucumber+json") {
      if (testUuid) {
        this.allureRuntime.updateTest(testUuid, (result) => {
          result.labels.push({ name: "ALLURE_TESTPLAN_SKIP", value: "true" });
        });
      }
      return;
    }

    if (message.mediaType === ALLURE_RUNTIME_MESSAGE_CONTENT_TYPE) {
      if (fixtureUuid && testUuid) {
        const runtimeMessages = this.parseRuntimeMessages(message.body);
        const hasPlaywrightTrace = runtimeMessages.some(
          (msg) =>
            (msg.type === "attachment_content" || msg.type === "attachment_path") &&
            msg.data.contentType === ContentType.PLAYWRIGHT_TRACE,
        );
        if (hasPlaywrightTrace) {
          this.applyRuntimeAttachmentMessages(testUuid, message.body);
          return;
        }
      }
      this.applyRuntimeAttachmentMessages(rootUuid, message.body);
      return;
    }

    if (!rootUuid) {
      return;
    }

    const encoding: BufferEncoding = message.contentEncoding === AttachmentContentEncoding.BASE64 ? "base64" : "utf-8";

    this.allureRuntime.applyRuntimeMessages(rootUuid, [
      {
        type: "attachment_content",
        data: {
          name: message.fileName ?? "Attachment",
          content: Buffer.from(message.body, encoding).toString("base64"),
          encoding: "base64",
          contentType: message.mediaType,
          fileExtension: message.fileName ? extname(message.fileName) : undefined,
          wrapInStep: true,
        },
      },
    ]);
  }

  private parseRuntimeMessages(messageBody: string): RuntimeMessage[] {
    const parsedMessage = JSON.parse(messageBody) as RuntimeMessage | RuntimeMessage[];
    return Array.isArray(parsedMessage) ? parsedMessage : [parsedMessage];
  }

  private applyRuntimeAttachmentMessages(rootUuid: string | undefined, messageBody: string): void {
    const runtimeMessages = this.parseRuntimeMessages(messageBody);
    if (rootUuid) {
      this.allureRuntime.applyRuntimeMessages(rootUuid, runtimeMessages);
    } else {
      this.allureRuntime.applyGlobalRuntimeMessages(runtimeMessages);
    }
  }

  // Cucumber 12.3+ reports test run hooks with messages. In parallel mode they run in workers,
  // where the patched hook code isn't used, so the messages are the only source of their errors
  private onTestRunHookFinished(data: messages.TestRunHookFinished) {
    const hookId = this.testRunHookStartedMap.get(data.testRunHookStartedId);

    if (hookId && this.runningTestRunHooks.get(hookId) === data.testRunHookStartedId) {
      this.runningTestRunHooks.delete(hookId);
    }

    // dry runs report every test run hook as skipped
    if (
      !hookId ||
      data.result.status !== TestStepResultStatus.FAILED ||
      this.reportedTestRunHookStartedIds.has(data.testRunHookStartedId)
    ) {
      return;
    }

    const name = this.testRunHookTypes.get(hookId) === "AFTER_TEST_RUN" ? "AfterAll hook" : "BeforeAll hook";
    const error = this.exceptionToError(data.result.exception?.message, data.result.exception) ?? {
      name: "Error",
      message: data.result.message ?? "",
    };

    this.allureRuntime.applyGlobalRuntimeMessages([
      toGlobalErrorMessage({
        name,
        details: getMessageAndTraceFromError(error),
        status: getStatusFromError(error),
      }),
    ]);
  }

  private onTestRunFinished() {
    this.allureRuntime.writeCategoriesDefinitions();
    this.allureRuntime.writeEnvironmentInfo();
  }

  // Cucumber 13+ no longer puts the matching step definitions into the ambiguous step result
  private getAmbiguousStepMessage(step: messages.TestStep): string {
    const stepDefinitions = (step.stepDefinitionIds ?? [])
      .map((id) => this.stepDefinitionMap.get(id))
      .filter((stepDefinition) => stepDefinition !== undefined);

    if (stepDefinitions.length === 0) {
      return AMBIGUOUS_STEP_MESSAGE;
    }

    const matches = stepDefinitions.map(({ pattern, sourceReference }) => {
      const patternText =
        pattern.type === StepDefinitionPatternType.REGULAR_EXPRESSION ? `/${pattern.source}/` : pattern.source;
      const line = sourceReference.location?.line;
      const location = sourceReference.uri ? `${sourceReference.uri}${line !== undefined ? `:${line}` : ""}` : "";

      return location ? `  ${patternText} - ${location}` : `  ${patternText}`;
    });

    return ["Multiple step definitions match:", ...matches].join("\n");
  }

  private exceptionToError(message?: string, exception?: messages.Exception): Error | undefined {
    if (!exception) {
      return;
    }
    return {
      message: message ?? exception.message,
      stack: exception.stackTrace,
      name: exception.type,
    } as Error;
  }
}

const isPromiseLike = (value: unknown): value is Promise<unknown> =>
  Boolean(value) && typeof (value as Promise<unknown>).then === "function";

const deferReject = (error: unknown) => new Promise<never>((_resolve, reject) => setImmediate(() => reject(error)));
