# opsdraw-mcp

An [MCP](https://modelcontextprotocol.io) server that lets AI assistants create and edit
OpsDraw architecture diagrams and import infrastructure code (Terraform HCL, Terraform plan and
state JSON, Kubernetes, CloudFormation and more) into them.

Diagrams are plain Mermaid `architecture-beta` files (`.mmd` / `.mermaid`), so they render on
GitHub and GitLab as-is. Canvas positions are kept in `%% @pos <id> x y [w h]` comment lines, and
edge routes from `auto_layout` in `%% @route <from> <to> x,y x,y ...` lines (absolute bend points),
and colors in `%% @style <id> fill=<c> stroke=<c> color=<c>` lines (`c` is `#rgb`, `#rrggbb` or
blue, green, orange, red, purple, gray, teal, yellow), which Mermaid ignores. If the OpsDraw app has a file open, it live-reloads the changes the server
writes.

## Install

### Claude Code

```sh
claude mcp add opsdraw -- npx -y opsdraw-mcp
```

The server works inside the directory Claude Code was started in. To pin it to another folder:

```sh
claude mcp add opsdraw --env OPSDRAW_ROOT=/path/to/repo -- npx -y opsdraw-mcp
```

### Claude Code plugin (server + skill)

The plugin installs the server together with the `architecture-diagram` skill, which teaches
Claude the workflow: model, build with `layout: false`, one `auto_layout`, `validate`, and how to
keep hand-made positions and merge re-imports.

```sh
claude plugin marketplace add eran132/opsdraw
claude plugin install opsdraw@opsdraw
```

The skill alone is in [skills/architecture-diagram/SKILL.md](skills/architecture-diagram/SKILL.md)
(also shipped in the npm package) and works with any agent that reads
[Agent Skills](https://agentskills.io).

### Claude Desktop (or any MCP client using a JSON config)

```json
{
  "mcpServers": {
    "opsdraw": {
      "command": "npx",
      "args": ["-y", "opsdraw-mcp"],
      "env": { "OPSDRAW_ROOT": "/path/to/your/repo" }
    }
  }
}
```

Set `OPSDRAW_ROOT` for Claude Desktop, whose working directory is not your project.

### Cursor

Add the same entry to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in the project):

```json
{
  "mcpServers": {
    "opsdraw": {
      "command": "npx",
      "args": ["-y", "opsdraw-mcp"],
      "env": { "OPSDRAW_ROOT": "/path/to/your/repo" }
    }
  }
}
```

### VS Code

VS Code reads `.vscode/mcp.json` in the workspace, with a `servers` key instead of `mcpServers`:

```json
{
  "servers": {
    "opsdraw": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "opsdraw-mcp"],
      "env": { "OPSDRAW_ROOT": "${workspaceFolder}" }
    }
  }
}
```

### Windsurf

Add the entry to `~/.codeium/windsurf/mcp_config.json`:

```json
{
  "mcpServers": {
    "opsdraw": {
      "command": "npx",
      "args": ["-y", "opsdraw-mcp"],
      "env": { "OPSDRAW_ROOT": "/path/to/your/repo" }
    }
  }
}
```

## Security

Every path is resolved against `OPSDRAW_ROOT` (or the working directory when it is unset), and
paths that leave that root, including through `..`, other drives or symlinks, are rejected.
Diagram tools only read and write `.mmd` / `.mermaid` files; the importers only read files with
infrastructure-code extensions (`.tf`, `.yaml`, `.json`, `.tfstate`, ...) and skip symlinks and
hidden directories.

## Tools

| Tool               | What it does                                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `describe_format`  | Explain the diagram file format (Mermaid `architecture-beta` plus the `%% @pos`, `%% @route` and `%% @style` lines).                                                              |
| `create_diagram`   | Create an empty diagram (parent directories are created; `overwrite` to replace).                                                                                                 |
| `read_diagram`     | Return the Mermaid text plus a JSON summary of nodes (with `style` colors where set) and edges.                                                                                   |
| `write_diagram`    | Replace a diagram with Mermaid text. Flowcharts are converted. Invalid text is not written; errors come back with line numbers.                                                   |
| `add_service`      | Add a service (`id` derived from `label` when omitted; optional `icon`, `parent`).                                                                                                |
| `add_group`        | Add a group, optionally nested in another group.                                                                                                                                  |
| `add_junction`     | Add a junction for splitting or merging edges.                                                                                                                                    |
| `connect`          | Add an edge (`arrow`: none, forward, back, both; sides picked from positions).                                                                                                    |
| `disconnect`       | Remove the edges between two nodes.                                                                                                                                               |
| `update_node`      | Change label, icon, parent (`null` to un-nest), colors (`style`, see below) or id (`newId`, references updated).                                                                  |
| `remove`           | Remove a node and its edges; removing a group removes its contents.                                                                                                               |
| `auto_layout`      | Re-lay out the whole diagram with ELK (`RIGHT` or `DOWN`).                                                                                                                        |
| `import_terraform` | Turn a `.tf` file or directory (optionally `recursive`) into a diagram; merges into an existing output (see below).                                                               |
| `import_iac`       | Same for Terraform (HCL, plus `terraform show -json` plan/state output and `.tfstate`), CloudFormation, Kubernetes, Compose, cluster configs, Ansible inventories and Nomad jobs. |
| `list_icons`       | Search the curated catalog, Mermaid built-ins and all Lucide icons (`lucide:<name>`).                                                                                             |
| `validate`         | Check a file or Mermaid text without writing anything: parse `errors` plus lint `issues` (see below).                                                                             |

### Colors

`update_node` takes a `style` object with any of `fill` (background), `stroke` (border) and
`color` (label text). Each is a `#rgb` / `#rrggbb` hex or one of the palette names `blue`,
`green`, `orange`, `red`, `purple`, `gray`, `teal`, `yellow`; palette names follow the app's
light and dark themes. Keys you leave out are kept, `null` clears one key, and `style: null`
removes every color. Services and groups can be colored, junctions cannot. The app's color
swatches set `fill` and `stroke` to the same palette name. `read_diagram` reports the colors as
`style` on each node that has them.

### Layout

Tools that add nodes (`add_*`, `write_diagram`, and `update_node` when it moves a node to another
group) take `layout` (default `true`). When at least one node has no stored position, the whole
diagram is auto-laid out, which replaces existing positions. When every node is already placed,
nothing moves. Pass `layout: false` to keep hand-placed positions; the new node is written without
a position until you call `auto_layout` or place it in the app.

### Icons

Use Mermaid built-ins (`cloud`, `database`, `disk`, `internet`, `server`) or `lucide:<name>`.
Vendor packs (`aws:`, `azure:`, `gcp:`, ...) are not bundled. Users import them in the OpsDraw
app, and diagrams can reference them by prefix once they have.

`add_service`, `add_group` and `update_node` reject icons they know are wrong: a bare name that is
not a Mermaid built-in, or a `lucide:` name that doesn't exist. The error suggests replacements
(`did you mean lucide:server, server?`). Any other prefix is accepted as-is, since vendor packs
live in the user's app.

### Re-importing

`import_iac` and `import_terraform` merge into an output file that already exists instead of
failing: positions, group sizes and edge sides of nodes that are still there are kept, and only
new nodes are laid out (the same merge as `opsdraw import` in the CLI). The result lists the
`added`, `removed` and `changed` node ids and `addedEdges` / `removedEdges`. Pass
`overwrite: true` to replace the file with a fresh layout instead. An existing output with parse
errors is never merged into; fix it or pass `overwrite: true`.

### Diffs and lint

Mutating tools (`add_*`, `connect`, `disconnect`, `update_node`, `remove`, and `write_diagram`
when the file existed) return a compact `diff` with the non-empty lists among `added`, `removed`,
`changed` (node ids) and `addedEdges`, `removedEdges`, `changedEdges` (`from->to`).

`validate` returns lint `issues` next to parse `errors`, each
`{ severity, code, message, nodeId?, line? }`:

| Code             | Severity | Meaning                                                                                     |
| ---------------- | -------- | ------------------------------------------------------------------------------------------- |
| `port-conflict`  | warning  | More than one edge uses the same side of a node; Mermaid allows one per side.               |
| `multi-hop-edge` | warning  | Edge spanning 2+ steps of the grid GitHub's Mermaid builds from edge sides; add a junction. |
| `unknown-icon`   | warning  | Built-in or `lucide:` icon that doesn't exist, with suggestions.                            |
| `unknown-z`      | warning  | A `%% @z` (isometric tier) line for a node that doesn't exist.                              |
| `github-icons`   | info     | Nodes whose icons GitHub/GitLab can't draw (any `prefix:` icon); export an SVG.             |
| `empty-group`    | info     | A group with nothing inside.                                                                |
| `isolated-node`  | info     | A service with no edges, in a diagram that has at least three edges.                        |

## Development

```sh
npm run build -w opsdraw-mcp   # bundles to dist/index.js
npm test -w opsdraw-mcp
```

### Publishing

`package.json`, `server.json` and `.claude-plugin/plugin.json` carry the same version (a test
checks). To release: bump it in all three, commit, and push a tag `mcp-v<version>`. The
`Publish MCP server` workflow then publishes to npm with provenance (through npm trusted
publishing, so no token lives in the repository) and lists the version in the
[MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.eran132/opsdraw`. Run the
workflow by hand with "dry run" to check everything without publishing.

## License

Apache-2.0
