# MCP Tools

The MCP server exposes seventeen tools through Streamable HTTP at `/mcp` and
through the optional stdio executable. Relative paths are vault-relative, not
absolute filesystem paths.

All tools return MCP text content. Search and list operations serialize JSON
inside that text content.

## `get_file`

Reads a Markdown or text file.

| Parameter | Type | Required | Description |
|---|---|---:|---|
| `path` | string | Yes | Vault-relative file path. |

```json
{"path":"00 - Inicio.md"}
```

The plugin bridge is preferred. The stdio executable may use
`OBSIDIAN_VAULT_PATH` when the bridge is unavailable.

## `write_file`

Creates or replaces a file.

| Parameter | Type | Required | Description |
|---|---|---:|---|
| `path` | string | Yes | Vault-relative file path. |
| `content` | string | Yes | Complete replacement content. |

```json
{
  "path":"01 - Inbox/New note.md",
  "content":"# New note\n"
}
```

The plugin creates missing folders while active. The stdio fallback also
creates parent directories.

## `append_file`

Adds text to the end of a file.

| Parameter | Type | Required | Description |
|---|---|---:|---|
| `path` | string | Yes | Vault-relative file path. |
| `content` | string | Yes | Text to append. |

If the file does not exist, it is created.

The plugin keeps append idempotency keys for five minutes. Reusing a key with
the same path and content does not append twice. A reused key with different
content is rejected.

## `create_folder`

Pass a vault-relative folder path in the required string argument `path`.
Missing parents are created automatically. Repeating the request succeeds if
the folder exists. A file blocking any folder in the path causes an error.

```json
{"name":"create_folder","arguments":{"path":"Archive/Projects"}}
```

## `move_file`

Move or rename a Markdown or text note. Both arguments are required strings.
Use the current vault-relative filename for `path` and the full new filename
for `destination`. Create the destination folder first. An occupied destination
or missing source causes an error.

```json
{"name":"move_file","arguments":{"path":"Inbox/Plan.md","destination":"Archive/Projects/Plan 2026.md"}}
```

Obsidian handles the move. Enable automatic internal link updates in Obsidian
to rewrite references when needed. Both tools require the running plugin.
For stdio, enable REST and set `OBSIDIAN_PREFER_REST` to `true`.

## `delete_file`

Sends a file to the trash through Obsidian.

| Parameter | Type | Required | Description |
|---|---|---:|---|
| `path` | string | Yes | Vault-relative file path. |

This operation is destructive. There is no MCP recycle bin or undo operation.
Delete only through an explicit user request or a confirmed workflow.

## `search_vault`

Searches note names and Markdown or text content.

| Parameter | Type | Required | Default | Description |
|---|---|---:|---:|---|
| `query` | string | Yes | - | Case-insensitive search text. |
| `limit` | number | No | `20` | Maximum result files. |

```json
{"query":"meeting","limit":50}
```

The plugin maintains an in-memory field-aware BM25 index for names, titles,
Markdown content, headings, tags, and frontmatter. It uses term frequencies
and document frequencies to rank files rather than returning only
insertion-order matches.

Field weights:

- Title/H1: `3.5`
- Headings: `2.5`
- Tags: `2`
- Frontmatter: `1.5`
- Filename and content retain separate BM25 scoring.

It keeps compact token trigrams for candidate discovery and accent-insensitive
matching. Search text is normalized with Unicode-compatible lowercase and
diacritic removal.

Plugin bridge results use BM25 ranking first and resolved incoming-link count
as a secondary tie-break signal. Stdio fallback uses the same BM25 ranking
without resolved Obsidian link metadata.

The plugin persists an index snapshot under:

```text
<Obsidian config directory>/plugins/mcp-vault-connector/cache/search-index-v4.json.gz
```

The snapshot stores document metadata and posting maps, not complete note
content or search-result payloads.

On startup, the search loads the snapshot first and reconciles changes in the
background. Cached candidates return immediately; searches not present in the
snapshot wait until reconciliation discovers candidates before returning.

For capacity validation, run:

```bash
npm run benchmark:search -- 1000
npm run benchmark:search -- 10000
npm run benchmark:search -- 100000
```

The benchmark measures initial indexing, cold and warm queries, incremental
indexing of 1000 documents, snapshot size, precision, recall, heap and RSS.

## `get_frontmatter`

Read the YAML properties of a Markdown note as JSON. A note without YAML
returns an empty object. All three metadata tools require the plugin.

```json
{"name":"get_frontmatter","arguments":{"path":"Tasks/Plan.md"}}
```

## `update_frontmatter`

Set top-level properties and optionally remove keys in one Obsidian edit.
Omitted keys and the note body are preserved. Arrays replace the entire old
value. Use `remove` to delete a key. A key cannot appear in both arguments.
Obsidian may reformat YAML.

```json
{"name":"update_frontmatter","arguments":{"path":"Tasks/Plan.md","properties":{"done":false,"tags":["work"]},"remove":["priority"]}}
```

## `create_link`

Append a link on its own line at the end of the source note. Both paths must
identify distinct, existing Markdown notes in the vault. Obsidian chooses the
link format according to the vault settings. The result includes `link` and
`created`. An indexed link to the target or an identical standalone link
returns `created: false`. This operation requires the plugin.

```json
{"name":"create_link","arguments":{"source":"Projects/Plan.md","target":"People/Alex.md"}}
```

## `find_broken_links`

