import { STRUCTURED_MARKER_GRACE_MS } from "./terminalHookControl.protocol.ts";
import type { createTerminalHookClaudeTitleLookup } from "./terminalHookClaudeTitle.ts";
import { terminalHookProviderLaunch } from "./terminalHookProviderLaunch.ts";
import {
  TerminalHookLaunchBroker,
  TerminalHookLaunchGrants,
  type TerminalHookLaunchInput,
} from "./terminalHookLaunchBroker.ts";
import { TerminalHookControlClient } from "./terminalHookControl.client.ts";
import type { TerminalHookControlOptions } from "./terminalHookControl.client.ts";
import {
  TerminalHookCompletionDispatcher,
  type TerminalHookBinding,
} from "./terminalHookControl.dispatch.ts";
import type { TerminalActivityShape } from "../Services/TerminalActivity.ts";

export interface TerminalHookControlOwnerOptions extends TerminalHookControlOptions {
  readonly executable: string;
  readonly socketPath: string;
  readonly launchSocketPath?: string;
  readonly nativeLaunchListener?: boolean;
  readonly cleanup?: () => Promise<void>;
  readonly activity: Pick<TerminalActivityShape, "finished"> &
    Partial<Pick<TerminalActivityShape, "agentStatus">>;
  readonly pollIntervalMs?: number;
  readonly lookupTitle?: ReturnType<typeof createTerminalHookClaudeTitleLookup>;
}

interface Registration {
  readonly pane: string;
  readonly launch: string;
  readonly binding: Omit<TerminalHookBinding, "pane" | "launch">;
  readonly lease: ReturnType<TerminalHookCompletionDispatcher["bind"]>;
  readonly revokeOnUnknown: boolean;
  readonly close: () => Promise<void>;
}

const MAX_RECENT_STRUCTURED = 256;

/** Server-scoped supervisor for private native hook control and pane-generation leases. */
export class TerminalHookControlOwner {
  private readonly dispatcher: TerminalHookCompletionDispatcher;
  private readonly registrations = new Map<string, Registration>();
  /** Pane key → time until which a just-ended structured launch still owns completion. */
  private readonly recentStructured = new Map<string, number>();
  private nextIdentity = 1n;
  private stopped = false;
  private failed = false;
  private pollTask: Promise<void> | undefined;

  private constructor(
    private readonly client: TerminalHookControlClient,
    private readonly pollIntervalMs: number,
    private readonly launchBroker: TerminalHookLaunchBroker | TerminalHookLaunchGrants | undefined,
    private readonly launchSocketPath: string | undefined,
    private readonly executable: string,
    private readonly options: TerminalHookControlOwnerOptions,
  ) {
    this.dispatcher = new TerminalHookCompletionDispatcher(
      options.activity,
      Date.now,
      options.lookupTitle,
    );
  }

  static async start(options: TerminalHookControlOwnerOptions): Promise<TerminalHookControlOwner> {
    const client = await TerminalHookControlClient.start(
      options.executable,
      options.socketPath,
      options,
    );
    let path = options.launchSocketPath;
    let launchBroker: TerminalHookLaunchBroker | TerminalHookLaunchGrants | undefined;
    try {
      if (options.nativeLaunchListener) {
        path = await client.listenForLaunches();
        launchBroker = new TerminalHookLaunchGrants();
      } else if (path) launchBroker = await TerminalHookLaunchBroker.start({ socketPath: path });
    } catch (error) {
      await client.close();
      throw error;
    }
    return new TerminalHookControlOwner(
      client,
      options.pollIntervalMs ?? 10,
      launchBroker,
      path,
      options.executable,
      options,
    );
  }

  /** Bind one local PTY generation. Native launch instrumentation remains separately opt-in. */
  async attach(
    binding: Omit<TerminalHookBinding, "pane" | "launch">,
  ): Promise<() => Promise<void>> {
    return (await this.bindLaunch(binding)).close;
  }

  /** Register a pane-scoped shell capability before its local PTY is spawned. */
  async registerShell(binding: Omit<TerminalHookBinding, "pane" | "launch">) {
    if (!this.launchBroker || !this.launchSocketPath)
      throw new Error("Terminal launch broker is unavailable");
    const registration = this.launchBroker.register(binding.isCurrent, async (input) => {
      if (!binding.isCurrent()) return undefined;
      const launch = await this.prepareProvider(binding, input, {});
      if (!launch || !binding.isCurrent()) {
        await launch?.close();
        return undefined;
      }
      const hookEnvironment = Object.fromEntries(
        Object.entries(launch.env).filter(([key]) => key.startsWith("BIGBUD_TERMINAL_HOOK_")),
      );
      return { args: launch.args, env: hookEnvironment, close: launch.close };
    });
    this.ensurePolling();
    return {
      socketPath: this.launchSocketPath,
      token: registration.token,
      launcherBinary: this.executable,
      close: async () => {
        registration.close();
        await this.closeBindingsFor(binding);
      },
    };
  }

  /** Prepare the exact provider child before spawn. The caller owns the returned revocation. */
  async prepareProvider(
    binding: Omit<TerminalHookBinding, "pane" | "launch">,
    input: TerminalHookLaunchInput,
    env: NodeJS.ProcessEnv,
  ) {
    const registration = await this.bindLaunch(binding, input, true);
    const spec = terminalHookProviderLaunch(input.executable, input.args, env, registration.native);
    if (!spec) {
      await registration.close();
      return undefined;
    }
    return { ...spec, close: registration.close };
  }

