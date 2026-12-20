// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import {
  type Bicep,
  type BicepClientConfiguration,
  type BicepClientFactory,
  type BicepClientLease,
  type GetSnapshotRequestExternalInputValue,
  type GetSnapshotRequestMetadataDefinition,
  defaultBicepClientFactory,
} from "@azure/bicep-rpc-client";
import { resolve } from "node:path";
import { parseSnapshot, type SnapshotResult } from "./snapshot";

export type BicepCliConfiguration = BicepClientConfiguration;
type SnapshotClient = Pick<Bicep, "getSnapshot">;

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

export class BicepTestSession {
  private disposed = false;

  private constructor(
    private readonly lease: BicepClientLease<SnapshotClient>,
  ) {}

  static async create(
    configuration: BicepCliConfiguration = {},
    signal?: AbortSignal,
    factory: BicepClientFactory<SnapshotClient> = defaultBicepClientFactory,
  ): Promise<BicepTestSession> {
    return new BicepTestSession(
      await factory.initialize(configuration, signal),
    );
  }

  async getSnapshot(
    options: SnapshotOptions,
    signal?: AbortSignal,
  ): Promise<SnapshotResult> {
    if (this.disposed) {
      throw new Error("The Bicep test session has been disposed.");
    }
    const { filePath, configPath, externalInputs, ...metadata } = options;
    const response = await this.lease.client.getSnapshot(
      {
        path: resolvePath(filePath, "filePath"),
        configPath:
          configPath === undefined
            ? undefined
            : resolvePath(configPath, "configPath"),
        metadata,
        externalInputs: externalInputs?.slice(),
      },
      signal,
    );
    return parseSnapshot(response?.snapshot);
  }

  dispose(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.lease.dispose();
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

export async function getSnapshot(
  configuration: BicepCliConfiguration,
  options: SnapshotOptions,
  signal?: AbortSignal,
  factory: BicepClientFactory<SnapshotClient> = defaultBicepClientFactory,
): Promise<SnapshotResult> {
  using session = await BicepTestSession.create(configuration, signal, factory);
  return await session.getSnapshot(options, signal);
}
