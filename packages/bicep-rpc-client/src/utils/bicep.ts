// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import os from "os";
import {
  CancellationTokenSource,
  MessageConnection,
  RequestType,
} from "vscode-jsonrpc/node";
import {
  getBicepCliDownloadUrl,
  installBicepCliWithArch,
  listBicepCliReleaseVersions,
} from "./install";
import * as types from "./types";
import * as jsonrpc from "./jsonrpc";

/**
 * Helper class to install and interact with the Bicep CLI.
 */
export class Bicep {
  private disposed = false;
  private constructor(private connection: MessageConnection) {
    connection.onDispose(() => {
      this.disposed = true;
    });
  }

  get isDisposed() {
    return this.disposed;
  }

  /**
   * Initializes the Bicep library with a connection to the Bicep CLI.
   *
   * @param bicepPath  The path to the Bicep CLI. You can point this to an existing install, or use `Bicep.install()` to obtain this path.
   * @returns          A `Bicep` instance.
   */
  static async initialize(
    bicepPath: string,
    options: jsonrpc.BicepConnectionOptions = {},
    signal?: AbortSignal,
  ) {
    const timeout = options.connectionTimeoutMs ?? 30_000;
    const mode = options.connectionMode ?? "namedPipe";
    if (mode !== "namedPipe" && mode !== "stdio") {
      throw new TypeError("connectionMode must be namedPipe or stdio.");
    }
    if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 2147483647) {
      throw new RangeError(
        "connectionTimeoutMs must be a positive 32-bit integer.",
      );
    }
    const deadline = AbortSignal.timeout(timeout);
    const startup = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const connection = await jsonrpc.openConnection(bicepPath, mode, startup);
    const bicep = new Bicep(connection);

    try {
      const version = await bicep.version(startup);
      const { success, minimumVersion } = jsonrpc.hasMinimumVersion(
        version,
        "0.25.3",
      );
      if (!success) {
        throw new Error(
          `Bicep CLI version ${version} is not supported. Please install version ${minimumVersion} or later.`,
        );
      }

      return bicep;
    } catch (e) {
      bicep.dispose();
      throw e;
    }
  }

  /**
   * Returns the Bicep CLI download URL.
   *
   * @param version   The version of the Bicep CLI to download. Defaults to the latest version.
   * @param platform  The platform to download for. Defaults to `os.platform()`.
   * @param arch      The architecture to download for. Defaults to `os.arch()`.
   * @returns         The download URL.
   */
  static async getDownloadUrl(
    version?: string,
    platform?: string,
    arch?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    platform ??= os.platform();
    arch ??= os.arch();

    return await getBicepCliDownloadUrl(platform, arch, version, signal);
  }

  /**
   * Lists the versions of every published Bicep CLI release (without the leading "v"), e.g.
   * "0.32.4". Useful for picking a concrete version that satisfies a version range.
   *
   * @returns        The list of published release versions.
   */
  static async listReleases(signal?: AbortSignal): Promise<string[]> {
    return await listBicepCliReleaseVersions(signal);
  }

  /**
   * Downloads the Bicep CLI to the specified path.
   *
   * @param basePath  The file system path to download the Bicep CLI to. This path must already exist.
   * @param version   The version of the Bicep CLI to download. Defaults to the latest version.
   * @param platform  The platform to download for. Defaults to `os.platform()`.
   * @param arch      The architecture to download for. Defaults to `os.arch()`.
   * @returns         The path to the Bicep CLI.
   */
  static async install(
    basePath: string,
    version?: string,
    platform?: string,
    arch?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    platform ??= os.platform();
    arch ??= os.arch();

    return await installBicepCliWithArch(
      basePath,
      platform,
      arch,
      version,
      signal,
    );
  }

  private async request<P, R>(
    method: RequestType<P, R, never>,
    params: P,
    signal?: AbortSignal,
  ): Promise<R> {
    if (!signal) {
      return this.connection.sendRequest(method, params);
    }
    signal.throwIfAborted();
    const source = new CancellationTokenSource();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        source.cancel();
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([
        this.connection.sendRequest(method, params, source.token),
        aborted,
      ]);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      source.dispose();
    }
  }

  /** Gets the version of the Bicep CLI. */
  async version(signal?: AbortSignal): Promise<string> {
    const response = await this.request(jsonrpc.versionRequestType, {}, signal);

    return response.version;
  }

  /**
   * Compiles a Bicep file.
   *
   * @param request  The compilation request.
   * @returns        The compilation response.
   */
  async compile(request: types.CompileRequest): Promise<types.CompileResponse> {
    return await this.connection.sendRequest(
      jsonrpc.compileRequestType,
      request,
    );
  }

  /**
   * Compiles a Bicepparam file.
   *
   * @param request  The compilation request.
   * @returns        The compilation response.
   */
  async compileParams(
    request: types.CompileParamsRequest,
  ): Promise<types.CompileParamsResponse> {
    return await this.connection.sendRequest(
      jsonrpc.compileParamsRequestType,
      request,
    );
  }

  /**
   * Returns metadata for a Bicep file.
   *
   * @param request  The getMetadata request.
   * @returns        The getMetadata response.
   */
  async getMetadata(
    request: types.GetMetadataRequest,
  ): Promise<types.GetMetadataResponse> {
    return await this.connection.sendRequest(
      jsonrpc.getMetadataRequestType,
      request,
    );
  }

  /**
   * Returns the deployment graph for a Bicep file.
   *
   * @param request  The getDeploymentGraph request.
   * @returns        The getDeploymentGraph response.
   */
  async getDeploymentGraph(
    request: types.GetDeploymentGraphRequest,
  ): Promise<types.GetDeploymentGraphResponse> {
    return await this.connection.sendRequest(
      jsonrpc.getDeploymentGraphRequestType,
      request,
    );
  }

  /**
   * Returns file references for a Bicep file.
   *
   * @param request  The getFileReferences request.
   * @returns        The getFileReferences response.
   */
  async getFileReferences(
    request: types.GetFileReferencesRequest,
  ): Promise<types.GetFileReferencesResponse> {
    return await this.connection.sendRequest(
      jsonrpc.getFileReferencesRequestType,
      request,
    );
  }

  /**
   * Gets a snapshot of a Bicep parameters file.
   *
   * @param request  The getSnapshot request.
   * @returns        The getSnapshot response.
   */
  async getSnapshot(
    request: types.GetSnapshotRequest,
    signal?: AbortSignal,
  ): Promise<types.GetSnapshotResponse> {
    const version = await this.version(signal);
    const minimum =
      request.configPath !== undefined
        ? "0.48.0"
        : request.metadata.managementGroupId !== undefined
          ? "0.47.16"
          : "0.36.1";
    if (!jsonrpc.hasMinimumVersion(version, minimum).success) {
      throw new Error(`Bicep CLI version ${minimum} or later is required.`);
    }
    return await this.request(jsonrpc.getSnapshotRequestType, request, signal);
  }

  /**
   * Formats a Bicep file.
   *
   * @param request  The format request.
   * @returns        The format response.
   */
  async format(request: types.FormatRequest): Promise<types.FormatResponse> {
    if (!jsonrpc.hasMinimumVersion(await this.version(), "0.37.0").success) {
      throw new Error("Bicep CLI version 0.37.0 or later is required.");
    }
    return await this.connection.sendRequest(
      jsonrpc.formatRequestType,
      request,
    );
  }

  /**
   * Disposes of the connection to the Bicep CLI. This MUST be called after usage to avoid leaving the process running.
   */
  dispose() {
    this.connection.dispose();
  }
}
