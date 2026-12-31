import { planReplacement } from "../plugin/src/services/note-replacement";
import type { Frontmatter, FrontmatterUpdate, NoteFilters, CreateLinkArgs, CreateLinkResult, FindBrokenLinksArgs, BrokenLink, ReplaceTextArgs, ReplaceTextResult } from "../src/tool-schemas.js";
import assert from "node:assert/strict";
import { test } from "bun:test";
import { ApiClient } from "../src/api";
import { HttpBridge } from "../plugin/src/bridge/http-bridge";
import { VaultPort, VaultSearchMatch } from "../plugin/src/ports/vault-port";
import {
  generateLocalTlsCertificate,
  restoreLocalTlsMaterial,
} from "../plugin/src/tls/local-certificate";

class MemoryVault implements VaultPort {
  private files = new Map<string, string>();

  async readFile(relativePath: string): Promise<string | null> {
    return this.files.get(relativePath) ?? null;
  }

  async writeFile(relativePath: string, content: string): Promise<boolean> {
    this.files.set(relativePath, content);
    return true;
  }

  async appendFile(relativePath: string, content: string): Promise<boolean> {
    this.files.set(relativePath, `${this.files.get(relativePath) ?? ""}${content}`);
    return true;
  }

  async moveFile(path: string, destination: string): Promise<void> {
    const content = this.files.get(path);
    if (content === undefined || this.files.has(destination)) throw new Error("Invalid move");
    this.files.set(destination, content);
    this.files.delete(path);
  }

  readonly folders = new Set<string>();

  private metadata: Frontmatter = {};

  async getFrontmatter(): Promise<Frontmatter> {
    return this.metadata;
  }

  async updateFrontmatter({ properties, remove }: FrontmatterUpdate): Promise<Frontmatter> {
    Object.assign(this.metadata, properties);
    for (const key of remove ?? []) delete this.metadata[key];
    return this.metadata;
  }

  async createLink({ source, target }: CreateLinkArgs): Promise<CreateLinkResult> {
    const link = "[[" + target.slice(0, -3) + "]]";
    const content = this.files.get(source);
    if (content === undefined || !this.files.has(target)) throw new Error("Note not found");
    const created = !content.includes(link);
    if (created) this.files.set(source, content + "\n" + link);
    return { created, link };
  }

  async findBrokenLinks({ path }: FindBrokenLinksArgs): Promise<BrokenLink[]> {
    return path ? [{ source: path, target: "Missing", count: 2 }] : [];
  }

  async replaceText(args: ReplaceTextArgs): Promise<ReplaceTextResult> {
    const content = this.files.get(args.path);
    if (content === undefined) throw new Error("Note not found");
    const result = planReplacement(content, args);
    if (args.previewToken) {
      this.files.set(args.path, content.split(args.search).join(args.replacement));
      result.applied = true;
    }
    return result;
  }

  async searchNotes(filters: NoteFilters): Promise<string[]> {
    return filters.folder === "notes" && filters.tags?.includes("work")
      && filters.properties?.done === false ? ["notes/mcp-http.md"] : [];
  }

  async createFolder(path: string): Promise<void> {
    this.folders.add(path);
  }

  async deleteFile(relativePath: string): Promise<boolean> {
    return this.files.delete(relativePath);
  }

  async listFiles(): Promise<{ path: string; name: string; isDirectory: boolean }[]> {
    return [...this.files.keys()].map((path) => ({
      path,
      name: path,
      isDirectory: false,
    }));
  }

  async searchFiles(query: string): Promise<VaultSearchMatch[]> {
    const matches: VaultSearchMatch[] = [];
    for (const [path, content] of this.files) {
      if (content.includes(query)) {
        matches.push({ path, matches: [content] });
      }
    }
    return matches;
  }

  async getGraphNeighbors(): Promise<never[]> {
    return [];
  }

  async getActiveFile(): Promise<string | null> {
    return null;
  }
}

