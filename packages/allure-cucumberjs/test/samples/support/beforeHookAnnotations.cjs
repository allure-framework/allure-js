const { Given, Before } = require("@cucumber/cucumber");
const allure = require("allure-js-commons");

Before(async () => {
  await allure.label("before-label", "before-value");
  await allure.epic("Before Epic");
  await allure.feature("Before Feature");
  await allure.story("Before Story");
  await allure.owner("before-owner");
  await allure.severity("critical");
  await allure.tag("before-tag");
  await allure.allureId("101");
  await allure.link("https://example.com/before", "Before Link", "custom");
  await allure.issue("ISSUE-1", "Issue 1");
  await allure.tms("TMS-1", "Task 1");
  await allure.parameter("before-param", "before-param-value");
  await allure.description("Description from Before hook");
  await allure.descriptionHtml("<p>HTML description from Before hook</p>");
  await allure.displayName("Custom Before Display Name");
  await allure.testCaseId("before-test-case-id");
  await allure.historyId("before-history-id");

  await allure.attachment("before-attachment", "before attachment body", "text/plain");

  await allure.step("Before parent step", async (ctx) => {
    await ctx.parameter("step-param", "step-value");
    await allure.label("before-step-label", "nested-label-value");
    await allure.step("Before nested step", async () => {
      await allure.attachment("before-nested-attachment", "nested body", "text/plain");
    });
  });
});

Given("a passed step", () => {});
