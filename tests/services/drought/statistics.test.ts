/**
 * @fileoverview Exact quantities, order and immutable continuation on both MCP surfaces.
 * @module tests/services/drought/statistics
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { droughtCompareAreasTool as compare } from '@/mcp-server/tools/definitions/drought-compare-areas.tool.js';
import { droughtGetTimeseriesTool as series } from '@/mcp-server/tools/definitions/drought-get-timeseries.tool.js';
import { droughtGetWeeksInDroughtTool as weeks } from '@/mcp-server/tools/definitions/drought-get-weeks-in-drought.tool.js';
import { DroughtService } from '@/services/drought/drought-service.js';

const dates = { startDate: '2024-02-27', endDate: '2024-03-05' };
const input = {
  scope: 'states',
  baselineDate: dates.startDate,
  metric: 'd1_d4',
  limit: 1,
} as const;
const text = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
  const { pathname, searchParams } = new URL(String(input));
  if (pathname === '/api/USStatistics/GetDSCI')
    return Response.json([{ mapDate: dates.endDate, name: 'CONUS', dsci: 118 }]);
  if (pathname.includes('NonConsecutive'))
    return Response.json([
      { fips: '01005', county: 'Barbour County', state: 'AL', nonConsecutiveWeeks: 2 },
      { fips: '01001', county: 'Autauga County', state: 'AL', nonConsecutiveWeeks: 1 },
      { fips: '01003', county: 'Baldwin County', state: 'AL', nonConsecutiveWeeks: 2 },
    ]);
  const base = { none: 30, d0: 70, d2: 2, d3: 1.35, d4: 0.26 };
  if (searchParams.get('aoi') === '01')
    return Response.json([
      {
        ...base,
        name: 'Alabama',
        mapDate: dates.endDate,
        d1: 26,
        d2: 25,
        d3: 16.08,
        d4: 8.86,
        dsci: 65,
      },
    ]);
  const baseline = searchParams.get('startdate') === '2/27/2024';
  const rows = ['Alabama', 'Alaska', 'Arizona'].map((name, i) => ({
    ...base,
    name,
    mapDate: baseline ? dates.startDate : dates.endDate,
    d1: (baseline ? [2.4, 8.41, null] : [2.41, 8.42, 10])[i],
  }));
  return Response.json(rows);
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-03-12'));
  vi.stubGlobal('fetch', fetcher);
  fetcher.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('renders the chosen quantity, keeps tied changes across pages and rejects a changed ranking', async () => {
  const first = await runToolContract(compare, input);
  const page = compare.output.parse(first.structuredContent);
  expect(page).toMatchObject({
    rankBy: 'change',
    comparedCount: 2,
    rows: [{ id: '01', rank: 1, change: 0.01, rankedValue: 0.01 }],
  });
  expect(text(first)).toContain('## rankBy');
  expect(text(first)).toContain('"change"');
  expect(text(first)).toContain('(percentage_points)');
  expect(text(first)).toContain(' 0.01 ');
  const calls = fetcher.mock.calls.length;
  const last = await runToolContract(compare, {
    ...input,
    rankBy: 'change',
    cursor: page.nextCursor!,
  });
  expect(last.structuredContent).toMatchObject({
    rows: [{ id: '02', rank: 1, change: 0.01 }],
    hasMore: false,
  });
  const changed = await runToolContract(compare, {
    ...input,
    rankBy: 'value',
    cursor: page.nextCursor!,
  });
  expect(changed.structuredContent).toMatchObject({
    error: { data: { reason: 'invalid_cursor' } },
  });
  expect(text(changed)).toContain('invalid_cursor');
  expect(fetcher).toHaveBeenCalledTimes(calls);
  const value = await runToolContract(compare, { ...input, rankBy: 'value' });
  expect(value.structuredContent).toMatchObject({
    rankBy: 'value',
    comparedCount: 3,
    rows: [{ id: '04', rankedValue: 10, change: null, baselineValue: null }],
  });
  expect(text(value)).toContain('"value"');
  expect(text(value)).toContain(' null ');
});

it.each([
  ['d0_d4', 70],
  ['d1_d4', 2.41],
  ['d2_d4', 2],
  ['d3_d4', 1.35],
  ['d4', 0.26],
] as const)('uses cumulative %s for area ranking', async (metric, targetValue) => {
  const result = await runToolContract(compare, {
    scope: 'states',
    metric,
    direction: 'asc',
    limit: 1,
  });
  expect(result.structuredContent).toMatchObject({
    metric,
    rankBy: 'value',
    rows: [{ id: '01', targetValue, rankedValue: targetValue }],
  });
  expect(text(result)).toContain(JSON.stringify(metric));
  expect(
    fetcher.mock.calls.filter(([url]) => String(url).includes('statisticsType=1')),
  ).toHaveLength(1);
});
it('passes complete normalized competition ranks and their resolved basis to staging', async () => {
  const service = new DroughtService();
  const result = await service.compare(input, new AbortController().signal, async (request) => {
    expect(request.metadata).toMatchObject({ rankBy: 'change', comparedCount: 2 });
    expect(request.rows).toMatchObject([
      { id: '01', rank: 1, change: 0.01, rankedValue: 0.01 },
      { id: '02', rank: 1, change: 0.01, rankedValue: 0.01 },
    ]);
    return { rows: request.rows.slice(0, request.limit), staging: null };
  });
  expect(result.rows).toHaveLength(1);
});
it('requires baselineDate before any change-ranking I/O', async () => {
  const result = await runToolContract(compare, {
    scope: 'states',
    baselineDate: '',
    rankBy: 'change',
  });
  expect(result.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'invalid_rank_by',
        recovery: { hint: expect.stringContaining('baselineDate') },
      },
    },
  });
  expect(text(result)).toContain('baselineDate');
  expect(fetcher).not.toHaveBeenCalled();
});
it('renders categorical peaks and keeps source precision', async () => {
  const result = await runToolContract(series, {
    areas: [{ areaType: 'state', aoi: 'AL' }],
    ...dates,
    statisticsType: 'categorical',
  });
  expect(result.structuredContent).toMatchObject({
    summary: [{ peakD3D4: { value: 24.94 } }],
    rows: [{ buckets: { d3_only: 16.08, d4_only: 8.86 } }],
  });
  for (const value of ['24.94', '16.08', '8.86']) expect(text(result)).toContain(value);
});
it('walks the longest totals in order across ties without acquiring new rows', async () => {
  const options = {
    ...dates,
    mode: 'non_consecutive',
    sort: 'longest',
    limit: 1,
    minCategory: 'D0',
    minWeeks: 1,
  } as const;
  let cursor: string | undefined;
  for (const fips of ['01003', '01005', '01001']) {
    const result = await runToolContract(weeks, { ...options, cursor });
    const page = weeks.output.parse(result.structuredContent);
    expect(page).toMatchObject({ totalCount: 3, sort: 'longest', rows: [{ fips }] });
    expect(page.rows[0]).not.toHaveProperty('startMayExtendEarlier');
    expect(page.rows[0]).not.toHaveProperty('endMayContinue');
    expect(text(result)).toContain('"longest"');
    expect(text(result)).toContain(fips);
    cursor = page.nextCursor ?? undefined;
    if (cursor) {
      const changed = await runToolContract(weeks, { ...options, cursor, sort: 'county' });
      expect(changed.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_cursor' } },
      });
      expect(text(changed)).toContain('invalid_cursor');
    }
  }
  expect(cursor).toBeUndefined();
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('NonConsecutive'))).toHaveLength(
    1,
  );
});
