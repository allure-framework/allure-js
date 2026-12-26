import { relative, sep } from "node:path";
import { env } from "node:process";

import type { EnvironmentContext, JestEnvironment, JestEnvironmentConfig } from "@jest/environment";
import type { Circus } from "@jest/types";
import * as allure from "allure-js-commons";
import { Stage, Status, type StatusDetails, type TestResult } from "allure-js-commons";
import { type EnvironmentInfo, type RuntimeMessage, type TestPlanV1, serialize } from "allure-js-commons/sdk";
import {
  extractMetadataFromString,
  getMessageAndTraceFromError,
  getStatusFromError,
  isPromise,
  toGlobalErrorMessage,
} from "allure-js-commons/sdk";
import {
  ReporterRuntime,
  createDefaultWriter,
  getEnvironmentLabels,
  getFallbackTestCaseIdLabel,
  getFrameworkLabel,
  getHostLabel,
  getLanguageLabel,
  getPackageLabel,
  getPosixPath,
  getProjectName,
  getSuiteLabels,
  getThreadLabel,
  includedInTestPlan,
  md5,
  parseTestPlan,
} from "allure-js-commons/sdk/reporter";
import { setGlobalTestRuntime } from "allure-js-commons/sdk/runtime";

import { AllureJestTestRuntime } from "./AllureJestTestRuntime.js";
import type { AllureJestConfig, AllureJestEnvironment, AllureJestProjectConfig, RunContext } from "./model.js";
import { getTestId, getTestPath, last, shouldHookBeSkipped } from "./utils.js";

type JestEnvironmentConstructor = new (...args: any[]) => any;
type JestEventHandler = NonNullable<JestEnvironment["handleTestEvent"]>;
type CallableJestEventHandler = (event: any, state: Circus.State) => void | PromiseLike<void> | undefined;

type TestContext = {
  scopeUuid: string;
  uuid?: string;
  fixtureUuid?: string;
};

const workerDynamicEnvironmentInfo = new Map<string, EnvironmentInfo>();

