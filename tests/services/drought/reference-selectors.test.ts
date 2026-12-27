/**
 * @fileoverview Geography aliases, selector diagnostics and expansion boundaries.
 * @module tests/services/drought/reference-selectors
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { droughtListReferenceTool } from '@/mcp-server/tools/definitions/drought-list-reference.tool.js';
import {
  observationParameters,
  observationQueries,
  resolveAreas,
  resolveCounty,
  resolveStates,
} from '@/services/drought/geography-plan.js';
import {
  listReference,
  resolveGeography,
  resolveState,
} from '@/services/drought/reference-data.js';
import { GeographySchema } from '@/services/drought/types.js';

describe('reference matching', () => {
  it('keeps omitted and blank filters equivalent, with substring hits first', () => {
    const cursor = listReference({ topic: 'states', limit: 1 }).nextCursor!;
    expect(listReference({ topic: 'states', nameContains: '   ', cursor })).toEqual(
      listReference({ topic: 'states', cursor }),
    );
    expect(
      listReference({ topic: 'counties', nameContains: 'DeWitt', limit: 1 }).records[0]?.id,
    ).toBe('48123');
    expect(
      listReference({ topic: 'counties', nameContains: 'eco' }).records.map((row) => row.name),
    ).not.toContain('Lake County');
  });
  it.each([
    ['states', '東京'],
    ['counties', '!!!'],
    ['coverage', '…'],
  ] as const)('reports zero hits for tokenless %s', async (topic, nameContains) => {
    const result = await runToolContract(droughtListReferenceTool, { topic, nameContains });
    expect(result.structuredContent).toMatchObject({
      records: [],
      totalCount: 0,
      nextCursor: null,
      hasMore: false,
      notice: expect.stringContaining('No reference names'),
    });
    expect(JSON.stringify(result.content)).toContain('No reference names');
  });
  it('rejects an unfiltered cursor with tokenless input', () => {
    const cursor = listReference({ topic: 'states', limit: 1 }).nextCursor!;
    expect(() => listReference({ topic: 'states', nameContains: '!', cursor })).toThrow(
      expect.objectContaining({ data: expect.objectContaining({ reason: 'invalid_cursor' }) }),
    );
  });
  it.each([
    ['LaSalle County, IL', '17099'],
    ['De Baca County, NM', '35011'],
    ['De Witt County, TX', '48123'],
    ['OBrien County, Iowa', '19141'],
    ['Prince Georges County, MD', '24033'],
    ['St. Marys County, MD', '24037'],
    ['Kauaʻi County, Hawaii', '15007'],
  ] as const)('matches %s after existing aliases', (aoi, id) => {
    expect(resolveCounty(aoi).areas[0]?.id).toBe(id);
  });
  it('keeps county and city precedence after folding spaces', () => {
    expect(resolveCounty('Rich mond, VA')).toMatchObject({
      areas: [{ id: '51159' }],
      notice: expect.stringContaining('51760'),
    });
    expect(resolveCounty('RichmondCity, VA').areas[0]?.id).toBe('51760');
    expect(['Hawaiʻi', 'NewMexico', 'WestVirginia'].map((name) => resolveState(name).id)).toEqual([
      '15',
      '35',
      '54',
    ]);
    expect(
      resolveGeography({ areaType: 'river_forecast_center', aoi: 'ColoradoBasin' }).areas[0]?.id,
    ).toBe('CBRFC');
  });
  it('pages extra word-start matches after token hits', () => {
    const input = { topic: 'counties', nameContains: 'DeWitt', limit: 1 } as const;
    const page = listReference(input);
    expect(page.totalCount).toBe(2);
    expect(listReference({ ...input, cursor: page.nextCursor! }).records[0]?.id).toBe('17039');
    expect(
      listReference({ topic: 'counties', nameContains: 'Desoto' }).records.map((row) => row.id),
    ).toEqual(['12027', '28033', '22031']);
    expect(listReference({ topic: 'tribal', nameContains: 'Coeur dAlene' }).records[0]?.id).toBe(
      '0705R',
    );
    expect(
      listReference({ topic: 'huc', hucLevel: 2, nameContains: 'SourisRed' }).records[0]?.id,
    ).toBe('09');
  });
});
describe('selector planning', () => {
  it('retains unknown numeric lookups and rejects expansion outside series', () => {
    expect(
      resolveAreas([{ areaType: 'county', aoi: '99999' }], 'area').unbundled.has('99999'),
    ).toBe(true);
    expect(() => resolveCounty('TX')).toThrow();
    expect(() => resolveAreas([{ areaType: 'county', aoi: 'TX' }], 'area')).toThrow();
  });
  it('expands county sets before slicing windows and keeps unknown ids separate', () => {
    const resolved = resolveAreas(
      ['tx', 'GA', 'TX', '48453', '99999'].map((aoi) => ({ areaType: 'county', aoi })),
      'areas',
    );
    expect(resolved.areas).toHaveLength(414);
    const queries = observationQueries(resolved, '2026-12-22', '2026-12-22');
    expect(queries.map((q) => q.areas.length)).toEqual([1, 247, 166]);
    expect(queries[0]?.aoi).toBe('99999');
    expect(new Set(queries.flatMap((q) => q.areas.map((a) => a.id))).size).toBe(414);
    expect(resolveAreas([{ areaType: 'county', aoi: 'CT' }], 'areas').areas).toHaveLength(9);
  });
  it('reports all bad state positions before deduplication', () => {
    expect(() => resolveStates(['TX', 'ZZ', 'XY', 'ZZ'])).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({
          selector: 'ZZ',
          index: 1,
          failures: ['ZZ', 'XY', 'ZZ'].map((selector, i) => ({
            selector,
            index: i + 1,
            reason: 'unknown_area',
          })),
        }),
      }),
    );
  });
  it('keeps date windows contiguous within each encoded query group', () => {
    const resolved = resolveAreas(
      ['TX', 'GA'].map((aoi) => ({ areaType: 'county', aoi })),
      'areas',
    );
    const queries = observationQueries(resolved, '2000-01-04', '2026-12-22');
    const groups = new Map<string, string>();
    for (const q of queries) {
      const params = observationParameters(q);
      for (const request of [params, { ...params, statisticsType: '2' }]) {
        expect(new URLSearchParams(request).toString().length).toBeLessThanOrEqual(2048);
      }
      const end = groups.get(q.aoi);
      expect(q.startDate).toBe(
        end ? new Date(Date.parse(end) + 604800000).toISOString().slice(0, 10) : '2000-01-04',
      );
      groups.set(q.aoi, q.endDate);
    }
    expect([...groups.values()]).toEqual(['2026-12-22', '2026-12-22']);
  });
  it('expands only postal codes and retains explicit legacy and shared county selectors', () => {
    for (const aoi of ['Texas', '48'])
      expect(() => resolveAreas([{ areaType: 'county', aoi }], 'areas')).toThrow();
    const result = resolveAreas(
      ['CT', '09001', 'VA', 'Richmond, VA'].map((aoi) => ({ areaType: 'county', aoi })),
      'areas',
    );
    expect(result.areas.filter((area) => area.state === 'CT')).toHaveLength(10);
    expect(result.areas.filter((area) => area.id === '51159')).toHaveLength(1);
    expect(result.notices).toEqual([expect.stringContaining('51760')]);
  });
  it('accepts the forecast office selector', () => {
    expect(
      GeographySchema.safeParse({ areaType: 'weather_forecast_office', aoi: 'ABQ' }).success,
    ).toBe(true);
  });
});
