const { Given, BeforeAll, AfterAll } = require("@cucumber/cucumber");
const allure = require("allure-js-commons");

let beforeAllStepExecuted = false;
let afterAllStepExecuted = false;

BeforeAll(async () => {
  await allure.label("before-all-label", "ignored");
  await allure.attachment("before-all-att", "ignored", "text/plain");
  await allure.globalAttachment("before-all-global-att", "ignored", "text/plain");
  await allure.globalError({ message: "before-all-global-err" });
  const value = await allure.step("BeforeAll step", async () => {
    beforeAllStepExecuted = true;
    return "before-all-ok";
  });
  if (value !== "before-all-ok") {
    throw new Error("BeforeAll step did not return expected value");
  }
});

Given("a passed step", async () => {
  await allure.label("before-all-step-ran", String(beforeAllStepExecuted));
});

AfterAll(async () => {
  await allure.label("after-all-label", "ignored");
  await allure.attachment("after-all-att", "ignored", "text/plain");
  await allure.globalAttachment("after-all-global-att", "ignored", "text/plain");
  await allure.globalError({ message: "after-all-global-err" });
  const value = await allure.step("AfterAll step", async () => {
    afterAllStepExecuted = true;
    return "after-all-ok";
  });
  if (!afterAllStepExecuted || value !== "after-all-ok") {
    throw new Error("AfterAll step did not execute");
  }
});
