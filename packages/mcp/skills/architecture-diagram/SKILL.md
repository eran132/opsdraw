---
name: architecture-diagram
description: Build, edit, lay out and validate architecture diagrams as Mermaid architecture-beta files with the OpsDraw MCP tools, or generate them from Terraform, Kubernetes, CloudFormation, Compose, Ansible and Nomad code. Use when asked to draw, diagram, document or visualize a system, service, network or cloud architecture, to keep a diagram in sync with infrastructure code, or to change an existing .mmd diagram.
license: Apache-2.0
metadata:
  author: eran132
  homepage: https://github.com/eran132/opsdraw/tree/main/packages/mcp
---

# Architecture diagrams with OpsDraw

OpsDraw diagrams are plain Mermaid `architecture-beta` files (`.mmd`), so they render on GitHub
and GitLab and live in git next to the code. Canvas positions, edge routes and colors are stored
in `%%` comment lines that Mermaid ignores. The OpsDraw MCP server (`opsdraw-mcp`) edits those
files; the OpsDraw app, if open on the file, reloads every change.

Prefer the tools over writing Mermaid text by hand: they validate ids, icons and parents, keep
positions, and return a structural diff after each change. Paths are relative to the server root
(`OPSDRAW_ROOT`, default: the working directory) and cannot leave it.

## Workflow: a new diagram

1. **Model first.** List the groups (boundaries: cloud account, VPC, cluster, namespace, bounded
   context), the services inside them, and the edges (who calls whom, with a short label such as
   `HTTPS`, `gRPC`, `SQL`, `events`). Aim for 8–30 services per diagram; split larger systems
   into one overview plus one diagram per subsystem.
2. `create_diagram` with a `title`.
3. `add_group` for each boundary (nest with `parent`), then `add_service` for each service with
   `parent` set. Pass `layout: false` on every `add_*` call while building, then run a single
   `auto_layout` at the end: it is faster and gives one coherent layout instead of many.
4. `connect` each edge. Leave `fromSide`/`toSide` unset; `auto_layout` picks sides so edges do
   not share a node side. Use `arrow: 'both'` for bidirectional traffic, `'none'` for plain
   association. Groups cannot be endpoints: connect a service inside the group with
   `fromGroup`/`toGroup: true` to draw the edge from the group boundary. When many services share
   one target (a bus, a shared database), `add_junction` and connect through it instead of
   drawing one edge each; `auto_layout` adds junctions itself where a node has more than four edges.
5. `auto_layout` with `direction: 'RIGHT'` for request flow (client → edge → services → data) or
   `'DOWN'` for layered stacks.
6. `validate` the file and fix what it reports (see below). Finish with `read_diagram` and show
   the user the Mermaid text or the file path.

## Icons

- `list_icons` with a query (`"message queue"`, `"k8s"`, `"firewall"`) returns refs. Use the
  `ref` value as the `icon` argument.
- Mermaid built-ins (`cloud`, `database`, `disk`, `internet`, `server`) render everywhere,
  including GitHub. `lucide:<name>` icons render in the OpsDraw app and its exports; `validate`
  flags them as icons GitHub cannot draw, which is fine when the diagram is for the app or for an
  exported image.
- Vendor packs (`aws:`, `azure:`, `gcp:`) are not bundled. Use them only when the user says they
  have imported the pack in the app; otherwise choose a generic icon.
- Unknown icons are rejected with suggestions; take one of them rather than inventing a name.

## Editing an existing diagram

- `read_diagram` first: the summary lists nodes (id, kind, label, icon, parent, style), edges,
  and `unpositioned` ids.
- Hand-placed positions are valuable. Pass `layout: false` to `add_*` and do not call
  `auto_layout` on a diagram someone arranged by hand unless asked; `auto_layout` replaces every
  stored position. Moving a node to another group (`update_node` with `parent`) drops its
  position, so lay it out afterwards or accept the re-layout.
- `update_node` renames with `newId` (edges and children follow), changes `label`, `icon`
  (`null` removes), `parent` (`null` un-nests) and `style`.
- `disconnect` removes every edge between two nodes; `remove` deletes a node, its edges and,
  for a group, everything inside it.
- To rewrite a diagram wholesale, `write_diagram` with the full text. A `flowchart` is accepted
  and converted (subgraphs become groups). Parse errors come back with line numbers and nothing is
  written.

## Colors

`update_node` with `style: { fill, stroke, color }` sets a node's background, border and label
color. Prefer palette names (`blue`, `green`, `orange`, `red`, `purple`, `gray`, `teal`,
`yellow`), which follow light/dark mode; hex (`#rgb`, `#rrggbb`) is accepted. Set `fill` and
`stroke` to the same name for the look the app's swatches give. Use color for meaning, not
decoration: one scheme per diagram, such as red = internet-facing, gray = managed service, green
= new in this change. Junctions cannot be styled.

## Diagrams from infrastructure code

- `import_iac` reads a file or directory (`recursive: true` for subdirectories) and detects each
  file: Terraform/OpenTofu source, `terraform show -json` plan or state output (`.json`,
  `.tfstate`; exact attribute values make references exact), CloudFormation, Kubernetes manifests
  (render Helm charts to files first), cluster configs, Docker Compose, Ansible inventories and
  Nomad jobs. Hosts, clusters and networks become nested groups; references become edges.
- Plumbing (IAM policies, attachments, ConfigMaps, rules) is hidden unless `includeAll: true`.
- Re-running the import on an existing output **merges**: surviving nodes keep their positions
  and edge sides, only new nodes are laid out, and the result lists added/removed/changed ids.
  Pass `overwrite: true` only to start from a fresh layout. This is how a diagram stays in sync
  with the code; the `opsdraw` CLI's `import --check` fails CI when it has drifted.
- `import_terraform` is the `.tf`/`.tofu`-only variant; prefer `import_iac`.

## Validate, then fix

`validate` returns parse errors and lint issues:

- `port-conflict` (two edges on one node side): run `auto_layout`, or set distinct
  `fromSide`/`toSide` when reconnecting.
- `multi-hop-edge` (GitHub's Mermaid would place the two ends more than one grid step apart):
  route the edge through an `add_junction`, or reconnect with sides that make the two nodes
  neighbours.
- unknown icon: use a suggested ref or `list_icons`.
- empty group: add its services or `remove` it.
- unconnected service: `connect` it or `remove` it; an island is usually a mistake.

Before handing over, make sure every service has a parent that reflects where it runs, labels
are short nouns (`Order API`, not `the order service that…`), ids are stable (`order_api`) so
later edits and imports can match them, and the diagram answers one question (request flow,
deployment, network, data) rather than all of them.

## When to write Mermaid by hand

Only when the tools cannot express something. Call `describe_format` first; it documents the
statements and the `%% @pos`, `%% @route` and `%% @style` comment lines. Then `write_diagram`
and `validate`.
