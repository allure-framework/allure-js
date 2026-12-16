import { createRequire } from "node:module";

export type PackageVersionResolver = (packageName: string) => string | undefined;

export type PackageVersionPair = readonly [string, string];

export type VersionCheckOptions = {
  resolveVersion?: PackageVersionResolver;
  warn?: (message: string) => void;
  pairs?: readonly PackageVersionPair[];
  warned?: Set<string>;
};

export const DEFAULT_VERSION_PAIRS: readonly PackageVersionPair[] = [["vitest", "@vitest/runner"]];

const localRequire = createRequire(import.meta.url);
const warnedMismatches = new Set<string>();

// eslint-disable-next-line no-console
const defaultWarn = (message: string) => console.warn(message);

export const resolvePackageVersion: PackageVersionResolver = (packageName) => {
  try {
    const pkg = localRequire(`${packageName}/package.json`) as { version?: unknown };

    return typeof pkg.version === "string" && pkg.version.length > 0 ? pkg.version : undefined;
  } catch {
    return undefined;
  }
};

export const warnOnPackageVersionMismatch = ({
  resolveVersion = resolvePackageVersion,
  warn = defaultWarn,
  pairs = DEFAULT_VERSION_PAIRS,
  warned = warnedMismatches,
}: VersionCheckOptions = {}): void => {
  for (const [firstPackage, secondPackage] of pairs) {
    let firstVersion: string | undefined;
    let secondVersion: string | undefined;

    try {
      firstVersion = resolveVersion(firstPackage);
      secondVersion = resolveVersion(secondPackage);
    } catch {
      continue;
    }

    if (!firstVersion || !secondVersion || firstVersion === secondVersion) {
      continue;
    }

    const warningKey = `${firstPackage}:${secondPackage}`;

    if (warned.has(warningKey)) {
      continue;
    }

    warned.add(warningKey);
    warn(
      `[allure-vitest] Detected version mismatch between "${firstPackage}" (${firstVersion}) and "${secondPackage}" (${secondVersion}). ` +
        `This may cause unexpected behavior or missing Allure test context. Please ensure both packages have matching versions.`,
    );
  }
};
