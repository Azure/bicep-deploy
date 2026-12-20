// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { constants } from "node:fs";
import { access, link, mkdir, mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Bicep } from "./bicep";
import { resolveConfigChain } from "./configChain";
import type { BicepConnectionOptions } from "./jsonrpc";
import {
  selectHighestSatisfyingVersion,
  SemanticVersion,
} from "./versionRange";

export type BicepClientConfiguration = BicepConnectionOptions &
  (
    | {
        readonly existingCliPath: string;
        readonly bicepVersion?: never;
        readonly sourceFilePath?: never;
        readonly installBasePath?: never;
        readonly platform?: never;
        readonly arch?: never;
      }
    | {
        readonly existingCliPath?: never;
        readonly bicepVersion?: string;
        readonly sourceFilePath?: string;
        readonly installBasePath?: string;
        readonly platform?: string;
        readonly arch?: string;
      }
  );

export interface BicepClientLease<T = Bicep> {
  readonly client: T;
  dispose(): void;
}

export interface BicepClientFactory<T = Bicep> {
  initialize(
    configuration: BicepClientConfiguration,
    signal?: AbortSignal,
  ): Promise<BicepClientLease<T>>;
}

export interface BicepCache {
  find(version: string): Promise<string | undefined>;
  save(installedPath: string, version: string): Promise<string>;
}

export interface BicepToolHost {
  cache: BicepCache;
  onCacheHit?(
    version: string,
    path: string,
    source: "remote" | "repository",
  ): void;
  onDownload?(version: string, source: "remote" | "repository"): void;
  onVersionResolved?(
    version: string,
    constraint: string,
    configPath: string,
  ): void;
  onUncheckedVersion?(
    version: string,
    constraint: string,
    configPath: string,
  ): void;
  errors?: {
    failedToResolveBicepVersion(url: string): string;
    bicepVersionConflictsWithConfigChain(
      version: string,
      constraint: string,
      configPath: string,
    ): string;
    noReleaseSatisfiesBicepVersionConstraint(
      constraint: string,
      configPath: string,
    ): string;
  };
}

async function resolveVersion(
  config: BicepClientConfiguration,
  signal?: AbortSignal,
  host?: BicepToolHost,
) {
  const { bicepVersionRange: range, declaringConfigPath } =
    config.sourceFilePath === undefined
      ? {}
      : await resolveConfigChain(config.sourceFilePath);
  signal?.throwIfAborted();
  let version = config.bicepVersion;
  const source = version === undefined && !range ? "remote" : "repository";
  if (version === undefined) {
    if (range && declaringConfigPath) {
      // The release list is truncated, so exact pins must bypass it.
      version = range.isExactVersion
        ? range.toString()
        : selectHighestSatisfyingVersion(
            range,
            await Bicep.listReleases(signal),
          );
      if (!version) {
        throw new Error(
          host?.errors?.noReleaseSatisfiesBicepVersionConstraint(
            range.toString(),
            declaringConfigPath,
          ) ?? `No available Bicep CLI release satisfies ${range}.`,
        );
      }
      host?.onVersionResolved?.(version, range.toString(), declaringConfigPath);
    } else {
      const url = await Bicep.getDownloadUrl(
        undefined,
        config.platform,
        config.arch,
        signal,
      );
      version = url.match(/\/v([^/]+)\//)?.[1];
      if (!version) {
        throw new Error(
          host?.errors?.failedToResolveBicepVersion(url) ??
            `Failed to resolve Bicep version from download URL: ${url}`,
        );
      }
    }
  } else if (range && declaringConfigPath) {
    const requested = SemanticVersion.tryParse(version);
    if (!requested) {
      host?.onUncheckedVersion?.(
        version,
        range.toString(),
        declaringConfigPath,
      );
    } else if (!range.isSatisfiedBy(requested)) {
      throw new Error(
        host?.errors?.bicepVersionConflictsWithConfigChain(
          version,
          range.toString(),
          declaringConfigPath,
        ) ?? `Bicep CLI ${version} does not satisfy ${range}.`,
      );
    }
  }
  // Host tool caches may accept opaque version labels. Filesystem keys must be concrete releases.
  if (!host && !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new TypeError("bicepVersion must be a specific x.y.z release.");
  }
  return { version, source } as const;
}

async function resolveExecutable(
  config: BicepClientConfiguration,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const {
    existingCliPath,
    bicepVersion,
    sourceFilePath,
    installBasePath,
    platform,
    arch,
  } = config;
  if (existingCliPath !== undefined) {
    if (
      !existingCliPath.trim() ||
      [bicepVersion, sourceFilePath, installBasePath, platform, arch].some(
        value => value !== undefined,
      )
    ) {
      throw new TypeError(
        "Provide a nonempty existingCliPath without installation options.",
      );
    }
    return resolve(existingCliPath);
  }
  const { version } = await resolveVersion(config, signal);
  const os = platform ?? process.platform;
  const cpu = arch ?? process.arch;
  if (
    !["darwin", "linux", "win32"].includes(os) ||
    !["arm64", "x64"].includes(cpu)
  ) {
    throw new TypeError(
      `Unsupported Bicep CLI platform or architecture: ${os}/${cpu}.`,
    );
  }
  const native = os === process.platform && cpu === process.arch;
  const directory = resolve(
    installBasePath ?? join(homedir(), ".bicep", "bin"),
    `v${version}`,
    native ? "." : `${os}-${cpu}`,
  );
  const executable = join(directory, os === "win32" ? "bicep.exe" : "bicep");
  try {
    await access(executable, constants.X_OK);
    return executable;
  } catch (error) {
    if (
      !(error instanceof Error && "code" in error && error.code === "ENOENT")
    ) {
      throw error;
    }
  }
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, ".install-"));
  try {
    const downloaded = await Bicep.install(staging, version, os, cpu, signal);
    signal?.throwIfAborted();
    // Publish only complete executables, without replacing a concurrent install.
    try {
      await link(downloaded, executable);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "EEXIST")
      ) {
        throw error;
      }
      await access(executable, constants.X_OK);
    }
    return executable;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export const defaultBicepClientFactory: BicepClientFactory = {
  async initialize(config, signal) {
    const path = await resolveExecutable(config, signal);
    const client = await Bicep.initialize(path, config, signal);
    return { client, dispose: () => client.dispose() };
  },
};

