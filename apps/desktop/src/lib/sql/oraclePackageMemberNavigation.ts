/**
 * When a name inside Oracle package source is Ctrl/Cmd+clicked, ask the package itself first.
 *
 * `PROCEDURE X(...);` in a package spec is a declaration and `PROCEDURE X(...) IS` in the body is the implementation; neither is
 * "a standalone procedure named X". Looking up the bare name in the data dictionary finds nothing, then optimistically opens a `PROCEDURE X`
 * source tab: the object doesn't exist, ALL_SOURCE returns an empty string, and the user sees an empty editor.
 */

import { normalizeOracleNavigationTarget, sqlObjectNavigationPackageMember, sqlObjectNavigationSourceKind, sqlObjectNavigationSourceName, sqlObjectNavigationSourceSchema, sqlObjectNavigationTarget, type SqlObjectNavigationIdentity, type SqlObjectNavigationTarget } from "@/lib/sql/sqlNavigation";
import type { ObjectSourceKind, PackageMemberFocus } from "@/types/database";
import { findOraclePackageMember, oraclePackageMemberHeaderAt, type OraclePackageMemberEntry } from "@/lib/sql/oraclePackageMembers";

/** The package (spec or body) shown in the current source tab. */
export interface OraclePackageSourceContext {
  name: string;
  schema?: string;
  objectType: Extract<ObjectSourceKind, "PACKAGE" | "PACKAGE_BODY">;
}

export type OraclePackageMemberNavigation =
  /** The implementation is in the current document: jump inside the editor instead of opening another tab. */
  | { kind: "document"; entry: OraclePackageMemberEntry }
  /** The package spec is shown: open the package body of the same name with the cursor on the member implementation. */
  | { kind: "packageBody"; entry: OraclePackageMemberEntry; target: SqlObjectNavigationTarget };

/** Metadata names are kept as stored; mixed case means the object was created quoted and must not be normalized to upper case by Oracle. */
function preserveOracleStoreCase(value?: string): boolean {
  return !!value && value !== value.toUpperCase();
}

/** Rebuild signature text from the header's own parameters so that, with overloads, the body side finds the same subprogram. */
function memberSignature(entry: OraclePackageMemberEntry): string | undefined {
  if (!entry.parameters.length) return undefined;
  if (entry.parameters.length !== entry.parameterTypes.length) return undefined;
  if (entry.parameterTypes.some((type) => !type)) return undefined;
  return entry.parameters.map((name, index) => `${name} ${entry.parameterTypes[index]}`).join(", ");
}

/**
 * Data dictionary name for a reference in source: quoted names stay as written, unquoted ones are folded to upper case by Oracle.
 * So `MyProc` means `MYPROC` and does not match `"MyProc"` created with quotes.
 */
function dictionaryName(reference: string, referenceQuoted: boolean | undefined): string {
  return referenceQuoted ? reference : reference.toUpperCase();
}

/** `stored` is the name as stored in the data dictionary (mixed case is kept for quoted names). */
function referencesSameIdentifier(reference: string, referenceQuoted: boolean | undefined, stored: string): boolean {
  return dictionaryName(reference, referenceQuoted) === stored;
}

/**
 * Resolve within the package; when unsure, return null and fall back to the existing metadata resolution chain.
 *
 * Only two kinds of click are handled: a bare name (`X` / `X(...)`) and `PKG.X` qualified with this package. A bare name must also be on a subprogram
 * header's name or be a call site; otherwise a table after `FROM` that happens to share a subprogram's name would be hijacked.
 */
export function resolveOraclePackageMemberNavigation(options: { source: string; position: number; identity: SqlObjectNavigationIdentity; context: OraclePackageSourceContext }): OraclePackageMemberNavigation | null {
  const { source, position, identity, context } = options;
  if (!source || !identity.name || !context.name) return null;

  const parts = identity.parts.length;
  if (parts > 2) return null;
  if (parts === 2 && !referencesSameIdentifier(identity.qualifier ?? "", identity.qualifierQuoted, context.name)) return null;

  const header = parts === 1 ? oraclePackageMemberHeaderAt(source, position) : null;
  if (parts === 1 && !header && identity.role !== "routine_call") return null;

  const wanted = identity.name;
  // A click on a header means that header is the answer; otherwise search this file by name. Call sites have no signature, so with
  // overloads {@link findOraclePackageMember} returns null; we don't force-pick the "first implementation" here,
  // or Ctrl/Cmd+click would silently jump to the wrong overload. When unsure, fall back to the metadata chain.
  const found = header ?? findOraclePackageMember(source, { name: wanted, nameQuoted: identity.nameQuoted });
  if (!found) return null;
  // Compare the member name folded the same way as the reference: the member found must be exactly what this reference points to in Oracle.
  if (found.databaseName !== dictionaryName(wanted, identity.nameQuoted)) return null;

  const signature = memberSignature(found);

  if (context.objectType === "PACKAGE_BODY") {
    if (found.implemented) return { kind: "document", entry: found };
    // A forward declaration in the package body was clicked: the implementation comes later, so search again with the signature.
    const implementation = findOraclePackageMember(source, { name: found.name, kind: found.isFunction ? "function" : "procedure", ...(signature ? { signature } : {}) });
    return { kind: "document", entry: implementation ?? found };
  }

  return {
    kind: "packageBody",
    entry: found,
    target: sqlObjectNavigationTarget({
      name: found.name,
      type: found.isFunction ? "function" : "procedure",
      schema: context.schema,
      parentName: context.name,
      parentSchema: context.schema,
      ...(signature ? { signature } : {}),
      nameQuoted: identity.nameQuoted || preserveOracleStoreCase(found.name),
      ...(context.schema ? { schemaQuoted: identity.schemaQuoted || preserveOracleStoreCase(context.schema), parentSchemaQuoted: preserveOracleStoreCase(context.schema) } : {}),
      parentNameQuoted: identity.qualifierQuoted || preserveOracleStoreCase(context.name),
    }),
  };
}

/**
 * Turn a package member target into a source request: fetch the package body and use the member only to place the cursor.
 *
 * The member's signature is not part of the body's source identity; including it would make the backend match a standalone overload that doesn't exist.
 */
export function oraclePackageMemberSourceRequest(target: SqlObjectNavigationTarget, fallbackSchema?: string): { name: string; objectType: Extract<ObjectSourceKind, "PACKAGE_BODY">; schema?: string; focusMember: PackageMemberFocus } | null {
  const normalized = normalizeOracleNavigationTarget(target);
  const focusMember = sqlObjectNavigationPackageMember(normalized);
  if (!focusMember || sqlObjectNavigationSourceKind(normalized) !== "PACKAGE_BODY") return null;
  return { name: sqlObjectNavigationSourceName(normalized), objectType: "PACKAGE_BODY", schema: sqlObjectNavigationSourceSchema(normalized, fallbackSchema), focusMember };
}
