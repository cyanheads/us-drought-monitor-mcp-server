/**
 * @fileoverview Point intersections and dated map links through the public tool.
 * @module tests/services/drought/map-severity
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { droughtGetCurrentSeverityTool as tool } from '@/mcp-server/tools/definitions/drought-get-current-severity.tool.js';
import { DroughtService } from '@/services/drought/drought-service.js';
import { UsdmClient } from '@/services/drought/usdm-client.js';

const point = { latitude: 32.78, longitude: -96.8 };
const area = { areaType: 'us', aoi: 'us' } as const;
const latest = '2026-12-22';
const week = '2000-01-04';
const text = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
const features = (...rows: unknown[]) => ({ features: rows.map((attributes) => ({ attributes })) });
function serve({
  date = latest,
  county = features({ GEOID: '48113' }),
  archive = features({ DM: 2, MapDate: 1797897600000 }),
  count = { count: 5 },
  missing = false,
}: {
  date?: string;
  county?: unknown;
  archive?: unknown;
  count?: unknown;
  missing?: boolean;
} = {}) {
  const calls: URL[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    calls.push(url);
    expect(init?.redirect).toBe('error');
    if (url.hostname === 'tigerweb.geo.census.gov') return Response.json(county);
    if (url.hostname === 'services5.arcgis.com')
      return Response.json(url.searchParams.get('returnCountOnly') === 'true' ? count : archive);
    const aoi = url.searchParams.get('aoi');
    if (aoi === 'conus') return Response.json([{ name: 'CONUS', mapDate: latest, dsci: 107 }]);
    const row = { mapDate: date, dsci: 200, none: 0, d0: 100, d1: 100, d2: 0, d3: 0, d4: 0 };
    if (aoi === 'us')
      return Response.json([
        { ...row, name: 'CONUS' },
        { ...row, name: 'Total' },
      ]);
    if (url.pathname.includes('StateStatistics')) return Response.json([{ ...row, state: aoi }]);
    return Response.json(missing ? [] : [{ ...row, fips: aoi }]);
  });
  vi.stubGlobal('fetch', fetcher);
  return calls;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-27T00:00:00Z'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('published maps', () => {
  it('keeps both national identities on one selector without a PNG request', async () => {
    const calls = serve();
    const result = await runToolContract(tool, { area });
    expect(result.structuredContent).toMatchObject({
      requestedArea: area,
      found: true,
      snapshots: [{ id: 'conus' }, { id: 'total' }],
    });
    expect(calls.filter((url) => url.searchParams.get('aoi') === 'us')).toHaveLength(5);
    expect(calls.some((url) => url.pathname.includes('.png'))).toBe(false);
  });
  it('renders each national image separately', async () => {
    serve();
    const result = await runToolContract(tool, { area });
    for (const code of ['conus', 'total']) {
      const url = `https://droughtmonitor.unl.edu/data/png/20261222/20261222_${code}_trd.png`;
      expect(result.structuredContent).toMatchObject({
        snapshots: expect.arrayContaining([expect.objectContaining({ mapImageUrl: url })]),
      });
      expect(text(result)).toContain(`![Drought Monitor map](<${url}>)`);
    }
    expect(text(result).match(/!\[/g)).toHaveLength(2);
    expect(result.structuredContent).toMatchObject({
      provenance: {
        credit: expect.stringContaining(
          'Map courtesy of NDMC, via https://droughtmonitor.unl.edu.',
        ),
      },
    });
    expect(text(result)).toContain('Map courtesy of NDMC, via https://droughtmonitor.unl.edu.');
  });
  it.each(['TX', 'DC', 'PR'])('uses the resolved week and postal code for %s', async (aoi) => {
    serve({ date: week });
    const result = await runToolContract(tool, {
      area: { areaType: 'state', aoi },
      date: '2000-01-10',
    });
    const url = `https://droughtmonitor.unl.edu/data/png/20000104/20000104_${aoi.toLowerCase()}_trd.png`;
    expect(result.structuredContent).toMatchObject({
      snapshots: [{ mapDate: week, mapImageUrl: url }],
    });
    expect(text(result)).toContain(url);
  });
});
describe('point severity', () => {
  it('stops the point chain when cancelled during archive confirmation', async () => {
    const caller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.includes('GetDSCI'))
        return Response.json([{ name: 'CONUS', mapDate: latest, dsci: 107 }]);
      if (url.hostname === 'tigerweb.geo.census.gov')
        return Response.json(features({ GEOID: '09110' }));
      if (!url.searchParams.has('returnCountOnly')) return Response.json(features());
      caller.abort();
      init?.signal?.throwIfAborted();
      return Response.json({ count: 5 });
    });
    const service = new DroughtService(new UsdmClient(fetcher));
    await expect(service.current({ point }, caller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('requires one selector and finite WGS84 coordinates', () => {
    for (const input of [
      {},
      { area, point },
      { point: {} },
      ...[91, -91, NaN, Infinity].map((latitude) => ({ point: { ...point, latitude } })),
      ...[181, -181, -Infinity].map((longitude) => ({ point: { ...point, longitude } })),
    ])
      expect(tool.input.safeParse(input).success).toBe(false);
    for (const sign of [1, -1])
      expect(
        tool.input.safeParse({ point: { latitude: 90 * sign, longitude: 180 * sign } }).success,
      ).toBe(true);
  });
  it.each([
    [latest, 2, 'D2'],
    [week, 1, 'D1'],
    [latest, 0, 'D0'],
  ] as const)('queries longitude first for %s DM %s', async (date, DM, pointCategory) => {
    const calls = serve({ date, archive: features({ DM, MapDate: Date.parse(date) }) });
    const result = await runToolContract(tool, { point, ...(date === week ? { date } : {}) });
    expect(result.structuredContent).toMatchObject({
      found: true,
      requestedPoint: point,
      pointCategory,
      snapshots: [{ id: '48113', mapDate: date, dsci: 200 }],
    });
    expect(result.structuredContent).not.toHaveProperty('requestedArea');
    expect(text(result)).toContain(pointCategory);
    expect(text(result)).toContain('48113');
    expect(text(result)).not.toContain('mapImageUrl');
    const spatial = calls.filter((url) => url.searchParams.has('geometry'));
    expect(spatial).toHaveLength(2);
    for (const url of spatial) {
      expect(url.searchParams.get('geometry')).toBe('-96.8,32.78');
      expect(url.searchParams.get('inSR')).toBe('4326');
      expect(url.searchParams.get('spatialRel')).toBe('esriSpatialRelIntersects');
      expect(result.structuredContent).toMatchObject({
        provenance: { sourceUrls: expect.arrayContaining([url.href]) },
      });
    }
    expect(spatial.at(-1)?.searchParams.get('where')).toBe(`MapDate = DATE '${date}'`);
  });
  it.each(['09110', '02063'])(
    'confirms an empty intersection independently for %s',
    async (GEOID) => {
      const calls = serve({ county: features({ GEOID }), archive: features() });
      const result = await runToolContract(tool, { point });
      expect(result.structuredContent).toMatchObject({
        found: true,
        pointCategory: 'None',
        snapshots: [{ id: GEOID }],
      });
      const lookup = calls.find((url) => url.searchParams.get('returnCountOnly') === 'true');
      expect(lookup?.searchParams.get('where')).toBe("MapDate = DATE '2026-12-22'");
      expect(lookup?.searchParams.has('geometry')).toBe(false);
      expect(text(result)).toContain('"None"');
    },
  );
  it.each([
    features(),
    features({ GEOID: '78030' }),
    features({ GEOID: '48113' }, { GEOID: '48115' }),
  ])('does not classify points without a unique covered county', async (county) => {
    const calls = serve({ county });
    const result = await runToolContract(tool, { point });
    expect(result.structuredContent).toMatchObject({
      found: false,
      pointCategory: null,
      snapshots: [],
      guidance: expect.any(String),
    });
    expect(calls.some((url) => url.hostname === 'services5.arcgis.com')).toBe(false);
  });
  it('avoids choosing a polygon at a shared boundary', async () => {
    serve({
      archive: features({ DM: 2, MapDate: 1797897600000 }, { DM: 3, MapDate: 1797897600000 }),
    });
    const result = await runToolContract(tool, { point });
    expect(result.structuredContent).toMatchObject({
      pointCategory: null,
      guidance: expect.stringMatching(/boundary/),
    });
  });
  it('separates missing county observations from a confirmed point category', async () => {
    serve({ missing: true });
    const result = await runToolContract(tool, { point });
    expect(result.structuredContent).toMatchObject({
      found: false,
      pointCategory: 'D2',
      guidance: expect.stringContaining('Missing'),
    });
  });
  it.each(['1999-12-31', '2026-12-29'])(
    'skips point lookup outside publication on %s',
    async (date) => {
      const calls = serve();
      const result = await runToolContract(tool, { point, date });
      expect(result.structuredContent).toMatchObject({
        found: false,
        pointCategory: null,
        guidance: expect.stringContaining('coverage'),
      });
      expect(calls.every((url) => url.searchParams.get('aoi') === 'conus')).toBe(true);
    },
  );
  it.each([
    { archive: features(), count: { count: 0 } },
    { archive: features(), count: { error: { code: 400 } } },
    { county: { error: { code: 400 } } },
    { archive: { error: { message: 'private' }, features: [] } },
    { archive: features({ DM: 1, MapDate: 946944000000 }) },
    { archive: features({ DM: 5, MapDate: 1797897600000 }) },
    { archive: { features: [], exceededTransferLimit: true } },
  ])('rejects incomplete spatial responses with retry guidance', async (options) => {
    serve(options);
    const result = await runToolContract(tool, { point });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'map_source_unavailable',
          retryable: true,
          recovery: { hint: expect.any(String) },
        },
      },
    });
    expect(text(result)).toContain('map_source_unavailable');
    expect(text(result)).not.toContain('private');
  });
});
