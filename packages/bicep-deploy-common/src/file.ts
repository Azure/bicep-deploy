// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.
import * as fs from "fs/promises";
import fsSync from "fs";
import * as path from "path";
import { parse as parseJsonc } from "jsonc-parser";
import {
  type BicepCache,
  type BicepToolHost,
  CompileResponseDiagnostic,
  withBicepClient,
} from "@azure/bicep-rpc-client";

import { FileConfig } from "./config";
import { Logger } from "./logging";
import { errorMessages } from "./errorMessages";
import { loggingMessages } from "./loggingMessages";

export type ParsedFiles = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  parametersContents?: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  templateContents?: any;
  templateSpecId?: string;
};

export type { BicepCache };

function toolHost(cache: BicepCache, logger: Logger): BicepToolHost {
  return {
    cache,
    errors: errorMessages,
    onCacheHit: (version, path, source) =>
      logger.logExternalOutput(loggingMessages.bicepCacheHit(version, path), {
        source,
        level: "info",
      }),
    onDownload: (version, source) =>
      logger.logExternalOutput(loggingMessages.bicepDownloading(version), {
        source,
        level: "info",
      }),
    onVersionResolved: (version, constraint, configPath) =>
      logger.logExternalOutput(
        loggingMessages.bicepVersionResolvedFromConfigChain(
          version,
          constraint,
          configPath,
        ),
        { source: "repository", level: "info" },
      ),
    onUncheckedVersion: (version, constraint, configPath) =>
      logger.logExternalOutput(
        loggingMessages.bicepVersionConstraintCouldNotBeChecked(
          version,
          constraint,
          configPath,
        ),
        { source: "repository", level: "warning" },
      ),
  };
}

async function compileBicepParams(
  paramFilePath: string,
  logger: Logger,
  cache: BicepCache,
  parameters?: Record<string, unknown>,
  bicepVersion?: string,
) {
  const result = await withBicepClient(
    toolHost(cache, logger),
    { bicepVersion: bicepVersion || undefined, sourceFilePath: paramFilePath },
    bicep =>
      bicep.compileParams({
        path: paramFilePath,
        parameterOverrides: parameters ?? {},
      }),
  );

  logDiagnostics(result.diagnostics, logger);

  if (!result.success) {
    throw `Failed to compile Bicep parameters file: ${paramFilePath}`;
  }

  return {
    parameters: result.parameters,
    template: result.template,
    templateSpecId: result.templateSpecId,
  };
}

async function compileBicep(
  templateFilePath: string,
  logger: Logger,
  cache: BicepCache,
  bicepVersion?: string,
) {
  const result = await withBicepClient(
    toolHost(cache, logger),
    {
      bicepVersion: bicepVersion || undefined,
      sourceFilePath: templateFilePath,
    },
    bicep =>
      bicep.compile({
        path: templateFilePath,
      }),
  );

  logDiagnostics(result.diagnostics, logger);

  if (!result.success) {
    throw `Failed to compile Bicep file: ${templateFilePath}`;
  }

  return { template: result.contents };
}

function isJsonLikeFile(filePath: string) {
  const extension = path.extname(filePath).toLowerCase();
  return extension === ".json" || extension === ".jsonc";
}

export async function getJsonParameters(config: FileConfig, logger: Logger) {
  const { parametersFile, parameters } = config;

  let contents;
  if (parametersFile) {
    logger.logExternalOutput(
      loggingMessages.usingParametersFile(parametersFile),
      { source: "repository", level: "info" },
    );
    if (!fsSync.existsSync(parametersFile)) {
      throw new Error(errorMessages.parametersFileNotFound(parametersFile));
    }
    contents = parseJsonc(
      await fs.readFile(parametersFile, "utf8"),
      undefined,
      {
        allowTrailingComma: true,
      },
    );
  } else {
    contents = { parameters: {} };
  }

  for (const [key, value] of Object.entries(parameters ?? {})) {
    contents["parameters"][key] = { value };
  }

  return JSON.stringify(contents);
}

export async function getTemplateAndParameters(
  config: FileConfig,
  logger: Logger,
  cache: BicepCache,
) {
  const { parametersFile, templateFile } = config;

  if (
    parametersFile &&
    path.extname(parametersFile).toLowerCase() === ".bicepparam"
  ) {
    // .bicepparam includes template reference, so only log parameters file
    logger.logExternalOutput(
      loggingMessages.usingParametersFile(parametersFile),
      { source: "repository", level: "info" },
    );
    return parse(
      await compileBicepParams(
        parametersFile,
        logger,
        cache,
        config.parameters,
        config.bicepVersion,
      ),
    );
  }

  if (parametersFile && !isJsonLikeFile(parametersFile)) {
    throw new Error(errorMessages.unsupportedParametersFile(parametersFile));
  }

  const parameters = await getJsonParameters(config, logger);

  if (templateFile && path.extname(templateFile).toLowerCase() === ".bicep") {
    logger.logExternalOutput(loggingMessages.usingTemplateFile(templateFile), {
      source: "repository",
      level: "info",
    });
    const { template } = await compileBicep(
      templateFile,
      logger,
      cache,
      config.bicepVersion,
    );

    return parse({ template, parameters });
  }

  if (templateFile && !isJsonLikeFile(templateFile)) {
    throw new Error(errorMessages.unsupportedTemplateFile(templateFile));
  }

  if (!templateFile) {
    throw new Error(errorMessages.templateFileRequired);
  }

  logger.logExternalOutput(loggingMessages.usingTemplateFile(templateFile), {
    source: "repository",
    level: "info",
  });
  const template = await fs.readFile(templateFile, "utf8");

  return parse({ template, parameters });
}

export function parse(input: {
  parameters?: string;
  template?: string;
  templateSpecId?: string;
}): ParsedFiles {
  const { parameters, template, templateSpecId } = input;
  const parametersContents = parameters
    ? parseJsonc(parameters, undefined, { allowTrailingComma: true })
    : undefined;
  const templateContents = template
    ? parseJsonc(template, undefined, { allowTrailingComma: true })
    : undefined;

  return { parametersContents, templateContents, templateSpecId };
}

export function resolvePath(fileName: string) {
  return path.resolve(fileName);
}

function logDiagnostics(
  diagnostics: CompileResponseDiagnostic[],
  logger: Logger,
) {
  for (const diag of diagnostics) {
    const message = `${diag.source}(${diag.range.start.line + 1},${diag.range.start.char + 1}) : ${diag.level} ${diag.code}: ${diag.message}`;
    if (diag.level === "Error")
      logger.logExternalOutput(message, {
        source: "childProcess",
        level: "error",
      });
    if (diag.level === "Warning")
      logger.logExternalOutput(message, {
        source: "childProcess",
        level: "warning",
      });
    if (diag.level === "Info")
      logger.logExternalOutput(message, {
        source: "childProcess",
        level: "info",
      });
  }
}
