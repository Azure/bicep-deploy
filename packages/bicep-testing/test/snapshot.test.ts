// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { describe, expect, it } from "vitest";
import { parseSnapshot, SnapshotResource } from "../src/snapshot";

describe("snapshot decoding", () => {
  it("preserves resource bodies and derives ARM identities from nested and extension IDs", () => {
    const subscription = "/subscriptions/00000000-0000-0000-0000-000000000001";
    const childId = `${subscription}/resourceGroups/rg/providers/Microsoft.Network/virtualNetworks/vnet/subnets/default`;
    const extensionId = `${childId}/providers/Microsoft.Authorization/locks/lock`;
    const predictedResources = [
      {
        id: childId,
        type: "ignored",
        properties: { value: "[reference('other')]" },
      },
      { id: extensionId },
      {
        id: "/providers/Microsoft.Management/managementGroups/platform/providers/Microsoft.Authorization/policyDefinitions/test",
      },
      { id: "[resourceId('example')]" },
      { id: 123 },
      {
        id: "/subscriptions/not-a-guid/providers/Microsoft.Network/virtualNetworks/vnet",
      },
      { id: "/providers/Microsoft.Network/virtualNetworks" },
      { type: "Extensible.Service/widgets" },
    ];
    const result = parseSnapshot(
      JSON.stringify({
        predictedResources,
        outputs: { name: "test" },
        diagnostics: ["Some runtime values could not be resolved."],
      }),
    );

    expect(result.predictedResources.map(resource => resource.body)).toEqual(
      predictedResources,
    );
    expect(result.getArmResources()).toHaveLength(3);
    expect(
      result.getArmResourcesOfType("microsoft.network/virtualnetworks/subnets"),
    ).toMatchObject([
      {
        id: childId,
        type: "Microsoft.Network/virtualNetworks/subnets",
        name: "vnet/default",
      },
    ]);
    expect(
      result.getArmResourcesOfType("Microsoft.Authorization/locks"),
    ).toMatchObject([
      {
        id: extensionId,
        name: "lock",
        resourceId: {
          parentResourceId: childId,
          resourceGroup: "rg",
          subscriptionId: "00000000-0000-0000-0000-000000000001",
        },
      },
    ]);
    expect(result.getArmResources()[0].resourceId.parentResourceId).toBe(
      childId.split("/subnets")[0],
    );
    expect(result.getArmResources()[2].resourceId.managementGroupId).toBe(
      "platform",
    );
    expect(result.outputs).toEqual({ name: "test" });
    expect(result.diagnostics).toHaveLength(1);
  });

  it.each([
    undefined,
    "null",
    "{}",
    '{"predictedResources":[],"diagnostics":[42],"outputs":{}}',
  ])("rejects malformed snapshot %s", snapshot => {
    expect(() => parseSnapshot(snapshot)).toThrow(TypeError);
  });
});

describe("snapshot property assertions", () => {
  it.each(["1.0000000000000001", "1.0", "1e2", "1e-400"])(
    "rejects non-integer JSON tokens even when JavaScript rounds %s to an integer",
    token => {
      const result = parseSnapshot(
        `{"predictedResources":[{"items":[${token},1]},${token}],"diagnostics":[],"outputs":{}}`,
      );
      const [resource, root] = result.predictedResources;
      expect(resource.getProperty("/items/0")).toBe(Number(token));
      expect(resource.getRequiredIntProperty("/items/1")).toBe(1);
      expect(() => resource.getIntProperty("/items/0")).toThrow(RangeError);
      expect(() => resource.getLongProperty("/items/0")).toThrow(RangeError);
      expect(() => root.getLongProperty("")).toThrow(RangeError);
    },
  );
  it("distinguishes escaped keys, nulls, missing paths, and invalid pointers", () => {
    const body = { "a/b": { "~": [null, false] }, number: "1" };
    const resource = new SnapshotResource(body);

    expect(resource.getProperty("")).toBe(body);
    expect(resource.getStringProperty("/a~1b/~0/0")).toBeNull();
    expect(resource.getRequiredBoolProperty("/a~1b/~0/1")).toBe(false);
    expect(() => resource.getRequiredStringProperty("/a~1b/~0/0")).toThrow(
      TypeError,
    );
    expect(() => resource.getIntProperty("/number")).toThrow(TypeError);
    expect(() => resource.getProperty("/a~1b/~0/01")).toThrow(ReferenceError);
    expect(() => resource.getProperty("/toString")).toThrow(ReferenceError);
    expect(() => resource.getProperty("/missing/~2")).toThrow(TypeError);
  });

  it("keeps 64-bit values exact and rejects fractions and out-of-range values", () => {
    const result = parseSnapshot(`{
      "predictedResources":[{"min":-9223372036854775808,"max":9223372036854775807,
      "overflow":9223372036854775808,"i32":2147483647,"i32Overflow":2147483648,
      "fraction":1.5,"null":null}],
      "diagnostics":[],"outputs":{"large":9007199254740993}
    }`);
    const [resource] = result.predictedResources;
    expect(resource.getRequiredLongProperty("/min")).toBe(
      -9223372036854775808n,
    );
    expect(resource.getRequiredLongProperty("/max")).toBe(9223372036854775807n);
    expect(resource.getRequiredIntProperty("/i32")).toBe(2147483647);
    expect(resource.getLongProperty("/null")).toBeNull();
    expect(result.outputs.large).toBe(9007199254740993n);
    expect(() => resource.getLongProperty("/overflow")).toThrow(RangeError);
    expect(() => resource.getIntProperty("/i32Overflow")).toThrow(RangeError);
    expect(() => resource.getLongProperty("/fraction")).toThrow(RangeError);
  });
});
