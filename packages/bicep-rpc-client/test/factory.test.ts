// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { Bicep, defaultBicepClientFactory, withBicepClient } from "../src";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("removes the private download when a host cache save fails", async () => {
  const failure = new Error("cache unavailable");
  const install = vi
    .spyOn(Bicep, "install")
    .mockImplementation(async directory => {
      const file = join(directory, "bicep");
      await writeFile(file, "download");
      return file;
    });
  const cache = {
    find: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockRejectedValue(failure),
  };
  const compile = vi.fn();
  await expect(
    withBicepClient({ cache }, { bicepVersion: "0.48.0" }, compile),
  ).rejects.toBe(failure);
  expect(compile).not.toHaveBeenCalled();
  await expect(readdir(install.mock.calls[0][0])).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("atomically installs the highest compatible release and reuses it when pinned", async () => {
  const installBasePath = await mkdtemp(join(tmpdir(), "bicep-cache-"));
  try {
    const sourceFilePath = join(installBasePath, "main.bicep");
    await writeFile(
      join(installBasePath, "bicepconfig.json"),
      JSON.stringify({
        bicep: { version: ">=0.47.0, <0.49.0" },
      }),
    );
    const releases = ["0.49.1", "0.47.16", "0.48.0"].map(version => ({
      tag_name: `v${version}`,
    }));
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/releases")
        ? Response.json(releases)
        : new Response("complete executable"),
    );
    vi.stubGlobal("fetch", fetch);
    const stop = new Error("stop before spawning");
    const initialize = vi.spyOn(Bicep, "initialize").mockRejectedValue(stop);
    const create = () =>
      defaultBicepClientFactory.initialize({ installBasePath, sourceFilePath });
    await Promise.all([
      expect(create()).rejects.toBe(stop),
      expect(create()).rejects.toBe(stop),
    ]);
    const directory = join(installBasePath, "v0.48.0");
    const executable = process.platform === "win32" ? "bicep.exe" : "bicep";
    expect(await readdir(directory)).toEqual([executable]);
    expect(await readFile(join(directory, executable), "utf8")).toBe(
      "complete executable",
    );
    expect(initialize.mock.calls.map(([path]) => path)).toEqual([
      join(directory, executable),
      join(directory, executable),
    ]);
    fetch.mockClear();
    await expect(
      defaultBicepClientFactory.initialize({
        installBasePath,
        bicepVersion: "0.48.0",
      }),
    ).rejects.toBe(stop);
    await expect(
      defaultBicepClientFactory.initialize({
        installBasePath,
        sourceFilePath,
        bicepVersion: "0.49.1",
      }),
    ).rejects.toThrow("does not satisfy");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await rm(installBasePath, { recursive: true, force: true });
  }
});

it("aborts an active download and removes the incomplete installation", async () => {
  const installBasePath = await mkdtemp(join(tmpdir(), "bicep-abort-"));
  const controller = new AbortController();
  const reason = new Error("cancel download");
  try {
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, { signal }) => {
        expect(signal).toBe(controller.signal);
        controller.abort(reason);
        signal.throwIfAborted();
      }),
    );
    await expect(
      defaultBicepClientFactory.initialize(
        { installBasePath, bicepVersion: "0.48.0" },
        controller.signal,
      ),
    ).rejects.toBe(reason);
    expect(await readdir(join(installBasePath, "v0.48.0"))).toEqual([]);
  } finally {
    await rm(installBasePath, { recursive: true, force: true });
  }
});