  private async bindLaunch(
    binding: Omit<TerminalHookBinding, "pane" | "launch">,
    input?: TerminalHookLaunchInput,
    revokeOnUnknown = false,
  ) {
    if (this.stopped || this.failed) throw new Error("Terminal hook owner is unavailable");
    if (this.nextIdentity > 18_446_744_073_709_551_615n)
      throw new Error("Terminal hook identity space exhausted");
    const pane = (this.nextIdentity++).toString();
    if (this.nextIdentity > 18_446_744_073_709_551_615n)
      throw new Error("Terminal hook identity space exhausted");
    const launch = (this.nextIdentity++).toString();
    // A pane attachment without a provider launch stays completion-only.
    const native = await this.client.registerLaunch(pane, launch, input === undefined, input);
    if (this.stopped || this.failed) {
      await this.client.revoke(pane, launch).catch(() => false);
      throw new Error("Terminal hook owner stopped during registration");
    }
    const lease = this.dispatcher.bind({
      ...binding,
      pane,
      launch,
      ...(input ? { provider: input.provider } : {}),
    });
    const key = this.key(pane, launch);
    const registration = {
      pane,
      launch,
      binding,
      lease,
      revokeOnUnknown,
      close: async () => {
        if (this.registrations.get(key) !== registration) return;
        this.registrations.delete(key);
        if (revokeOnUnknown) this.rememberStructured(binding);
        lease.close();
        await this.client.revoke(pane, launch).catch(() => false);
      },
    } satisfies Registration;
    this.registrations.set(key, registration);
    this.ensurePolling();
    return { native, close: registration.close };
  }

  hasStructuredLaunch(threadId: string, terminalId: string, now = Date.now()): boolean {
    const until = this.recentStructured.get(JSON.stringify([threadId, terminalId]));
    if (until !== undefined && now < until) return true;
    for (const { binding, revokeOnUnknown } of this.registrations.values())
      if (
        revokeOnUnknown &&
        binding.threadId === threadId &&
        binding.terminalId === terminalId &&
        binding.isCurrent()
      )
        return true;
    return false;
  }

  async close(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    const registrations = [...this.registrations.values()];
    await Promise.all(registrations.map(({ close }) => close()));
    if (this.launchBroker instanceof TerminalHookLaunchGrants) this.launchBroker.clear();
    else await this.launchBroker?.close();
    await this.client.close();
    await this.pollTask;
    await this.options.cleanup?.();
  }

  private ensurePolling(): void {
    if (this.pollTask || !this.shouldPoll()) return;
    this.pollTask = this.poll().finally(() => {
      this.pollTask = undefined;
      this.ensurePolling();
    });
  }

  private shouldPoll(): boolean {
    return (
      !this.stopped &&
      !this.failed &&
      (this.registrations.size > 0 ||
        (this.launchBroker instanceof TerminalHookLaunchGrants && this.launchBroker.size > 0))
    );
  }

  private async poll(): Promise<void> {
    const grants = this.launchBroker;
    const onLaunch =
      grants instanceof TerminalHookLaunchGrants
        ? async (id: string, value: unknown) => {
            const grant = await grants.prepare(value, () => !this.stopped).catch(() => undefined);
            let delivered = false;
            try {
              delivered = await this.client.answerLaunch(
                id,
                grant ? { args: grant.args, env: grant.env } : null,
              );
            } finally {
              if (!delivered) await grant?.close?.();
            }
          }
        : undefined;
    while (this.shouldPoll()) {
      try {
        const update = await this.client.poll(onLaunch);
        if (update) {
          const registration = this.registrations.get(this.key(update.pane, update.launch));
          if (registration) {
            await registration.lease.dispatch(update);
            if (registration.revokeOnUnknown && update.snapshot.status === "unknown")
              await registration.close();
          }
        } else {
          await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
        }
      } catch {
        this.failed = true;
        for (const registration of this.registrations.values()) registration.lease.close();
        this.registrations.clear();
        this.client.close();
      }
    }
  }

  private async closeBindingsFor(
    binding: Omit<TerminalHookBinding, "pane" | "launch">,
  ): Promise<void> {
    const matches = [...this.registrations.values()].filter(
      (registration) =>
        registration.binding.runtimeGeneration === binding.runtimeGeneration &&
        registration.binding.threadId === binding.threadId &&
        registration.binding.terminalId === binding.terminalId,
    );
    await Promise.all(matches.map(({ close }) => close()));
  }

  private rememberStructured(binding: Omit<TerminalHookBinding, "pane" | "launch">): void {
    const now = Date.now();
    for (const [key, until] of this.recentStructured)
      if (until <= now) this.recentStructured.delete(key);
    const key = JSON.stringify([binding.threadId, binding.terminalId]);
    this.recentStructured.delete(key);
    this.recentStructured.set(key, now + STRUCTURED_MARKER_GRACE_MS);
    if (this.recentStructured.size > MAX_RECENT_STRUCTURED)
      this.recentStructured.delete(this.recentStructured.keys().next().value as string);
  }

  private key(pane: string, launch: string): string {
    return `${pane}/${launch}`;
  }
}
