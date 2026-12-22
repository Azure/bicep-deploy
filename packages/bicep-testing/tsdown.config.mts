// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { defineConfig } from "tsdown";

export default defineConfig({
  entry: "src/index.ts",
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: true,
  dts: true,
  external: ["@azure/bicep-rpc-client"],
});
