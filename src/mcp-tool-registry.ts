import { getVaultStructure } from "./vault-structure.js";
import type { Frontmatter, FrontmatterUpdate, NoteFilters, CreateLinkArgs, CreateLinkResult, FindBrokenLinksArgs, BrokenLink, ReplaceTextArgs, ReplaceTextResult } from "./tool-schemas.js";
import { z } from "zod";
import {
  appendFileArgsSchema,
  moveFileArgsSchema,
  getFrontmatterArgsSchema,
  updateFrontmatterArgsSchema,
  createLinkArgsSchema,
  findBrokenLinksArgsSchema,
  replaceTextArgsSchema,
  searchNotesArgsSchema,
  createFolderArgsSchema,
  deleteFileArgsSchema,
  getActiveFileArgsSchema,
  getFileArgsSchema,
  getLinkedNotesArgsSchema,
  getVaultStructureArgsSchema,
  listFilesArgsSchema,
  searchVaultArgsSchema,
  writeFileArgsSchema,
} from "./tool-schemas.js";

function inputSchema(schema: z.ZodObject) {
  const { $schema, ...json } = z.toJSONSchema(schema, { target: "draft-7", io: "input" });
  return { ...json, type: "object" as const };
}

interface TextResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
  [key: string]: unknown;
}

type ToolHandler = (args: unknown) => Promise<TextResult>;

export interface McpToolRouter {
  getFile(path: string): Promise<{ content: string; source: "api" | "filesystem" | "obsidian" }>;
  writeFile(path: string, content: string): Promise<{ source: "api" | "filesystem" | "obsidian" }>;
  appendFile(path: string, content: string): Promise<{ source: "api" | "filesystem" | "obsidian" }>;
  moveFile(path: string, destination: string): Promise<void>;
  getFrontmatter(args: { path: string }): Promise<Frontmatter>;
  updateFrontmatter(args: FrontmatterUpdate): Promise<Frontmatter>;
  createLink(args: CreateLinkArgs): Promise<CreateLinkResult>;
  findBrokenLinks(args: FindBrokenLinksArgs): Promise<BrokenLink[]>;
  replaceText(args: ReplaceTextArgs): Promise<ReplaceTextResult>;
  searchNotes(args: NoteFilters): Promise<string[]>;
  createFolder(path: string): Promise<void>;
  deleteFile(path: string): Promise<{ source: "api" | "filesystem" | "obsidian" }>;
  listFiles(directory?: string): Promise<Array<{ path: string; name: string; isDirectory: boolean; size?: number; mtime?: number }>>;
  search(query: string, maxResults?: number): Promise<Array<{ path: string; matches: string[] }>>;
  getGraphNeighbors(path: string, direction?: "incoming" | "outgoing" | "both", depth?: number, maxResults?: number): Promise<Array<{ path: string; depth: number; linkCount: number; direction: "incoming" | "outgoing" }>>;
  getActiveFile(): Promise<{ content: string } | null>;
}

export class McpToolRegistry {
  private readonly tools = [
    {
      name: "get_file",
      description: "Read a Markdown file from the Obsidian vault.",
      inputSchema: inputSchema(getFileArgsSchema),
    },
    {
      name: "write_file",
      description: "Create or overwrite a Markdown file in the vault.",
      inputSchema: inputSchema(writeFileArgsSchema),
    },
    {
      name: "append_file",
      description: "Append content to a Markdown file in the vault.",
      inputSchema: inputSchema(appendFileArgsSchema),
    },
    {
      name: "move_file",
      description: "Move or rename a Markdown or text note through Obsidian without overwriting an existing file. The destination folder must exist.",
      inputSchema: inputSchema(moveFileArgsSchema),
    },
    {
      name: "get_frontmatter",
      description: "Read Markdown note properties as JSON. A note without frontmatter returns an empty object.",
      inputSchema: inputSchema(getFrontmatterArgsSchema),
    },
    {
      name: "update_frontmatter",
      description: "Set or remove selected YAML properties while preserving other properties and the note body.",
      inputSchema: inputSchema(updateFrontmatterArgsSchema),
    },
    {
      name: "create_link",
      description: "Append an internal link between two existing Markdown notes using Obsidian link preferences. Skip existing links.",
      inputSchema: inputSchema(createLinkArgsSchema),
    },
    {
      name: "find_broken_links",
      description: "List unresolved internal targets and occurrence counts for one note or the vault. Defaults to 100 results.",
      inputSchema: inputSchema(findBrokenLinksArgsSchema),
    },
    {
      name: "replace_text",
      description: "Preview all literal, case-sensitive matches in a Markdown note including YAML. Pass the preview token with identical arguments to apply all replacements. Shows up to 20 context samples.",
      inputSchema: inputSchema(replaceTextArgsSchema),
    },
    {
      name: "search_notes",
      description: "Find Markdown paths matching all tags, exact property values and a recursive folder filter. Returns up to 20 paths by default.",
      inputSchema: inputSchema(searchNotesArgsSchema),
    },
    {
      name: "create_folder",
      description: "Create a folder and missing parents through Obsidian. Existing folders are accepted.",
      inputSchema: inputSchema(createFolderArgsSchema),
    },
    {
      name: "delete_file",
      description: "Move a Markdown file to the trash using the Obsidian plugin.",
      inputSchema: inputSchema(deleteFileArgsSchema),
    },
    {
      name: "search_vault",
      description: "Search the vault for keywords or notes.",
      inputSchema: inputSchema(searchVaultArgsSchema),
    },
    {
      name: "get_linked_notes",
      description: "Find linked notes using the Obsidian link graph.",
      inputSchema: inputSchema(getLinkedNotesArgsSchema),
    },
    {
      name: "get_vault_structure",
      description: "Return a folder tree with vault-relative Markdown paths. Omit directory for the vault root. Truncated branches can be queried separately.",
      inputSchema: inputSchema(getVaultStructureArgsSchema),
    },
    {
      name: "list_files",
      description: "List files and folders in a vault directory.",
      inputSchema: inputSchema(listFilesArgsSchema),
    },
    {
      name: "get_active_file",
      description: "Read the active note in Obsidian.",
      inputSchema: inputSchema(getActiveFileArgsSchema),
    },
  ];

