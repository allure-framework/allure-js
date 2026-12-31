import type {
  ErrorStatus,
  FixtureResult,
  GlobalErrorArgs,
  Label,
  Link,
  StatusDetails,
  StepResult,
  TestResult,
} from "../model.js";
import { LabelName, Status } from "../model.js";
import type {
  RuntimeEnvironmentInfoMessage,
  RuntimeGlobalAttachmentContentMessage,
  RuntimeGlobalAttachmentPathMessage,
  RuntimeGlobalErrorMessage,
  RuntimeMetricResultMessage,
  RuntimeMessage,
  SerializeOptions,
  SerializerReplacerFunc,
} from "./types.js";

export const getStatusFromError = (error: unknown): ErrorStatus => {
  if (!error || (typeof error !== "object" && typeof error !== "function")) {
    return Status.BROKEN;
  }

  const errorObject = error as Partial<Error> & Record<PropertyKey, unknown>;
  const constructorName = String(errorObject?.constructor?.name ?? "");
  const name = String(errorObject.name ?? "");
  const message = String(errorObject.message ?? "");
  const stack = String(errorObject.stack ?? "");

  switch (true) {
    /**
     * Native `node:assert` and `chai` (`vitest` uses it under the hood) throw `AssertionError`
     * `jest` throws `JestAssertionError` instance
     * `jasmine` throws `ExpectationFailed` instance
     * `vitest` throws `Error` for extended assertions, so we look into stack
     * `codeceptjs-expect` errors have actual/expected properties or inspect method
     */
    case /assert/gi.test(constructorName):
    case /expectation/gi.test(constructorName):
    case /assert/gi.test(name):
    case /assert/gi.test(message):
    case /@vitest\/expect/gi.test(stack):
    case /playwright\/lib\/matchers\/expect\.js/gi.test(stack):
    case /codeceptjs-expect/gi.test(stack):
    case "matcherResult" in errorObject:
    case "inspect" in errorObject && typeof errorObject.inspect === "function":
    case "actual" in errorObject:
    case "expected" in errorObject:
      return Status.FAILED;
    default:
      return Status.BROKEN;
  }
};

/**
 * Source: https://github.com/chalk/ansi-regex
 */
const ansiRegex = ({ onlyFirst = false } = {}) => {
  const pattern = [
    "[\\u001B\\u009B][[\\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]+)*|[a-zA-Z\\d]+(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]*)*)?\\u0007)",
    "(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]))",
  ].join("|");

  return new RegExp(pattern, onlyFirst ? undefined : "g");
};

/**
 * https://github.com/chalk/strip-ansi
 */
export const stripAnsi = (str: string): string => {
  const regex = ansiRegex();
  return str.replace(regex, "");
};

const actualAndExpected = (
  value: unknown,
  serializeValue: (value: unknown) => string,
): { actual?: string; expected?: string } => {
  if (!value || typeof value !== "object") {
    return {};
  }

  // support for jest asserts
  const comparison =
    "matcherResult" in value && value.matcherResult !== null && typeof value.matcherResult === "object"
      ? value.matcherResult
      : value;

  const actual =
    "actual" in comparison && comparison.actual !== undefined ? { actual: serializeValue(comparison.actual) } : {};
  const expected =
    "expected" in comparison && comparison.expected !== undefined
      ? { expected: serializeValue(comparison.expected) }
      : {};
  return {
    ...actual,
    ...expected,
  };
};

/** Extract error details, optionally using an adapter-specific serializer for assertion values. */
export const getMessageAndTraceFromError = (
  error:
    | Error
    | {
        message?: string;
        stack?: string;
      },
  serializeValue: (value: unknown) => string = serialize,
): StatusDetails => {
  const { message, stack } = error;
  return {
    message: message ? stripAnsi(message) : undefined,
    trace: stack ? stripAnsi(stack) : undefined,
    ...actualAndExpected(error, serializeValue),
  };
};

/**
 * Normalize global errors before transport, while non-enumerable error properties
 * and assertion metadata are still available for extraction and classification.
 *
 * @param {GlobalErrorArgs} args - Error details, or an explicit status and optional details.
 * @returns {StatusDetails & { status: ErrorStatus }} Serialized details with the explicit or inferred status.
 */
