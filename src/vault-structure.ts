import type { McpToolRouter } from "./mcp-tool-registry.js";
import type { VaultStructureArgs } from "./tool-schemas.js";

interface FolderTree {
  path: string;
  notes: string[];
  folders: FolderTree[];
  truncated?: boolean;
}

export async function getVaultStructure(
  router: Pick<McpToolRouter, "listFiles">,
  { directory = "", depth = 10, limit = 1000 }: VaultStructureArgs,
): Promise<FolderTree> {
  let remaining = limit;

  async function visit(path: string, levels: number): Promise<FolderTree> {
    const tree: FolderTree = { path, notes: [], folders: [] };
    const entries = (await router.listFiles(path))
      .filter(item => !item.name.startsWith(".") && (item.isDirectory || /\.md$/i.test(item.name)))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (remaining === 0) {
        tree.truncated = true;
        break;
      }
      remaining--;
      const child = entry.path.replace(/\\/g, "/");
      if (!entry.isDirectory) {
        tree.notes.push(child);
      } else if (levels === 1 || remaining === 0) {
        tree.folders.push({ path: child, notes: [], folders: [], truncated: true });
        tree.truncated = true;
      } else {
        const folder = await visit(child, levels - 1);
        tree.folders.push(folder);
        if (folder.truncated) tree.truncated = true;
      }
    }
    return tree;
  }

  return visit(directory, depth);
}
