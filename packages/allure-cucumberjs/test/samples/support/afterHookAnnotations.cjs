const { Given, After } = require("@cucumber/cucumber");
const allure = require("allure-js-commons");

Given("a passed step", () => {});

After(async () => {
  await allure.label("after-label", "after-value");
  await allure.link("https://example.com/after", "After Link", "custom");
  await allure.issue("ISSUE-2", "Issue 2");
  await allure.parameter("after-param", "after-param-value");
  await allure.description("Description from After hook");
  await allure.descriptionHtml("<p>HTML description from After hook</p>");
  await allure.displayName("Custom After Display Name");
  await allure.testCaseId("after-test-case-id");
  await allure.historyId("after-history-id");

  await allure.attachment("after-attachment", "after attachment body", "text/plain");

  await allure.step("After parent step", async (ctx) => {
    await ctx.parameter("after-step-param", "after-step-value");
    await allure.label("after-step-label", "after-nested-label-value");
    await allure.step("After nested step", async () => {
      await allure.attachment("after-nested-attachment", "after nested body", "text/plain");
    });
  });
});
