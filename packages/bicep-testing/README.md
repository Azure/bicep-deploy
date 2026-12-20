# @bicep/testing

Evaluate Bicep parameter files and test their predicted resources and outputs without deploying to Azure. This experimental Node.js package provides the offline testing capabilities of [Azure.Bicep.Testing.Framework](https://www.nuget.org/packages/Azure.Bicep.Testing.Framework), without requiring a particular test runner.

Requires Node.js 22 or later. To build from this repository, run `npm ci` and `npm run build:packages` from the root. Run `npm run pack:validate --workspace @azure/bicep-deploy-common` to produce and test matching tarballs. For local use, install the RPC client and testing tarballs together; the workspace versions are placeholders.

## Example

Given a `.bicepparam` file that configures a storage account:

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSnapshot } from "@bicep/testing";

test("storage accounts prohibit public blob access", async () => {
  const snapshot = await getSnapshot(
    { bicepVersion: "0.50.24" },
    {
      filePath: "infra/main.bicepparam",
      subscriptionId: "00000000-0000-0000-0000-000000000001",
      resourceGroup: "test-rg",
      location: "eastus",
      deploymentName: "offline-test",
    },
  );

  assert.deepEqual(snapshot.diagnostics, []);
  const accounts = snapshot.getArmResourcesOfType("Microsoft.Storage/storageAccounts");
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].resourceId.resourceGroup, "test-rg");
  assert.equal(accounts[0].getRequiredBoolProperty("/properties/allowBlobPublicAccess"), false);
});
```

## CLI selection and lifetime

`getSnapshot(configuration, options, signal?, factory?)` acquires and releases a client for each call, including on failure. By default this starts a fresh process. For a single configuration, call `BicepTestSession.create(configuration, signal?, factory?)` and reuse `session.getSnapshot(options, signal?)`. Dispose the session at teardown or use TypeScript `using`.

For suites testing several CLI versions, share a `PooledBicepClientFactory`. The caller owns the pool. For example, in TypeScript:

```ts
import { getSnapshot, PooledBicepClientFactory } from "@bicep/testing";

using pool = new PooledBicepClientFactory();
const filePath = "infra/main.bicepparam";
const signal = AbortSignal.timeout(60_000);
const snapshot = await getSnapshot({ sourceFilePath: filePath }, { filePath }, signal, pool);
```

- Set `existingCliPath` for an installed binary, `bicepVersion` to download and cache an exact version, or `sourceFilePath` to discover the nearest inherited `bicep.version` constraint. An empty configuration selects the latest release. The default cache is `~/.bicep/bin`; override it with `installBasePath`.
- Connections default to `connectionMode: "namedPipe"` and `connectionTimeoutMs: 30000`. Set `connectionMode: "stdio"` for standard streams. An `AbortSignal` cancels downloads and startup and sends a cancellation request for an active RPC. Cancellation of an individual session request is cooperative and does not kill other requests.
- Snapshot evaluation requires Bicep CLI 0.36.1 or later; `managementGroupId` requires 0.47.16 and `configPath` requires 0.48.0. Paths are relative to the working directory unless absolute. `configPath` overrides the CLI's config for evaluation, not version discovery.
- Deployment context (`tenantId`, `subscriptionId`, `managementGroupId`, `resourceGroup`, `location`, and `deploymentName`) is optional and does not have to refer to real Azure resources. Use `externalInputs: [{ kind, config, value }]` to supply JSON values for parameter-file external inputs locally.

## Making assertions

- Check `diagnostics` before trusting a prediction. Evaluation can return partial results and unresolved expressions. Compilation, transport, and malformed-response errors reject the call.
- `predictedResources` includes all flattened resources, including resources from modules and resources without a resolved ARM ID. Each resource's `body` preserves its evaluated fields.
- `getArmResources()` selects resources with parseable ARM IDs; `getArmResourcesOfType(type)` filters those case-insensitively. `id` is the original string. `resourceId` exposes the derived `type`, `name`, and, where applicable, `subscriptionId`, `resourceGroup`, `managementGroupId` and `parentResourceId` for child and extension resources.
- `getProperty(pointer)` uses case-sensitive RFC 6901 JSON Pointer. `""` selects the whole body, `/properties/items/0` indexes an array, and `~0` and `~1` escape `~` and `/`. Missing paths and malformed pointers throw.
- `getStringProperty`, `getBoolProperty`, `getIntProperty`, and `getLongProperty` return `null` only for JSON null. Their `getRequired*` variants throw for null as well. `Int` returns a signed 32-bit `number`, and `Long` returns a signed 64-bit `bigint`. Both reject numeric strings and decimal or exponent tokens, even if JavaScript would round them to integers. Integers outside JavaScript's safe integer range are decoded as `bigint` in resource bodies and `outputs` to preserve precision.
- `outputs` maps output names to their evaluated values, not live resource-provider results. Snapshot values can contain sensitive data; take care when logging or storing them. Restoring Bicep modules can still require network access.