test("HttpBridge rejects unauthorized requests and serves authenticated writes", async () => {
  const vault = new MemoryVault();
  const bridge = new HttpBridge({
    port: 0,
    token: "test-token",
    vault,
  });

  const address = await bridge.start();

  try {
    const unauthorized = await fetch(`http://127.0.0.1:${address.port}/health`);
    assert.equal(unauthorized.status, 401);

    const headers = {
      Authorization: "Bearer test-token",
      "Content-Type": "text/markdown",
    };

    const write = await fetch(`http://127.0.0.1:${address.port}/vault/notes/example.md`, {
      method: "PUT",
      headers,
      body: "Hello",
    });
    assert.equal(write.status, 200);

    const append = await fetch(`http://127.0.0.1:${address.port}/append`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
        "Idempotency-Key": "test-append-key",
      },
      body: JSON.stringify({ path: "notes/example.md", content: " World" }),
    });
    assert.equal(append.status, 200);

    const duplicateAppend = await fetch(`http://127.0.0.1:${address.port}/append`, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": "test-append-key",
      },
      body: JSON.stringify({ path: "notes/example.md", content: " World" }),
    });
    assert.equal(duplicateAppend.status, 200);
    assert.equal((await duplicateAppend.json()).duplicate, true);

    const conflictingAppend = await fetch(`http://127.0.0.1:${address.port}/append`, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        "Idempotency-Key": "test-append-key",
      },
      body: JSON.stringify({ path: "notes/example.md", content: " Different" }),
    });
    assert.equal(conflictingAppend.status, 409);

    const read = await fetch(`http://127.0.0.1:${address.port}/vault/notes/example.md`, {
      headers: { Authorization: "Bearer test-token" },
    });
    assert.equal(read.status, 200);
    assert.equal(await read.text(), "Hello World");
    const hiddenWrite = await fetch(
      `http://127.0.0.1:${address.port}/vault/.obsidian/plugins/a2rg/data.json`,
      {
        method: "PUT",
        headers,
        body: "{}",
      },
    );
    assert.equal(hiddenWrite.status, 400);

    const extensionWrite = await fetch(
      `http://127.0.0.1:${address.port}/vault/notes/example.json`,
      {
        method: "PUT",
        headers,
        body: "{}",
      },
    );
    assert.equal(extensionWrite.status, 400);

    const absoluteWrite = await fetch(
      `http://127.0.0.1:${address.port}/vault//tmp/example.md`,
      {
        method: "PUT",
        headers,
        body: "no",
      },
    );
    assert.equal(absoluteWrite.status, 400);

    const graph = await fetch(
      `http://127.0.0.1:${address.port}/graph?path=notes/example.md&direction=outgoing&depth=1&limit=20`,
      { headers },
    );
    assert.equal(graph.status, 200);
    assert.deepEqual(await graph.json(), []);
  } finally {
    await bridge.stop();
  }
});

