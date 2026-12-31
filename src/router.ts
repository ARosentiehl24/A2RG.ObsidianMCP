import type { Frontmatter, FrontmatterUpdate, NoteFilters, CreateLinkArgs, CreateLinkResult, FindBrokenLinksArgs, BrokenLink, ReplaceTextArgs, ReplaceTextResult } from "./tool-schemas.js";
import type { ApiResponse, GraphNeighbor } from "./api.js";
import type { McpVaultPort, RestApiPort } from "./ports.js";
import type { FileItem } from "./vault.js";

export class HybridRouter {
  private readonly api: RestApiPort;
  private readonly vault: McpVaultPort;
  private readonly preferRestApi: boolean;

  constructor(api: RestApiPort, vault: McpVaultPort, preferRestApi: boolean = true) {
    this.api = api;
    this.vault = vault;
    this.preferRestApi = preferRestApi;
  }

  async getFile(path: string): Promise<{ content: string; source: "api" | "filesystem" }> {
    if (this.preferRestApi) {
      const apiRes = await this.api.getFile(path);
      if (apiRes.ok && typeof apiRes.data === "string") {
        return { content: apiRes.data, source: "api" };
      }
      this.throwDefiniteApiError(apiRes);
      this.throwAmbiguousMutation(apiRes, "read");
    }

    const content = await this.vault.readFile(path);
    return { content, source: "filesystem" };
  }

  async writeFile(path: string, content: string): Promise<{ source: "api" | "filesystem" }> {
    if (this.preferRestApi) {
      const apiRes = await this.api.putFile(path, content);
      if (apiRes.ok) {
        return { source: "api" };
      }
      this.throwDefiniteApiError(apiRes);
      this.throwAmbiguousMutation(apiRes, "write");
    }

    await this.vault.writeFile(path, content);
    return { source: "filesystem" };
  }

  async appendFile(path: string, contentToAppend: string): Promise<{ source: "api" | "filesystem" }> {
    if (this.preferRestApi) {
      const apiRes = await this.api.appendFile(path, contentToAppend);
      if (apiRes.ok) {
        return { source: "api" };
      }
      this.throwDefiniteApiError(apiRes);
      this.throwAmbiguousMutation(apiRes, "append");
    }

    await this.vault.appendFile(path, contentToAppend);
    return { source: "filesystem" };
  }

  async moveFile(path: string, destination: string): Promise<void> {
    await this.runPluginOperation(() => this.api.moveFile(path, destination));
  }

  async getFrontmatter(args: { path: string }): Promise<Frontmatter> {
    return this.runPluginOperation(() => this.api.getFrontmatter(args));
  }

  async updateFrontmatter(args: FrontmatterUpdate): Promise<Frontmatter> {
    return this.runPluginOperation(() => this.api.updateFrontmatter(args));
  }

  async createLink(args: CreateLinkArgs): Promise<CreateLinkResult> {
    return this.runPluginOperation(() => this.api.createLink(args));
  }

  async findBrokenLinks(args: FindBrokenLinksArgs): Promise<BrokenLink[]> {
    return this.runPluginOperation(() => this.api.findBrokenLinks(args));
  }

  async replaceText(args: ReplaceTextArgs): Promise<ReplaceTextResult> {
    return this.runPluginOperation(() => this.api.replaceText(args));
  }

  async searchNotes(args: NoteFilters): Promise<string[]> {
    return this.runPluginOperation(() => this.api.searchNotes(args));
  }

  async createFolder(path: string): Promise<void> {
    await this.runPluginOperation(() => this.api.createFolder(path));
  }

  private async runPluginOperation<T>(request: () => Promise<ApiResponse<T>>): Promise<T> {
    if (!this.preferRestApi) {
      throw new Error("This operation requires the Obsidian plugin with REST enabled.");
    }
    const response = await request();
    if (!response.ok) {
      this.throwDefiniteApiError(response);
      throw new Error("Could not confirm the operation. Check the vault and the Obsidian plugin connection.");
    }
    return response.data as T;
  }

  async deleteFile(path: string): Promise<{ source: "api" | "filesystem" }> {
    if (this.preferRestApi) {
      const apiRes = await this.api.deleteFile(path);
      if (apiRes.ok) {
        return { source: "api" };
      }
      this.throwDefiniteApiError(apiRes);
      this.throwAmbiguousMutation(apiRes, "delete");
    }

    throw new Error("Moving files to the trash requires the Obsidian plugin.");
  }

  async listFiles(subDirectory: string = ""): Promise<FileItem[]> {
    if (this.preferRestApi) {
      const apiRes = await this.api.listFiles(subDirectory);
      if (apiRes.ok && Array.isArray(apiRes.data)) {
        return apiRes.data;
      }
      this.throwDefiniteApiError(apiRes);
    }
    return await this.vault.listFiles(subDirectory);
  }

  async search(query: string, maxResults?: number): Promise<{ path: string; matches: string[] }[]> {
    if (this.preferRestApi) {
      const apiRes = await this.api.search(query, maxResults);
      if (apiRes.ok && Array.isArray(apiRes.data)) {
        return apiRes.data;
      }
      this.throwDefiniteApiError(apiRes);
    }
    return await this.vault.searchFiles(query, maxResults);
  }

  async getGraphNeighbors(
    path: string,
    direction: "incoming" | "outgoing" | "both" = "both",
    depth: number = 1,
    maxResults: number = 20,
  ): Promise<GraphNeighbor[]> {
    if (this.preferRestApi) {
      const apiRes = await this.api.getGraphNeighbors(
        path,
        direction,
        depth,
        maxResults,
      );
      if (apiRes.ok && Array.isArray(apiRes.data)) {
        return apiRes.data;
      }
      this.throwDefiniteApiError(apiRes);
    }
    throw new Error("The Obsidian link graph is unavailable.");
  }

  async getActiveFile(): Promise<{ content: string } | null> {
    const apiRes = await this.api.getActiveFile();
    if (apiRes.ok && typeof apiRes.data === "string") {
      return { content: apiRes.data };
    }
    return null;
  }

  private throwDefiniteApiError(response: { status: number; error?: string }): void {
    if (response.status !== 0) {
      throw new Error(response.error || `REST request failed with status ${response.status}`);
    }
  }

  private throwAmbiguousMutation(
    response: { status: number; ambiguous?: boolean },
    operation: "read" | "write" | "append" | "delete",
  ): void {
    if (response.status === 0 && response.ambiguous) {
      throw new Error(
        `${operation[0]?.toUpperCase()}${operation.slice(1)} status is unknown after a REST transport failure; filesystem fallback was skipped`,
      );
    }
  }
}
