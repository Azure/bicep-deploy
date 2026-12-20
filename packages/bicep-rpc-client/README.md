# Azure Bicep RPC Client

A Node.js library for programmatically interacting with the [Bicep CLI](https://github.com/Azure/bicep) via JSON-RPC.

## Getting started

### Install the package

```bash
npm install @azure/bicep-rpc-client
```

### Initialize the client

`Bicep.install()` downloads the Bicep CLI into an existing directory and returns its path. Then call `Bicep.initialize()` to open a JSON-RPC connection. Use a factory instead for cached installations.

```typescript
import os from 'os';
import { Bicep } from '@azure/bicep-rpc-client';

const bicepPath = await Bicep.install(os.tmpdir());
const bicep = await Bicep.initialize(bicepPath);

// ... use bicep ...

bicep.dispose();
```

### Pin a specific Bicep version

```typescript
const bicepPath = await Bicep.install(os.tmpdir(), '0.38.5');
```

### Use an existing Bicep installation

```typescript
const bicep = await Bicep.initialize('/usr/local/bin/bicep');
```

### Manage versions and reuse clients

`defaultBicepClientFactory` starts a fresh process per lease. `PooledBicepClientFactory` reuses idle clients by executable, transport, and timeout. Concurrent leases use separate clients. Release each lease once, even if the operation fails, and dispose the pool at teardown. Dispose closes idle clients and prevents new leases; active clients close when returned.

```typescript
import { PooledBicepClientFactory } from '@azure/bicep-rpc-client';

using pool = new PooledBicepClientFactory();
const signal = AbortSignal.timeout(60_000);
const lease = await pool.initialize({ sourceFilePath: 'infra/main.bicep' }, signal);
try {
  console.log(await lease.client.version(signal));
} finally {
  lease.dispose();
}
```

Specify `existingCliPath` alone for an existing installation. Otherwise, use `bicepVersion` for a pinned `x.y.z` release, `sourceFilePath` to discover inherited `bicep.version` constraints, or both to check a pin against the constraint. Without a pin, the factory selects the highest matching published release or the latest release when unconstrained. Downloads are cached under `installBasePath` (default `~/.bicep/bin`), using the current `platform` and `arch` unless overridden.

Both factories and `Bicep.initialize(path, options, signal?)` support `connectionMode` (`namedPipe` by default, or `stdio`) and `connectionTimeoutMs` (default 30 seconds including the initial version handshake). An optional `AbortSignal` cancels downloads and startup. `version(signal?)` and `getSnapshot(request, signal?)` forward cancellation through JSON-RPC.

### Use a runner's tool cache

`withBicepClient(host, configuration, operation, signal?)` runs one operation with a CLI from `host.cache` instead of the filesystem cache. The host implements `find(version)` and `save(installedPath, version)` and can supply event callbacks and localized error formatters via `BicepToolHost`. On a miss, `save` must copy the executable before returning: the RPC client runs its private download and removes the staging directory after the operation. The client is disposed even if compilation fails.

## Available operations

All methods are async and communicate with the Bicep CLI over JSON-RPC. Call `bicep.dispose()` when finished to close the connection.

### compile

Compiles a `.bicep` file into an ARM template JSON string.

```typescript
const result = await bicep.compile({ path: './main.bicep' });

if (result.success) {
  // result.contents contains the ARM template JSON
  console.log(result.contents);
}
```

### compileParams

Compiles a `.bicepparam` file into ARM deployment parameters. You can optionally override parameter values.

```typescript
const result = await bicep.compileParams({
  path: './main.bicepparam',
  parameterOverrides: {},
});

if (result.success) {
  console.log(result.parameters); // ARM parameters JSON
  console.log(result.template);   // ARM template JSON (if resolvable)
  // result.templateSpecId is set when the params file references a template spec
}
```

### format

Formats a Bicep file according to the standard Bicep formatting rules. Requires Bicep CLI **0.37.0** or later.

```typescript
const result = await bicep.format({ path: './main.bicep' });

fs.writeFileSync('./main.bicep', result.contents);
```

### getMetadata

Retrieves parameters, outputs, exports, and file-level metadata from a Bicep file.

```typescript
const result = await bicep.getMetadata({ path: './main.bicep' });

for (const param of result.parameters) {
  console.log(`param ${param.name}: ${param.type?.name} — ${param.description}`);
}

for (const output of result.outputs) {
  console.log(`output ${output.name}: ${output.type?.name}`);
}

for (const exp of result.exports) {
  console.log(`@export() ${exp.kind} ${exp.name}`);
}

for (const meta of result.metadata) {
  console.log(`metadata ${meta.name} = '${meta.value}'`);
}
```

### getFileReferences

Returns all file paths referenced by a Bicep file — modules, loaded files, and the file itself.

```typescript
const result = await bicep.getFileReferences({ path: './main.bicep' });

for (const filePath of result.filePaths) {
  console.log(filePath);
}
```

### getDeploymentGraph

Returns the resource dependency graph for a Bicep file, useful for visualization.

```typescript
const result = await bicep.getDeploymentGraph({ path: './main.bicep' });

for (const node of result.nodes) {
  const existing = node.isExisting ? ' (existing)' : '';
  console.log(`  ${node.name}: ${node.type}${existing}`);
}

for (const edge of result.edges) {
  console.log(`  ${edge.source} -> ${edge.target}`);
}
```

### getSnapshot

Generates a snapshot of a `.bicepparam` file with Azure deployment context. Requires Bicep CLI **0.36.1** or later. `metadata.managementGroupId` requires 0.47.16 and the optional top-level `configPath` override requires 0.48.0.

```typescript
const result = await bicep.getSnapshot({
  path: './main.bicepparam',
  metadata: {
    tenantId: undefined,
    subscriptionId: '00000000-0000-0000-0000-000000000000',
    resourceGroup: 'my-rg',
    location: 'eastus',
    deploymentName: 'my-deployment',
  },
  externalInputs: undefined,
});

console.log(result.snapshot);
```

### version

Returns the version of the connected Bicep CLI.

```typescript
const ver = await bicep.version();
console.log(`Bicep CLI version: ${ver}`);
```