const createJestEnvironment = <T extends JestEnvironmentConstructor>(Base: T): T => {
  // @ts-expect-error (ts(2545)) Incorrect assumption about a mixin class: https://github.com/microsoft/TypeScript/issues/37142
  return class extends Base {
    testPath: string;
    testPlan?: TestPlanV1;
    runtime: ReporterRuntime;
    runContext: RunContext = {
      executables: [],
      steps: [],
      scopes: [],
      skippedTestsFullNamesByTestPlan: [],
    };

    #testContexts = new Map<object, TestContext>();
    #resultsDirKey = "";

    // config is AllureJestConfig in Jest v28 or greater. In older versions
    // it's AllureJestProjectConfig. See https://github.com/jestjs/jest/pull/12461
    constructor(config: AllureJestConfig | AllureJestProjectConfig, context: EnvironmentContext) {
      super(config as JestEnvironmentConfig, context);

      const handleTestEvent = this.handleTestEvent?.bind(this) as CallableJestEventHandler | undefined;

      // Preserve any event handler defined by the base or custom environment.
      this.handleTestEvent = ((event: any, state: Circus.State) => {
        // Capture the hook owner before a custom handler can yield or change
        // Circus's shared cursor. Runtime messages use the same native identity.
        const hookTest =
          event.name === "hook_start"
            ? (this.global.expect?.getState().currentTestIdentity?.() ?? state.currentlyRunningTest)
            : undefined;
        const handleAllureEvent = () => this.#handleTestEvent(event as Circus.Event, hookTest);

        // Keep Allure's lifecycle in sync even if the custom environment fails,
        // then rethrow the original error so Jest keeps its native behavior.
        try {
          const result = handleTestEvent?.(event, state);

          if (isPromise(result)) {
            return Promise.resolve(result).finally(handleAllureEvent);
          }
        } catch (error) {
          handleAllureEvent();
          throw error;
        }

        handleAllureEvent();
      }) as JestEventHandler;

      const projectConfig = "projectConfig" in config ? config.projectConfig : config;
      const { resultsDir, environmentInfo, ...restConfig } = projectConfig?.testEnvironmentOptions || {};
      const resultsDirKey = resultsDir ?? "";
      const dynamicEnvironmentInfo = workerDynamicEnvironmentInfo.get(resultsDirKey);
      const mergedEnvironmentInfo =
        environmentInfo || dynamicEnvironmentInfo
          ? {
              ...environmentInfo,
              ...dynamicEnvironmentInfo,
            }
          : undefined;

      this.#resultsDirKey = resultsDirKey;
      this.runtime = new ReporterRuntime({
        ...restConfig,
        environmentInfo: mergedEnvironmentInfo,
        writer: createDefaultWriter({ resultsDir }),
      });
      this.testPath = relative(projectConfig.rootDir, context.testPath);
      this.testPlan = parseTestPlan({ enableExcludedTests: true });

      // @ts-ignore
      const testRuntime = new AllureJestTestRuntime(this as AllureJestEnvironment, this.global);

      // @ts-ignore
      this.global.allure = allure;

      setGlobalTestRuntime(testRuntime);
    }

    setup() {
      return super.setup();
    }

    teardown() {
      return super.teardown();
    }

    handleAllureRuntimeMessage(message: RuntimeMessage) {
      if (message.type === "environment_info") {
        workerDynamicEnvironmentInfo.set(this.#resultsDirKey, {
          ...workerDynamicEnvironmentInfo.get(this.#resultsDirKey),
          ...message.data,
        });
      }

      const getIdentity: (() => object | undefined) | undefined = this.global.expect?.getState().currentTestIdentity;
      const identity = getIdentity?.();
      const context = getIdentity
        ? identity && this.#testContexts.get(identity)
        : last([...this.#testContexts.values()]);
      const executableUuid =
        getIdentity && identity
          ? (context?.fixtureUuid ?? context?.uuid)
          : (last(this.runContext.executables) ?? context?.fixtureUuid ?? context?.uuid);
      if (executableUuid) {
        this.runtime.applyRuntimeMessages(executableUuid, [message]);
      } else {
        this.runtime.applyGlobalRuntimeMessages([message]);
      }
    }

    #handleTestEvent(event: Circus.Event, hookTest?: Circus.TestEntry | null) {
      switch (event.name) {
        case "hook_start":
          this.#handleHookStart(event.hook, hookTest);
          break;
        case "hook_success":
          this.#handleHookPass(event.hook, event.test);
          break;
        case "hook_failure":
          this.#handleHookFail(event.hook, event.error, event.test);
          break;
        case "run_describe_start":
          this.#handleSuiteStart();
          break;
        case "run_describe_finish":
          this.#handleSuiteEnd();
          break;
        case "test_start":
          if (this.testPlan) {
            const { cleanTitle } = extractMetadataFromString(event.test.name);
            const fullName = this.#getTestFullName(event.test, cleanTitle);
            if (
              !includedInTestPlan(this.testPlan, { fullName, tags: [event.test.name] }, { enableExcludedTests: true })
            ) {
              event.test.mode = "skip";
              this.runContext.skippedTestsFullNamesByTestPlan.push(fullName);
              break;
            }
          }
          this.#handleTestScopeStart(event.test);
          break;
        case "test_fn_start":
          this.#handleTestStart(event.test);
          break;
        case "test_fn_success":
          this.#handleTestPass(event.test);
          break;
        case "test_fn_failure":
          this.#handleTestFail(event.test);
          break;
        case "test_done":
          this.#handleTestScopeStop(event.test);
          break;
        case "test_skip":
          this.#handleTestSkip(event.test);
          break;
        case "test_todo":
          this.#handleTestTodo(event.test);
          break;
        case "run_finish":
          this.#handleRunFinish();
          break;
        default:
          break;
      }
    }

    #getTestFullName(test: Circus.TestEntry, testTitle: string = test.name) {
      const newTestSuitePath = getTestPath(test.parent);
      const newTestPath = newTestSuitePath.concat(testTitle);
      const newTestId = getTestId(newTestPath);

      const projectName = getProjectName();
      const fullNamePath = getPosixPath(this.testPath);
      const fullNameBase = projectName ? `${projectName}:${fullNamePath}` : fullNamePath;
      return `${fullNameBase}#${newTestId}`;
    }

    #handleSuiteStart() {
      this.#startScope();
    }

    #handleSuiteEnd() {
      this.#stopScope();
    }

    #handleHookStart(hook: Circus.Hook, test?: Circus.TestEntry | null) {
      if (shouldHookBeSkipped(hook)) {
        return;
      }

      const context = test && hook.type.endsWith("Each") ? this.#testContexts.get(test) : undefined;
      const scopeUuid = context?.scopeUuid ?? last(this.runContext.scopes);
      const fixtureUuid = this.runtime.startFixture(scopeUuid, /after/i.test(hook.type) ? "after" : "before", {
        name: hook.type,
      })!;

      if (context) {
        context.fixtureUuid = fixtureUuid;
      } else {
        this.runContext.executables.push(fixtureUuid);
      }
    }

    #handleHookPass(hook: Circus.Hook, test?: Circus.TestEntry) {
      if (shouldHookBeSkipped(hook)) {
        return;
      }

      const context = test ? this.#testContexts.get(test) : undefined;
      const fixtureUuid = context?.fixtureUuid ?? this.runContext.executables.pop()!;
      if (context) {
        delete context.fixtureUuid;
      }

      this.runtime.updateFixture(fixtureUuid, (r) => {
        r.status = Status.PASSED;
        r.stage = Stage.FINISHED;
      });
      this.runtime.stopFixture(fixtureUuid);
    }

    #handleHookFail(hook: Circus.Hook, error: Circus.Exception, test?: Circus.TestEntry) {
      if (shouldHookBeSkipped(hook)) {
        return;
      }

      const context = test ? this.#testContexts.get(test) : undefined;
      const fixtureUuid = context?.fixtureUuid ?? this.runContext.executables.pop()!;
      if (context) {
        delete context.fixtureUuid;
      }
      const status = typeof error === "string" ? Status.BROKEN : getStatusFromError(error as Error);
      const statusDetails = typeof error === "string" ? { message: error } : getMessageAndTraceFromError(error);

      this.runtime.updateFixture(fixtureUuid, (r) => {
        r.status = status;
        r.statusDetails = statusDetails;
        r.stage = Stage.FINISHED;
      });
      this.runtime.applyGlobalRuntimeMessages([
        toGlobalErrorMessage({ name: hook.type, details: statusDetails, status }),
      ]);
      this.runtime.stopFixture(fixtureUuid);
    }

    #handleTestStart(test: Circus.TestEntry) {
      const fsPath = this.testPath.split(sep);
      const newTestSuitePath = getTestPath(test.parent);
      const projectName = getProjectName();
      const baseTitlePath = fsPath.concat(newTestSuitePath);
      const titlePath = projectName ? [projectName, ...baseTitlePath] : baseTitlePath;
      const { cleanTitle, labels, links } = extractMetadataFromString(test.name);
      const legacyTestId = getTestId(newTestSuitePath.concat(cleanTitle));
      const legacyFullName = `${getPosixPath(this.testPath)}#${legacyTestId}`;
      const newTestFullName = this.#getTestFullName(test, cleanTitle);

      const context = this.#handleTestScopeStart(test);
      const testUuid = this.runtime.startTest(
        {
          name: cleanTitle,
          fullName: newTestFullName,
          start: test.startedAt ?? undefined,
          stage: Stage.RUNNING,
          labels: [
            getLanguageLabel(),
            getFrameworkLabel("jest"),
            getPackageLabel(this.testPath),
            getFallbackTestCaseIdLabel(md5(legacyFullName)),
            getHostLabel(),
            getThreadLabel(env.JEST_WORKER_ID),
            ...getEnvironmentLabels(),
            ...getSuiteLabels(newTestSuitePath),
            ...labels,
          ],
          titlePath,
          links,
        },
        [...this.runContext.scopes, context.scopeUuid],
      );

      context.uuid = testUuid;

      return testUuid;
    }

    #handleTestScopeStart(test: Circus.TestEntry) {
      let context = this.#testContexts.get(test);
      if (!context) {
        context = { scopeUuid: this.runtime.startScope() };
        this.#testContexts.set(test, context);
      }
      return context;
    }

    #handleTestScopeStop(test: Circus.TestEntry) {
      const context = this.#testContexts.get(test);
      const testUuid = context?.uuid;

      if (testUuid) {
        const { status, details } = this.#statusAndDetails(test.errors);
        let tr: TestResult | undefined;
        this.runtime.updateTest(testUuid, (result) => {
          tr = result;
        });
        // hook failure, finish with the status reported by Jest
        if (tr?.status === undefined && tr?.stage === Stage.RUNNING) {
          this.runtime.updateTest(testUuid, (result) => {
            result.stage = Stage.FINISHED;
            result.status = status;
            result.statusDetails = {
              ...result.statusDetails,
              ...details,
            };
          });
        }

        this.runtime.writeTest(testUuid);
      }

      if (context) {
        this.runtime.writeScope(context.scopeUuid);
        this.#testContexts.delete(test);
      }
    }

    #startScope() {
      const scopeUuid = this.runtime.startScope();

      this.runContext.scopes.push(scopeUuid);
    }

    #stopScope() {
      const scopeUuid = this.runContext.scopes.pop();
      if (!scopeUuid) {
        return;
      }

      this.runtime.writeScope(scopeUuid);
    }

    #handleTestPass(test: Circus.TestEntry) {
      const testUuid = this.#testContexts.get(test)?.uuid;

      if (!testUuid) {
        return;
      }
      // @ts-ignore
      const { suppressedErrors = [] } = this.global.expect.getState();
      const statusAndDetails = this.#statusAndDetails(suppressedErrors as Circus.TestError[]);

      this.runtime.updateTest(testUuid, (result) => {
        result.stage = Stage.FINISHED;
        result.status = statusAndDetails.status;
        result.statusDetails = {
          ...result.statusDetails,
          ...statusAndDetails.details,
        };
      });

      this.runtime.stopTest(testUuid, { duration: test.duration ?? 0 });
    }

    #handleTestFail(test: Circus.TestEntry) {
      const testUuid = this.#testContexts.get(test)?.uuid;

      if (!testUuid) {
        return;
      }

      const statusAndDetails = this.#statusAndDetails(test.errors);
      const status =
        test.failing && statusAndDetails.status === Status.BROKEN ? Status.FAILED : statusAndDetails.status;

      this.runtime.updateTest(testUuid, (result) => {
        result.stage = Stage.FINISHED;
        result.status = status;
        result.statusDetails = {
          ...result.statusDetails,
          ...statusAndDetails.details,
        };
      });
      this.runtime.stopTest(testUuid, { duration: test.duration ?? 0 });
    }

    #handleTestSkip(test: Circus.TestEntry) {
      const { cleanTitle } = extractMetadataFromString(test.name);
      const newTestFullName = this.#getTestFullName(test, cleanTitle);

      if (this.runContext.skippedTestsFullNamesByTestPlan.includes(newTestFullName)) {
        this.#handleTestScopeStop(test);
        return;
      }

      // noinspection JSPotentiallyInvalidUsageOfThis
      const testUuid = this.#handleTestStart(test);

      if (!testUuid) {
        return;
      }

      this.runtime.updateTest(testUuid, (result) => {
        result.stage = Stage.FINISHED;
        result.status = Status.SKIPPED;
      });
      // noinspection JSPotentiallyInvalidUsageOfThis
      this.#handleTestScopeStop(test);
    }

    #handleTestTodo(test: Circus.TestEntry) {
      // noinspection JSPotentiallyInvalidUsageOfThis
      const testUuid = this.#handleTestStart(test);
      if (!testUuid) {
        return;
      }

      this.runtime.updateTest(testUuid, (result) => {
        result.stage = Stage.FINISHED;
        result.status = Status.SKIPPED;
        result.statusDetails = {
          message: "TODO",
        };
      });
      // noinspection JSPotentiallyInvalidUsageOfThis
      this.#handleTestScopeStop(test);
    }

    #handleRunFinish() {
      this.runtime.writeEnvironmentInfo();
      this.runtime.writeCategoriesDefinitions();
    }

    #statusAndDetails(errors: Circus.TestError[]): { status: Status; details: Partial<StatusDetails> } {
      if (errors.length === 0) {
        return {
          status: Status.PASSED,
          details: {},
        };
      }

      // jest collects all errors, but we need to report the first one because it's a reason why the test has been failed
      const [error] = errors;
      const hasMultipleErrors = Array.isArray(error);
      const exception: Circus.Exception = hasMultipleErrors ? error[0] : error;
      const firstError = this.#convertToError(exception);

      // in case user throws non-Error type, the first exception is the user-thrown object,
      // while the second one is provided by jest and has correct stack trace
      if (hasMultipleErrors && error.length > 1) {
        const secondError = this.#convertToError(error[1]);

        if (!firstError.message) {
          firstError.message = secondError.message;
        }

        if (!firstError.stack) {
          firstError.stack = secondError.stack;
        }
      }

      const details = getMessageAndTraceFromError(firstError);
      const status = getStatusFromError(firstError);

      return { status, details };
    }

    #convertToError(exception: Circus.Exception):
      | Error
      | {
          message?: string;
          stack?: string;
        } {
      if (!exception) {
        return {};
      }

      // user may throw an object as well
      if (typeof exception !== "object" || !("stack" in exception)) {
        return {
          message: serialize(exception),
        };
      }

      return exception;
    }
  };
};

export { createJestEnvironment };
