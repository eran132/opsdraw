import { describe, expect, it } from 'vitest';
import { parseArchitecture, type Diagram } from '@opsdraw/core';
import { findMatches, foldText } from '../src/findMatch';

const read = (src: string): Diagram => {
  const { diagram, errors } = parseArchitecture(src);
  expect(errors).toEqual([]);
  return diagram;
};

const D = read(`architecture-beta
  group vpc(cloud)[VPC]
  service web(server)[Web] in vpc
  service db(database)[Orders DB] in vpc
  service cache(database)[Cache] in vpc
  service odb(database)[Other] in vpc
  service he(server)[שרת הזמנות] in vpc
  junction j
  web:R -[reads orders]-> L:db
  web:B --> T:cache
`);

const ids = (hits: ReturnType<typeof findMatches>) =>
  hits.map((h) => (h.type === 'node' ? h.id : `e${h.index}`));

describe('findMatches', () => {
  it('finds nothing for an empty query', () => {
    expect(findMatches(D, '  ')).toEqual([]);
  });

  it('matches labels case-insensitively, best first', () => {
    expect(ids(findMatches(D, 'ORDERS'))).toEqual(['db', 'e0']);
    expect(ids(findMatches(D, 'orders db'))).toEqual(['db']);
  });

  it('matches ids and junctions', () => {
    expect(ids(findMatches(D, 'vpc'))).toEqual(['vpc']);
    expect(ids(findMatches(D, 'j'))).toContain('j');
  });

  it('matches connection labels and names their ends', () => {
    const [hit] = findMatches(D, 'reads');
    expect(hit).toEqual({
      type: 'edge',
      index: 0,
      label: 'reads orders',
      from: 'Web',
      to: 'Orders DB',
    });
  });

  it('uses letters in order only when nothing contains the query', () => {
    // "odb" is the id of Other, so the letters in "Orders DB" don't count.
    expect(ids(findMatches(D, 'odb'))).toEqual(['odb']);
    // "cch" is in no text; Cache spells it out.
    expect(ids(findMatches(D, 'cch'))).toEqual(['cache']);
    expect(findMatches(D, 'zzz')).toEqual([]);
  });

  it('matches Hebrew labels, also typed with niqqud', () => {
    expect(ids(findMatches(D, 'הזמנות'))).toEqual(['he']);
    expect(ids(findMatches(D, 'שָׁרַת'))).toEqual(['he']);
  });
});

describe('foldText', () => {
  it('drops case, accents and points', () => {
    expect(foldText('Café ÉLAN')).toBe('cafe elan');
    expect(foldText('שָׁלוֹם')).toBe('שלום');
    expect(foldText('ＡＢＣ')).toBe('abc');
  });
});
