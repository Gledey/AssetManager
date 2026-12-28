import { test } from "node:test";
import assert from "node:assert/strict";
import {
  beginExport,
  finishExport,
  getActivePacking,
  isExporting,
  markStarted,
  subscribe,
} from "../src/extensions/archive-export/state.ts";
import { exportAssetArchive, revealExportedArchive } from "../src/extensions/archive-export/api.ts";

test("archive export state tracks picking, packing, cancellation and idempotent cleanup", () => {
  let notifications = 0;
  const unsub = subscribe(() => { notifications++; });
  try {
    const initial = getActivePacking();
    assert.deepEqual(initial, []);
    assert.equal(isExporting("Wear/Coat"), false);

    // Picking phase locks relPath without showing the packing overlay or notifying listeners.
    assert.equal(beginExport("req-1", "Wear/Coat", "Coat"), true);
    assert.equal(isExporting("Wear/Coat"), true);
    assert.equal(getActivePacking(), initial);
    assert.equal(notifications, 0);

    // Duplicate relPath or duplicate requestId is rejected.
    assert.equal(beginExport("req-dup-path", "Wear/Coat", "Coat"), false);
    assert.equal(beginExport("req-1", "Wear/Other", "Other"), false);

    // Transitioning to packing publishes a new immutable snapshot.
    markStarted("req-1", "Coat.zip");
    assert.equal(notifications, 1);
    const packing = getActivePacking();
    assert.notEqual(packing, initial);
    assert.deepEqual(packing, [{
      requestId: "req-1",
      relPath: "Wear/Coat",
      assetName: "Coat",
      fileName: "Coat.zip",
      phase: "packing",
    }]);

    // Duplicate or unknown started events are ignored and keep snapshot identity stable.
    markStarted("req-1", "Other.zip");
    markStarted("unknown", "Ghost.zip");
    assert.equal(notifications, 1);
    assert.equal(getActivePacking(), packing);

    // Finishing clears the lock and notifies once; repeated finish is idempotent.
    finishExport("req-1");
    assert.equal(isExporting("Wear/Coat"), false);
    assert.deepEqual(getActivePacking(), []);
    assert.equal(notifications, 2);
    finishExport("req-1");
    assert.equal(notifications, 2);
  } finally {
    unsub();
    finishExport("req-1");
  }
});

test("cancelled save dialog and late started events never show overlay", () => {
  let notifications = 0;
  const unsub = subscribe(() => { notifications++; });
  try {
    assert.equal(beginExport("req-cancel", "Avatar/Hat", "Hat"), true);
    assert.equal(isExporting("Avatar/Hat"), true);
    finishExport("req-cancel");
    assert.equal(isExporting("Avatar/Hat"), false);
    assert.equal(notifications, 0);

    // Late event after cancellation must not resurrect the task.
    markStarted("req-cancel", "Hat.zip");
    assert.equal(isExporting("Avatar/Hat"), false);
    assert.deepEqual(getActivePacking(), []);
    assert.equal(notifications, 0);
  } finally {
    unsub();
    finishExport("req-cancel");
  }
});

test("concurrent exports of distinct assets update packing list independently", () => {
  let notifications = 0;
  const unsub = subscribe(() => { notifications++; });
  try {
    assert.equal(beginExport("req-a", "A/One", "One"), true);
    assert.equal(beginExport("req-b", "B/Two", "Two"), true);
    markStarted("req-a", "One.zip");
    markStarted("req-b", "Two.zip");
    assert.equal(notifications, 2);
    assert.deepEqual(getActivePacking().map(t => t.fileName), ["One.zip", "Two.zip"]);

    finishExport("req-a");
    assert.equal(isExporting("A/One"), false);
    assert.equal(isExporting("B/Two"), true);
    assert.deepEqual(getActivePacking().map(t => t.fileName), ["Two.zip"]);

    finishExport("req-b");
    assert.deepEqual(getActivePacking(), []);
    assert.equal(notifications, 4);
  } finally {
    unsub();
    finishExport("req-a");
    finishExport("req-b");
  }
});

test("exportAssetArchive and revealExportedArchive forward scoped IPC arguments", async t => {
  const calls = [];
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke(cmd, args) {
        calls.push({ cmd, args });
        return Promise.resolve(cmd === "export_asset_archive" ? "D:\\Exports\\Coat.zip" : undefined);
      },
    },
  };
  t.after(() => { delete globalThis.window; });
  const saved = await exportAssetArchive("Wear/Coat", "req-ipc");
  assert.equal(saved, "D:\\Exports\\Coat.zip");
  await revealExportedArchive("req-ipc");
  assert.deepEqual(calls, [
    { cmd: "export_asset_archive", args: { relPath: "Wear/Coat", requestId: "req-ipc" } },
    { cmd: "reveal_exported_archive", args: { requestId: "req-ipc" } },
  ]);
});
