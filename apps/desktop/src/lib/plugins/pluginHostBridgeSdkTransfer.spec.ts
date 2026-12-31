// @vitest-environment happy-dom
// Regression for transfer semantics in the SDK's injected source: fileTransfer.write once put the Uint8Array view into
// postMessage's transfer list, which real Chromium rejects with "Failed to execute 'postMessage'
// on 'Window': Value at index 0 does not have a transferable type.", so every path that writes
// to disk via fileTransfer (SFTP download / trzsz download / GIF export) failed. The main spec's
// jsdom postMessage mock doesn't validate transfer and can't catch this, so here we eval the injected
// source in happy-dom and assert against a parent mock that replicates Chromium's transfer validation.
import { describe, expect, it } from "vitest";
import { pluginSdkSource } from "./pluginHostBridge";

const TRANSFER_LIST_REJECTION = "Failed to execute 'postMessage' on 'Window': Value at index 0 does not have a transferable type.";

interface PostedMessage {
  message: Record<string, unknown>;
  transfer: unknown[];
}

function evalSdkWithChromiumTransferSemantics(): { posted: PostedMessage[]; dbxPlugin: { fileTransfer: { write: (handleId: string, offset: number, data: Uint8Array | ArrayBuffer | string) => Promise<unknown> } } } {
  const posted: PostedMessage[] = [];
  const parent = {
    postMessage: (message: unknown, _targetOrigin: string, transfer?: unknown[]) => {
      // Chromium only accepts a few types such as ArrayBuffer/MessagePort in the transfer list;
      // happy-dom doesn't validate, so replicate the real engine's rejection here.
      for (const item of transfer ?? []) {
        if (!(item instanceof ArrayBuffer)) throw new DOMException(TRANSFER_LIST_REJECTION, "DataCloneError");
      }
      posted.push({ message: message as Record<string, unknown>, transfer: transfer ?? [] });
    },
  };
  const sandboxWindow: Record<string, unknown> = {};
  const source = pluginSdkSource();
  // The SDK IIFE's free variables (parent/window/document/addEventListener/removeEventListener)
  // are all injected by the sandbox; other globals (crypto/atob/btoa) use the runtime's native ones.
  new Function("parent", "window", "document", "addEventListener", "removeEventListener", source)(
    parent,
    sandboxWindow,
    window.document,
    () => undefined,
    () => undefined,
  );
  const dbxPlugin = sandboxWindow.dbxPlugin as { fileTransfer: { write: (handleId: string, offset: number, data: Uint8Array | ArrayBuffer | string) => Promise<unknown> } };
  if (!dbxPlugin?.fileTransfer) throw new Error("SDK did not mount window.dbxPlugin");
  return { posted, dbxPlugin };
}

function findWrite(posted: PostedMessage[]): PostedMessage {
  const write = posted.find((entry) => entry.message.method === "host.writeFileChunk");
  if (!write) throw new Error("host.writeFileChunk was never posted");
  return write;
}

describe("pluginSdkSource fileTransfer.write transfer semantics", () => {
  it("posts a standalone ArrayBuffer for a full-span Uint8Array view", () => {
    const { posted, dbxPlugin } = evalSdkWithChromiumTransferSemantics();
    expect(posted.map((entry) => entry.message.type)).toContain("ready");

    const payload = new Uint8Array(16);
    payload[0] = 0xab;
    void dbxPlugin.fileTransfer.write("t1", 0, payload);

    const write = findWrite(posted);
    expect(write.message.params).toMatchObject({ handleId: "t1", offset: 0 });
    expect(write.transfer).toHaveLength(1);
    expect(write.transfer[0]).toBeInstanceOf(ArrayBuffer);
    expect((write.transfer[0] as ArrayBuffer).byteLength).toBe(16);
    expect(write.message.data).toBeInstanceOf(ArrayBuffer);
  });

  it("copies a subview into a standalone buffer covering only the visible range", () => {
    // Out-of-bounds guard regression: transferring .buffer would send the 2048 bytes outside the view's range too;
    // only the visible 1024 bytes may be sent.
    const { posted, dbxPlugin } = evalSdkWithChromiumTransferSemantics();
    const storage = new ArrayBuffer(2048);
    const subview = new Uint8Array(storage, 8, 1024);
    void dbxPlugin.fileTransfer.write("t1", 0, subview);

    const write = findWrite(posted);
    expect(write.transfer[0]).toBeInstanceOf(ArrayBuffer);
    expect(write.transfer[0]).not.toBe(storage);
    expect((write.transfer[0] as ArrayBuffer).byteLength).toBe(1024);
  });

  it("passes a caller-provided ArrayBuffer through untouched", () => {
    const { posted, dbxPlugin } = evalSdkWithChromiumTransferSemantics();
    const buffer = new ArrayBuffer(8);
    void dbxPlugin.fileTransfer.write("t1", 0, buffer);

    const write = findWrite(posted);
    expect(write.transfer[0]).toBe(buffer);
  });

  it("sends dataBase64 strings without a transfer list", () => {
    const { posted, dbxPlugin } = evalSdkWithChromiumTransferSemantics();
    void dbxPlugin.fileTransfer.write("t1", 0, "YQ==");

    const write = findWrite(posted);
    expect(write.message.params).toMatchObject({ handleId: "t1", offset: 0, dataBase64: "YQ==" });
    expect(write.transfer).toHaveLength(0);
  });
});
