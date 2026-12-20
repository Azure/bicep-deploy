// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

export { BicepTestSession, getSnapshot } from "./session";
export type { BicepCliConfiguration, SnapshotOptions } from "./session";
export { ArmSnapshotResource, SnapshotResource } from "./snapshot";
export type { ArmResourceId, SnapshotResult, SnapshotValue } from "./snapshot";
export { PooledBicepClientFactory } from "@azure/bicep-rpc-client";
export type {
  BicepClientFactory,
  BicepClientLease,
} from "@azure/bicep-rpc-client";
