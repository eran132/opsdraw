import { describe, expect, it } from 'vitest';
import {
  levenshtein,
  lintDiagram,
  parseArchitecture,
  stockMermaidGrid,
  suggestIcons,
} from '../src';

const parse = (src: string) => {
  const { diagram, errors } = parseArchitecture(src);
  expect(errors).toEqual([]);
  return diagram;
};

const codes = (issues: { code: string }[]) => issues.map((i) => i.code).sort();

describe('lintDiagram', () => {
  it('reports nothing for a clean diagram with built-in icons', () => {
    const d = parse(`architecture-beta
  group vpc(cloud)[VPC]
  service web(server)[Web] in vpc
  service db(database)[DB] in vpc
  web:R --> L:db
`);
    expect(lintDiagram(d)).toEqual([]);
  });

  it('lists nodes whose icons GitHub cannot draw in one info issue', () => {
    const d = parse(`architecture-beta
  service a(lucide:cpu)[A]
  service b(aws:lambda)[B]
  service c(server)[C]
`);
    const issues = lintDiagram(d);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ severity: 'info', code: 'github-icons' });
    expect(issues[0]!.message).toContain('a, b');
    expect(issues[0]!.message).not.toContain('c,');
    expect(issues[0]!.message).toMatch(/opsdraw export/);
  });

  it('flags two edges on the same node side, with line numbers from the source', () => {
    const src = `architecture-beta
  service lb(server)[LB]
  service a(server)[A]
  service b(server)[B]
  lb:R --> L:a
  lb:R --> L:b
`;
    const issues = lintDiagram(parse(src), { source: src });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      severity: 'warning',
      code: 'port-conflict',
      nodeId: 'lb',
      line: 2,
    });
    expect(issues[0]!.message).toContain('lb:R -> L:a; lb:R -> L:b');
    expect(issues[0]!.message).toMatch(/junction/);
  });

  it('ignores {group} edge ends when checking sides', () => {
    const d = parse(`architecture-beta
  group g(cloud)[G]
  service a(server)[A] in g
  service b(server)[B]
  service c(server)[C]
  a{group}:R --> L:b
  a:R --> L:c
`);
    expect(codes(lintDiagram(d))).toEqual([]);
  });

  it('reports unknown icons with suggestions when knownIcons is given', () => {
    const d = parse(`architecture-beta
  service a(lucide:servr)[A]
  service b(databse)[B]
  service c(lucide:cpu)[C]
`);
    const known = new Set(['server', 'database', 'lucide:server', 'lucide:cpu']);
    const issues = lintDiagram(d, {
      knownIcons: (r) => known.has(r),
      iconCandidates: [...known],
    }).filter((i) => i.code === 'unknown-icon');
    expect(issues.map((i) => i.nodeId)).toEqual(['a', 'b']);
    expect(issues[0]!.message).toMatch(/did you mean lucide:server, server/);
    expect(issues[1]!.message).toMatch(/did you mean database/);
  });

  it('reports empty groups, and isolated services only in connected diagrams', () => {
    const small = parse(`architecture-beta
  group empty(cloud)[Empty]
  service a(server)[A]
  service lonely(server)[Lonely]
`);
    expect(codes(lintDiagram(small))).toEqual(['empty-group']);

    const big = parse(`architecture-beta
  service a(server)[A]
  service b(server)[B]
  service c(server)[C]
  service d(server)[D]
  service lonely(server)[Lonely]
  a:R --> L:b
  b:R --> L:c
  a:B --> T:d
`);
    const issues = lintDiagram(big);
    expect(issues).toEqual([
      expect.objectContaining({ code: 'isolated-node', severity: 'info', nodeId: 'lonely' }),
    ]);
  });
});

describe('suggestIcons', () => {
  it('prefers the same prefix and the closest names', () => {
    const c = ['server', 'lucide:server', 'lucide:server-cog', 'lucide:cpu', 'database'];
    expect(suggestIcons('lucide:servr', c, 2)).toEqual(['lucide:server', 'server']);
    expect(suggestIcons('servr', c, 1)).toEqual(['server']);
    expect(suggestIcons('zzzzzz', c)).toEqual([]);
  });

  it('treats containment as close', () => {
    expect(suggestIcons('lucide:serve', ['lucide:server-cog', 'lucide:x'], 3)).toEqual([
      'lucide:server-cog',
    ]);
  });

  it('computes edit distance', () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('', 'abc')).toBe(3);
  });
});

/**
 * GitHub and GitLab lay out architecture diagrams with stock Mermaid, which ignores `@pos` and puts
 * nodes on a grid derived from the edge sides. The cases below come from the Mermaid issues that
 * show how that grid breaks; the cells were checked against Mermaid 12's `getDataStructures`.
 */
