# allure-jasmine

> Allure integration Jasmine framework

[<img src="https://allurereport.org/public/img/allure-report.svg" height="85px" alt="Allure Report logo" align="right" />](https://allurereport.org "Allure Report")

- Learn more about Allure Report at https://allurereport.org
- 📚 [Documentation](https://allurereport.org/docs/) – discover official documentation for Allure Report
- ❓ [Questions and Support](https://github.com/orgs/allure-framework/discussions/categories/questions-support) – get help from the team and community
- 📢 [Official annoucements](https://github.com/orgs/allure-framework/discussions/categories/announcements) – be in touch with the latest updates
- 💬 [General Discussion ](https://github.com/orgs/allure-framework/discussions/categories/general-discussion) – engage in casual conversations, share insights and ideas with the community

---

## The documentation

The docs for Allure Jasmine are available at [https://allurereport.org/docs/jasmine/](https://allurereport.org/docs/jasmine/).

## Features

- writes Allure results from Jasmine reporter events
- supports Jasmine's native parallel execution
- supports runtime metadata, nested steps, parameters, and attachments through `allure-js-commons`
- works with Allure Report 2 and Allure Report 3

## Installation

Install `allure-jasmine` using a package manager of your choice. For example:

```bash
npm install -D allure-jasmine
```

Install Allure Report separately when you want to render the generated `allure-results`:

- follow the [Allure Report 2 installation guide](https://allurereport.org/docs/v2/install/) to use the `allure` CLI
- or install Allure Report 3 with `npm install -D allure` to use `npx allure`

## Supported versions and platforms

- `jasmine >= 2.7.0`
- Linux, macOS, and Windows wherever Jasmine supports Node.js
- this repository is validated in CI on Node.js 24 and 26

## Usage

### Sequential execution

Create `spec/helpers/allure.mjs` and register the reporter.

```js
import AllureJasmineReporter from "allure-jasmine";

jasmine.getEnv().addReporter(new AllureJasmineReporter());
```

Include the helper in the `helpers` patterns in `spec/support/jasmine.json`, relative to `spec_dir`.

```json
{
  "spec_dir": "spec",
  "spec_files": ["**/*[sS]pec.?(m)js"],
  "helpers": ["helpers/allure.mjs"]
}
```

Run `npx jasmine`. Allure writes the results to `./allure-results`.

### Parallel execution

With Jasmine 5 or newer, create `spec/support/allure.mjs` and register the reporter.

```js
import AllureJasmineReporter from "allure-jasmine";

jasmine.getEnv().addReporter(new AllureJasmineReporter());
```

Add the support file to `requires` in `spec/support/jasmine.json`. Remove any Allure reporter registration from your helpers.

```json
{
  "spec_dir": "spec",
  "spec_files": ["**/*[sS]pec.?(m)js"],
  "requires": ["./spec/support/allure.mjs"]
}
```

Run `npx jasmine --parallel=2` for two workers. Allure writes their results to `./allure-results`.

### View the report

Use Allure Report 2:

```bash
allure generate ./allure-results -o ./allure-report
allure open ./allure-report
```

Or use Allure Report 3:

```bash
npx allure generate ./allure-results
npx allure open ./allure-report
```

## Allure API

Enhance the report by utilizing the runtime API:

```js
import * as allure from "allure-js-commons";

describe("signing in with a password", () => {
  it("should sign in with a valid password", async () => {
    await allure.description("The test checks if an active user with a valid password can sign in to the app.");
    await allure.epic("Signing in");
    await allure.feature("Sign in with a password");
    await allure.story("As an active user, I want to successfully sign in using a valid password");
    await allure.tags("signin", "ui", "positive");
    await allure.issue("https://github.com/allure-framework/allure-js/issues/1", "ISSUE-1");
    await allure.owner("eroshenkoam");
    await allure.parameter("browser", "chrome");

    const user = await allure.step("Prepare the user", async () => {
      return await createAnActiveUserInDb();
    });

    await allure.step("Make a sign-in attempt", async () => {
      await allure.step("Navigate to the sign in page", async () => {
        // ...
      });

      await allure.step("Fill the sign-in form", async (stepContext) => {
        await stepContext.parameter("login", user.login);
        await stepContext.parameter("password", user.password, "masked");

        // ...
      });

      await allure.step("Submit the form", async () => {
        // ...
        // const responseData = ...

        await allure.attachment("response", JSON.stringify(responseData), { contentType: "application/json" });
      });
    });

    await allure.step("Assert the signed-in state", async () => {
      // ...
    });
  });
});
```

More details about the API are available at [https://allurereport.org/docs/jasmine-reference/](https://allurereport.org/docs/jasmine-reference/).

### Sync API

When your test code uses synchronous helpers or matcher integrations, you can use the sync facade from `allure-js-commons/sync`.

```js
import * as allure from "allure-js-commons/sync";

allure.step("check result", () => {
  allure.parameter("mode", "sync");
});
```

The sync facade is strict-sync only: `allure.step()` must finish synchronously and must not return a `Promise`.
