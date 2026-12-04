import { expect, it } from "vitest";

import { record } from "./sshOwnerConnectionStates.live.fixture.ts";
import { recordStates, vmEnabled, withVmOwner } from "./sshOwnerConnectionStates.vm.fixture.ts";
import { vmOps } from "./sshOwnerConnectionStates.vm.ops.ts";
import {
  listProductionRemoteFolders,
  resetProductionTargetConnection,
} from "./sshOwnerProductionPicker.ts";

/**
 * Verification review, item 3, on the VM: a terminal start on host A that ends
 * `outcomeUnknown` (forced by a debug-owner marker, the child left running) fences only A.
 * A shows `disconnected` with a plain message, B keeps working, and a manual Reconnect has
 * the owner confirm the reap so A recovers. Value-free evidence (`kind: "F1"`). Needs an
 * owner built with `--features test-faults` (the harness's `run.sh` default binary).
 */
it.skipIf(!vmEnabled)(
  "F1: an unconfirmed terminal start fences host A only, and Reconnect recovers it",
  { timeout: 240_000 },
  async () => {
    await withVmOwner(async (owner) => {
      const states = recordStates("F1");
      const a = vmOps("key");
      const b = vmOps("key2");
      expect(await a.folders()).toBe("ok");
      const bPane = await b.openPane(500);
      if (typeof bPane === "string") throw new Error(`host B pane: ${bPane}`);

      await owner.faultTerminalStart();
      const opened = await a.openPane(501);
      const started = performance.now();
      const later = await listProductionRemoteFolders({
        executionTargetId: a.id,
        path: "/",
      }).then(
        () => ({ code: "ok", plain: false }),
        (error: unknown) => ({
          code: (error as { code?: string }).code ?? "other",
          plain: /did not start cleanly/u.test((error as Error).message),
        }),
      );
      const failFastMs = Math.round(performance.now() - started);
      const aAfter = states.events.findLast((event) => event.mode === "key");
      const bDuring = [await bPane.echo("during"), await b.gitStatus()];

      const reconnectStarted = performance.now();
      const reconnect = await resetProductionTargetConnection(a.id).then(
        () => "ok",
        (error: unknown) => (error as { code?: string }).code ?? "other",
      );
      const reconnectMs = Math.round(performance.now() - reconnectStarted);
      const recovered = [await a.folders(), await a.terminal(502), await a.gitStatus()];
      const bAfter = [await bPane.echo("after"), await bPane.finish()];
      const bPhases = states.phases("key2");
      states.stop();
      await record({
        kind: "F1",
        opened,
        later,
        failFastMs,
        aAfter,
        bDuring,
        reconnect,
        reconnectMs,
        recovered,
        bAfter,
        bPhases,
        losses: owner.losses(),
      });
      expect(opened).toBe("outcomeUnknown");
      expect(later).toEqual({ code: "outcomeUnknown", plain: true });
      expect(aAfter).toMatchObject({ phase: "disconnected", reason: "outcomeUnknown" });
      expect(bDuring).toEqual(["ok", "ok"]);
      expect(reconnect).toBe("ok");
      expect(recovered).toEqual(["ok", "ok", "ok"]);
      expect(bAfter).toEqual(["ok", "ok"]);
      expect(bPhases).not.toContain("disconnected");
      expect(owner.losses()).toBe(0);
    });
  },
);