describe('stock Mermaid grid', () => {
  const cells = (src: string) =>
    Object.fromEntries(
      [...stockMermaidGrid(parse(src))].map(([id, c]) => [id, [c.x, c.y, c.map]] as const),
    );
  const gridIssues = (src: string) =>
    lintDiagram(parse(src), { source: src }).filter((i) =>
      ['multi-hop-edge', 'port-conflict'].includes(i.code),
    );

  // mermaid-js/mermaid#6166: renders differently on every load, with slanted edges.
  const issue6166 = `architecture-beta
  service client[Client]
  group awscloud(logos:aws)[AWS Cloud]
    service api(logos:aws-api-gateway)[Amazon API Gateway] in awscloud
    service lambda1(logos:aws-lambda)[AWS Lambda] in awscloud
    service dynamodb(logos:aws-dynamodb)[Amazon DynamoDB] in awscloud

    client:R -[1]-> L:api
    api:R -[2]-> L:lambda1
    lambda1:R -[3]-> L:dynamodb

    service s3(logos:aws-s3)[Amazon S3] in awscloud
    service lambda2(logos:aws-lambda)[AWS Lambda] in awscloud
    %% junction junctionRight

    client:B -[4]-> L:s3
    s3:R -[5]-> L:lambda2
    %% lambda2:R -[6]- L:junctionRight
    %% junctionRight:T --> B:dynamodb
    lambda2:R -[6]-> B:dynamodb
`;

  it('places nodes the way Mermaid does, later edges included (#6166)', () => {
    expect(cells(issue6166)).toEqual({
      client: [0, 0, 0],
      api: [1, 0, 0],
      s3: [1, -1, 0],
      lambda1: [2, 0, 0],
      lambda2: [2, -1, 0],
      // Placed from lambda1 first, then moved by lambda2's R->B edge before its turn came.
      dynamodb: [3, -2, 0],
    });
  });

  it('flags the edge that ends up two grid steps long (#6166)', () => {
    const issues = gridIssues(issue6166);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      severity: 'warning',
      code: 'multi-hop-edge',
      nodeId: 'lambda1',
      line: 5,
    });
    expect(issues[0]!.message).toContain('lambda1:R -> L:dynamodb spans 2 grid steps');
    expect(issues[0]!.message).toMatch(/junction/);
  });

  it('accepts the junction fix from #6166', () => {
    const fixed = issue6166
      .replace('%% junction junctionRight', 'junction junctionRight')
      .replace('%% lambda2:R -[6]- L:junctionRight', 'lambda2:R -[6]- L:junctionRight')
      .replace('%% junctionRight:T --> B:dynamodb', 'junctionRight:T --> B:dynamodb')
      .replace('    lambda2:R -[6]-> B:dynamodb\n', '');
    expect(gridIssues(fixed)).toEqual([]);
  });

  // mermaid-js/mermaid#6120: two services in one group drawn on top of each other.
  const issue6120 = `architecture-beta
    group clients(cloud)[Clients]
    group vercel_cloud(cloud)[Vercel cloud]

    service mobile_app(internet)[Mobile app] in clients
    service web_app(internet)[Web app] in clients
    service middleware(middleware)[Middleware] in vercel_cloud

    mobile_app:R -- L:middleware
    web_app:R -- L:middleware
`;

  it('puts both services of #6120 in the same cell and reports the shared side', () => {
    const c = cells(issue6120);
    expect(c.mobile_app).toEqual(c.web_app);
    const issues = gridIssues(issue6120);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: 'port-conflict', nodeId: 'middleware', line: 7 });
    expect(issues[0]!.message).toMatch(/junction/);
  });

  it('accepts the junction fix from #6120', () => {
    const fixed = `architecture-beta
    group clients(cloud)[Clients]
    group vercel_cloud(cloud)[Vercel cloud]
    service mobile_app(internet)[Mobile app] in clients
    service web_app(internet)[Web app] in clients
    service middleware(middleware)[Middleware] in vercel_cloud
    junction junctionTop
    junction junctionBottom
    mobile_app:R -- L:junctionTop
    web_app:R -- L:junctionBottom
    junctionBottom:T -- B:junctionTop
    junctionTop:R -- L:middleware
`;
    expect(cells(fixed)).toEqual({
      mobile_app: [0, 0, 0],
      junctionTop: [1, 0, 0],
      junctionBottom: [1, -1, 0],
      middleware: [2, 0, 0],
      web_app: [0, -1, 0],
    });
    expect(gridIssues(fixed)).toEqual([]);
  });

  it('flags a triangle, which no grid can hold', () => {
    const issues = gridIssues(`architecture-beta
  service a(server)[A]
  service b(server)[B]
  service c(server)[C]
  a:R --> L:b
  b:R --> L:c
  c:B --> T:a
`);
    expect(issues.map((i) => i.message.split(' spans')[0])).toEqual(['c:B -> T:a']);
  });

  it('ignores @pos, same-side edges, self-loops and separate parts', () => {
    expect(
      gridIssues(`architecture-beta
  service a(server)[A]
  service b(server)[B]
  service c(server)[C]
  service d(server)[D]
  a:R --> L:b
  b:R --> L:c
  a:T --> T:c
  d:L --> R:d
  %% @pos a 0 0
  %% @pos b 900 900
`),
    ).toEqual([]);
  });
});
