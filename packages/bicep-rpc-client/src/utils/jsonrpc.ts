// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import path from "path";
import os from "os";
import { spawn, spawnSync } from "child_process";
import { randomBytes } from "crypto";
import { createServer, Socket } from "net";
import { once } from "node:events";
import { RequestType, createMessageConnection } from "vscode-jsonrpc/node";
import * as types from "./types";

export const versionRequestType = new RequestType<
  types.VersionRequest,
  types.VersionResponse,
  never
>("bicep/version");

export const compileRequestType = new RequestType<
  types.CompileRequest,
  types.CompileResponse,
  never
>("bicep/compile");

export const compileParamsRequestType = new RequestType<
  types.CompileParamsRequest,
  types.CompileParamsResponse,
  never
>("bicep/compileParams");

export const getMetadataRequestType = new RequestType<
  types.GetMetadataRequest,
  types.GetMetadataResponse,
  never
>("bicep/getMetadata");

export const getDeploymentGraphRequestType = new RequestType<
  types.GetDeploymentGraphRequest,
  types.GetDeploymentGraphResponse,
  never
>("bicep/getDeploymentGraph");

export const getFileReferencesRequestType = new RequestType<
  types.GetFileReferencesRequest,
  types.GetFileReferencesResponse,
  never
>("bicep/getFileReferences");

export const getSnapshotRequestType = new RequestType<
  types.GetSnapshotRequest,
  types.GetSnapshotResponse,
  never
>("bicep/getSnapshot");

export const formatRequestType = new RequestType<
  types.FormatRequest,
  types.FormatResponse,
  never
>("bicep/format");

export function hasMinimumVersion(
  actualVersion: string,
  minimumVersion: string,
) {
  const compareResult = actualVersion.localeCompare(minimumVersion, undefined, {
    numeric: true,
    sensitivity: "base",
  });

  return {
    success: compareResult >= 0,
    minimumVersion,
  };
}

function tryGetVersionNumberError(bicepPath: string) {
  const result = spawnSync(bicepPath, ["--version"], {
    encoding: "utf-8",
    timeout: 3000,
  });
  if (result.status !== 0) {
    return `Failed to obtain valid Bicep version from '${bicepPath} --version'`;
  }

  const versionMatch = result.stdout.match(/Bicep CLI version ([^ ]+) /);
  if (!versionMatch) {
    return `Failed to obtain valid Bicep version from '${bicepPath} --version'`;
  }

  const actualVersion = versionMatch[1];
  const { success, minimumVersion } = hasMinimumVersion(
    actualVersion,
    "0.25.3",
  );
  if (!success) {
    return `A minimum Bicep version of ${minimumVersion} is required. Detected version ${actualVersion} from '${bicepPath} --version'`;
  }

  return;
}

function generateRandomPipeName(): string {
  const randomSuffix = randomBytes(21).toString("hex");
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\bicep-${randomSuffix}-sock`;
  }

  return path.join(os.tmpdir(), `bicep-${randomSuffix}.sock`);
}

export interface BicepConnectionOptions {
  readonly connectionMode?: "namedPipe" | "stdio";
  readonly connectionTimeoutMs?: number;
}

export async function openConnection(
  bicepPath: string,
  mode: "namedPipe" | "stdio",
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const pipe = mode === "namedPipe" ? generateRandomPipeName() : undefined;
  const server = pipe ? createServer() : undefined;
  if (server && pipe) {
    try {
      server.listen(pipe);
      await once(server, "listening", { signal });
      signal.throwIfAborted();
    } catch (error) {
      server.close();
      signal.throwIfAborted();
      throw error;
    }
  }
  const child = spawn(
    bicepPath,
    pipe ? ["jsonrpc", "--pipe", pipe] : ["jsonrpc", "--stdio"],
  );
  let stderr = "";
  child.stderr.on("data", chunk => (stderr += chunk.toString()));
  let socket: Socket | undefined;
  const close = () => {
    socket?.destroy();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  };
  let onAbort: (() => void) | undefined;
  try {
    socket = await new Promise<Socket | undefined>((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      child.once("error", error =>
        reject(`Failed to invoke '${bicepPath} jsonrpc'. Error: ${error}`),
      );
      const exited = () => {
        if (signal.aborted) {
          reject(signal.reason);
        } else {
          reject(
            tryGetVersionNumberError(bicepPath) ??
              `Failed to invoke '${bicepPath} jsonrpc'. Error: ${stderr}`,
          );
        }
      };
      child.once("exit", exited);
      const connected = (client?: Socket) => {
        child.off("exit", exited);
        resolve(client);
      };
      if (server && pipe) {
        server.once("error", reject);
        server.once("connection", connected);
      } else {
        child.once("spawn", () => connected());
      }
    });
    signal.throwIfAborted();
    const connection = createMessageConnection(
      socket ?? child.stdout,
      socket ?? child.stdin,
      console,
    );
    connection.onDispose(close);
    connection.onClose(() => connection.dispose());
    child.once("exit", () => connection.dispose());
    connection.listen();
    return connection;
  } catch (error) {
    close();
    throw error;
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    server?.close();
  }
}