export const getGlobalErrorDetails = (
  ...[status, details]: GlobalErrorArgs
): StatusDetails & { status: ErrorStatus } => {
  const error = typeof status === "string" ? (details ?? {}) : status;
  const resolvedStatus = typeof status === "string" ? status : getStatusFromError(error);
  const extracted = getMessageAndTraceFromError(error);
  const trace = "trace" in error ? error.trace : undefined;

  return {
    ...extracted,
    message: error.message === undefined ? undefined : stripAnsi(error.message),
    trace: trace === undefined ? extracted.trace : stripAnsi(trace),
    status: resolvedStatus,
  };
};

export const toGlobalErrorMessage = ({
  name,
  details,
  status,
}: {
  name: string;
  details: StatusDetails;
  status: Status;
}): RuntimeGlobalErrorMessage => ({
  type: "global_error",
  data: {
    ...details,
    status: status === Status.FAILED ? Status.FAILED : Status.BROKEN,
    message: details.message ? `${name} failed: ${details.message}` : `${name} failed`,
  },
});

type AllureTitleMetadataMatch = RegExpMatchArray & {
  groups: {
    type?: string;
    v1?: string;
    v2?: string;
    v3?: string;
    v4?: string;
  };
};

export const allureMetadataRegexp = /(?:^|\s)@?allure\.(?<type>\S+)$/;
export const allureTitleMetadataRegexp = /(?:^|\s)@?allure\.(?<type>[^:=\s]+)[:=]("[^"]+"|'[^']+'|`[^`]+`|\S+)/;
export const allureTitleMetadataRegexpGlobal = new RegExp(allureTitleMetadataRegexp, "g");
export const allureIdRegexp = /(?:^|\s)@?allure\.id[:=](?<id>\S+)/;
export const allureLabelRegexp = /(?:^|\s)@?allure\.label\.(?<name>[^:=\s]+)[:=](?<value>[^\s]+)/;

export const getTypeFromAllureTitleMetadataMatch = (match: AllureTitleMetadataMatch) => {
  return match?.[1];
};

