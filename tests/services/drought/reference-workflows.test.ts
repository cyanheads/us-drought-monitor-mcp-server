/**
 * @fileoverview Selector errors, regional joins and continuation at the MCP boundary.
 * @module tests/services/drought/reference-workflows
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { droughtCompareAreasTool as compare } from '@/mcp-server/tools/definitions/drought-compare-areas.tool.js';
import { droughtGetCurrentSeverityTool as current } from '@/mcp-server/tools/definitions/drought-get-current-severity.tool.js';
import { droughtGetTimeseriesTool as series } from '@/mcp-server/tools/definitions/drought-get-timeseries.tool.js';
import { droughtGetWeeksInDroughtTool as weeks } from '@/mcp-server/tools/definitions/drought-get-weeks-in-drought.tool.js';
import { droughtListReferenceTool as reference } from '@/mcp-server/tools/definitions/drought-list-reference.tool.js';
import { referenceBundle } from '@/services/drought/reference-data.js';

const mapDate = '2026-12-22';
const range = { startDate: mapDate, endDate: mapDate };
const duration = { ...range, minWeeks: 1, minCategory: 'D0' };
const metric = { mapDate, none: 5, d0: 95, d1: 73, d2: 24, d3: 3, d4: 1 };
const text = (r: Awaited<ReturnType<typeof runToolContract>>) =>
  r.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
const counties = (...codes: string[]) => codes.map((aoi) => ({ areaType: 'county' as const, aoi }));
const fetcher = vi.fn<typeof fetch>();
const regionalCases = [
  ['fema_region', 'FEMARegion', 'regionName', 'I', '1', 'Region I', '?fema', 10],
  ['nws_region', 'NWSRegion', 'nwsRegionName', 'Alaska', 'AR', 'Alaska', '?nwsreg', 6],
  [
    'weather_forecast_office',
    'WeatherForecastOffice',
    'weatherForecastOffice',
    'ABQ',
    'ABQ',
    'Albuquerque, NM',
    '/NWS_WFO/',
    123,
  ],
  [
    'climate_hub',
    'ClimateHub',
    'name',
    'Nothern Plains\\n',
    '6',
    'Northern Plains',
    '?climhubs',
    10,
  ],
  [
    'regional_climate_center',
    'RegionalClimateCenter',
    'region',
    'High Plains',
    '1',
    'High Plains',
    '?rcc',
    6,
  ],
  [
    'drought_early_warning_system',
    'RegionalDroughtEarlyWarningSystem',
    'name',
    'Mid-Atlantic DEWS',
    '25',
    'Mid-Atlantic DEWS',
    '?rdews',
    9,
  ],
  [
    'usace_district',
    'USACEDistrict',
    'usaceDistrictName',
    'Fort Worth',
    'SWF',
    'Fort Worth',
    '?usacedist',
    38,
  ],
  [
    'usace_division',
    'USACEDivision',
    'usaceDivisionName',
    'Southwestern',
    'SWD',
    'Southwestern',
    '?usacediv',
    8,
  ],
  [
    'urban_area',
    'UrbanArea',
    'urbanArea',
    'Ca±on City, CO',
    '13267',
    'Cañon City, CO',
    '?urban',
    3592,
  ],
] as const;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-27T12:00:00Z'));
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function upstream(rows: (url: URL, dsci: boolean) => unknown[]) {
  fetcher.mockImplementation(async (input) => {
    const url = new URL(String(input));
    return Response.json(
      url.pathname === '/api/USStatistics/GetDSCI'
        ? [{ mapDate, name: 'CONUS', dsci: 5 }]
        : rows(url, url.pathname.endsWith('/GetDSCI')),
    );
  });
}
describe('official regional identities', () => {
  it.each(regionalCases)(
    'discovers and joins %s by provider label',
    async (areaType, family, field, alias, id, name, source, totalCount) => {
      const topic = `${areaType}s` as const;
      const discovery = await runToolContract(reference, { topic, nameContains: name });
      expect(discovery.structuredContent).toMatchObject({
        records: expect.arrayContaining([expect.objectContaining({ areaType, name, id })]),
      });
      expect(text(discovery)).toContain(name);
      const page = reference.output.parse(
        (await runToolContract(reference, { topic })).structuredContent,
      );
      expect(page.totalCount).toBe(totalCount);
      expect(page.records.length).toBe(Math.min(totalCount, 25));
      expect(page.provenance.sourceUrls).toContainEqual(expect.stringContaining(source));
      expect(page.sourceMetadata.map((x) => x.url)).toEqual(page.provenance.sourceUrls);
      if (areaType === 'urban_area')
        expect(
          page.sourceMetadata
            .filter((x) => x.url.includes('/Urban_Areas/'))
            .map((x) => x.recordCount),
        ).toEqual([1000, 1000, 1000, 592]);
      const area = { areaType, aoi: areaType === 'fema_region' ? 'i' : id.toLowerCase() };
      for (const request of [
        { areas: [area], metric: 'population_count' as const },
        { areas: [{ areaType, aoi: '9999999' }] },
      ]) {
        const result = await runToolContract(series, { ...range, ...request });
        const reason = 'metric' in request ? 'unsupported_metric' : 'unknown_area';
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason, recovery: { hint: expect.any(String) } } },
        });
        expect(text(result)).toContain(reason);
      }
      expect(fetcher).not.toHaveBeenCalled();
      upstream((_url, dsci) =>
        dsci
          ? [
              { name: alias, mapDate, dsci: 75 },
              { name: alias, mapDate: '2026-11-24', dsci: 65 },
            ]
          : [{ ...metric, [field]: alias }],
      );
      const snapshot = await runToolContract(current, { area, date: mapDate });
      expect(snapshot.structuredContent).toMatchObject({
        snapshots: [
          {
            areaType,
            name,
            id,
            dsci: 75,
            populationStatus: 'unsupported',
            dsciChange4Weeks: { delta: 10 },
          },
        ],
      });
      expect(text(snapshot)).toContain(name);
      expect(text(snapshot)).toContain('unsupported');
      upstream((_url, dsci) =>
        dsci ? [{ name: alias, mapDate, dsci: 75 }] : [{ ...metric, [field]: alias }],
      );
      const result = await runToolContract(series, {
        ...range,
        areas: [area, { areaType, aoi: name }],
        metric: 'area_sq_miles',
        statisticsType: 'categorical',
      });
      expect(result.structuredContent).toMatchObject({
        rows: [{ areaType, name, id, dsci: 75, unit: 'square miles', buckets: { d1_only: 73 } }],
      });
      expect(text(result)).toContain(name);
      expect(text(result)).toContain(`/${family}Statistics/GetDroughtSeverityStatisticsByArea?`);
      expect(text(result)).toContain('statisticsType=2');
    },
  );
  it('joins aliases across reordered responses without filling absent observations', async () => {
    const areas = ['5', '6', '9'].map((aoi) => ({ aoi, areaType: 'climate_hub' as const }));
    upstream((_url, dsci) =>
      dsci
        ? [
            { name: 'Southern Plains\\n', mapDate, dsci: 8 },
            { name: 'Northern Forests\\n', mapDate, dsci: 40 },
          ]
        : [
            { ...metric, name: 'Northern Forests\\n' },
            { ...metric, name: 'Southern Plains\\n' },
          ],
    );
    const result = await runToolContract(series, { ...range, areas });
    expect(result.structuredContent).toMatchObject({
      metric: 'area_percent',
      statisticsType: 'cumulative',
      rows: [
        { id: '5', dsci: 40 },
        { id: '9', dsci: 8 },
      ],
      missingAreas: [{ id: '6' }],
    });
    expect(text(result)).toContain('Northern Plains');
    upstream(() => []);
    const empty = await runToolContract(current, {
      area: { areaType: 'weather_forecast_office', aoi: 'GUM' },
      date: mapDate,
    });
    expect(empty.structuredContent).toMatchObject({
      found: false,
      snapshots: [],
      guidance: expect.stringContaining('Missing'),
    });
    expect(text(empty)).toContain('Guam');
  });
  it.each(['metric', 'dsci'])('rejects duplicate and out-of-scope %s labels', async (component) => {
    const areas = [{ areaType: 'urban_area' as const, aoi: '13267' }];
    for (const duplicate of [false, true]) {
      upstream((_url, dsci) => {
        const row = dsci
          ? { name: 'Ca±on City, CO', mapDate, dsci: 75 }
          : { ...metric, urbanArea: 'Ca±on City, CO' };
        if (dsci !== (component === 'dsci')) return [row];
        return duplicate ? [row, row] : [{ ...row, [dsci ? 'name' : 'urbanArea']: 'Mayagnez, PR' }];
      });
      const result = await runToolContract(series, { areas, ...range });
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'upstream_shape_invalid' } },
      });
      expect(text(result)).toContain('upstream_shape_invalid');
    }
  });
});
describe('selector error positions', () => {
  it('refuses an over-budget expansion before acquisition', async () => {
    const result = await runToolContract(series, {
      areas: counties('TX', 'GA', 'CA', 'FL', 'VA', 'IL'),
      startDate: '2000-01-04',
      endDate: mapDate,
    });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'dataset_too_large', maxRequests: 64 } },
    });
    expect(text(result)).toContain('dataset_too_large');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('binds expanded counties before paging and reports bad inputs only after cursor authentication', async () => {
    upstream((_url, dsci) =>
      ['09110', '09120'].map((fips) => (dsci ? { mapDate, fips, dsci: 40 } : { ...metric, fips })),
    );
    const input = { ...range, areas: counties('ct', '09110'), limit: 1 };
    const first = await runToolContract(series, input);
    const { nextCursor: cursor, areas } = series.output.parse(first.structuredContent);
    expect(areas).toHaveLength(9);
    if (!cursor) throw new Error('Expected an inline continuation.');
    fetcher.mockClear();
    const invalid = { ...input, areas: counties('CT', '09110', 'ZZ', 'bad, XY', '!', 'ZZ') };
    for (const request of [invalid, { ...invalid, cursor }]) {
      const result = await runToolContract(series, request);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: -32001,
          data: {
            reason: 'unknown_area',
            selector: 'ZZ',
            index: 2,
            failures: [
              { selector: 'ZZ', index: 2, reason: 'unknown_area' },
              { selector: 'bad, XY', index: 3, reason: 'unknown_area' },
              { selector: '!', index: 4, reason: 'invalid_area' },
              { selector: 'ZZ', index: 5, reason: 'unknown_area' },
            ],
            recovery: { hint: expect.any(String) },
          },
        },
      });
      const rendered = text(result).replaceAll('\\', '');
      for (const part of [
        'areas[2] "ZZ"',
        'areas[3] "bad, XY"',
        'areas[4] "!" (invalid_area)',
        'areas[5] "ZZ"',
        'Recovery',
      ])
        expect(rendered).toContain(part);
    }
    for (const request of [
      { ...invalid, cursor: 'malformed' },
      { ...input, cursor, areas: counties('GA') },
    ]) {
      expect((await runToolContract(series, request)).structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_cursor' } },
      });
    }
    const next = await runToolContract(series, {
      ...input,
      cursor,
      areas: counties(...areas.map((x) => x.id)),
    });
    expect(next.structuredContent).toMatchObject({ rows: [{ id: '09120' }], hasMore: false });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('reports the complete selector without index for singleton filters', async () => {
    for (const [result, field, selector] of [
      [
        await runToolContract(current, { area: { areaType: 'county', aoi: 'King, ZZ' } }),
        'area',
        'King, ZZ',
      ],
      [
        await runToolContract(compare, { scope: 'counties', state: 'ZZ', date: mapDate }),
        'state',
        'ZZ',
      ],
      [
        await runToolContract(reference, { topic: 'climate_divisions', state: 'ZZ' }),
        'state',
        'ZZ',
      ],
      [await runToolContract(weeks, { ...duration, county: '99999' }), 'county', '99999'],
    ] as const) {
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            selector,
            failures: [{ selector, reason: 'unknown_area' }],
            recovery: { hint: expect.any(String) },
          },
        },
      });
      expect(JSON.stringify(result.structuredContent)).not.toContain('"index"');
      expect(text(result)).toContain(field);
      expect(text(result)).toContain(selector);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('keeps ambiguity, escaped input and repeated positions before expansion', async () => {
    const extra = {
      areaType: 'county',
      id: '53999',
      state: 'WA',
      name: 'King Parish',
      sourceVintage: 'fixture',
    } as const;
    referenceBundle.counties.push(extra);
    try {
      const selector = 'a"\nb, ZZ';
      const result = await runToolContract(series, {
        ...range,
        areas: counties('WA', 'King, WA', selector),
      });
      expect(result.structuredContent).toMatchObject({
        error: {
          code: -32007,
          message: expect.stringContaining(JSON.stringify(selector)),
          data: {
            reason: 'ambiguous_area',
            failures: [
              { index: 1, selector: 'King, WA', reason: 'ambiguous_area' },
              { index: 2, selector, reason: 'unknown_area' },
            ],
          },
        },
      });
      expect(text(result)).toContain('King, WA');
    } finally {
      referenceBundle.counties.pop();
    }
    const states = await runToolContract(weeks, { ...duration, states: ['TX', 'XY', 'TX', 'XY'] });
    expect(states.structuredContent).toMatchObject({
      error: {
        data: {
          failures: [
            { index: 1, selector: 'XY' },
            { index: 3, selector: 'XY' },
          ],
        },
      },
    });
    expect(text(states).replaceAll('\\', '')).toContain('states[3]');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('checks homogeneity before bad selectors and leaves option conflicts unattributed', async () => {
    for (const different of [
      { areaType: 'state', aoi: 'ZZ' },
      { areaType: 'huc', hucLevel: 4, aoi: '1703' },
    ] as const) {
      const result = await runToolContract(series, {
        ...range,
        areas: [{ areaType: 'huc', hucLevel: 2, aoi: 'bad' }, different],
      });
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_area', index: 1, selector: different.aoi } },
      });
    }
    const conflict = await runToolContract(weeks, { ...duration, county: 'bad', states: ['ZZ'] });
    expect(conflict.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_area' } },
    });
    expect(JSON.stringify(conflict.structuredContent)).not.toContain('"failures"');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
