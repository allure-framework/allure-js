import { enableAllure, enableReportingOfCypressScreenshots } from "./events/index.js";
import { initDisabledTestRuntime } from "./runtime.js";
import { isAllureDisabled, isAllureInitialized, setAllureInitialized } from "./state.js";

export const initializeAllure = () => {
  if (isAllureDisabled()) {
    initDisabledTestRuntime();
    return;
  }

  if (isAllureInitialized()) {
    return;
  }

  setAllureInitialized();

  enableAllure();
  enableReportingOfCypressScreenshots();
};