export const getValueFromAllureTitleMetadataMatch = (match: AllureTitleMetadataMatch) => {
  const quotesRegexp = /['"`]/;
  const quoteOpenRegexp = new RegExp(`^${quotesRegexp.source}`);
  const quoteCloseRegexp = new RegExp(`${quotesRegexp.source}$`);
  const matchedValue = match?.[2] ?? "";

  if (quoteOpenRegexp.test(matchedValue) && quoteCloseRegexp.test(matchedValue)) {
    return matchedValue.slice(1, -1);
  }

  return matchedValue;
};

export const isMetadataTag = (tag: string) => {
  return allureMetadataRegexp.test(tag);
};

export const getMetadataLabel = (tag: string, value?: string): Label | undefined => {
  const match = tag.match(allureMetadataRegexp);
  const type = match?.groups?.type;

  if (!type) {
    return undefined;
  }

  const [subtype, name] = type.split(".");

  return {
    name: subtype === "id" ? LabelName.ALLURE_ID : name,
    value: value ?? "",
  };
};

export const extractMetadataFromString = (
  title: string,
): {
  labels: Label[];
  links: Link[];
  cleanTitle: string;
} => {
  const labels = [] as Label[];
  const links = [] as Link[];
  const metadata = title.matchAll(allureTitleMetadataRegexpGlobal);
  const cleanTitle = title
    .replaceAll(allureTitleMetadataRegexpGlobal, "")
    .split(" ")
    .filter(Boolean)
    .reduce((acc, word) => {
      if (/^[\n\r]/.test(word)) {
        return acc + word;
      }

      return `${acc} ${word}`;
    }, "")
    .trim();

  for (const m of metadata) {
    const match = m as AllureTitleMetadataMatch;
    const type = getTypeFromAllureTitleMetadataMatch(match);
    const value = getValueFromAllureTitleMetadataMatch(match);

    if (!type || !value) {
      continue;
    }

    const [subtype, name] = type.split(".");

    switch (subtype) {
      case "id":
        labels.push({ name: LabelName.ALLURE_ID, value });
        break;
      case "label":
        labels.push({ name, value });
        break;
      case "link":
        links.push({ type: name, url: value });
        break;
    }
  }

  return {
    labels,
    links,
    cleanTitle,
  };
};

export const isAnyStepFailed = (item: StepResult | TestResult | FixtureResult): boolean => {
  const isFailed = item.status === Status.FAILED;

  if (isFailed || item.steps.length === 0) {
    return isFailed;
  }

  return !!item.steps.find((step) => isAnyStepFailed(step));
};

export const isAllStepsEnded = (item: StepResult | TestResult | FixtureResult): boolean => {
  return item.steps.every((val) => val.stop && isAllStepsEnded(val));
};

export const hasLabel = (testResult: TestResult, labelName: LabelName | string): boolean => {
  return !!testResult.labels.find((l) => l.name === labelName);
};

export const hasStepMessage = (messages: RuntimeMessage[]) => {
  return messages.some((message) => message.type === "step_start" || message.type === "step_stop");
};

export const isGlobalRuntimeMessage = (
  message: RuntimeMessage,
): message is
  | RuntimeGlobalAttachmentContentMessage
  | RuntimeGlobalAttachmentPathMessage
  | RuntimeGlobalErrorMessage
  | RuntimeMetricResultMessage
  | RuntimeEnvironmentInfoMessage => {
  return (
    message.type === "global_attachment_content" ||
    message.type === "global_attachment_path" ||
    message.type === "global_error" ||
    message.type === "metric_result" ||
    message.type === "environment_info"
  );
};

export const getStepsMessagesPair = (messages: RuntimeMessage[]) =>
  messages.reduce((acc, message) => {
    if (message.type !== "step_start" && message.type !== "step_stop") {
      return acc;
    }

    if (message.type === "step_start") {
      acc.push([message]);

      return acc;
    }

    const unfinishedStepIdx = acc.findLastIndex((step) => step.length === 1);

    if (unfinishedStepIdx === -1) {
      return acc;
    }

    acc[unfinishedStepIdx].push(message);

    return acc;
  }, [] as RuntimeMessage[][]);

export const getUnfinishedStepsMessages = (messages: RuntimeMessage[]) => {
  const grouppedStepsMessage = getStepsMessagesPair(messages);

  return grouppedStepsMessage.filter((step) => step.length === 1);
};

export const isPromise = <T = any>(obj: any): obj is PromiseLike<T> =>
  !!obj && (typeof obj === "object" || typeof obj === "function") && typeof obj.then === "function";

export const serialize = (value: any, { maxDepth = 0, maxLength = 0, replacer }: SerializeOptions = {}): string =>
  limitString(
    typeof value === "object" ? JSON.stringify(value, createSerializeReplacer(maxDepth, replacer)) : String(value),
    maxLength,
  );

const createSerializeReplacer = (maxDepth: number, userDefinedReplacer: SerializeOptions["replacer"]) => {
  const parents: unknown[] = [];
  const limitingReplacer = function (this: unknown, _: string, value: unknown) {
    if (typeof value !== "object" || value === null) {
      return value;
    }

    while (parents.length > 0 && !Object.is(parents.at(-1), this)) {
      parents.pop();
    }

    if ((maxDepth && parents.length >= maxDepth) || parents.includes(value)) {
      return undefined;
    }

    parents.push(value);

    return value instanceof Map
      ? excludeCircularRefsFromMap(parents, value)
      : value instanceof Set
        ? excludeCircularRefsFromSet(parents, value)
        : value;
  };
  return userDefinedReplacer ? composeReplacers(userDefinedReplacer, limitingReplacer) : limitingReplacer;
};

export const composeReplacers = (
  first: SerializerReplacerFunc,
  second: SerializerReplacerFunc,
): SerializerReplacerFunc =>
  function (k, v) {
    return second.call(this, k, first.call(this, k, v));
  };

export const excludeCircularRefsFromMap = (parents: any[], map: Map<any, any>) => {
  return Array.from(map)
    .filter(([k]) => !parents.includes(k))
    .map(([k, v]) => [k, parents.includes(v) ? undefined : v]);
};

export const excludeCircularRefsFromSet = (parents: any[], set: Set<any>) => {
  return Array.from(set).map((v) => (parents.includes(v) ? undefined : v));
};

export const limitString = (value: string, maxLength: number) =>
  maxLength && value.length > maxLength ? `${value.substring(0, maxLength)}...` : value;

export const uint8ArrayToBase64 = (data: Uint8Array): string => {
  let binary = "";

  for (const charCode of data) {
    binary += String.fromCharCode(charCode);
  }

  return btoa(binary);
};
