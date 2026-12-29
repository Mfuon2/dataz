import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Selecting a package member in the tree opens the package body with the cursor on that subprogram's implementation (DataGrip behaviour).
// These cases lock in the positioning contract: land on the implementation line, consume once, stay at the file start if not found.
const mocks = vi.hoisted(() => {
  const connectionStore = {
    activeConnectionId: null as string | null,
    ensureConnected: vi.fn(async () => {}),
    dbType: "oracle",
    getConfig: (connectionId: string) => (connectionId ? { id: connectionId, name: connectionId, db_type: connectionStore.dbType } : undefined),
  };
  return {
    connectionStore,
    getObjectSource: vi.fn(),
    buildEditableObjectSource: vi.fn(async (input: { source: string }) => input.source),
    closeQuerySession: vi.fn(async () => {}),
    closeClientConnectionSession: vi.fn(async () => {}),
    saveOpenTabsState: vi.fn(async () => {}),
  };
});

vi.mock("@/lib/backend/api", () => ({
  getObjectSource: (...args: unknown[]) => mocks.getObjectSource(...args),
  buildEditableObjectSource: (input: { source: string }) => mocks.buildEditableObjectSource(input),
  closeQuerySession: mocks.closeQuerySession,
  closeClientConnectionSession: mocks.closeClientConnectionSession,
  saveOpenTabsState: mocks.saveOpenTabsState,
}));

vi.mock("@/stores/connectionStore", () => ({
  useConnectionStore: () => mocks.connectionStore,
}));

const CONNECTION_ID = "ora-1";
const DATABASE = "ORCL";
const SCHEMA = "SCOTT";

const PACKAGE_BODY = `CREATE OR REPLACE PACKAGE BODY SCOTT.SALES_PKG AS
  PROCEDURE LOAD_FEEDS(VO IN SCOTT.ID_LIST_TYPE, IRET OUT VARCHAR2, SRET OUT VARCHAR2) IS
  BEGIN
    IRET := '0';
  END LOAD_FEEDS;

  PROCEDURE LOAD_SHIPMENTS(VO IN SCOTT.ID_LIST_TYPE, IRET OUT VARCHAR2, SRET OUT VARCHAR2) IS
  BEGIN
    IRET := '0';
  END LOAD_SHIPMENTS;
END SALES_PKG;`;

const memberOptions = (member: string) => ({
  connectionId: CONNECTION_ID,
  database: DATABASE,
  title: "Source - SALES_PKG",
  schema: SCHEMA,
  request: { name: "SALES_PKG", objectType: "PACKAGE_BODY" as const },
  focusMember: { name: member, kind: "procedure" as const, signature: "VO IN SCOTT.ID_LIST_TYPE, IRET OUT VARCHAR2, SRET OUT VARCHAR2" },
});

const packageBodySource = (source = PACKAGE_BODY) => ({ name: "SALES_PKG", object_type: "PACKAGE_BODY" as const, source });

/** Let the loader's await chain finish (ensureConnected → getObjectSource → land). */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("queryStore package member reveal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("localStorage", { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() });
    setActivePinia(createPinia());
    mocks.connectionStore.dbType = "oracle";
  });

  it("puts the cursor on the member implementation once the package body lands", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    mocks.getObjectSource.mockResolvedValueOnce(packageBodySource());
    const id = store.openObjectSourceTabPending(memberOptions("LOAD_SHIPMENTS"));
    const tab = () => store.tabs.find((candidate) => candidate.id === id)!;
    expect(tab().objectSourceFocusMember).toEqual({ name: "LOAD_SHIPMENTS", kind: "procedure", signature: "VO IN SCOTT.ID_LIST_TYPE, IRET OUT VARCHAR2, SRET OUT VARCHAR2" });
    await settle();

    expect(tab().editorRevealRequest?.line).toBe(7);
    // Consumed once: later refreshes/remounts don't pull the cursor away from the user.
    expect(tab().objectSourceFocusMember).toBeUndefined();
  });

  it("reuses the same package body tab and re-aims at the next member", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    mocks.getObjectSource.mockResolvedValue(packageBodySource());
    const id = store.openObjectSourceTabPending(memberOptions("LOAD_SHIPMENTS"));
    await settle();
    const first = store.tabs.find((candidate) => candidate.id === id)!.editorRevealRequest;
    expect(first?.line).toBe(7);

    expect(store.openObjectSourceTabPending(memberOptions("LOAD_FEEDS"))).toBe(id);
    const second = store.tabs.find((candidate) => candidate.id === id)!.editorRevealRequest;
    expect(second?.line).toBe(2);
    // A new reveal id tells the editor this is a new jump, not a replay of the same request.
    expect(second?.id).toBeGreaterThan(first!.id);
    expect(store.tabs.filter((candidate) => candidate.objectSource?.name === "SALES_PKG")).toHaveLength(1);
  });

  it("stays at the top of a spec-only package instead of guessing a line", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    mocks.getObjectSource.mockResolvedValueOnce(packageBodySource("CREATE OR REPLACE PACKAGE SCOTT.SALES_PKG AS\n  V_FLAG NUMBER;\nEND SALES_PKG;"));
    const id = store.openObjectSourceTabPending(memberOptions("LOAD_SHIPMENTS"));
    await settle();

    const tab = store.tabs.find((candidate) => candidate.id === id)!;
    expect(tab.editorRevealRequest).toBeUndefined();
    expect(tab.objectSourceFocusMember).toBeUndefined();
  });

  it("leaves ordinary object source tabs without a reveal request", async () => {
    const { useQueryStore } = await import("@/stores/queryStore");
    const store = useQueryStore();
    mocks.getObjectSource.mockResolvedValueOnce(packageBodySource());
    const id = store.openObjectSourceTabPending({ connectionId: CONNECTION_ID, database: DATABASE, title: "Source - SALES_PKG", schema: SCHEMA, request: { name: "SALES_PKG", objectType: "PACKAGE_BODY" } });
    await settle();

    expect(store.tabs.find((candidate) => candidate.id === id)?.editorRevealRequest).toBeUndefined();
  });
});
