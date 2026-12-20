// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { resolve } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";
import { BicepTestSession, getSnapshot } from "../src";

const initialize = vi.hoisted(() => vi.fn());
vi.mock("@azure/bicep-rpc-client", () => ({ Bicep: { initialize } }));

const configuration = { existingCliPath: "./bin/bicep" };
const options = { filePath: "fixtures/main.bicepparam" };
const client = { version: vi.fn(), getSnapshot: vi.fn(), dispose: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  initialize.mockResolvedValue(client);
  client.version.mockResolvedValue("0.50.24");
  client.getSnapshot.mockResolvedValue({
    snapshot: '{"predictedResources":[],"diagnostics":[],"outputs":{}}',
  });
});

it("resolves paths and passes context and external inputs to the CLI", async () => {
  const externalInputs = [{ kind: "test.value", config: "key", value: 42 }];
  const metadata = { managementGroupId: "platform", deploymentName: "test" };
  await getSnapshot(configuration, {
    ...options,
    ...metadata,
    configPath: "fixtures/bicepconfig.json",
    externalInputs,
  });
  expect(initialize).toHaveBeenCalledExactlyOnceWith(
    resolve(configuration.existingCliPath),
  );
  expect(client.getSnapshot).toHaveBeenCalledExactlyOnceWith({
    path: resolve(options.filePath),
    configPath: resolve("fixtures/bicepconfig.json"),
    metadata,
    externalInputs,
  });
  expect(client.dispose).toHaveBeenCalledTimes(1);
});

it.each([
  ["0.47.15", { managementGroupId: "platform" }, "0.47.16"],
  ["0.47.16", { configPath: "bicepconfig.json" }, "0.48.0"],
] as const)(
  "rejects unsupported options on CLI %s",
  async (version, extra, minimum) => {
    client.version.mockResolvedValue(version);
    await expect(
      getSnapshot(configuration, { ...options, ...extra }),
    ).rejects.toThrow(minimum);
    expect(client.getSnapshot).not.toHaveBeenCalled();
    expect(client.dispose).toHaveBeenCalledTimes(1);
  },
);

it("reuses the CLI until the session is disposed", async () => {
  const session = await BicepTestSession.create(configuration);
  await session.getSnapshot(options);
  await session.getSnapshot(options);
  session.dispose();
  session.dispose();
  await expect(session.getSnapshot(options)).rejects.toThrow("disposed");
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(client.getSnapshot).toHaveBeenCalledTimes(2);
  expect(client.dispose).toHaveBeenCalledTimes(1);
});

it("propagates failures and disposes only initialized clients", async () => {
  const failure = new Error("RPC failure");
  initialize.mockRejectedValueOnce(failure);
  client.getSnapshot
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce({ snapshot: "null" });
  const snapshot = () => getSnapshot(configuration, options);
  await expect(snapshot()).rejects.toBe(failure);
  expect(client.dispose).not.toHaveBeenCalled();
  await expect(snapshot()).rejects.toBe(failure);
  await expect(snapshot()).rejects.toThrow("malformed");
  expect(client.dispose).toHaveBeenCalledTimes(2);
});
