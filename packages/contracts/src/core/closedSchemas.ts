/**
 * Schemas that reject unexpected keys at the schema level.
 *
 * Effect 4.2 ignores `parseOptions` annotations, strips unknown struct keys
 * before checks run, and silently drops record entries whose key fails the key
 * schema. Contracts that must refuse such input (closed wire shapes, validated
 * record keys) add a `never`-valued index signature for every key they do not
 * accept, so the offending key fails decoding with a path pointing at it.
 */
import * as Schema from "effect/Schema";

/** Rejected keys never occur in a decoded value, so their key type is `never`. */
export interface RejectedKeySchema extends Schema.Codec<never, never> {
  readonly "~type.make": never;
  readonly Iso: never;
}

/**
 * String keys selected by `isRejected`. Typed as `never` so the `never`-valued
 * index signature adds nothing to the decoded or encoded type (it collapses to
 * `{}`), leaving the plain struct or record type; at runtime it is a filtered
 * string.
 */
const rejectedKeys = (isRejected: (key: string) => boolean) =>
  Schema.String.check(Schema.makeFilter(isRejected)) as unknown as RejectedKeySchema;

const Rejected = Schema.Never.annotate({ message: "Unexpected key" });
type RejectedRecord = Schema.$Record<RejectedKeySchema, Schema.Never>;

/*
 * Named result types keep emitted declarations short (RPC groups embed these
 * schemas many times); `Rebuild` points back at the name so `.check()` and
 * `.annotate()` keep it.
 */
export interface ClosedStruct<Fields extends Schema.Struct.Fields> extends Schema.StructWithRest<
  Schema.Struct<Fields>,
  readonly [RejectedRecord]
> {
  readonly Rebuild: ClosedStruct<Fields>;
}

export interface ClosedRecord<
  Key extends Schema.Record.Key,
  Value extends Schema.Constraint,
> extends Schema.StructWithRest<
  Schema.Struct<{}>,
  readonly [Schema.$Record<Key, Value>, RejectedRecord]
> {
  readonly Rebuild: ClosedRecord<Key, Value>;
}

/** A struct whose undeclared keys fail decoding (including keys set to `undefined`). */
export const closedStruct = <const Fields extends Schema.Struct.Fields>(
  fields: Fields,
): ClosedStruct<Fields> => {
  const declared = new Set(Object.keys(fields));
  return Schema.StructWithRest(Schema.Struct(fields), [
    Schema.Record(
      rejectedKeys((key) => !declared.has(key)),
      Rejected,
    ),
  ]);
};

/**
 * A string-keyed record whose entries with invalid keys fail decoding instead
 * of being dropped. The key schema must not transform (its checks run on the
 * raw input key).
 */
export const closedRecord = <
  Key extends Schema.Record.Key & Schema.Codec<string, string, never, never>,
  Value extends Schema.Constraint,
>(
  key: Key,
  value: Value,
): ClosedRecord<Key, Value> => {
  const isKey = Schema.is(key);
  return Schema.StructWithRest(Schema.Struct({}), [
    Schema.Record(key, value),
    Schema.Record(
      rejectedKeys((candidate) => !isKey(candidate)),
      Rejected,
    ),
  ]);
};
