// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import {
  Bicep,
  type GetSnapshotRequestExternalInputValue,
  type GetSnapshotRequestMetadataDefinition,
} from "@azure/bicep-rpc-client";
import { access, link, mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseSnapshot, type SnapshotResult } from "./snapshot";

export type BicepCliConfiguration =
  | { existingCliPath: string; bicepVersion?: never; installBasePath?: never }
  | { existingCliPath?: never; bicepVersion: string; installBasePath?: string };

export interface SnapshotOptions extends GetSnapshotRequestMetadataDefinition {
  readonly filePath: string;
  readonly configPath?: string;
  readonly externalInputs?: readonly GetSnapshotRequestExternalInputValue[];
}

function resolvePath(path: string, label: string) {
  if (!path.trim()) {
    throw new TypeError(`${label} must not be empty.`);
  }
  return resolve(path);
}

async function getCliPath(config: BicepCliConfiguration) {
  if (config.existingCliPath !== undefined) {
    return resolvePath(config.existingCliPath, "existingCliPath");
  }
  const version = config.bicepVersion;
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new TypeError(
      "Specify an existingCliPath or a bicepVersion in x.y.z format.",
    );
  }
  const directory = resolve(
    config.installBasePath ?? join(homedir(), ".bicep", "bin"),
    `v${version}`,
  );
  const executable = join(
    directory,
    process.platform === "win32" ? "bicep.exe" : "bicep",
  );
  try {
    await access(executable);
    return executable;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, ".install-"));
  try {
    const downloaded = await Bicep.install(staging, version);
    // Concurrent test workers must never see a partially written executable.
    try {
      await link(downloaded, executable);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      )
        throw error;
    }
    return executable;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export class BicepTestSession {
  private disposed = false;

  private constructor(private readonly client: Bicep) {}

  static async create(
    configuration: BicepCliConfiguration,
  ): Promise<BicepTestSession> {
    return new BicepTestSession(
      await Bicep.initialize(await getCliPath(configuration)),
    );
  }

  async getSnapshot(options: SnapshotOptions): Promise<SnapshotResult> {
    if (this.disposed) {
      throw new Error("The Bicep test session has been disposed.");
    }
    const { filePath, configPath, externalInputs, ...metadata } = options;
    const minimum =
      configPath !== undefined
        ? "0.48.0"
        : metadata.managementGroupId !== undefined
          ? "0.47.16"
          : undefined;
    if (
      minimum &&
      (await this.client.version()).localeCompare(minimum, undefined, {
        numeric: true,
      }) < 0
    ) {
      throw new Error(
        `Bicep CLI version ${minimum} or later is required for ${configPath !== undefined ? "configPath" : "managementGroupId"}.`,
      );
    }
    const request = {
      path: resolvePath(filePath, "filePath"),
      configPath:
        configPath === undefined
          ? undefined
          : resolvePath(configPath, "configPath"),
      metadata,
      externalInputs: externalInputs?.slice(),
    };
    const response = await this.client.getSnapshot(request);
    return parseSnapshot(response?.snapshot);
  }

  dispose(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.client.dispose();
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

export async function getSnapshot(
  configuration: BicepCliConfiguration,
  options: SnapshotOptions,
): Promise<SnapshotResult> {
  using session = await BicepTestSession.create(configuration);
  return await session.getSnapshot(options);
}