Inspect one Markdown note or omit `path` to scan the vault. Each result
contains the source path, unresolved target and occurrence count. The limit
defaults to 100 source-target pairs and accepts 1–500. The plugin reads
Obsidian's metadata index, which may briefly lag behind edits. This checks
missing internal destinations only. External URLs and headings within existing
notes are outside the scan.

```json
{"name":"find_broken_links","arguments":{"path":"Projects/Plan.md","limit":50}}
```

## `replace_text`

Preview a literal, case-sensitive replacement in one Markdown note through the
plugin. The search includes YAML and code blocks. Use an empty replacement to
delete text. The first call leaves the note untouched.

```json
{"name":"replace_text","arguments":{"path":"Tasks/Plan.md","search":"Draft","replacement":"Final"}}
```

Review `count` and up to 20 individual before/after samples with one-based line
numbers. Samples show up to 200 characters of each matched and replacement
string. To apply all non-overlapping matches, repeat the arguments with the
returned `previewToken`. A changed note or changed arguments require a fresh
preview. No token is returned for zero matches or identical text.

## `search_notes`

Supply at least one filter. All filters must match. The folder includes
subfolders. Tags match case-insensitively with or without a leading hash,
including inline tags. Property values must match exactly, including type.
Results are sorted vault-relative paths. The default limit is 20 (1–100).
Obsidian's metadata index may briefly lag behind edits.

```json
{"name":"search_notes","arguments":{"folder":"Tasks","tags":["work"],"properties":{"done":false},"limit":10}}
```

## `get_linked_notes`

Returns notes connected through Obsidian's resolved internal-link graph.

| Parameter | Type | Required | Default | Description |
|---|---|---:|---:|---|
| `path` | string | Yes | - | Vault-relative source note. |
| `direction` | string | No | `both` | `incoming`, `outgoing`, or `both`. |
| `depth` | number | No | `1` | Graph depth from 1 to 3. |
| `limit` | number | No | `20` | Maximum result notes. |

```json
{
  "path":"Projects/Roadmap.md",
  "direction":"both",
  "depth":2,
  "limit":50
}
```

Filesystem fallback cannot provide resolved internal-link metadata and returns
a graph unavailable error.

## `get_vault_structure`

Return a nested tree of folders and Markdown notes using the same directory
access as `list_files`. Omit `directory` for the vault root. Each folder has
a vault-relative `path`, a `notes` array of vault-relative paths and a
`folders` array of child trees. Empty folders are included. Hidden entries
and attachments are excluded. Note contents are never read.

```json
{"name":"get_vault_structure","arguments":{"directory":"Projects","depth":3,"limit":250}}
```

Depth counts levels below the starting folder (1–50, default 10). The entry
limit counts notes and folders across the tree (1–5000, default 1000).
A `truncated` flag marks branches where traversal stopped and their ancestors.
Query a marked folder directly to explore deeper.

## `list_files`

Lists direct children of a vault directory.

| Parameter | Type | Required | Default | Description |
|---|---|---:|---:|---|
| `directory` | string | No | `""` | Vault-relative directory. |

```json
{"directory":"10 - Proyectos"}
```

The root directory is represented by an empty string.

Each item includes:

- `path`
- `name`
- `isDirectory`
- `size` for files
- `mtime` for stdio filesystem fallback items

## `get_active_file`

Returns the content of the currently active Obsidian file.

No parameters.

This tool has no filesystem fallback. It requires Obsidian, the plugin bridge,
and an open active Markdown file.

## Path rules

All path-taking tools reject:

- Empty paths.
- Absolute Unix or Windows paths.
- `/`, `\`, `.`, `..`, and empty segments.
- Traversal attempts such as `../secret.md`.
- Hidden path segments.
- Unsupported extensions where applicable.

Use vault-relative paths with forward-slash separators.

## Transport behavior

```text
Obsidian running
  -> authenticated plugin bridge
  -> tool operation

Obsidian closed or bridge unavailable
  -> optional stdio filesystem fallback
```

| Operation | Bridge unavailable |
|---|---|
| `get_file` | Read through `OBSIDIAN_VAULT_PATH`. |
| `search_vault` | Search the fallback BM25 index. |
| `get_vault_structure` | Traverse the configured filesystem vault. |
| `list_files` | List direct children from the filesystem. |
| `write_file` | Write to the filesystem unless REST status is ambiguous. |
| `append_file` | Append unless REST status is ambiguous or timed out. |
| `create_folder` | Plugin required. |
| `move_file` | Plugin required. |
| `delete_file` | Plugin required. |
| `create_link`, `find_broken_links` | Plugin required. |
| `replace_text`, `get_frontmatter`, `update_frontmatter`, `search_notes` | Plugin required. |
| `get_linked_notes` | Return a graph unavailable error. |
| `get_active_file` | No fallback. |

Ambiguous mutations do not retry through the filesystem. This prevents an
operation from being applied twice when a REST response may have been lost.

## HTTP/HTTPS versus npm stdio

The HTTP and HTTPS MCP transports belong to the running Obsidian plugin. They
do not read the vault filesystem directly and do not continue when Obsidian or
the plugin bridge is unavailable.

The npm/pnpm stdio executable is plugin-first and may use filesystem fallback:

```text
npx -y @a2rg/obsidian-mcp
  -> plugin REST/HTTPS
  -> if transport unavailable: local vault filesystem
```

It discovers the vault and plugin settings from Obsidian's app configuration and
the plugin `data.json`. It also accepts `OBSIDIAN_VAULT_PATH`,
`OBSIDIAN_API_URL`, `OBSIDIAN_API_KEY`, `OBSIDIAN_CA_CERT`, and CLI overrides.
