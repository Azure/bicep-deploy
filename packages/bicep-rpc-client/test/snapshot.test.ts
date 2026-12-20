// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { PassThrough } from "node:stream";
import { createMessageConnection } from "vscode-jsonrpc/node";
import { afterEach, expect, it, vi } from "vitest";
import { Bicep } from "../src";
import * as rpc from "../src/utils/jsonrpc";

function connect(version: string) {
  const requests = new PassThrough();
  const responses = new PassThrough();
  const server = createMessageConnection(requests, responses);
  const client = createMessageConnection(responses, requests);
  server.onRequest(rpc.versionRequestType, () => ({ version }));
  client.onDispose(() => server.dispose());
  server.listen();
  client.listen();
  vi.spyOn(rpc, "openConnection").mockResolvedValue(client);
  return server;
}

afterEach(() => vi.restoreAllMocks());

it("closes the connection when cancelled during the initial handshake", async () => {
  const server = connect("0.50.24");
  const controller = new AbortController();
  const dispose = vi.spyOn(server, "dispose");
  server.onRequest(rpc.versionRequestType, () => {
    controller.abort();
    return { version: "0.50.24" };
  });
  await expect(
    Bicep.initialize("mock", {}, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(dispose).toHaveBeenCalledOnce();
});

it("sends cancellation across JSON-RPC without closing the session", async () => {
  const server = connect("0.50.24");
  const controller = new AbortController();
  const cancelled = vi.fn();
  server.onRequest(rpc.getSnapshotRequestType, (_, token) => {
    return new Promise(resolve => {
      token.onCancellationRequested(() => {
        cancelled();
        resolve({ snapshot: "{}" });
      });
      controller.abort();
    });
  });
  const cli = await Bicep.initialize("mock");
  try {
    await expect(
      cli.getSnapshot(
        { path: "main.bicepparam", metadata: {} },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1));
    expect(await cli.version()).toBe("0.50.24");
  } finally {
    cli.dispose();
  }
});

it.each([
  ["0.36.0", { metadata: {} }, "0.36.1"],
  ["0.47.15", { metadata: { managementGroupId: "platform" } }, "0.47.16"],
  ["0.47.16", { metadata: {}, configPath: "bicepconfig.json" }, "0.48.0"],
] as const)(
  "rejects unsupported snapshot options with CLI %s",
  async (version, options, minimum) => {
    connect(version);
    const cli = await Bicep.initialize("mock");
    try {
      await expect(
        cli.getSnapshot({ path: "main.bicepparam", ...options }),
      ).rejects.toThrow(minimum);
    } finally {
      cli.dispose();
    }
  },
);
