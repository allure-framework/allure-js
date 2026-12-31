const { Given, Before, After } = require("@cucumber/cucumber");
const allure = require("allure-js-commons/sync");

Before(() => {
  allure.label("sync-before-label", "before");
  allure.parameter("sync-before-param", "1");
  allure.step("Sync before step", () => {
    allure.attachment("sync-before-att", "before-sync", "text/plain");
  });
});

Given("a passed step", () => {});

After(() => {
  allure.label("sync-after-label", "after");
  allure.parameter("sync-after-param", "2");
  allure.step("Sync after step", () => {
    allure.attachment("sync-after-att", "after-sync", "text/plain");
  });
});
