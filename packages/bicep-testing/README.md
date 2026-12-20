# @bicep/testing

Evaluate Bicep parameter files and test their predicted resources and outputs without deploying to Azure. This experimental Node.js package is inspired by [Azure.Bicep.Testing.Framework](https://www.nuget.org/packages/Azure.Bicep.Testing.Framework) and works with any test runner.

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

`getSnapshot(configuration, options)` starts a CLI process and disposes it after evaluation, including on failure. To reuse one process across tests, create a session and call `session.dispose()` at teardown or use TypeScript `using`:

```ts
import { BicepTestSession } from "@bicep/testing";

using session = await BicepTestSession.create({ existingCliPath: "./tools/bicep" });
const snapshot = await session.getSnapshot({ filePath: "infra/main.bicepparam" });
```

- Set `existingCliPath` for an installed binary or `bicepVersion` to download and cache an exact version. The default cache is `~/.bicep/bin`; override it with `installBasePath`.
- Snapshot evaluation requires Bicep CLI 0.36.1 or later; `managementGroupId` requires 0.47.16 and `configPath` requires 0.48.0. Paths are relative to the working directory unless absolute. `configPath` overrides the CLI's config for evaluation.
- Deployment context (`tenantId`, `subscriptionId`, `managementGroupId`, `resourceGroup`, `location`, and `deploymentName`) is optional and does not have to refer to real Azure resources. Use `externalInputs: [{ kind, config, value }]` to supply JSON values for parameter-file external inputs locally.

## Making assertions

- Check `diagnostics` before trusting a prediction. Evaluation can return partial results and unresolved expressions. Compilation, transport, and malformed-response errors reject the call.
- `predictedResources` includes all flattened resources, including resources from modules and resources without a resolved ARM ID. Each resource's `body` preserves its evaluated fields.
- `getArmResources()` selects resources with parseable ARM IDs; `getArmResourcesOfType(type)` filters those case-insensitively. `id` is the original string. `resourceId` exposes the derived `type`, `name`, and, where applicable, `subscriptionId`, `resourceGroup`, `managementGroupId` and `parentResourceId` for child and extension resources.
- `getProperty(pointer)` uses case-sensitive RFC 6901 JSON Pointer. `""` selects the whole body, `/properties/items/0` indexes an array, and `~0` and `~1` escape `~` and `/`. Missing paths and malformed pointers throw.
- `getStringProperty`, `getBoolProperty`, `getIntProperty`, and `getLongProperty` return `null` only for JSON null. Their `getRequired*` variants throw for null as well. `Int` returns a signed 32-bit `number`, and `Long` returns a signed 64-bit `bigint`. Both reject numeric strings and decimal or exponent tokens, even if JavaScript would round them to integers. Integers outside JavaScript's safe integer range are decoded as `bigint` in resource bodies and `outputs` to preserve precision.
- `outputs` maps output names to their evaluated values, not live resource-provider results. Snapshot values can contain sensitive data; take care when logging or storing them. Restoring Bicep modules can still require network access.
