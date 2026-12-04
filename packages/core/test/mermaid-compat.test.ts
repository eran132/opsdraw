import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@mermaid-js/parser';
import { describe, expect, it } from 'vitest';
import {
  asGitHubRenders,
  autoLayout,
  emptyDiagram,
  importIac,
  makeId,
  parseArchitecture,
  parseFlowchart,
  serializeArchitecture,
  type Diagram,
} from '../src';

/**
 * Everything OpsDraw writes must be accepted by Mermaid itself, so files render on GitHub, GitLab
 * and docs sites. These tests run Mermaid's own grammar over our output.
 */

async function mermaidAccepts(text: string): Promise<string | null> {
  try {
    await parse('architecture', text);
    return null;
  } catch (e) {
    return String((e as Error).message);
  }
}

async function expectMermaidAccepts(d: Diagram) {
  const text = serializeArchitecture(d);
  expect(await mermaidAccepts(text), text).toBeNull();
  expect(parseArchitecture(text).errors).toEqual([]);
}

const TRICKY_NAMES = [
  'Router',
  'Backend',
  'LB',
  'T',
  'Load Balancer',
  'API-Gateway',
  'TaskRole',
  'RDSInstance',
  '9lives',
  'שרת ראשי',
  'خادم',
  '数据库',
  'web app!',
  '__init__',
  'x.y.z',
];

describe('Mermaid accepts what OpsDraw writes', () => {
  it('generated ids, for any input name', async () => {
    const d = emptyDiagram();
    for (const name of TRICKY_NAMES) {
      const id = makeId(
        name,
        d.nodes.map((n) => n.id),
      );
      d.nodes.push({ id, kind: 'service', icon: 'server', label: name });
    }
    await expectMermaidAccepts(d);
  });

  it('labels with punctuation, quotes, brackets, RTL and CJK text', async () => {
    const labels = [
      'GET /api, v2',
      'a "quoted" (name)',
      'brackets [inside]',
      'a{b}|c<d>',
      '10.0.0.1:443',
      'שרת ראשי',
      'خادم الويب',
      '数据库',
      'emoji 🚀',
      'multi\nline',
    ];
    const d = emptyDiagram();
    d.nodes.push({ id: 'g', kind: 'group', icon: 'cloud', label: 'Group: prod [eu]' });
    labels.forEach((label, i) =>
      d.nodes.push({ id: `n${i}`, kind: 'service', icon: 'lucide:server', label, parent: 'g' }),
    );
    labels.slice(1).forEach((label, i) =>
      d.edges.push({
        from: 'n0',
        to: `n${i + 1}`,
        fromSide: 'R',
        toSide: 'L',
        arrowEnd: true,
        label,
      }),
    );
    d.title = 'Prod: EU [v2]';
    await expectMermaidAccepts(d);
  });

  it('every edge form, groups, junctions and positions', async () => {
    const { diagram } = parseArchitecture(`architecture-beta
  group outer(cloud)[Outer]
  group inner(lucide:network)[Inner] in outer
  service a(server)[A] in inner
  service b(database)[B] in inner
  service c(disk)[C]
  junction j in outer
  a:R -- L:b
  a:B --> T:j
  j:R <-- L:c
  a{group}:L <--> R:c
  b:R -[sql]-> L:c
`);
    await expectMermaidAccepts(await autoLayout(diagram));
  });

  it('flowchart conversions', async () => {
    const { diagram } = parseFlowchart(`flowchart LR
  User((User)) --> LB[Load balancer]
  subgraph Backend [Back end]
    API[API] -->|SQL| DB[(Postgres)]
  end
  LB --> API
`);
    // Flowchart ids such as LB are kept as written, so the converter must make them safe.
    await expectMermaidAccepts(diagram);
  });

  it('infrastructure imports in every format', async () => {
    const { diagram } = importIac([
      {
        path: 'main.tf',
        content: `
          resource "aws_vpc" "Main" {}
          resource "aws_subnet" "Private" { vpc_id = aws_vpc.Main.id }
          resource "aws_instance" "Backend" { subnet_id = aws_subnet.Private.id }
          resource "proxmox_vm_qemu" "Runner" { target_node = "PVE1" network { bridge = "vmbr0" } }
        `,
      },
      {
        path: 'stack.yaml',
        content: `AWSTemplateFormatVersion: '2010-09-09'
Resources:
  LoadBalancer:
    Type: AWS::ElasticLoadBalancingV2::LoadBalancer
  TaskRole:
    Type: AWS::IAM::Role
  Bucket:
    Type: AWS::S3::Bucket
    Properties:
      Tags: [{ Key: lb, Value: !Ref LoadBalancer }]
`,
      },
      {
        path: 'k8s.yaml',
        content: `apiVersion: apps/v1
kind: Deployment
metadata: { name: Router }
spec:
  selector: { matchLabels: { app: r } }
  template: { metadata: { labels: { app: r } }, spec: { containers: [{ name: r, image: r }] } }
`,
      },
      { path: 'compose.yml', content: 'services:\n  Redis:\n    image: redis:7\n' },
    ]);
    await expectMermaidAccepts(await autoLayout(diagram));
  });
});

