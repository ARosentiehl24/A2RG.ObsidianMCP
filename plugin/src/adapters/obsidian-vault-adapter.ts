import { planReplacement } from "../services/note-replacement";
import type { Frontmatter, FrontmatterUpdate, NoteFilters, CreateLinkArgs, CreateLinkResult, FindBrokenLinksArgs, BrokenLink, ReplaceTextArgs, ReplaceTextResult } from "../../../src/tool-schemas.js";
import {
  App,
  getAllTags,
  getFrontMatterInfo,
  parseYaml,
  normalizePath,
  Plugin,
  TFile,
  TFolder,
} from "obsidian";
import {
  normalizeRelativePath,
  normalizeNoteRelativePath,
  VaultOperationError,
  VaultFileItem,
  VaultGraphNeighbor,
  VaultPort,
  VaultSearchMatch,
} from "../ports/vault-port";
import { ObsidianGraphService } from "../services/obsidian-graph-service";
import { ObsidianSearchService } from "../services/obsidian-search-service";

export class ObsidianVaultAdapter implements VaultPort {
  private readonly searchService: ObsidianSearchService;
  private readonly graphService: ObsidianGraphService;

  constructor(
    private readonly app: App,
    plugin: Plugin,
  ) {
    this.searchService = new ObsidianSearchService(app, plugin);
    this.graphService = new ObsidianGraphService(app, plugin);
  }

  startIndexing(): void {
    this.searchService.startIndexing();
  }

  async readFile(relativePath: string): Promise<string | null> {
    const path = normalizeNoteRelativePath(relativePath);
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    return file instanceof TFile
      ? this.app.vault.read(file)
      : null;
  }

