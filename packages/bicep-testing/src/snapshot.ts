// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

type SnapshotObject = { readonly [key: string]: SnapshotValue };
export type SnapshotValue =
  | null
  | boolean
  | string
  | number
  | bigint
  | SnapshotObject
  | readonly SnapshotValue[];

export interface SnapshotResult {
  readonly predictedResources: readonly SnapshotResource[];
  readonly diagnostics: readonly string[];
  readonly outputs: SnapshotObject;
  getArmResources(): readonly ArmSnapshotResource[];
  getArmResourcesOfType(type: string): readonly ArmSnapshotResource[];
}

function isObject(value: unknown): value is SnapshotObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArray(value: SnapshotValue): value is readonly SnapshotValue[] {
  return Array.isArray(value);
}

// JSON.parse can round a fractional token to an integer. Retain its location
// without changing the numbers exposed by body and getProperty.
const nonIntegerTokens = new WeakMap<object, Set<string>>();

export class SnapshotResource {
  constructor(readonly body: SnapshotValue) {}

  getProperty(pointer: string): SnapshotValue {
    return this.lookup(pointer).value;
  }

  private lookup(pointer: string) {
    if (pointer === "") {
      return { value: this.body, nonInteger: nonIntegerTokens.has(this) };
    }
    if (!pointer.startsWith("/") || /~(?:[^01]|$)/.test(pointer)) {
      throw new TypeError(`Invalid JSON Pointer: ${pointer}`);
    }

    let value = this.body;
    let nonInteger = false;
    for (const segment of pointer.slice(1).split("/")) {
      const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
      nonInteger =
        typeof value === "object" &&
        value !== null &&
        nonIntegerTokens.get(value)?.has(key) === true;
      if (
        isArray(value) &&
        /^(0|[1-9]\d*)$/.test(key) &&
        Number(key) < value.length
      ) {
        value = value[Number(key)];
      } else if (isObject(value) && Object.hasOwn(value, key)) {
        value = value[key];
      } else {
        throw new ReferenceError(`JSON Pointer not found: ${pointer}`);
      }
    }
    return { value, nonInteger };
  }

  getStringProperty(pointer: string): string | null {
    return this.getTypedProperty(pointer, "string");
  }

  getRequiredStringProperty(pointer: string): string {
    return requireValue(this.getStringProperty(pointer), pointer);
  }

  getBoolProperty(pointer: string): boolean | null {
    return this.getTypedProperty(pointer, "boolean");
  }

  getRequiredBoolProperty(pointer: string): boolean {
    return requireValue(this.getBoolProperty(pointer), pointer);
  }

  getIntProperty(pointer: string): number | null {
    const value = this.getIntegerProperty(pointer, 32);
    return value === null ? null : Number(value);
  }

  getRequiredIntProperty(pointer: string): number {
    return requireValue(this.getIntProperty(pointer), pointer);
  }

  getLongProperty(pointer: string): bigint | null {
    return this.getIntegerProperty(pointer, 64);
  }

  getRequiredLongProperty(pointer: string): bigint {
    return requireValue(this.getLongProperty(pointer), pointer);
  }

  private getIntegerProperty(pointer: string, bits: 32 | 64): bigint | null {
    const { value, nonInteger } = this.lookup(pointer);
    if (value === null) {
      return null;
    }
    if (typeof value !== "number" && typeof value !== "bigint") {
      throw new TypeError(`Expected an integer at JSON Pointer '${pointer}'.`);
    }
    if (
      !nonInteger &&
      (typeof value === "bigint" || Number.isSafeInteger(value))
    ) {
      const integer = BigInt(value);
      const limit = 1n << BigInt(bits - 1);
      if (integer >= -limit && integer < limit) {
        return integer;
      }
    }
    throw new RangeError(
      `Expected a signed ${bits}-bit integer at JSON Pointer '${pointer}'.`,
    );
  }

  private getTypedProperty(pointer: string, type: "string"): string | null;
  private getTypedProperty(pointer: string, type: "boolean"): boolean | null;
  private getTypedProperty(pointer: string, type: "string" | "boolean") {
    const value = this.getProperty(pointer);
    if (value === null || typeof value === type) {
      return value;
    }
    throw new TypeError(`Expected a ${type} at JSON Pointer '${pointer}'.`);
  }
}

function requireValue<T>(value: T | null, pointer: string): T {
  if (value === null) {
    throw new TypeError(
      `Expected a non-null value at JSON Pointer '${pointer}'.`,
    );
  }
  return value;
}

export interface ArmResourceId {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly subscriptionId?: string;
  readonly resourceGroup?: string;
  readonly managementGroupId?: string;
  readonly parentResourceId?: string;
}