test("HttpBridge exposes the registered tools through Streamable HTTP MCP", async () => {
  const vault = new MemoryVault();
  const bridge = new HttpBridge({
    port: 0,
    token: "test-token",
    vault,
  });

  const address = await bridge.start();
  const headers = {
    Authorization: "Bearer test-token",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };

  try {
    const initialize = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: {
            name: "plugin-test",
            version: "1.0.16",
          },
        },
      }),
    });
    assert.equal(initialize.status, 200);
    assert.match(await initialize.text(), /"serverInfo"[\s\S]*"name":"@a2rg\/obsidian-mcp"/);

    const tools = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }),
    });
    assert.equal(tools.status, 200);
    const toolText = await tools.text();
    assert.match(toolText, /get_file/);
    assert.match(toolText, /get_active_file/);

    const write = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "write_file",
          arguments: {
            path: "notes/mcp-http.md",
            content: "Hello MCP HTTP",
          },
        },
      }),
    });
    assert.equal(write.status, 200);
    assert.match(await write.text(), /File saved/);

    const read = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "get_file",
          arguments: {
            path: "notes/mcp-http.md",
          },
        },
      }),
    });
    assert.equal(read.status, 200);
    assert.match(await read.text(), /Hello MCP HTTP/);

    const callTool = async (name: string, args: Record<string, string>) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      return response.text();
    };
    const path = "notes/mcp-http.md";
    const destination = "archive/renamed.md";
    assert.match(await callTool("create_folder", { path: "archive" }), /Folder available/);
    assert.ok(vault.folders.has("archive"));
    assert.match(await callTool("move_file", { path, destination }), /File moved/);
    assert.equal(await vault.readFile(path), null);
    assert.equal(await vault.readFile(destination), "Hello MCP HTTP");

    const api = new ApiClient(`http://127.0.0.1:${address.port}`, "test-token", 1000, "", true);
    assert.ok((await api.createFolder("notes")).ok);
    assert.ok(vault.folders.has("notes"));
    assert.ok((await api.moveFile(destination, path)).ok);
    await vault.writeFile(destination, "Existing");
    assert.equal((await api.moveFile(path, destination)).ok, false);
    assert.equal(await vault.readFile(destination), "Existing");
    assert.equal(await vault.readFile(path), "Hello MCP HTTP");

    const properties = { done: false, priority: 2 };
    assert.match(await callTool("update_frontmatter", { path, properties }), /priority/);
    assert.deepEqual((await api.getFrontmatter({ path })).data, properties);
    const filters = { folder: "notes", tags: ["work"], properties: { done: false } };
    assert.deepEqual((await api.searchNotes(filters)).data, [path]);
    assert.match(await callTool("search_notes", filters), /mcp-http/);
    assert.deepEqual((await api.updateFrontmatter({ path, remove: ["priority"] })).data, { done: false });
    assert.match(await callTool("get_frontmatter", { path }), /done/);
    assert.match(await callTool("update_frontmatter", { path }), /Provide properties/);

    const edit = { path, search: "Hello", replacement: "Welcome" };
    assert.match(await callTool("replace_text", edit), /previewToken/);
    const preview = (await api.replaceText(edit)).data!;
    assert.equal(preview.count, 1);
    assert.equal(await vault.readFile(path), "Hello MCP HTTP");
    const apply = { ...edit, previewToken: preview.previewToken };
    assert.ok((await api.replaceText(apply)).data?.applied);
    assert.equal(await vault.readFile(path), "Welcome MCP HTTP");
    assert.equal((await api.replaceText(apply)).ok, false);

    assert.match(await callTool("get_vault_structure", {}), /renamed.md/);
    const linkArgs = { source: path, target: destination };
    assert.match(await callTool("create_link", linkArgs), /renamed/);
    assert.equal((await api.createLink(linkArgs)).data?.created, false);
    assert.match(await callTool("find_broken_links", { path }), /Missing/);
    assert.deepEqual((await api.findBrokenLinks({ path })).data, [
      { source: path, target: "Missing", count: 2 },
    ]);

    const missing = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "delete_file", arguments: { path: "missing.md" } },
      }),
    });
    assert.match(await missing.text(), /File not found/);
  } finally {
    await bridge.stop();
  }
});

test("Persistent TLS material restores only matching certificate and key", async () => {
  const first = await generateLocalTlsCertificate();
  const restored = restoreLocalTlsMaterial(
    first.certificate,
    first.privateKey,
    first.fingerprint,
  );
  assert.equal(restored?.certificate, first.certificate);
  assert.equal(restored?.privateKey, first.privateKey);

  const second = await generateLocalTlsCertificate();
  assert.equal(
    restoreLocalTlsMaterial(
      first.certificate,
      second.privateKey,
      first.fingerprint,
    ),
    null,
  );
});

test("HttpBridge serves HTTPS and ApiClient verifies the generated certificate", async () => {
  const tls = await generateLocalTlsCertificate();
  assert.match(tls.certificate, /BEGIN CERTIFICATE/);
  assert.match(tls.privateKey, /BEGIN (EC )?PRIVATE KEY/);
  const vault = new MemoryVault();
  const bridge = new HttpBridge({
    port: 0,
    token: "test-token",
    vault,
    tls: {
      certificate: tls.certificate,
      privateKey: tls.privateKey,
    },
  });

  const address = await bridge.start();

  try {
    const api = new ApiClient(
      `https://127.0.0.1:${address.port}`,
      "test-token",
      3000,
      tls.certificate,
    );

    assert.equal(await api.isAvailable(), true);

    const untrustedApi = new ApiClient(
      `https://127.0.0.1:${address.port}`,
      "test-token",
      3000,
      "",
    );
    assert.equal(await untrustedApi.isAvailable(), false);
  } finally {
    await bridge.stop();
  }
});

test("Replacement previews track lines, bound samples and reject stale edits", () => {
  const args = { path: "Plan.md", search: "a\nb", replacement: "" };
  const content = "a\nb\n".repeat(22);
  const preview = planReplacement(content, args);
  assert.equal(preview.count, 22);
  assert.equal(preview.matches.length, 20);
  assert.equal(preview.matches[1].line, 3);
  assert.ok(preview.previewToken);
  const apply = { ...args, previewToken: preview.previewToken };
  assert.throws(() => planReplacement(content + "changed", apply), /Preview again/);
  assert.throws(() => planReplacement(content, { ...apply, replacement: "new" }), /Preview again/);
  assert.equal(planReplacement("", args).previewToken, undefined);
});
