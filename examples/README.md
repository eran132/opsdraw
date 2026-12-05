# Examples

Three small diagrams that show what an OpsDraw file looks like: plain Mermaid `architecture-beta`
text that GitHub, GitLab and every other Mermaid renderer can draw, plus `%% @pos`, `%% @route`
and `%% @style` comment lines that store the canvas layout and colors (Mermaid ignores them).
Each one has an SVG export with a legend in [`docs/media`](../docs/media).

| File                                           | What it shows                                                                                                                                                                                                                                              | How it was made                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`aws-three-tier.mmd`](aws-three-tier.mmd)     | A three-tier web application in a cloud: a VPC with public and private subnets, a load balancer, two app servers, a database and a cache, an object store outside the VPC, monitoring and CI. Every edge is labelled.                                      | Written by hand with Mermaid built-in and `lucide:` icons, laid out with the core library (`parseArchitecture` → `autoLayout(d, 'RIGHT')` → `serializeArchitecture`) and then nudged by hand so the edge labels have room, colored with two `%% @style` palette lines, checked with `opsdraw validate --strict`. |
| [`terraform-import.mmd`](terraform-import.mmd) | A VPC, subnet, instance and database from Terraform next to a Kubernetes Deployment and Service, exactly as the importer draws them: the edge it derives from the Service's selector carries no label, and both Kubernetes objects keep their name, `api`. | Generated: `opsdraw import packages/cli/test/fixtures/infra --recursive -o examples/terraform-import.mmd --title "Imported from Terraform and Kubernetes"`. The same command with `--check` exits 0, so CI can catch drift; that is also why the file is left exactly as generated.                              |
| [`proxmox-homelab.mmd`](proxmox-homelab.mmd)   | An on-prem homelab: a firewall/router in front of a three-node Proxmox cluster whose hosts run a reverse proxy, DNS, home automation, a media server, a NAS with a ZFS pool and a backup server.                                                           | Written by hand, laid out, nudged and validated the same way as the AWS example.                                                                                                                                                                                                                                 |

[`imported/`](imported) has six more, generated from public sample projects (Docker's voting
app, Google's Online Boutique, the terraform-aws-modules EKS module and AWS CloudFormation
samples), with their sources and licenses.

## Opening them

- In the app: `npm run dev`, then **File › Open…** and pick a file from this folder. The hosted
  build at <https://eran132.github.io/opsdraw/> opens them the same way.
- From the command line: `node packages/cli/dist/index.js validate examples/*.mmd --strict` checks
  them, and `node packages/cli/dist/index.js export examples/<name>.mmd -o docs/media/<name>.svg --legend`
  regenerates an SVG (build the CLI first with `npm run build -w opsdraw`).
