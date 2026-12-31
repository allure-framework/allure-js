import { randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

import type { AllureMetricResult, Globals, TestResult, TestResultContainer } from "../../../model.js";
import type { Category, EnvironmentInfo } from "../../types.js";
import type { Writer } from "../types.js";
import { stringifyEnvInfo } from "../utils/envInfo.js";

const buildTempPath = (path: string): string => {
  return join(dirname(path), `.allure-write-${randomUUID()}.tmp`);
};

const removeTempFile = (path: string): void => {
  rmSync(path, {
    force: true,
  });
};

const tryRemoveTempFile = (path: string): void => {
  try {
    removeTempFile(path);
  } catch (ignored) {
    void ignored;
  }
};

const writeAndFlushFile = (path: string, write: (fd: number) => void, fsync: boolean): void => {
  const fd = openSync(path, "w");

  try {
    write(fd);

    if (fsync) {
      fsyncSync(fd);
    }
  } finally {
    closeSync(fd);
  }
};

const publishFile = (path: string, writeTempFile: (path: string) => void): void => {
  const tempPath = buildTempPath(path);

  try {
    writeTempFile(tempPath);
    renameSync(tempPath, path);
  } catch (error) {
    tryRemoveTempFile(tempPath);
    throw error;
  }

  removeTempFile(tempPath);
};

const writeFile = (path: string, data: string | Buffer, fsync: boolean, encoding?: BufferEncoding): void => {
  publishFile(path, (tempPath) => {
    writeAndFlushFile(
      tempPath,
      (fd) => {
        writeFileSync(fd, data, encoding);
      },
      fsync,
    );
  });
};

const copyFile = (from: string, to: string, fsync: boolean): void => {
  publishFile(to, (tempPath) => {
    const fromFd = openSync(from, "r");

    try {
      writeAndFlushFile(
        tempPath,
        (toFd) => {
          const buffer = Buffer.allocUnsafe(64 * 1024);
          let bytesRead = 0;

          while ((bytesRead = readSync(fromFd, buffer, 0, buffer.length, null)) > 0) {
            let bytesWritten = 0;

            while (bytesWritten < bytesRead) {
              bytesWritten += writeSync(toFd, buffer, bytesWritten, bytesRead - bytesWritten);
            }
          }
        },
        fsync,
      );
    } finally {
      closeSync(fromFd);
    }
  });
};

export type FileSystemWriterConfig = {
  resultsDir: string;
  /**
   * Flushes each file to the disk before publishing it. Keep it enabled when results must
   * survive a power loss or an OS crash. Disable it to speed up writing on large suites:
   * the files are still published atomically, but the OS may lose the recent ones.
   *
   * @default true
   */
  fsync?: boolean;
};

export class FileSystemWriter implements Writer {
  private readonly fsync: boolean;

  // The well-known writers can be created without arguments (see resolveWriter).
  constructor(private config: FileSystemWriterConfig = {} as FileSystemWriterConfig) {
    this.fsync = config.fsync ?? true;
  }

  writeAttachment(distFileName: string, content: Buffer): void {
    const path = this.buildPath(distFileName);

    writeFile(path, content, this.fsync);
  }

  writeAttachmentFromPath(distFileName: string, from: string): void {
    const to = this.buildPath(distFileName);

    copyFile(from, to, this.fsync);
  }

  writeEnvironmentInfo(info: EnvironmentInfo): void {
    const text = stringifyEnvInfo(info);
    const path = this.buildPath("environment.properties");

    writeFile(path, text, this.fsync);
  }

  writeCategoriesDefinitions(categories: Category[]): void {
    const path = this.buildPath("categories.json");

    this.writeJson(path, categories);
  }

  writeGroup(result: TestResultContainer): void {
    const path = this.buildPath(`${result.uuid}-container.json`);
    this.writeJson(path, result);
  }

  writeResult(result: TestResult): void {
    const path = this.buildPath(`${result.uuid}-result.json`);
    this.writeJson(path, result);
  }

  writeGlobals(distFileName: string, info: Globals): void {
    const path = this.buildPath(distFileName);
    this.writeJson(path, info);
  }

  writeMetricResults(distFileName: string, results: AllureMetricResult[]): void {
    const path = this.buildPath(distFileName);
    this.writeJson(path, results);
  }

  private writeJson(path: string, data: unknown): void {
    writeFile(path, JSON.stringify(data), this.fsync, "utf-8");
  }

  private buildPath(name: string): string {
    mkdirSync(this.config.resultsDir, {
      recursive: true,
    });
    return join(this.config.resultsDir, name);
  }
}
