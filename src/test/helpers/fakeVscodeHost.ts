import { createRequire } from "module";

/**
 * Minimal VS Code host for loading activation/provider modules in node:test.
 * Replaces `require("vscode")` in this test process only.
 */

type Listener<T> = (value: T) => void;

export class FakeEventEmitter<T> {
  private readonly listeners = new Set<Listener<T>>();
  readonly event = (listener: Listener<T>): { dispose: () => void } => {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  };
  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }
  dispose(): void {
    this.listeners.clear();
  }
}

export class FakeTestItems {
  private readonly map = new Map<string, FakeTestItem>();
  get size(): number {
    return this.map.size;
  }
  add(item: FakeTestItem): void {
    this.map.set(item.id, item);
  }
  replace(items: readonly FakeTestItem[]): void {
    this.map.clear();
    items.forEach((item) => this.add(item));
  }
  forEach(cb: (item: FakeTestItem) => void): void {
    [...this.map.values()].forEach(cb);
  }
  get(id: string): FakeTestItem | undefined {
    return this.map.get(id);
  }
}

export interface FakeTestItem {
  id: string;
  label: string;
  uri?: unknown;
  children: FakeTestItems;
  description?: string;
  range?: unknown;
}

export type FakeRunCall = { kind: string; id?: string };

export class FakeTestRun {
  readonly calls: FakeRunCall[] = [];
  private resolveEnded!: () => void;
  readonly ended = new Promise<void>((resolve) => {
    this.resolveEnded = resolve;
  });
  started(item: FakeTestItem): void {
    this.calls.push({ kind: "started", id: item.id });
  }
  passed(item: FakeTestItem): void {
    this.calls.push({ kind: "passed", id: item.id });
  }
  failed(item: FakeTestItem): void {
    this.calls.push({ kind: "failed", id: item.id });
  }
  skipped(item: FakeTestItem): void {
    this.calls.push({ kind: "skipped", id: item.id });
  }
  errored(item: FakeTestItem): void {
    this.calls.push({ kind: "errored", id: item.id });
  }
  enqueued(item: FakeTestItem): void {
    this.calls.push({ kind: "enqueued", id: item.id });
  }
  appendOutput(): void {
    // Output is not asserted.
  }
  end(): void {
    this.calls.push({ kind: "end" });
    this.resolveEnded();
  }
}

type RunHandler = (request: unknown, token: FakeCancellationToken) => void;

export class FakeCancellationToken {
  private readonly emitter = new FakeEventEmitter<void>();
  isCancellationRequested = false;
  readonly onCancellationRequested = this.emitter.event;
  cancel(): void {
    this.isCancellationRequested = true;
    this.emitter.fire();
  }
}

export class FakeTestController {
  readonly items = new FakeTestItems();
  readonly runs: FakeTestRun[] = [];
  readonly profiles: Array<{ kind: number; handler: RunHandler }> = [];
  refreshHandler: (() => unknown) | undefined;
  createTestItem(id: string, label: string, uri?: unknown): FakeTestItem {
    return { id, label, uri, children: new FakeTestItems() };
  }
  createRunProfile(_label: string, kind: number, handler: RunHandler): void {
    this.profiles.push({ kind, handler });
  }
  createTestRun(): FakeTestRun {
    const run = new FakeTestRun();
    this.runs.push(run);
    return run;
  }
  dispose(): void {
    // Nothing to release.
  }
}

export interface FakeVscodeHost {
  config: Record<string, unknown>;
  terminalText: string[];
  warningMessages: string[];
  /** Override to control the answer of `showWarningMessage`. */
  onWarning: (message: string, ...items: unknown[]) => Promise<unknown>;
  testController: FakeTestController | undefined;
}

const RUN_PROFILE_KIND = { Run: 1, Debug: 2, Coverage: 3 };

export function installFakeVscodeHost(): FakeVscodeHost {
  const host: FakeVscodeHost = {
    config: {},
    terminalText: [],
    warningMessages: [],
    onWarning: async () => undefined,
    testController: undefined,
  };

  const vscodeMock = {
    EventEmitter: FakeEventEmitter,
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    TestRunProfileKind: RUN_PROFILE_KIND,
    workspace: {
      workspaceFolders: undefined,
      getConfiguration: () => ({
        get: (key: string, fallback?: unknown) => (key in host.config ? host.config[key] : fallback),
      }),
    },
    window: {
      withProgress: async (
        _options: unknown,
        task: (progress: { report: () => void }, token: FakeCancellationToken) => Promise<unknown>,
      ) => task({ report: () => undefined }, new FakeCancellationToken()),
      showWarningMessage: (message: string, ...items: unknown[]) => {
        host.warningMessages.push(message);
        return host.onWarning(message, ...items);
      },
      showInformationMessage: async () => undefined,
      showErrorMessage: async () => undefined,
      onDidCloseTerminal: () => ({ dispose: () => undefined }),
      createTerminal: (options: {
        pty: { open: () => void; onDidWrite: (cb: (text: string) => void) => unknown };
      }) => {
        options.pty.onDidWrite((text) => host.terminalText.push(text));
        options.pty.open();
        return { show: () => undefined, dispose: () => undefined };
      },
    },
    tests: {
      createTestController: () => {
        host.testController = new FakeTestController();
        return host.testController;
      },
    },
    debug: { startDebugging: async () => false },
    extensions: { getExtension: () => undefined },
    TestMessage: class TestMessage {
      constructor(readonly message: string) {}
    },
    Range: class Range {
      constructor(
        readonly startLine: number,
        readonly startCharacter: number,
        readonly endLine: number,
        readonly endCharacter: number,
      ) {}
    },
    Position: class Position {
      constructor(
        readonly line: number,
        readonly character: number,
      ) {}
    },
    Location: class Location {
      constructor(
        readonly uri: unknown,
        readonly range: unknown,
      ) {}
    },
    Uri: { file: (fsPath: string) => ({ fsPath, path: fsPath }) },
  };

  const nodeRequire = createRequire(__filename);
  const Module = nodeRequire("module") as {
    prototype: { require: (this: unknown, id: string) => unknown };
  };
  const original = Module.prototype.require;
  Module.prototype.require = function (this: unknown, id: string): unknown {
    if (id === "vscode") {
      return vscodeMock;
    }
    return original.call(this, id);
  };
  return host;
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Drain pending promise continuations: one macrotask turn, no wall-clock wait. */
export function flushPromises(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}
