import { expect, it } from "vitest";

import { runPlaywrightInlineTest } from "../utils.js";

it("has environment info", async () => {
  const { envInfo } = await runPlaywrightInlineTest({
    "a.test.ts": `
       import { test, expect } from '@playwright/test';

       test('does nothing', async ({}, testInfo) => {
       });
     `,
    "playwright.config.js": `
       module.exports = {
         reporter: [
           [
             require.resolve("allure-playwright"),
             {
               resultsDir: "./allure-results",
               environmentInfo: {
                 envVar1: "envVar1Value",
                 envVar2: "envVar2Value",
               },
             },
           ],
           ["dot"],
         ],
         projects: [
           {
             name: "project",
           },
         ],
       };
    `,
  });

  expect(envInfo).toEqual({
    envVar1: "envVar1Value",
    envVar2: "envVar2Value",
  });
});

it("merges dynamic environment info with static config", async () => {
  const { envInfo } = await runPlaywrightInlineTest({
    "a.test.ts": `
       import { test } from '@playwright/test';
       import * as allure from 'allure-js-commons';

       test('sets dynamic environment info', async () => {
         await allure.environmentInfo({
           envVar2: "overriddenValue",
           dynamicVar: "dynamicValue",
         });
       });
     `,
    "playwright.config.js": `
       module.exports = {
         reporter: [
           [
             require.resolve("allure-playwright"),
             {
               resultsDir: "./allure-results",
               environmentInfo: {
                 envVar1: "envVar1Value",
                 envVar2: "envVar2Value",
               },
             },
           ],
           ["dot"],
         ],
         projects: [
           {
             name: "project",
           },
         ],
       };
    `,
  });

  expect(envInfo).toEqual({
    envVar1: "envVar1Value",
    envVar2: "overriddenValue",
    dynamicVar: "dynamicValue",
  });
});

it("sets dynamic environment info across hooks, tests, and sync API without static config", async () => {
  const { envInfo } = await runPlaywrightInlineTest({
    "a.test.ts": `
       import { test } from '@playwright/test';
       import * as allure from 'allure-js-commons';
       import * as allureSync from 'allure-js-commons/sync';

       test.beforeAll(async () => {
         await allure.environmentInfo({
           serviceA: "1.0.0",
         });
       });

       test('first test', async () => {
         await allure.environmentInfo({
           serviceB: "2.0.0",
         });
       });

       test('second test', () => {
         allureSync.environmentInfo({
           serviceC: "3.0.0",
         });
       });
     `,
    "b.test.ts": `
       import { test } from '@playwright/test';
       import * as allure from 'allure-js-commons';

       test('another worker test', async () => {
         await allure.environmentInfo({
           serviceD: "4.0.0",
         });
       });
     `,
  });

  expect(envInfo).toEqual({
    serviceA: "1.0.0",
    serviceB: "2.0.0",
    serviceC: "3.0.0",
    serviceD: "4.0.0",
  });
});
