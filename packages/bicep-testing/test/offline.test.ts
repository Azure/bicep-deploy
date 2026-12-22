// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { BicepTestSession } from "../src";

it("evaluates nested resources, context, external inputs and outputs without Azure", async () => {
  const existingCliPath = process.env.BICEP_CLI_EXECUTABLE;
  const directory = await mkdtemp(join(tmpdir(), "bicep-testing-"));
  try {
    using session = await BicepTestSession.create(
      existingCliPath
        ? { existingCliPath }
        : { installBasePath: directory, bicepVersion: "0.50.24" },
    );
    const result = await session.getSnapshot({
      filePath: join(__dirname, "fixtures/main.bicepparam"),
      subscriptionId: "00000000-0000-0000-0000-000000000001",
      resourceGroup: "test-rg",
      deploymentName: "offline-test",
      location: "eastus",
      externalInputs: [
        { kind: "test.setting", config: "publicAccess", value: false },
      ],
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.outputs).toEqual({
      deploymentName: "offline-test",
      publicAccess: false,
    });
    const storage = result.getArmResourcesOfType(
      "Microsoft.Storage/storageAccounts",
    );
    expect(storage).toHaveLength(1);
    expect(storage[0].id).toBe(
      "/subscriptions/00000000-0000-0000-0000-000000000001/resourceGroups/test-rg/providers/Microsoft.Storage/storageAccounts/teststorage",
    );
    expect(
      storage[0].getRequiredBoolProperty("/properties/allowBlobPublicAccess"),
    ).toBe(false);
    expect(storage[0].getRequiredStringProperty("/location")).toBe("eastus");
    expect(storage[0].resourceId).toMatchObject({
      subscriptionId: "00000000-0000-0000-0000-000000000001",
      resourceGroup: "test-rg",
    });
    const subscription = await session.getSnapshot({
      filePath: join(__dirname, "fixtures/subscription.bicepparam"),
      subscriptionId: "00000000-0000-0000-0000-000000000002",
      location: "eastus",
    });
    expect(subscription.diagnostics).toEqual([]);
    expect(subscription.getArmResources()[0].resourceId).toMatchObject({
      subscriptionId: "00000000-0000-0000-0000-000000000002",
      resourceGroup: "example-rg",
    });
    const managementGroup = await session.getSnapshot({
      filePath: join(
        __dirname,
        "../../bicep-rpc-client/test/samples/managementgroup/main.bicepparam",
      ),
      managementGroupId: "platform",
      location: "eastus",
    });
    expect(managementGroup.diagnostics).toEqual([]);
    expect(
      managementGroup.getArmResources()[0].resourceId.managementGroupId,
    ).toBe("platform");
    const tenant = await session.getSnapshot({
      filePath: join(__dirname, "fixtures/tenant.bicepparam"),
      tenantId: "00000000-0000-0000-0000-000000000003",
      location: "eastus",
    });
    expect(tenant.diagnostics).toEqual([]);
    expect(tenant.outputs.tenantId).toBe(
      "00000000-0000-0000-0000-000000000003",
    );
    expect(tenant.getArmResources()[0].resourceId).toMatchObject({
      type: "Microsoft.Management/managementGroups",
      managementGroupId: "example-mg",
    });
    await expect(
      session.getSnapshot({
        filePath: join(__dirname, "fixtures/invalid.bicepparam"),
      }),
    ).rejects.toThrow("Compilation failed");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
