// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { BicepTestSession, getSnapshot } from "../src";

const configuration = { existingCliPath: "./bin/bicep" };
const options = { filePath: "fixtures/main.bicepparam" };

function mockFactory() {
  const client = {
    getSnapshot: vi.fn().mockResolvedValue({
      snapshot: '{"predictedResources":[],"diagnostics":[],"outputs":{}}',
    }),
  };
  const dispose = vi.fn();
  const initialize = vi.fn().mockResolvedValue({ client, dispose });
  return { initialize, client, dispose };
}

it("passes the configuration, cancellation signal, paths and context to the factory and client", async () => {
  const factory = mockFactory();
  const { signal } = new AbortController();
  const externalInputs = [{ kind: "test.value", config: "key", value: 42 }];
  const metadata = {
    tenantId: "tenant",
    subscriptionId: "subscription",
    managementGroupId: "platform",
    resourceGroup: "test-rg",
    location: "eastus",
    deploymentName: "test-deployment",
  };
  await getSnapshot(
    configuration,
    {
      ...options,
      ...metadata,
      configPath: "fixtures/bicepconfig.json",
      externalInputs,
    },
    signal,
    factory,
  );
  expect(factory.initialize).toHaveBeenCalledExactlyOnceWith(
    configuration,
    signal,
  );
  expect(factory.client.getSnapshot).toHaveBeenCalledExactlyOnceWith(
    {
      path: resolve(options.filePath),
      configPath: resolve("fixtures/bicepconfig.json"),
      metadata,
      externalInputs,
    },
    signal,
  );
  expect(factory.dispose).toHaveBeenCalledTimes(1);
});

it("reuses a lease until the session is disposed", async () => {
  const factory = mockFactory();
  const session = await BicepTestSession.create(
    configuration,
    undefined,
    factory,
  );
  await session.getSnapshot(options);
  await session.getSnapshot(options);
  session.dispose();
  session.dispose();
  await expect(session.getSnapshot(options)).rejects.toThrow("disposed");
  expect(factory.initialize).toHaveBeenCalledTimes(1);
  expect(factory.client.getSnapshot).toHaveBeenCalledTimes(2);
  expect(factory.dispose).toHaveBeenCalledTimes(1);
});

it("propagates initialization and evaluation errors and releases acquired clients", async () => {
  const factory = mockFactory();
  const failure = new Error("RPC failure");
  factory.initialize.mockRejectedValueOnce(failure);
  factory.client.getSnapshot
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ snapshot: "null" });
  const snapshot = () =>
    getSnapshot(configuration, options, undefined, factory);
  await expect(snapshot()).rejects.toBe(failure);
  expect(factory.dispose).not.toHaveBeenCalled();
  await expect(snapshot()).rejects.toBe(failure);
  await expect(snapshot()).rejects.toThrow("malformed");
  expect(factory.dispose).toHaveBeenCalledTimes(2);
});