/** Acquire a client using a runner's native tool cache for the duration of one operation. */
export async function withBicepClient<T>(
  host: BicepToolHost,
  config: BicepConnectionOptions & {
    bicepVersion?: string;
    sourceFilePath?: string;
  },
  operation: (client: Bicep) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const { version, source } = await resolveVersion(config, signal, host);
  let executable = await host.cache.find(version);
  let staging: string | undefined;
  try {
    if (executable) {
      host.onCacheHit?.(version, executable, source);
    } else {
      host.onDownload?.(version, source);
      staging = await mkdtemp(join(tmpdir(), "bicep-"));
      executable = await Bicep.install(
        staging,
        version,
        undefined,
        undefined,
        signal,
      );
      // Runner caches can replace a shared binary during another save. Run the private copy.
      await host.cache.save(executable, version);
    }
    const lease = await defaultBicepClientFactory.initialize(
      {
        existingCliPath: executable,
        connectionMode: config.connectionMode,
        connectionTimeoutMs: config.connectionTimeoutMs,
      },
      signal,
    );
    try {
      return await operation(lease.client);
    } finally {
      lease.dispose();
    }
  } finally {
    if (staging)
      await rm(staging, { recursive: true, force: true, maxRetries: 3 });
  }
}

export class PooledBicepClientFactory implements BicepClientFactory {
  private readonly idle = new Map<string, Bicep[]>();
  private readonly lifetime = new AbortController();

  async initialize(
    config: BicepClientConfiguration,
    signal?: AbortSignal,
  ): Promise<BicepClientLease> {
    const startup = signal
      ? AbortSignal.any([signal, this.lifetime.signal])
      : this.lifetime.signal;
    const path = await resolveExecutable(config, startup);
    startup.throwIfAborted();
    const key = JSON.stringify([
      path,
      config.connectionMode ?? "namedPipe",
      config.connectionTimeoutMs ?? 30_000,
    ]);
    const pool = this.idle.get(key) ?? [];
    this.idle.set(key, pool);
    let cached = pool.pop();
    while (cached?.isDisposed) {
      cached = pool.pop();
    }
    const client = cached ?? (await Bicep.initialize(path, config, startup));
    if (startup.aborted) {
      client.dispose();
      startup.throwIfAborted();
    }
    let released = false;
    return {
      client,
      dispose: () => {
        if (released) return;
        released = true;
        if (
          this.lifetime.signal.aborted ||
          signal?.aborted ||
          client.isDisposed
        ) {
          client.dispose();
        } else {
          pool.push(client);
        }
      },
    };
  }

  dispose() {
    this.lifetime.abort(new Error("The Bicep client pool has been disposed."));
    for (const pool of this.idle.values()) {
      for (const client of pool) client.dispose();
    }
    this.idle.clear();
  }

  [Symbol.dispose]() {
    this.dispose();
  }
}
