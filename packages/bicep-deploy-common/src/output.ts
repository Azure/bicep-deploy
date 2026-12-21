// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.
import { DeployConfig } from "./config";

export interface OutputOptions {
  isSecret: boolean;
}

export interface OutputSetter {
  // Distinct from the 0.4 setOutput name so older adapters fail to compile instead of ignoring isSecret.
  setOutputVariable(name: string, value: unknown, options: OutputOptions): void;
  setFailed(message: string | Error): void;
}

export function getSecretValuesToMask(value: unknown): string[] {
  const values = new Set<string>();
  const serializedValue =
    value === null || value === undefined
      ? ""
      : typeof value === "string"
        ? value
        : JSON.stringify(value);

  // JSON.stringify returns undefined at runtime for values such as functions.
  if (
    typeof serializedValue === "string" &&
    serializedValue.trim().length > 0
  ) {
    values.add(serializedValue);
  }

  const addStringLeaves = (current: unknown) => {
    if (typeof current === "string") {
      if (current.trim().length > 0) {
        values.add(current);
      }
      return;
    }

    if (Array.isArray(current)) {
      current.forEach(addStringLeaves);
    } else if (typeof current === "object" && current !== null) {
      Object.values(current).forEach(addStringLeaves);
    }
  };

  addStringLeaves(value);

  return [...values];
}

export function setOutputs(
  config: DeployConfig,
  outputSetter: OutputSetter,
  outputs?: Record<string, unknown>,
) {
  if (!outputs) {
    return;
  }

  for (const key of Object.keys(outputs)) {
    const output = outputs[key] as { value: unknown };
    const isSecret =
      config.maskedOutputs?.some(
        outputName => outputName.toLowerCase() === key.toLowerCase(),
      ) ?? false;
    outputSetter.setOutputVariable(key, output.value, { isSecret });
  }
}