  private readonly handlers: Record<string, ToolHandler>;

  constructor(private readonly router: McpToolRouter) {
    this.handlers = {
      get_file: async (args) => {
        const { path } = getFileArgsSchema.parse(args);
        const result = await this.router.getFile(path);
        return this.text(result.content);
      },
      write_file: async (args) => {
        const { path, content } = writeFileArgsSchema.parse(args);
        const result = await this.router.writeFile(path, content);
        return this.text(`File saved via ${result.source}.`);
      },
      append_file: async (args) => {
        const { path, content } = appendFileArgsSchema.parse(args);
        const result = await this.router.appendFile(path, content);
        return this.text(`Content appended via ${result.source}.`);
      },
      move_file: async (args) => {
        const { path, destination } = moveFileArgsSchema.parse(args);
        await this.router.moveFile(path, destination);
        return this.text(`File moved to ${destination}.`);
      },
      get_frontmatter: async (args) => {
        const result = await this.router.getFrontmatter(getFrontmatterArgsSchema.parse(args));
        return this.text(JSON.stringify(result, null, 2));
      },
      update_frontmatter: async (args) => {
        const result = await this.router.updateFrontmatter(updateFrontmatterArgsSchema.parse(args));
        return this.text(JSON.stringify(result, null, 2));
      },
      create_link: async (args) => {
        const result = await this.router.createLink(createLinkArgsSchema.parse(args));
        return this.text(JSON.stringify(result, null, 2));
      },
      find_broken_links: async (args) => {
        const result = await this.router.findBrokenLinks(findBrokenLinksArgsSchema.parse(args ?? {}));
        return this.text(JSON.stringify(result, null, 2));
      },
      replace_text: async (args) => {
        const result = await this.router.replaceText(replaceTextArgsSchema.parse(args));
        return this.text(JSON.stringify(result, null, 2));
      },
      search_notes: async (args) => {
        const result = await this.router.searchNotes(searchNotesArgsSchema.parse(args));
        return this.text(JSON.stringify(result, null, 2));
      },
      create_folder: async (args) => {
        const { path } = createFolderArgsSchema.parse(args);
        await this.router.createFolder(path);
        return this.text(`Folder available at ${path}.`);
      },
      delete_file: async (args) => {
        const { path } = deleteFileArgsSchema.parse(args);
        const result = await this.router.deleteFile(path);
        return this.text(`File moved to trash via ${result.source}.`);
      },
      search_vault: async (args) => {
        const { query, limit = 20 } = searchVaultArgsSchema.parse(args);
        const matches = await this.router.search(query, limit);
        return this.text(JSON.stringify(matches, null, 2));
      },
      get_linked_notes: async (args) => {
        const {
          path,
          direction = "both",
          depth = 1,
          limit = 20,
        } = getLinkedNotesArgsSchema.parse(args);
        const neighbors = await this.router.getGraphNeighbors(
          path,
          direction,
          depth,
          limit,
        );
        return this.text(JSON.stringify(neighbors, null, 2));
      },
      get_vault_structure: async (args) => {
        const options = getVaultStructureArgsSchema.parse(args ?? {});
        const tree = await getVaultStructure(this.router, options);
        return this.text(JSON.stringify(tree));
      },
      list_files: async (args) => {
        const { directory = "" } = listFilesArgsSchema.parse(args);
        const files = await this.router.listFiles(directory);
        return this.text(JSON.stringify(files, null, 2));
      },
      get_active_file: async (args) => {
        getActiveFileArgsSchema.parse(args ?? {});
        const active = await this.router.getActiveFile();
        return this.text(
          active?.content
            ?? "No active file found or the Obsidian API is disconnected.",
        );
      },
    };
  }

  listTools(): typeof this.tools {
    return this.tools;
  }

  async callTool(name: string, args: unknown): Promise<TextResult> {
    const handler = this.handlers[name];
    if (!handler) {
      throw new Error(`Unknown tool: ${name}`);
    }
    return handler(args);
  }

  private text(text: string): TextResult {
    return {
      content: [{ type: "text", text }],
    };
  }
}
