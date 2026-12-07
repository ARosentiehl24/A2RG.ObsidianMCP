import assert from "node:assert/strict";
import { mock, test } from "bun:test";

class MockFile {
  extension = "md";
  stat = { mtime: 1, size: 12 };

  constructor(readonly path: string, readonly name: string) {}
}

mock.module("obsidian", () => ({
  TFile: MockFile,
  normalizePath: (path: string) => path,
}));

const { ObsidianSearchService } = await import("../plugin/src/services/obsidian-search-service");
const { ObsidianGraphService } = await import("../plugin/src/services/obsidian-graph-service");

function createEnvironment() {
  const callbacks = new Map<string, (...args: never[]) => void>();
  const file = new MockFile("note.md", "note.md");
  const links: Record<string, Record<string, number>> = {
    "source.md": { "note.md": 1 },
  };
  let linkReads = 0;
  const app = {
    vault: {
      on: (name: string, callback: (...args: never[]) => void) => {
        callbacks.set(`vault:${name}`, callback);
        return {};
      },
      getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      getMarkdownFiles: () => [file],
      cachedRead: async () => "search phrase",
    },
    metadataCache: {
      on: (name: string, callback: (...args: never[]) => void) => {
        callbacks.set(`metadata:${name}`, callback);
        return {};
      },
      get resolvedLinks() {
        linkReads += 1;
        return links;
      },
      getFileCache: () => null,
    },
  };
  const plugin = { registerEvent: () => {} };
  return { app, plugin, file, links, callbacks, getLinkReads: () => linkReads };
}

test("graph rebuilds links only when requested after resolve events", () => {
  const env = createEnvironment();
  const graph = new ObsidianGraphService(env.app as never, env.plugin as never);
  const resolve = env.callbacks.get("metadata:resolve");
  assert.ok(resolve);
  resolve();
  resolve();
  assert.equal(env.getLinkReads(), 0);

  assert.equal(graph.getNeighbors("note.md", "incoming", 1, 20)[0]?.linkCount, 1);
  env.links["source.md"]!["note.md"] = 2;
  resolve();
  assert.equal(graph.getNeighbors("note.md", "incoming", 1, 20)[0]?.linkCount, 2);
});

test("search defers backlink counting until needed and refreshes it after resolve", async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { setTimeout: () => 0 },
  });
  try {
    const env = createEnvironment();
    const search = new ObsidianSearchService(env.app as never, env.plugin as never);
    search.startIndexing();
    const changed = env.callbacks.get("metadata:changed");
    const resolve = env.callbacks.get("metadata:resolve");
    assert.ok(changed && resolve);
    changed(env.file as never, "search phrase" as never, null as never);
    resolve();
    resolve();
    assert.equal(env.getLinkReads(), 0);

    assert.equal((await search.searchFiles("search"))[0]?.backlinks, 1);
    env.links["source.md"]!["note.md"] = 3;
    resolve();
    assert.equal((await search.searchFiles("search"))[0]?.backlinks, 3);
  } finally {
    if (previousWindow) {
      Object.defineProperty(globalThis, "window", previousWindow);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
  }
});

test("initial indexing yields between batches", async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const timers: Array<() => void> = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { setTimeout: (callback: () => void) => timers.push(callback) },
  });
  try {
    const env = createEnvironment();
    env.app.vault.getMarkdownFiles = () =>
      Array.from({ length: 45 }, (_, i) => new MockFile(`${i}.md`, `${i}.md`));
    let reads = 0;
    env.app.vault.cachedRead = async () => {
      reads += 1;
      return "indexed text";
    };
    const search = new ObsidianSearchService(env.app as never, env.plugin as never);
    search.startIndexing();

    timers.shift()?.();
    await Bun.sleep(0);
    assert.equal(reads, 0);
    timers.shift()?.();
    await Bun.sleep(0);
    assert.equal(reads, 20);
    timers.shift()?.();
    await Bun.sleep(0);
    assert.equal(reads, 40);
    timers.shift()?.();
    await Bun.sleep(0);
    assert.equal(reads, 45);
  } finally {
    if (previousWindow) {
      Object.defineProperty(globalThis, "window", previousWindow);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
  }
});
