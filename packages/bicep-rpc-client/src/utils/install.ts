// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import path from "path";
import fs from "fs/promises";

const downloadBaseUrl = "https://downloads.bicep.azure.com";
const latestReleaseUrl = `${downloadBaseUrl}/releases/latest`;
const allReleasesUrl = `${downloadBaseUrl}/releases`;
const downloadUrl = (tag: string, artifact: string) =>
  `${downloadBaseUrl}/${tag}/${artifact}`;

async function getLatestRelease(signal?: AbortSignal) {
  const response = await fetch(latestReleaseUrl, { signal });
  if (!response.ok) {
    throw `Failed to find latest release of Bicep CLI. Status code: ${response.status}`;
  }
  const body = (await response.json()) as { tag_name: string };

  return body["tag_name"];
}

/**
 * Returns the published Bicep CLI release versions (without the leading "v"), e.g. "0.32.4". The
 * backing endpoint only returns the most recent releases (not the full history), in a single,
 * non-paginated response, so this never makes more than one request.
 */
export async function listBicepCliReleaseVersions(
  signal?: AbortSignal,
): Promise<string[]> {
  const response = await fetch(allReleasesUrl, { signal });
  if (!response.ok) {
    throw `Failed to list Bicep CLI releases. Status code: ${response.status}`;
  }
  const body = (await response.json()) as { tag_name: string }[];

  return body
    .map(release => release.tag_name)
    .filter(
      (tagName): tagName is string =>
        typeof tagName === "string" && tagName.startsWith("v"),
    )
    .map(tagName => tagName.slice(1));
}

function getDownloadUrlForTag(osPlat: string, osArch: string, tagName: string) {
  switch (`${osPlat}_${osArch}`.toLowerCase()) {
    case "win32_x64":
      return downloadUrl(tagName, "bicep-win-x64.exe");
    case "win32_arm64":
      return downloadUrl(tagName, "bicep-win-arm64.exe");
    case "linux_x64":
      return downloadUrl(tagName, "bicep-linux-x64");
    case "linux_arm64":
      return downloadUrl(tagName, "bicep-linux-arm64");
    case "darwin_x64":
      return downloadUrl(tagName, "bicep-osx-x64");
    case "darwin_arm64":
      return downloadUrl(tagName, "bicep-osx-arm64");
    default:
      throw `Bicep CLI is not available for platform ${osPlat} and architecture ${osArch}`;
  }
}

export async function getBicepCliDownloadUrl(
  platform: string,
  arch: string,
  version?: string,
  signal?: AbortSignal,
) {
  const tagName = version ? `v${version}` : await getLatestRelease(signal);

  return getDownloadUrlForTag(platform, arch, tagName);
}

export async function installBicepCliWithArch(
  basePath: string,
  platform: string,
  arch: string,
  version?: string,
  signal?: AbortSignal,
) {
  const targetFile = platform === "win32" ? "bicep.exe" : "bicep";
  const downloadUrl = await getBicepCliDownloadUrl(
    platform,
    arch,
    version,
    signal,
  );

  const response = await fetch(downloadUrl, { signal });
  if (!response.ok) {
    throw `Failed to download Bicep CLI. Status code: ${response.status}`;
  }
  const buffer = await response.arrayBuffer();

  const toolPath = path.join(basePath, targetFile);
  await fs.writeFile(toolPath, new Uint8Array(buffer), { signal });
  await fs.chmod(toolPath, 0o755);

  return toolPath;
}
