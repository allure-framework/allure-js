import { world } from "@cucumber/cucumber";
import type { RuntimeMessage } from "allure-js-commons/sdk";
import { ALLURE_RUNTIME_MESSAGE_CONTENT_TYPE } from "allure-js-commons/sdk/reporter";
import { MessageTestRuntime } from "allure-js-commons/sdk/runtime";

const getWorldAttach = (): typeof world.attach | undefined => {
  try {
    const attach = world.attach;
    return typeof attach === "function" ? attach.bind(world) : undefined;
  } catch {
    return undefined;
  }
};

export class AllureCucumberTestRuntime extends MessageTestRuntime {
  sendMessageSync(message: RuntimeMessage) {
    const attach = getWorldAttach();
    if (!attach) {
      return;
    }
    attach(JSON.stringify(message), ALLURE_RUNTIME_MESSAGE_CONTENT_TYPE as string);
  }

  async sendMessage(message: RuntimeMessage) {
    this.sendMessageSync(message);
    await Promise.resolve();
  }
}