export class ArmSnapshotResource extends SnapshotResource {
  constructor(
    body: SnapshotValue,
    readonly resourceId: ArmResourceId,
  ) {
    super(body);
  }

  get id() {
    return this.resourceId.id;
  }
  get type() {
    return this.resourceId.type;
  }
  get name() {
    return this.resourceId.name;
  }
}

function parseArmId(id: string): ArmResourceId | undefined {
  if (!id.startsWith("/") || /[?#\\[\]]/.test(id)) {
    return;
  }
  const parts = id.slice(1).split("/");
  if (parts.some(part => !part.trim())) {
    return;
  }

  let index = 0;
  let subscriptionId: string | undefined;
  let resourceGroup: string | undefined;
  let managementGroupId: string | undefined;
  let parentResourceId: string | undefined;
  let identity: { type: string; name: string } | undefined;
  if (parts[0].toLowerCase() === "subscriptions") {
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(parts[1] ?? "")) {
      return;
    }
    subscriptionId = parts[1];
    identity = {
      type: "Microsoft.Resources/subscriptions",
      name: subscriptionId,
    };
    index = 2;
    if (parts[index]?.toLowerCase() === "resourcegroups") {
      if (parts.length <= index + 1) {
        return;
      }
      resourceGroup = parts[index + 1];
      identity = {
        type: "Microsoft.Resources/resourceGroups",
        name: resourceGroup,
      };
      index += 2;
    }
  }

  const scopeLength = index;
  while (index < parts.length) {
    const namespace = parts[index + 1];
    if (
      parts[index].toLowerCase() !== "providers" ||
      !namespace ||
      !/^[\w.-]+\.[\w.-]+$/.test(namespace)
    ) {
      return;
    }
    if (index > scopeLength) {
      parentResourceId = "/" + parts.slice(0, index).join("/");
    }
    index += 2;
    const types = [namespace];
    const names: string[] = [];
    while (index < parts.length && parts[index].toLowerCase() !== "providers") {
      if (index + 1 >= parts.length) {
        return;
      }
      if (names.length) {
        parentResourceId = "/" + parts.slice(0, index).join("/");
      }
      if (
        index === 2 &&
        namespace.toLowerCase() === "microsoft.management" &&
        parts[index].toLowerCase() === "managementgroups"
      ) {
        managementGroupId = parts[index + 1];
      }
      types.push(parts[index]);
      names.push(parts[index + 1]);
      index += 2;
    }
    if (!names.length) {
      return;
    }
    identity = { type: types.join("/"), name: names.join("/") };
  }
  return (
    identity && {
      id,
      ...identity,
      subscriptionId,
      resourceGroup,
      managementGroupId,
      parentResourceId,
    }
  );
}

export function parseSnapshot(snapshot: unknown): SnapshotResult {
  if (typeof snapshot !== "string") {
    throw new TypeError("The Bicep CLI did not return a snapshot string.");
  }
  const data: unknown = JSON.parse(
    snapshot,
    function (this: object, key, value: unknown, context?: { source: string }) {
      if (typeof value !== "number" || !context) return value;
      if (/^-?\d+$/.test(context.source)) {
        return Number.isSafeInteger(value) ? value : BigInt(context.source);
      }
      const keys = nonIntegerTokens.get(this) ?? new Set<string>();
      keys.add(key);
      nonIntegerTokens.set(this, keys);
      return value;
    },
  );
  if (
    !isObject(data) ||
    !Array.isArray(data.predictedResources) ||
    !Array.isArray(data.diagnostics) ||
    !data.diagnostics.every(value => typeof value === "string") ||
    !isObject(data.outputs)
  ) {
    throw new TypeError("The Bicep CLI returned a malformed snapshot.");
  }

  const bodies: readonly SnapshotValue[] = data.predictedResources;
  const predictedResources = bodies.map((body, index) => {
    const id =
      isObject(body) && Object.hasOwn(body, "id") ? body.id : undefined;
    const armId = typeof id === "string" ? parseArmId(id) : undefined;
    if (armId) return new ArmSnapshotResource(body, armId);
    const resource = new SnapshotResource(body);
    if (nonIntegerTokens.get(bodies)?.has(String(index))) {
      nonIntegerTokens.set(resource, new Set([""]));
    }
    return resource;
  });
  const armResources = predictedResources.filter(
    resource => resource instanceof ArmSnapshotResource,
  );
  return {
    predictedResources,
    diagnostics: data.diagnostics,
    outputs: data.outputs,
    getArmResources: () => armResources,
    getArmResourcesOfType: type => {
      const normalizedType = type.toLowerCase();
      return armResources.filter(
        resource => resource.type.toLowerCase() === normalizedType,
      );
    },
  };
}
