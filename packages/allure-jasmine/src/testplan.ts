import path from "node:path";
import { fileURLToPath } from "node:url";

import { LabelName } from "allure-js-commons";
import type { Label } from "allure-js-commons";
import { addSkipLabelAsMeta, parseTestPlan } from "allure-js-commons/sdk/reporter";

import type { JasmineSpecFn, JasmineSuiteFn, TestPlanIndex } from "./model.js";
import { getAllureNamesAndLabels } from "./utils.js";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const directoryUrl = new URL(".", import.meta.url).href;

const getCallerFile = <TFn extends (...args: any) => any>(fn: TFn, extraStackFrames = 0) => {
  const originalPrepareStackTrace = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, stackTraces) => stackTraces[extraStackFrames]?.getFileName() ?? undefined;
  try {
    const obj: { stack?: string } = {};
    Error.captureStackTrace(obj, fn);
    return obj.stack;
  } finally {
    Error.prepareStackTrace = originalPrepareStackTrace;
  }
};

const originalErrorToString = (e: Error) => Error.prototype.toString.call(e);

const defaultPrepareStackTrace = (error: Error, stackTraces: NodeJS.CallSite[]): string =>
  stackTraces.length === 0
    ? originalErrorToString(error)
    : [originalErrorToString(error), ...stackTraces].join("\n    at ");

const isAllureJasmineFrame = (frame: NodeJS.CallSite) => {
  const filename = frame.getFileName();
  return filename?.startsWith(dirname + path.sep) || filename?.startsWith(directoryUrl) || false;
};

const createStackFilter =
  (prepareStackTrace: (error: Error, stackTraces: NodeJS.CallSite[]) => any) =>
  (error: Error, stackTraces: NodeJS.CallSite[]) =>
    prepareStackTrace(
      error,
      stackTraces.filter((frame) => !isAllureJasmineFrame(frame)),
    );

const hideAllureFramesFromFunc = <TArgs extends any[], TReturn, TFn extends (...args: TArgs) => TReturn>(
  target: TFn,
  ...args: TArgs
) => {
  const originalPrepareStackTrace = Error.prepareStackTrace;
  const underlyingPrepareStackTrace = originalPrepareStackTrace ?? defaultPrepareStackTrace;
  Error.prepareStackTrace = createStackFilter(underlyingPrepareStackTrace);
  try {
    return target(...args);
  } finally {
    Error.prepareStackTrace = originalPrepareStackTrace;
  }
};

const getIndexedTestPlan = (): TestPlanIndex | undefined => {
  const testplan = parseTestPlan({ enableExcludedTests: true });
  if (testplan) {
    return {
      ids: new Set(testplan.tests.filter((e) => e.id).map((e) => e.id!.toString())),
      fullNames: new Set(testplan.tests.filter((e) => e.selector).map((e) => e.selector!)),
      excludedIds: new Set((testplan.excludedTests ?? []).filter((e) => e.id).map((e) => e.id!.toString())),
      excludedFullNames: new Set((testplan.excludedTests ?? []).filter((e) => e.selector).map((e) => e.selector!)),
      hasSelection: testplan.tests.length > 0,
    };
  }
};

const isInTestPlan = (testplan: TestPlanIndex, fullNames: string[], labels: readonly Label[]) => {
  const allureId = labels.find((l) => l.name === LabelName.ALLURE_ID)?.value;
  const selected =
    !testplan.hasSelection ||
    fullNames.some((name) => testplan.fullNames.has(name)) ||
    (allureId && testplan.ids.has(allureId));
  const excluded =
    fullNames.some((name) => testplan.excludedFullNames.has(name)) || (allureId && testplan.excludedIds.has(allureId));
  return selected && !excluded;
};

export const enableAllureJasmineTestPlan = () => {
  const testplan = getIndexedTestPlan();
  if (!testplan) {
    return;
  }

  const jasmineDescribe: JasmineSuiteFn = global.describe;
  const jasmineIt: JasmineSpecFn = global.it;
  const jasmineXit: JasmineSpecFn = global.xit;

  const suites: string[] = [];
  let currentFile: string | undefined;

  global.describe = (description: string, specDefinitions: () => void) => {
    const callerFile = getCallerFile(global.describe);
    if (!callerFile) {
      return hideAllureFramesFromFunc(jasmineDescribe, description, specDefinitions);
    } else {
      if (callerFile !== currentFile) {
        currentFile = callerFile;
        suites.splice(0, suites.length);
      }

      suites.push(description);
      try {
        return hideAllureFramesFromFunc(jasmineDescribe, description, specDefinitions);
      } finally {
        suites.pop();
      }
    }
  };

  global.it = (expectation: string, assertion?: jasmine.ImplementationCallback, timeout?: number) => {
    const config = global.jasmine.getEnv().configuration?.() as jasmine.Configuration & { extraItStackFrames?: number };
    const filename = getCallerFile(global.it, config?.extraItStackFrames) ?? currentFile;
    const { fullName, labels } = getAllureNamesAndLabels(filename, suites, expectation);
    // Older runners may omit filenames in reporter events even when the callsite
    // is available here. Accept the suite-based selector emitted by those runs too.
    if (isInTestPlan(testplan, [fullName, getAllureNamesAndLabels(undefined, suites, expectation).fullName], labels)) {
      return hideAllureFramesFromFunc(jasmineIt, expectation, assertion, timeout);
    } else {
      return hideAllureFramesFromFunc(jasmineXit, addSkipLabelAsMeta(expectation), assertion, timeout);
    }
  };
};