describe('the app templates render in stock Mermaid', () => {
  const dir = fileURLToPath(new URL('../../app/src/templates/', import.meta.url));
  const templates = readdirSync(dir).filter((f) => f.endsWith('.mmd'));

  it('there are templates to check', () => expect(templates.length).toBeGreaterThan(0));

  it.each(templates)('%s', async (file) => {
    const text = readFileSync(path.join(dir, file), 'utf8');
    expect(await mermaidAccepts(text)).toBeNull();
  });
});

describe('the OpsDraw parser rejects what Mermaid rejects', () => {
  // mermaid-js/mermaid#7022: `service TH(disk)` fails, `service tH(disk)` is fine.
  it.each(['TH', 'Lb', 'T1', 'Backend', 'Router'])('id %s', async (id) => {
    const text = `architecture-beta\n  service ${id}(server)[X]\n`;
    expect(await mermaidAccepts(text)).not.toBeNull();
    expect(parseArchitecture(text).errors[0]?.message).toMatch(/uppercase T, B, L or R/);
  });

  it('but accepts the same ids in lowercase (#7022)', async () => {
    const text = 'architecture-beta\n  service tH(disk)[X]\n';
    expect(await mermaidAccepts(text)).toBeNull();
    expect(parseArchitecture(text).errors).toEqual([]);
  });

  it('icon names with dots', async () => {
    const text = 'architecture-beta\n  service n(a.b:c)[N]\n';
    expect(await mermaidAccepts(text)).not.toBeNull();
    expect(parseArchitecture(text).errors[0]?.message).toMatch(/Invalid icon/);
  });
});

describe('asGitHubRenders', () => {
  // mermaid-js/mermaid#6848: icon packs don't load on GitHub, so these draw as placeholders.
  const issue6848 = `architecture-beta
    group rg(azure:resource-groups)[Resource Group]
    service storage(azure:storage-accounts)[Storage Account] in rg
`;

  it('stays fast on a long line that is not a declaration', () => {
    const line = `service ${'A'.repeat(100_000)}`;
    const start = performance.now();
    expect(asGitHubRenders(line)).toEqual({ text: line, replaced: [] });
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('swaps pack icons for the placeholder GitHub draws (#6848)', async () => {
    const { text, replaced } = asGitHubRenders(issue6848);
    expect(replaced).toEqual([
      { id: 'rg', icon: 'azure:resource-groups' },
      { id: 'storage', icon: 'azure:storage-accounts' },
    ]);
    expect(text).toBe(`architecture-beta
    group rg(unknown)[Resource Group]
    service storage(unknown)[Storage Account] in rg
`);
    expect(await mermaidAccepts(text)).toBeNull();
  });

  it('keeps built-ins, junctions, edges, comments and layout lines as they are', () => {
    const src = [
      '---',
      'title: service x(lucide:cpu)',
      '---',
      'architecture-beta',
      '  %% service y(lucide:cpu)[Y]',
      '  group g(cloud)[G]',
      '  service a(lucide:server)[A] in g',
      '  service b (database) [B]',
      '  service c[No icon]',
      '  service d(unknown)[D]',
      '  junction j',
      '  a:R --> L:b',
      '  %% @pos a 10 20',
      '',
    ].join('\r\n');
    const { text, replaced } = asGitHubRenders(src);
    expect(replaced).toEqual([{ id: 'a', icon: 'lucide:server' }]);
    expect(text).toBe(src.replace('a(lucide:server)', 'a(unknown)'));
  });

  it('returns the text unchanged when GitHub can draw every icon', () => {
    const src = 'architecture-beta\n  service a(server)[A]\n';
    expect(asGitHubRenders(src)).toEqual({ text: src, replaced: [] });
  });
});
