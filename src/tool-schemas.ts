import { z } from "zod";

export const getActiveFileArgsSchema = z.object({}).strict();

export const getFileArgsSchema = z.object({
  path: z.string().trim().min(1),
}).strict();

export const writeFileArgsSchema = z.object({
  path: z.string().trim().min(1),
  content: z.string(),
}).strict();

export const appendFileArgsSchema = z.object({
  path: z.string().trim().min(1),
  content: z.string(),
}).strict();

export const moveFileArgsSchema = z.object({
  path: z.string().trim().min(1).describe("Current vault-relative Markdown or text file path"),
  destination: z.string().trim().min(1).describe("New vault-relative path including the file extension"),
}).strict();

export const createFolderArgsSchema = z.object({
  path: z.string().trim().min(1).describe("Vault-relative folder path"),
}).strict();

export const deleteFileArgsSchema = z.object({
  path: z.string().trim().min(1),
}).strict();

export const searchVaultArgsSchema = z.object({
  query: z.string().trim().min(1),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

export const listFilesArgsSchema = z.object({
  directory: z.string().trim().optional(),
}).strict();

export const getLinkedNotesArgsSchema = z.object({
  path: z.string().trim().min(1),
  direction: z.enum(["incoming", "outgoing", "both"]).optional(),
  depth: z.number().int().min(1).max(3).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

const notePath = z.string().trim().regex(/\.md$/i, "Expected a Markdown note path");
const propertyName = z.string().min(1).refine(
  key => !["__proto__", "constructor", "prototype"].includes(key),
  "Reserved property name",
);
const properties = z.record(propertyName, z.unknown());

export const getFrontmatterArgsSchema = z.object({ path: notePath }).strict();

export const updateFrontmatterArgsSchema = z.object({
  path: notePath,
  properties: properties.describe("Top-level properties to set. Existing keys are replaced.").optional(),
  remove: z.array(propertyName).describe("Property names to delete").optional(),
}).strict().refine(args => Object.keys(args.properties ?? {}).length || args.remove?.length,
  "Provide properties to set or keys to remove")
  .refine(args => !args.remove?.some(key => Object.prototype.hasOwnProperty.call(args.properties ?? {}, key)),
    "Cannot set and remove the same property");

export const searchNotesArgsSchema = z.object({
  folder: z.string().trim().min(1).optional(),
  tags: z.array(z.string().trim().min(1)).optional(),
  properties: properties.optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict().refine(args => args.folder || args.tags?.length || Object.keys(args.properties ?? {}).length,
  "Provide a folder, tags, or properties");

export type FrontmatterUpdate = z.infer<typeof updateFrontmatterArgsSchema>;
export type NoteFilters = z.infer<typeof searchNotesArgsSchema>;
export type Frontmatter = Record<string, unknown>;

export const replaceTextArgsSchema = z.object({
  path: notePath,
  search: z.string().min(1).describe("Literal, case-sensitive text to find"),
  replacement: z.string().describe("Literal replacement, or an empty string to delete matches"),
  previewToken: z.string().regex(/^[a-f0-9]{64}$/).optional()
    .describe("Omit to preview. Supply the returned token to apply the same edit."),
}).strict();

export type ReplaceTextArgs = z.infer<typeof replaceTextArgsSchema>;
export interface ReplaceTextResult {
  path: string;
  applied: boolean;
  count: number;
  matches: Array<{ line: number; before: string; after: string }>;
  previewToken?: string;
}

export const createLinkArgsSchema = z.object({
  source: notePath.describe("Vault-relative Markdown note to append to"),
  target: notePath.describe("Existing vault-relative Markdown destination"),
}).strict().refine(args => args.source !== args.target, "Choose two different notes");

export const findBrokenLinksArgsSchema = z.object({
  path: notePath.describe("Source note to inspect. Omit to scan the vault.").optional(),
  limit: z.number().int().min(1).max(500).optional(),
}).strict();

export type CreateLinkArgs = z.infer<typeof createLinkArgsSchema>;
export type FindBrokenLinksArgs = z.infer<typeof findBrokenLinksArgsSchema>;
export interface CreateLinkResult {
  created: boolean;
  link: string;
}
export interface BrokenLink {
  source: string;
  target: string;
  count: number;
}

export const getVaultStructureArgsSchema = listFilesArgsSchema.extend({
  depth: z.number().int().min(1).max(50).optional()
    .describe("Levels to traverse from the starting folder, default 10"),
  limit: z.number().int().min(1).max(5000).optional()
    .describe("Maximum total folders and Markdown notes, default 1000"),
});

export type VaultStructureArgs = z.infer<typeof getVaultStructureArgsSchema>;
