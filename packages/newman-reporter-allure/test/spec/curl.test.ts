import { Header, HeaderList, RequestBody } from "postman-collection";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

import { escapeShellArg, requestToCurl } from "../../src/curl.js";
import { server } from "../mocks/server.js";
import { runNewmanCollection } from "../utils.js";

const createHeaders = (headers: { key: string; value: string; disabled?: boolean }[]) =>
  new HeaderList(
    null,
    headers.map((header) => new Header(header)),
  );

const decodeAttachment = (attachments: Record<string, Buffer | string>, source: string): string =>
  Buffer.from(attachments[source].toString(), "base64").toString("utf-8");

describe("escapeShellArg", () => {
  test("wraps plain values in single quotes", () => {
    expect(escapeShellArg("https://example.com/test")).toBe("'https://example.com/test'");
  });

  test("safely escapes single quotes while keeping other shell metacharacters literal", () => {
    expect(escapeShellArg(`it's $HOME \`whoami\` "quoted"\nline2`)).toBe(`'it'\\''s $HOME \`whoami\` "quoted"\nline2'`);
  });
});

describe("requestToCurl", () => {
  test("returns empty string when url is empty", () => {
    expect(requestToCurl({ method: "GET", url: "" })).toBe("");
  });

  test("converts a simple GET request", () => {
    expect(
      requestToCurl({
        method: "GET",
        url: "http://example.com/test?foo=bar&baz=1",
      }),
    ).toBe("curl -X GET 'http://example.com/test?foo=bar&baz=1'");
  });

  test("converts a POST request with headers and raw JSON body", () => {
    const curl = requestToCurl({
      method: "post",
      url: "https://api.example.com/v1/users",
      headers: createHeaders([
        { key: "Content-Type", value: "application/json" },
        { key: "Authorization", value: "Bearer tok'en$1" },
      ]),
      body: new RequestBody({
        mode: "raw",
        raw: '{"name":"O\'Reilly","role":"admin"}',
      }),
    });

    expect(curl).toBe(
      [
        "curl",
        "-X POST",
        "'https://api.example.com/v1/users'",
        "-H 'Content-Type: application/json'",
        "-H 'Authorization: Bearer tok'\\''en$1'",
        `--data-raw '{"name":"O'\\''Reilly","role":"admin"}'`,
      ].join(" "),
    );
  });

  test("skips disabled headers and headers without a key", () => {
    const curl = requestToCurl({
      method: "GET",
      url: "http://example.com/test",
      headers: createHeaders([
        { key: "X-Active", value: "yes" },
        { key: "X-Disabled", value: "no", disabled: true },
        { key: "", value: "ignored" },
      ]),
    });

    expect(curl).toBe("curl -X GET 'http://example.com/test' -H 'X-Active: yes'");
  });

  test("skips disabled request body", () => {
    const body = new RequestBody({
      mode: "raw",
      raw: '{"ignored":true}',
    });

    (body as unknown as { disabled?: boolean }).disabled = true;

    expect(
      requestToCurl({
        method: "POST",
        url: "http://example.com/test",
        body,
      }),
    ).toBe("curl -X POST 'http://example.com/test'");
  });

  test("handles urlencoded body and skips disabled params", () => {
    const curl = requestToCurl({
      method: "POST",
      url: "http://example.com/form",
      body: new RequestBody({
        mode: "urlencoded",
        urlencoded: [
          { key: "username", value: "alice" },
          { key: "secret", value: "p'ass&word" },
          { key: "skipped", value: "1", disabled: true },
        ],
      }),
    });

    expect(curl).toBe(
      "curl -X POST 'http://example.com/form' --data-urlencode 'username=alice' --data-urlencode 'secret=p'\\''ass&word'",
    );
  });

  test("handles formdata body with text and file params and skips disabled params", () => {
    const body = new RequestBody({
      mode: "formdata",
      formdata: [
        { key: "title", value: "Report's title", type: "text" } as any,
        { key: "avatar", type: "file", src: "/tmp/a'b.png" } as any,
        { key: "docs", type: "file", src: ["/tmp/1.pdf", "/tmp/2.pdf"] } as any,
        { key: "ignored", value: "nope", disabled: true },
      ],
    });

    const curl = requestToCurl({
      method: "POST",
      url: "http://example.com/upload",
      body,
    });

    expect(curl).toBe(
      [
        "curl",
        "-X POST",
        "'http://example.com/upload'",
        "-F 'title=Report'\\''s title'",
        "-F 'avatar=@/tmp/a'\\''b.png'",
        "-F 'docs=@/tmp/1.pdf'",
        "-F 'docs=@/tmp/2.pdf'",
      ].join(" "),
    );
  });

  test("handles graphql body with query, operationName, and JSON string variables", () => {
    const body = new RequestBody({
      mode: "graphql",
      graphql: {
        query: "query GetUser($id: ID!) { user(id: $id) { name } }",
        operationName: "GetUser",
        variables: '{"id":"42"}',
      },
    } as any);

    const curl = requestToCurl({
      method: "POST",
      url: "http://example.com/graphql",
      body,
    });

    expect(curl).toBe(
      `curl -X POST 'http://example.com/graphql' --data-raw '{"query":"query GetUser($id: ID!) { user(id: $id) { name } }","operationName":"GetUser","variables":{"id":"42"}}'`,
    );
  });

  test("handles file body mode", () => {
    const curl = requestToCurl({
      method: "PUT",
      url: "http://example.com/binary",
      body: new RequestBody({
        mode: "file",
        file: { src: "/path/to/data.bin" },
      }),
    });

    expect(curl).toBe("curl -X PUT 'http://example.com/binary' --data-binary '@/path/to/data.bin'");
  });
});

