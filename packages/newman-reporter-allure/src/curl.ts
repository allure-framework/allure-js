import type { FormParam, QueryParam, RequestBody } from "postman-collection";

import type { PmRequestData } from "./model.js";

interface ExtendedFormParam extends FormParam {
  type?: string;
  src?: string | string[] | null;
}

interface GraphQLBody {
  query?: string;
  operationName?: string;
  variables?: string | Record<string, unknown>;
}

interface ExtendedRequestBody extends Omit<RequestBody, "file"> {
  disabled?: boolean;
  file?: string | { src?: string };
  graphql?: GraphQLBody;
}

export const escapeShellArg = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

const formatMethod = (method: string): string => {
  const normalized = method.trim().toUpperCase();

  if (/^[A-Z]+$/.test(normalized)) {
    return normalized;
  }

  return escapeShellArg(normalized);
};

const formatGraphQLPayload = (graphql: GraphQLBody): string | undefined => {
  const payload: Record<string, unknown> = {};

  if (graphql.query) {
    payload.query = graphql.query;
  }

  if (graphql.operationName) {
    payload.operationName = graphql.operationName;
  }

  if (typeof graphql.variables === "string") {
    const trimmed = graphql.variables.trim();

    if (trimmed) {
      try {
        payload.variables = JSON.parse(trimmed);
      } catch {
        payload.variables = graphql.variables;
      }
    }
  } else if (graphql.variables !== undefined) {
    payload.variables = graphql.variables;
  }

  if (Object.keys(payload).length === 0) {
    return undefined;
  }

  return JSON.stringify(payload);
};

const appendBodyArgs = (parts: string[], body?: RequestBody): void => {
  if (!body) {
    return;
  }

  const extendedBody = body as ExtendedRequestBody;

  if (extendedBody.disabled) {
    return;
  }

  switch (extendedBody.mode) {
    case "raw": {
      if (extendedBody.raw) {
        parts.push(`--data-raw ${escapeShellArg(extendedBody.raw)}`);
      }
      break;
    }
    case "urlencoded": {
      const params: QueryParam[] = extendedBody.urlencoded?.all() ?? [];

      for (const param of params) {
        if (param.disabled) {
          continue;
        }

        const key = param.key ?? "";
        const value = param.value ?? "";

        parts.push(`--data-urlencode ${escapeShellArg(`${key}=${value}`)}`);
      }
      break;
    }
    case "formdata": {
      const params: ExtendedFormParam[] = (extendedBody.formdata?.all() as ExtendedFormParam[] | undefined) ?? [];

      for (const param of params) {
        if (param.disabled) {
          continue;
        }

        const key = param.key ?? "";

        if (param.type === "file") {
          const sources = Array.isArray(param.src) ? param.src : param.src ? [param.src] : [];

          for (const src of sources) {
            if (src) {
              parts.push(`-F ${escapeShellArg(`${key}=@${src}`)}`);
            }
          }
        } else {
          const rawValue: unknown = param.value;
          const value =
            typeof rawValue === "string"
              ? rawValue
              : typeof rawValue === "number" || typeof rawValue === "boolean"
                ? String(rawValue)
                : "";

          parts.push(`-F ${escapeShellArg(`${key}=${value}`)}`);
        }
      }
      break;
    }
    case "graphql": {
      if (extendedBody.graphql) {
        const json = formatGraphQLPayload(extendedBody.graphql);

        if (json) {
          parts.push(`--data-raw ${escapeShellArg(json)}`);
        }
      }
      break;
    }
    case "file": {
      const src = typeof extendedBody.file === "string" ? extendedBody.file : extendedBody.file?.src;

      if (src) {
        parts.push(`--data-binary ${escapeShellArg(`@${src}`)}`);
      }
      break;
    }
    default:
      break;
  }
};

export const requestToCurl = (request: PmRequestData): string => {
  if (!request.url) {
    return "";
  }

  const parts: string[] = ["curl"];

  if (request.method) {
    parts.push(`-X ${formatMethod(request.method)}`);
  }

  parts.push(escapeShellArg(request.url));

  const headers = request.headers?.all() ?? [];

  for (const header of headers) {
    if (header.disabled || !header.key) {
      continue;
    }

    parts.push(`-H ${escapeShellArg(`${header.key}: ${header.value ?? ""}`)}`);
  }

  appendBodyArgs(parts, request.body);

  return parts.join(" ");
};