  async writeFile(relativePath: string, content: string): Promise<boolean> {
    const path = normalizeNoteRelativePath(relativePath);
    await this.ensureParentFolders(path);

    const existing = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (existing instanceof TFolder) {
      throw new VaultOperationError(
        "folder_exists",
        "A folder exists at the requested path",
      );
    }

    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, content);
    } else {
      await this.app.vault.create(normalizePath(path), content);
    }

    this.searchService.clearResultCache();
    return true;
  }

  async appendFile(relativePath: string, content: string): Promise<boolean> {
    const path = normalizeNoteRelativePath(relativePath);
    await this.ensureParentFolders(path);

    const existing = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (existing instanceof TFolder) {
      throw new VaultOperationError(
        "folder_exists",
        "A folder exists at the requested path",
      );
    }

    if (existing instanceof TFile) {
      await this.app.vault.append(existing, content);
    } else {
      await this.app.vault.create(normalizePath(path), content);
    }

    this.searchService.clearResultCache();
    return true;
  }

  private markdownFile(path: string): TFile {
    const file = this.app.vault.getAbstractFileByPath(normalizeNoteRelativePath(path));
    if (!(file instanceof TFile) || file.extension.toLowerCase() !== "md") {
      throw new VaultOperationError("file_not_found", "Markdown note not found");
    }
    return file;
  }

  async getFrontmatter({ path }: { path: string }): Promise<Frontmatter> {
    const content = await this.app.vault.read(this.markdownFile(path));
    const info = getFrontMatterInfo(content);
    if (!info.exists) return {};
    const data: unknown = parseYaml(info.frontmatter) ?? {};
    if (!isFrontmatter(data)) {
      throw new Error("Expected a YAML mapping");
    }
    return data;
  }

  async updateFrontmatter({ path, properties, remove }: FrontmatterUpdate): Promise<Frontmatter> {
    const file = this.markdownFile(path);
    await this.app.fileManager.processFrontMatter(file, (data: Frontmatter) => {
      for (const key of remove ?? []) delete data[key];
      Object.assign(data, properties);
    });
    this.searchService.clearResultCache();
    return this.getFrontmatter({ path: file.path });
  }

  async createLink(args: CreateLinkArgs): Promise<CreateLinkResult> {
    const source = this.markdownFile(args.source);
    const target = this.markdownFile(args.target);
    if (source.path === target.path) throw new Error("Choose two different notes");
    const link = this.app.fileManager.generateMarkdownLink(target, source.path);
    const cache = this.app.metadataCache;
    if (cache.resolvedLinks[source.path]?.[target.path]) {
      return { created: false, link };
    }

    let created = false;
    await this.app.vault.process(source, content => {
      if (content.split(/\r?\n/).some(line => line.trim() === link)) return content;
      const newline = content.includes("\r\n") ? "\r\n" : "\n";
      const separator = content && !content.endsWith("\n") ? newline : "";
      created = true;
      return content + separator + link + newline;
    });
    if (created) this.searchService.clearResultCache();
    return { created, link };
  }

  async findBrokenLinks({ path, limit = 100 }: FindBrokenLinksArgs): Promise<BrokenLink[]> {
    const unresolved = this.app.metadataCache.unresolvedLinks;
    const sources = path ? [this.markdownFile(path).path] : Object.keys(unresolved).sort();
    const results: BrokenLink[] = [];
    for (const source of sources) {
      if (!source.endsWith(".md")) continue;
      for (const [target, count] of Object.entries(unresolved[source] ?? {})) {
        if (count < 1) continue;
        results.push({ source, target, count });
        if (results.length >= limit) return results;
      }
    }
    return results;
  }

  async replaceText(args: ReplaceTextArgs): Promise<ReplaceTextResult> {
    const file = this.markdownFile(args.path);
    if (!args.previewToken) {
      return planReplacement(await this.app.vault.read(file), args);
    }

    let result: ReplaceTextResult | undefined;
    await this.app.vault.process(file, content => {
      result = planReplacement(content, args);
      return content.replaceAll(args.search, () => args.replacement);
    });
    if (!result) throw new Error("Could not process the note");
    this.searchService.clearResultCache();
    return { ...result, applied: true };
  }

  async searchNotes({ folder, tags, properties, limit = 20 }: NoteFilters): Promise<string[]> {
    const prefix = folder ? normalizeRelativePath(folder) + "/" : "";
    const requiredTags = tags?.map(tag => tag.replace(/^#/, "").toLowerCase()) ?? [];
    const filters = Object.entries(properties ?? {});
    const results: string[] = [];
    const files = this.app.vault.getMarkdownFiles().filter(file => file.path.startsWith(prefix));
    files.sort((a, b) => a.path.localeCompare(b.path));
    for (const file of files) {
      const cache = this.app.metadataCache.getFileCache(file);
      if (requiredTags.length) {
        if (!cache) continue;
        const indexed = new Set(getAllTags(cache)?.map(tag => tag.slice(1).toLowerCase()));
        if (!requiredTags.every(tag => indexed.has(tag))) continue;
      }
      if (filters.length) {
        const data = cache?.frontmatter;
        if (!data || !filters.every(([key, value]) =>
          Object.prototype.hasOwnProperty.call(data, key) && JSON.stringify(data[key]) === JSON.stringify(value))) continue;
      }
      results.push(file.path);
      if (results.length >= limit) break;
    }
    return results;
  }

  async createFolder(path: string): Promise<void> {
    await this.ensureParentFolders(normalizeRelativePath(path) + "/");
  }

  async moveFile(path: string, destination: string): Promise<void> {
    const source = normalizePath(normalizeNoteRelativePath(path));
    const target = normalizePath(normalizeNoteRelativePath(destination));
    const file = this.app.vault.getAbstractFileByPath(source);
    if (!(file instanceof TFile)) {
      throw new VaultOperationError("file_not_found", "Source note not found");
    }
    if (this.app.vault.getAbstractFileByPath(target) || await this.app.vault.adapter.exists(target)) {
      throw new VaultOperationError("destination_exists", "Destination already exists");
    }
    const parent = target.slice(0, target.lastIndexOf("/") + 1);
    if (parent && !(this.app.vault.getAbstractFileByPath(parent.slice(0, -1)) instanceof TFolder)) {
      throw new VaultOperationError("directory_not_found", "Destination folder not found");
    }
    await this.app.fileManager.renameFile(file, target);
    this.searchService.clearResultCache();
  }

  async deleteFile(relativePath: string): Promise<boolean> {
    const path = normalizeNoteRelativePath(relativePath);
    const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (!(file instanceof TFile)) {
      return false;
    }

    await this.app.fileManager.trashFile(file);
    this.searchService.removeDocument(file.path);
    return true;
  }

  async listFiles(directory = ""): Promise<VaultFileItem[]> {
    const path = normalizeRelativePath(directory, true);
    const folder =
      path === ""
        ? this.app.vault.getRoot()
        : this.app.vault.getAbstractFileByPath(normalizePath(path));

    if (!(folder instanceof TFolder)) {
      throw new VaultOperationError(
        "directory_not_found",
        "Directory not found",
      );
    }

    return folder.children
      .filter((child) => !child.name.startsWith("."))
      .map((child) => {
        if (child instanceof TFile) {
          return {
            path: child.path,
            name: child.name,
            isDirectory: false,
            size: child.stat.size,
            mtime: child.stat.mtime,
          };
        }
        return {
          path: child.path,
          name: child.name,
          isDirectory: true,
        };
      });
  }

  async searchFiles(
    query: string,
    maxResults = 20,
  ): Promise<VaultSearchMatch[]> {
    return this.searchService.searchFiles(query, maxResults);
  }

  getGraphNeighbors(
    relativePath: string,
    direction: "incoming" | "outgoing" | "both" = "both",
    depth = 1,
    maxResults = 20,
  ): Promise<VaultGraphNeighbor[]> {
    return Promise.resolve(
      this.graphService.getNeighbors(
        relativePath,
        direction,
        depth,
        maxResults,
      ),
    );
  }

  async getActiveFile(): Promise<string | null> {
    const file = this.app.workspace.getActiveFile();
    return file instanceof TFile
      ? this.app.vault.read(file)
      : null;
  }

  async flushSearchCache(): Promise<void> {
    await this.searchService.flushSearchCache();
  }

  private async ensureParentFolders(relativePath: string): Promise<void> {
    const lastSlash = relativePath.lastIndexOf("/");
    if (lastSlash < 0) {
      return;
    }

    let current = "";
    for (const segment of relativePath.slice(0, lastSlash).split("/")) {
      current = current === "" ? segment : `${current}/${segment}`;
      const existing = this.app.vault.getAbstractFileByPath(
        normalizePath(current),
      );
      if (existing instanceof TFolder) {
        continue;
      }
      if (existing instanceof TFile) {
        throw new VaultOperationError(
          "cannot_create_folder",
          `Cannot create folder because a file exists at ${current}`,
        );
      }
      await this.app.vault.createFolder(normalizePath(current));
    }
  }
}

function isFrontmatter(value: unknown): value is Frontmatter {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