describe("newman integration: Request cURL attachment", () => {
  beforeAll(() => server.listen());
  afterEach(() => server.resetHandlers());
  afterAll(() => server.close());

  test("attaches Request cURL for a GET request", async () => {
    const { tests, attachments } = await runNewmanCollection({
      item: [
        {
          name: "Simple GET",
          request: {
            method: "GET",
            header: [{ key: "X-Trace-Id", value: "abc-123" }],
            url: {
              host: ["example", "com"],
              path: ["test"],
              query: [{ key: "q", value: "hello" }],
            },
          },
        },
      ],
    });

    expect(tests).toHaveLength(1);
    const curlAttachment = tests[0].attachments.find(({ name }) => name === "Request cURL");

    expect(curlAttachment).toEqual({
      name: "Request cURL",
      source: expect.stringContaining("attachment.txt"),
      type: "text/plain",
    });

    const content = decodeAttachment(attachments, curlAttachment!.source);

    expect(content).toContain("curl -X GET 'http://example.com/test?q=hello'");
    expect(content).toContain("-H 'X-Trace-Id: abc-123'");
  });

  test("attaches Request cURL for a POST request with JSON raw body", async () => {
    const { tests, attachments } = await runNewmanCollection({
      item: [
        {
          name: "POST JSON",
          request: {
            method: "POST",
            header: [
              { key: "Content-Type", value: "application/json" },
              { key: "X-Disabled", value: "should-not-appear", disabled: true },
            ],
            body: {
              mode: "raw",
              raw: `{"greeting":"it's working"}`,
            },
            url: {
              host: ["example", "com"],
              path: ["echo"],
            },
          },
        },
      ],
    });

    expect(tests).toHaveLength(1);
    const curlAttachment = tests[0].attachments.find(({ name }) => name === "Request cURL");

    expect(curlAttachment).toBeDefined();

    const content = decodeAttachment(attachments, curlAttachment!.source);

    expect(content).toContain("curl -X POST 'http://example.com/echo'");
    expect(content).toContain("-H 'Content-Type: application/json'");
    expect(content).not.toContain("X-Disabled");
    expect(content).toContain(`--data-raw '{"greeting":"it'\\''s working"}'`);
  });

  test("attaches Request cURL for a POST request with urlencoded body", async () => {
    const { tests, attachments } = await runNewmanCollection({
      item: [
        {
          name: "POST urlencoded",
          request: {
            method: "POST",
            body: {
              mode: "urlencoded",
              urlencoded: [
                { key: "a", value: "1" },
                { key: "b", value: "two words" },
                { key: "c", value: "off", disabled: true },
              ],
            },
            url: {
              host: ["example", "com"],
              path: ["echo"],
            },
          },
        },
      ],
    });

    expect(tests).toHaveLength(1);
    const curlAttachment = tests[0].attachments.find(({ name }) => name === "Request cURL");

    expect(curlAttachment).toBeDefined();

    const content = decodeAttachment(attachments, curlAttachment!.source);

    expect(content).toContain("curl -X POST 'http://example.com/echo'");
    expect(content).toContain("--data-urlencode 'a=1'");
    expect(content).toContain("--data-urlencode 'b=two words'");
    expect(content).not.toContain("c=off");
  });

  test("attaches Request cURL even when the request fails with a network error", async () => {
    const { tests, attachments } = await runNewmanCollection({
      item: [
        {
          name: "Timeout request",
          request: {
            method: "GET",
            url: {
              host: ["example", "com"],
              path: ["timeout"],
            },
          },
        },
      ],
    });

    expect(tests).toHaveLength(1);
    const curlAttachment = tests[0].attachments.find(({ name }) => name === "Request cURL");

    expect(curlAttachment).toBeDefined();

    const content = decodeAttachment(attachments, curlAttachment!.source);

    expect(content).toContain("curl -X GET 'http://example.com/timeout'");
  });
});
