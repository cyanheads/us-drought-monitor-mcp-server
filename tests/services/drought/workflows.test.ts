/**
 * @fileoverview Real drought workflows exercised at the injected HTTP boundary.
 * @module tests/services/drought/workflows
 */
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataframeService } from '@/services/drought/dataframe-service.js';
import { addDays } from '@/services/drought/dates.js';
import { DroughtService, type StageRequest } from '@/services/drought/drought-service.js';
import { referenceBundle } from '@/services/drought/reference-data.js';
import { UsdmClient } from '@/services/drought/usdm-client.js';

const signal = () => new AbortController().signal;
const latest = '2024-03-05';
const state = { areaType: 'state', aoi: 'AL' } as const;
const raw = (mapDate = latest, extra: Record<string, unknown> = {}) => ({
  mapDate,
  name: 'Alabama',
  none: 10,
  d0: 90,
  d1: 60,
  d2: 30,
  d3: 12,
  d4: 3,
  dsci: 195,
  ...extra,
});
const json = (value: unknown) => new Response(JSON.stringify(value));
function fixture(reply: (url: URL) => unknown[] = () => []) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(String(input));
    return json(
      url.pathname === '/api/USStatistics/GetDSCI'
        ? [{ mapDate: latest, name: 'CONUS', dsci: 1 }]
        : reply(url),
    );
  });
  let now = new Date('2024-03-12T08:00:00Z');
  const service = new DroughtService(new UsdmClient(fetcher), undefined, () => now);
  return {
    service,
    fetcher,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}
afterEach(() => vi.useRealTimers());

describe('canonical acquisition plans', () => {
  it('requests one nationwide total with an explicit blank selector', async () => {
    const rows = [
      { fips: '09110', county: 'Capitol Planning Region', state: 'CT', nonConsecutiveWeeks: 1 },
      { fips: '01001', county: 'Autauga County', state: 'AL', nonConsecutiveWeeks: 2 },
    ];
    const { service, fetcher } = fixture((url) =>
      url.searchParams.get('aoi') === ''
        ? rows
        : rows.filter((row) => row.state === url.searchParams.get('aoi')),
    );
    const input = {
      startDate: '2024-02-27',
      endDate: '2024-04-01',
      minCategory: 'D0',
      minWeeks: 1,
      mode: 'non_consecutive',
      sort: 'longest',
    } as const;
    const first = await service.weeks({ ...input, limit: 1 }, signal());
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(first).toMatchObject({
      totalCount: 2,
      effectiveRange: { endDate: latest },
      rows: [rows[1]],
    });
    expect(first.states).toHaveLength(52);
    expect(
      first.provenance.sourceUrls.some((url) => new URL(url).searchParams.get('aoi') === ''),
    ).toBe(true);
    const last = await service.weeks({ ...input, cursor: first.nextCursor! }, signal());
    expect(fetcher).toHaveBeenCalledTimes(2);
    const explicit = await service.weeks({ ...input, states: ['AL', 'CT'] }, signal());
    expect([...first.rows, ...last.rows]).toEqual(explicit.rows);
    expect(explicit.rows).toEqual([rows[1], rows[0]]);
  });
  it('acquires every nationwide state once for streaks and preserves complete paging', async () => {
    const { service, fetcher } = fixture((url) => {
      const state = referenceBundle.states.find(
        (state) => state.state === url.searchParams.get('aoi'),
      );
      return state
        ? [
            {
              fips: `${state.id}001`,
              county: state.name,
              state: state.state,
              consecutiveWeeks: 1,
              startDate: latest,
              endDate: '2024-03-11',
            },
          ]
        : [];
    });
    const result = await service.weeks(
      {
        startDate: latest,
        endDate: latest,
        minCategory: 'D1',
        minWeeks: 1,
        mode: 'consecutive',
        limit: 200,
      },
      signal(),
    );
    expect(result.rows).toHaveLength(referenceBundle.states.length);
    expect(fetcher).toHaveBeenCalledTimes(referenceBundle.states.length + 1);
    expect(result.provenance.sourceUrls).toHaveLength(referenceBundle.states.length + 1);
  });
  it('aborts and settles a sibling state before rejecting, and never caches a partial duration result', async () => {
    let broken = true;
    let active = 0;
    let aborted = false;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/USStatistics/GetDSCI')
        return json([{ mapDate: latest, name: 'CONUS', dsci: 1 }]);
      if (!broken) return json([]);
      if (url.searchParams.get('aoi') === 'AL') return json({ invalid: true });
      const requestSignal = init?.signal;
      if (!requestSignal) throw new Error('Missing signal');
      active++;
      try {
        return await new Promise<Response>((_resolve, reject) =>
          requestSignal.addEventListener(
            'abort',
            () => {
              aborted = true;
              setTimeout(() => reject(requestSignal.reason), 5);
            },
            { once: true },
          ),
        );
      } finally {
        active--;
      }
    });
    const service = new DroughtService(
      new UsdmClient(fetcher),
      undefined,
      () => new Date('2024-03-12'),
    );
    const input = {
      states: ['AL', 'OR'],
      startDate: latest,
      endDate: latest,
      minCategory: 'D1' as const,
      minWeeks: 1,
    };
    await expect(service.weeks(input, signal())).rejects.toMatchObject({
      data: { reason: 'upstream_shape_invalid' },
    });
    expect(aborted).toBe(true);
    expect(active).toBe(0);
    broken = false;
    expect(await service.weeks(input, signal())).toMatchObject({ totalCount: 0, rows: [] });
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it.each(['consecutive', 'non_consecutive'] as const)(
    'merges per-state %s durations before paging',
    async (mode) => {
      const { service, fetcher } = fixture((url) => {
        const state = url.searchParams.get('aoi');
        if (state !== 'AL' && state !== 'OR') return [];
        return [
          {
            fips: state === 'AL' ? '01001' : '41001',
            county: 'County',
            state,
            ...(mode === 'consecutive'
              ? { startDate: '2024-02-27', endDate: '2024-03-11', consecutiveWeeks: 2 }
              : { nonConsecutiveWeeks: 2 }),
          },
        ];
      });
      const input = {
        states: ['OR', 'AL', 'AL'],
        startDate: '2024-02-27',
        endDate: latest,
        minCategory: 'D1' as const,
        minWeeks: 1,
        mode,
        limit: 1,
      };
      const first = await service.weeks(input, signal());
      expect(first.totalCount).toBe(2);
      const last = await service.weeks(
        { ...input, cursor: first.nextCursor ?? undefined },
        signal(),
      );
      expect([...first.rows, ...last.rows].map((row) => row.fips)).toEqual(['01001', '41001']);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(
        first.provenance.sourceUrls.filter(
          (url) => url.includes('StatisticsCounty') || url.includes('WeeksCounty'),
        ),
      ).toHaveLength(2);
    },
  );
  it('uses the national us selector for the canonical pair and preserves individual selectors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      const selector = url.searchParams.get('aoi');
      const names = selector === 'us' ? ['CONUS', 'Total'] : selector === 'conus' ? ['CONUS'] : [];
      return json(names.map((name) => raw(latest, { name })));
    });
    const service = new DroughtService(
      new UsdmClient(fetcher),
      undefined,
      () => new Date('2024-03-12'),
    );
    const result = await service.timeseries(
      { areas: [{ areaType: 'us', aoi: 'us' }], startDate: latest, endDate: latest },
      signal(),
    );
    expect(result.rows.map((row) => row.id)).toEqual(['conus', 'total']);
    expect(
      fetcher.mock.calls
        .slice(1)
        .every(([url]) => new URL(String(url)).searchParams.get('aoi') === 'us'),
    ).toBe(true);
  });
  it('guides legacy Connecticut empty lookups while excluding only the eight legacy comparison identities', async () => {
    const { service } = fixture();
    const result = await service.current({ area: { areaType: 'county', aoi: '09001' } }, signal());
    expect(result.found).toBe(false);
    expect(result.guidance).toContain('planning region');
    const comparison = await service.compare({ scope: 'counties', state: 'CT' }, signal());
    expect(comparison.excludedAreas.some((row) => row.area.id === '09001')).toBe(false);
    expect(comparison.excludedAreas.some((row) => row.area.id === '09110')).toBe(true);
  });
});

describe('terminal acquisition lifecycle', () => {
  it.each(['timeseries', 'current', 'comparison'] as const)(
    'aborts and settles sibling HTTP requests before %s rejects',
    async (workflow) => {
      const caller = new AbortController();
      const siblingSignals: AbortSignal[] = [];
      let active = 0;
      let settled = 0;
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/api/USStatistics/GetDSCI')
          return json([{ mapDate: latest, name: 'CONUS', dsci: 1 }]);
        const failing =
          workflow === 'comparison'
            ? url.searchParams.get('startdate') === '3/5/2024'
            : url.pathname.endsWith('ByAreaPercent');
        if (failing) return json({ invalid: 'not an array' });
        const requestSignal = init?.signal;
        if (!requestSignal) throw new Error('Expected an HTTP abort signal');
        siblingSignals.push(requestSignal);
        active++;
        try {
          return await new Promise<Response>((_resolve, reject) => {
            requestSignal.addEventListener(
              'abort',
              () => {
                // Actual cleanup can finish after cancellation has been delivered.
                setTimeout(() => reject(requestSignal.reason), 5);
              },
              { once: true },
            );
          });
        } finally {
          active--;
          settled++;
        }
      });
      const service = new DroughtService(
        new UsdmClient(fetcher),
        undefined,
        () => new Date('2024-03-12T08:00:00Z'),
      );
      try {
        const admission = new DataframeService();
        const result = admission.withAdmission<unknown>(
          createMockContext({ signal: caller.signal }),
          () =>
            workflow === 'timeseries'
              ? service.timeseries(
                  { areas: [state], startDate: latest, endDate: latest },
                  caller.signal,
                )
              : workflow === 'current'
                ? service.current({ area: state }, caller.signal)
                : service.compare(
                    { scope: 'states', date: latest, baselineDate: '2024-02-27' },
                    caller.signal,
                  ),
        );
        await expect(result).rejects.toMatchObject({
          data: { reason: 'upstream_shape_invalid', retryable: false },
        });
        expect(siblingSignals.length).toBeGreaterThan(0);
        expect(siblingSignals.every((item) => item.aborted)).toBe(true);
        expect(active).toBe(0);
        expect(settled).toBe(siblingSignals.length);
        expect(caller.signal.aborted).toBe(false);
      } finally {
        caller.abort();
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  );
});

describe('published snapshot workflow', () => {
  it.each([0, 1, 2, 3, 4, 5, 6])('snaps discovery on UTC weekday offset %i', async (offset) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/USStatistics/GetDSCI') {
        return json([
          { mapDate: '2024-02-27', name: 'CONUS', dsci: 1 },
          { mapDate: latest, name: 'CONUS', dsci: 1 },
        ]);
      }
      return json([raw()]);
    });
    const service = new DroughtService(
      new UsdmClient(fetcher),
      undefined,
      () => new Date(`${addDays('2024-03-12', offset)}T08:00:00Z`),
    );
    expect(await service.current({ area: state }, signal())).toMatchObject({
      effectiveMapDate: latest,
    });
    const discovery = fetcher.mock.calls
      .map(([input]) => new URL(String(input)))
      .find((url) => url.pathname === '/api/USStatistics/GetDSCI');
    expect(discovery?.searchParams.get('startdate')).toBe('2/27/2024');
    expect(discovery?.searchParams.get('enddate')).toBe('3/12/2024');
  });
  it('uses actual publication on Tuesday, single-flights discovery and expires it after five minutes', async () => {
    const { service, fetcher, advance } = fixture(() => [raw()]);
    const results = await Promise.all([
      service.current({ area: state }, signal()),
      service.current({ area: state }, signal()),
    ]);
    expect(results.map((result) => result.effectiveMapDate)).toEqual([latest, latest]);
    const discoveries = () =>
      fetcher.mock.calls.filter(([url]) => String(url).includes('/USStatistics/GetDSCI'));
    expect(discoveries()).toHaveLength(1);
    expect(new URL(String(discoveries()[0]?.[0])).searchParams.get('startdate')).toBe('2/27/2024');
    expect(new URL(String(discoveries()[0]?.[0])).searchParams.get('enddate')).toBe('3/12/2024');
    await service.current({ area: state, date: '2024-03-11' }, signal());
    expect(discoveries()).toHaveLength(1);
    advance(300_000);
    await service.current({ area: state }, signal());
    expect(discoveries()).toHaveLength(2);
  });
  it('uses exact 28/364-day DSCI baselines and preserves missing supported population', async () => {
    const { service } = fixture((url) =>
      url.pathname.endsWith('/GetDSCI')
        ? [
            raw(latest, { dsci: 200 }),
            raw(addDays(latest, -28), { dsci: 155 }),
            raw(addDays(latest, -364), { dsci: 80 }),
          ]
        : url.pathname.endsWith('ByPopulation')
          ? []
          : [raw()],
    );
    const result = await service.current({ area: state, date: '2024-03-10' }, signal());
    expect(result.snapshots[0]).toMatchObject({
      mapDate: latest,
      validEnd: '2024-03-11',
      populationStatus: 'missing',
      populationCountCumulative: null,
      dsciChange4Weeks: {
        baselineMapDate: '2024-02-06',
        baselineDsci: 155,
        delta: 45,
        status: 'available',
      },
      dsciChange52Weeks: {
        baselineMapDate: '2023-03-07',
        baselineDsci: 80,
        delta: 120,
        status: 'available',
      },
    });
  });
  it('does not substitute nearby DSCI rows or fabricate missing observations', async () => {
    const { service } = fixture((url) =>
      url.pathname.endsWith('/GetDSCI')
        ? [raw(latest, { dsci: null }), raw('2024-02-13', { dsci: 100 })]
        : [raw()],
    );
    const result = await service.current({ area: state }, signal());
    expect(result.snapshots[0]).toMatchObject({
      dsci: null,
      dsciStatus: 'missing',
      dsciChange4Weeks: { baselineDsci: null, delta: null, status: 'missing' },
    });
  });
  it('makes no population request for HUC and reports unsupported rather than missing', async () => {
    const { service, fetcher } = fixture(() => [raw(latest, { hucid: '01' })]);
    const result = await service.current(
      { area: { areaType: 'huc', aoi: '01', hucLevel: 2 } },
      signal(),
    );
    expect(result.snapshots[0]).toMatchObject({
      populationCountCumulative: null,
      populationStatus: 'unsupported',
    });
    expect(fetcher.mock.calls.some(([url]) => String(url).includes('Population'))).toBe(false);
  });
  it.each(['1999-12-31', '2024-03-12'])(
    'returns coverage guidance for unpublished %s',
    async (date) => {
      const { service, fetcher } = fixture();
      expect(await service.current({ area: state, date }, signal())).toMatchObject({
        found: false,
        snapshots: [],
        guidance: expect.stringContaining('Published maps span'),
      });
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('never assembles a snapshot from incomplete required metric components', async () => {
    const { service } = fixture((url) => (url.pathname.endsWith('ByArea') ? [] : [raw()]));
    expect(await service.current({ area: state }, signal())).toMatchObject({
      found: false,
      snapshots: [],
      guidance: expect.stringContaining('areaSqMilesCumulative'),
    });
  });
  it('rejects unknown names before network I/O', async () => {
    const { service, fetcher } = fixture();
    await expect(
      service.current({ area: { areaType: 'state', aoi: 'Atlantis' } }, signal()),
    ).rejects.toMatchObject({ data: { reason: 'unknown_area' } });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('returns an empty snapshot for an unbundled numeric county with no upstream observations', async () => {
    const { service } = fixture();
    expect(
      await service.current({ area: { areaType: 'county', aoi: '01999' } }, signal()),
    ).toMatchObject({
      found: false,
      snapshots: [],
      guidance: expect.stringContaining('drought_list_reference'),
    });
  });
  it('does not let the first cancelled discovery caller fail a surviving joiner', async () => {
    let started: (() => void) | undefined;
    let finish: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (String(input).includes('/USStatistics/GetDSCI')) {
        started?.();
        await Promise.race([
          blocked,
          new Promise<never>((_resolve, reject) =>
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true,
            }),
          ),
        ]);
        return json([{ mapDate: latest, name: 'CONUS', dsci: 1 }]);
      }
      return json([raw()]);
    });
    const service = new DroughtService(
      new UsdmClient(fetcher),
      undefined,
      () => new Date('2024-03-12T08:00:00Z'),
    );
    const controller = new AbortController();
    const first = service.current({ area: state }, controller.signal);
    const firstRejected = expect(first).rejects.toThrow();
    await entered;
    const survivor = service.current({ area: state }, signal());
    controller.abort();
    finish?.();
    await firstRejected;
    expect(await survivor).toMatchObject({ found: true, effectiveMapDate: latest });
  });
  it('aborts discovery HTTP work when its sole caller cancels', async () => {
    let started: (() => void) | undefined;
    let stopped: (() => void) | undefined;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const aborted = new Promise<void>((resolve) => {
      stopped = resolve;
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      started?.();
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener(
          'abort',
          () => {
            stopped?.();
            reject(init.signal?.reason);
          },
          { once: true },
        ),
      );
    });
    const service = new DroughtService(
      new UsdmClient(fetcher),
      undefined,
      () => new Date('2024-03-12T08:00:00Z'),
    );
    const controller = new AbortController();
    const result = service.current({ area: state }, controller.signal);
    const rejected = expect(result).rejects.toThrow();
    await entered;
    controller.abort();
    await Promise.all([rejected, aborted]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('complete timeseries producer', () => {
  it.each(['cumulative', 'categorical'] as const)(
    'snaps Sunday/Monday, batches states, preserves all rows and tied %s peaks across gaps',
    async (statisticsType) => {
      const dates = ['2024-02-20', '2024-02-27', '2024-03-05'];
      const { service, fetcher } = fixture(() =>
        dates.map((date, index) =>
          raw(date, { dsci: index === 1 ? 50 : 200, d3: index === 1 ? 1 : 12, d4: 3 }),
        ),
      );
      const result = await service.timeseries(
        {
          areas: [state, { areaType: 'state', aoi: 'Alabama' }],
          startDate: '2024-02-25',
          endDate: '2024-03-11',
          statisticsType,
        },
        signal(),
      );
      expect(result.effectiveRange).toEqual({ startDate: '2024-02-20', endDate: latest });
      expect(result.areas).toHaveLength(1);
      expect(result.rows.map((row) => row.row_id)).toEqual([1, 2, 3]);
      expect(result.rows[2]?.validEnd).toBe('2024-03-11');
      const peakRuns = [
        { startMapDate: '2024-02-20', endMapDate: '2024-02-20', stepDays: 7 },
        { startMapDate: latest, endMapDate: latest, stepDays: 7 },
      ];
      expect(result.summary[0]).toMatchObject({
        observationCount: 3,
        peakDsci: { value: 200, mapDateRuns: peakRuns },
        peakD3D4: {
          value: statisticsType === 'categorical' ? 15 : 12,
          mapDateRuns: peakRuns,
          unit: 'percent',
        },
      });
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get('aoi')).toBe('01');
    },
  );
  it('discloses missing metric and DSCI weeks independently without zero filling', async () => {
    const { service } = fixture((url) =>
      url.pathname.endsWith('/GetDSCI') ? [raw('2024-02-27', { dsci: null })] : [raw('2024-02-27')],
    );
    const result = await service.timeseries(
      { areas: [state], startDate: '2024-02-27', endDate: latest },
      signal(),
    );
    expect(result.rowCount).toBe(1);
    expect(result.rows[0]?.dsci).toBeNull();
    expect(result.missingObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          component: 'metric',
          count: 1,
          mapDateRuns: [{ startMapDate: latest, endMapDate: latest, stepDays: 7 }],
        }),
        expect.objectContaining({
          component: 'dsci',
          count: 2,
          mapDateRuns: [{ startMapDate: '2024-02-27', endMapDate: latest, stepDays: 7 }],
        }),
      ]),
    );
    expect(result.summary[0]?.peakDsci).toBeNull();
  });
  it('keeps missing runs separate across a published intermediate observation', async () => {
    const { service } = fixture(() => [raw('2024-02-27')]);
    const result = await service.timeseries(
      { areas: [state], startDate: '2024-02-20', endDate: latest },
      signal(),
    );
    expect(result.missingObservations).toHaveLength(2);
    for (const missing of result.missingObservations) {
      expect(missing.count).toBe(2);
      expect(missing.mapDateRuns).toEqual([
        { startMapDate: '2024-02-20', endMapDate: '2024-02-20', stepDays: 7 },
        { startMapDate: latest, endMapDate: latest, stepDays: 7 },
      ]);
    }
  });
  it('sends all complete rows to the staging seam before any preview', async () => {
    const { service } = fixture(() => [raw('2024-02-27'), raw()]);
    const observed: StageRequest[] = [];
    const result = await service.timeseries(
      { areas: [state], startDate: '2024-02-27', endDate: latest },
      signal(),
      async (request) => {
        observed.push(request);
        return { rows: request.rows.slice(0, 1), staging: null };
      },
    );
    expect(observed[0]?.rows).toHaveLength(2);
    expect(observed[0]?.metadata).toMatchObject({ rowCount: 2 });
    expect(result.rowCount).toBe(2);
    expect(result.rows).toHaveLength(1);
  });
  it.each(['huc', 'climate_division'] as const)(
    'batches 32 bundled %s selectors in a single map week',
    async (areaType) => {
      const huc = areaType === 'huc';
      const bundle = huc
        ? referenceBundle.huc.filter((row) => row.hucLevel === 8)
        : referenceBundle.climateDivisions;
      const targets = bundle.slice(0, huc ? 32 : 30);
      if (!huc) targets.push(...bundle.filter((row) => row.id === '4801' || row.id === '4901'));
      const { service, fetcher } = fixture((url) =>
        targets
          .filter((row) => url.searchParams.get('aoi')?.split(',').includes(row.id))
          .map((row) =>
            raw(
              latest,
              huc
                ? url.pathname.endsWith('/GetDSCI')
                  ? { hucid: row.id, dsci: 29 }
                  : { hucId: row.id }
                : url.pathname.endsWith('/GetDSCI')
                  ? {
                      state: row.state,
                      climateDivision: String(Number(row.id.slice(2))),
                      dsci: row.id === '4901' ? 30 : 29,
                    }
                  : { climateDivisionsID: row.id },
            ),
          ),
      );
      const result = await service.produceTimeseries(
        {
          areas: targets.map((row) =>
            huc
              ? { areaType: 'huc', aoi: row.id, hucLevel: 8 }
              : { areaType: 'climate_division', aoi: row.id },
          ),
          startDate: latest,
          endDate: latest,
        },
        signal(),
      );
      expect(result.rows.map(({ id }) => id)).toEqual(targets.map(({ id }) => id).sort());
      expect(result.rows.every(({ dsci, id }) => dsci === (id === '4901' ? 30 : 29))).toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(3);
    },
  );
  it('acquires only the requested Texas counties across the full history window', async () => {
    const { service, fetcher } = fixture();
    const result = await service.produceTimeseries(
      {
        areas: [
          { areaType: 'county', aoi: '48453' },
          { areaType: 'county', aoi: '48201' },
        ],
        startDate: '2000-01-01',
        endDate: latest,
      },
      signal(),
    );
    expect(result.metadata.effectiveRange).toEqual({ startDate: '2000-01-04', endDate: latest });
    expect(
      fetcher.mock.calls.slice(1).map(([url]) => new URL(String(url)).searchParams.get('aoi')),
    ).toEqual(['48201,48453', '48201,48453']);
  });
  it('uses an explicit FIPS batch for bundled counties', async () => {
    const { service, fetcher } = fixture(() =>
      ['01001', '01003'].map((fips) => raw(latest, { fips, county: fips, state: 'AL' })),
    );
    const result = await service.produceTimeseries(
      {
        areas: [
          { areaType: 'county', aoi: '01003' },
          { areaType: 'county', aoi: '01001' },
        ],
        startDate: latest,
        endDate: latest,
      },
      signal(),
    );
    expect(result.rows.map((row) => row.id)).toEqual(['01001', '01003']);
    expect(
      fetcher.mock.calls.slice(1).map(([url]) => new URL(String(url)).searchParams.get('aoi')),
    ).toEqual(['01001,01003', '01001,01003']);
  });
  it('partitions full-history county batches by byte-estimated weekly windows without gaps or duplicate boundaries', async () => {
    const { service, fetcher } = fixture();
    const counties = referenceBundle.counties
      .slice(0, 100)
      .map((row) => row.id)
      .sort();
    const result = await service.produceTimeseries(
      {
        areas: counties.map((aoi) => ({ areaType: 'county', aoi })),
        startDate: '2000-01-04',
        endDate: latest,
      },
      signal(),
    );
    const requests = fetcher.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((url) => url.pathname.endsWith('ByAreaPercent'));
    expect(requests.length).toBeGreaterThan(1);
    const iso = (value: string | null) => {
      if (!value) throw new Error('Missing date');
      const [month, day, year] = value.split('/');
      return `${year}-${month?.padStart(2, '0')}-${day?.padStart(2, '0')}`;
    };
    const windows = requests.map((url) => ({
      start: iso(url.searchParams.get('startdate')),
      end: iso(url.searchParams.get('enddate')),
    }));
    expect(windows[0]?.start).toBe('2000-01-04');
    expect(windows.at(-1)?.end).toBe(latest);
    for (const [index, window] of windows.entries()) {
      expect(requests[index]?.searchParams.get('aoi')).toBe(counties.join(','));
      if (index) expect(window.start).toBe(addDays(windows[index - 1]?.end ?? '', 7));
      const weeks = (Date.parse(window.end) - Date.parse(window.start)) / 604_800_000 + 1;
      expect(weeks * counties.length * 320).toBeLessThanOrEqual(8 * 1024 * 1024);
    }
    expect(fetcher.mock.calls).toHaveLength(1 + requests.length * 2);
    expect(result.metadata.missingObservations).toHaveLength(200);
    expect(result.rows).toEqual([]);
  });
  it('uses a direct exact selector for shape-valid unknown numeric counties', async () => {
    const { service, fetcher } = fixture(() => [
      raw(latest, { fips: '99999', county: 'Unbundled county' }),
    ]);
    const result = await service.produceTimeseries(
      { areas: [{ areaType: 'county', aoi: '99999' }], startDate: latest, endDate: latest },
      signal(),
    );
    expect(result.rows[0]).toMatchObject({ id: '99999', name: 'Unbundled county' });
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get('aoi')).toBe('99999');
  });
  it('returns valid empty coverage with every requested missing area', async () => {
    const { service, fetcher } = fixture();
    const result = await service.timeseries(
      { areas: [state], startDate: '2024-03-12', endDate: '2024-03-18' },
      signal(),
    );
    expect(result).toMatchObject({ effectiveRange: null, rows: [], rowCount: 0, staging: null });
    expect(result.missingAreas).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects heterogeneous geography, unsupported population and oversized request plans before I/O', async () => {
    const { service, fetcher } = fixture();
    const base = { startDate: latest, endDate: latest };
    await expect(
      service.produceTimeseries(
        { ...base, areas: [state, { areaType: 'county', aoi: '01001' }] },
        signal(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'invalid_area' } });
    await expect(
      service.produceTimeseries(
        {
          ...base,
          areas: [{ areaType: 'huc', aoi: '01', hucLevel: 2 }],
          metric: 'population_count',
        },
        signal(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'unsupported_metric' } });
    await expect(
      service.produceTimeseries(
        {
          ...base,
          areas: Array.from({ length: 33 }, (_, index) => ({
            areaType: 'huc' as const,
            aoi: String(index).padStart(4, '0'),
            hucLevel: 4 as const,
          })),
        },
        signal(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'dataset_too_large', maxRequests: 64 } });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('complete severity comparison producer', () => {
  it('ranks by target with a missing baseline but never substitutes an unpublished date', async () => {
    const { service, fetcher } = fixture((url) =>
      url.searchParams.get('startdate') === '2/6/2024'
        ? [raw('2024-02-06')]
        : [raw(), raw(latest, { name: 'Alaska', dsci: 210 })],
    );
    const input = { scope: 'states', rankBy: 'value', baselineDate: '2024-02-06' } as const;
    const ranked = await service.compare(input, signal());
    expect(ranked.rows).toMatchObject([
      { id: '02', rankedValue: 210, baselineValue: null, change: null },
      { id: '01', rankedValue: 195, change: 0 },
    ]);
    expect(ranked.excludedAreas).toContainEqual(
      expect.objectContaining({
        area: expect.objectContaining({ id: '04' }),
        missing: ['target', 'baseline'],
      }),
    );
    const earlier = { ...input, baselineDate: '1998-02-01' };
    const unavailable = await service.compare(earlier, signal());
    expect(unavailable.rows).toMatchObject([
      { baselineValue: null, change: null },
      { baselineValue: null, change: null },
    ]);
    expect((await service.compare({ ...earlier, rankBy: undefined }, signal())).rows).toEqual([]);
    expect((await service.compare({ ...input, date: '2024-03-12' }, signal())).rows).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it.each(['asc', 'desc'] as const)(
    'orders equal hundredth changes in %s order by ID',
    async (direction) => {
      const { service } = fixture((url) => {
        const baseline = url.searchParams.get('startdate') === '2/6/2024';
        return ['Alabama', 'Alaska', 'Arizona', 'Arkansas'].map((name, i) =>
          raw(baseline ? '2024-02-06' : latest, {
            name,
            d2: (baseline ? [2.4, 0, 8.41, 0] : [2.41, 0.01, 8.42, 0.02])[i],
          }),
        );
      });
      const result = await service.compare(
        { scope: 'states', metric: 'd2_d4', baselineDate: '2024-02-06', direction },
        signal(),
      );
      const tied = direction === 'asc' ? result.rows.slice(0, 3) : result.rows.slice(1);
      const rank = direction === 'asc' ? 1 : 2;
      expect(tied.map((row) => [row.id, row.rank, row.change, row.rankedValue])).toEqual([
        ['01', rank, 0.01, 0.01],
        ['02', rank, 0.01, 0.01],
        ['04', rank, 0.01, 0.01],
      ]);
      expect(result.rows.find((row) => row.id === '05')).toMatchObject({
        rank: direction === 'asc' ? 4 : 1,
        change: 0.02,
      });
    },
  );
  it('preserves published and null values while combining categorical peaks', async () => {
    const { service } = fixture(() => [
      raw('2024-02-13', { d3: 24.94, d4: 0 }),
      raw('2024-02-20', { d3: 24.93, d4: 0 }),
      raw('2024-02-27', { d3: 16.08, d4: 8.86 }),
      raw(latest, { d3: 50, d4: null }),
    ]);
    const input = { areas: [state], startDate: '2024-02-13', endDate: latest };
    expect((await service.timeseries(input, signal())).summary[0]?.peakD3D4?.value).toBe(50);
    for (const metric of [
      'area_percent',
      'population_count',
      'area_sq_miles',
      'population_percent',
    ] as const) {
      const result = await service.timeseries(
        { ...input, metric, statisticsType: 'categorical' },
        signal(),
      );
      expect(result.rows[2]?.buckets).toMatchObject({ d3_only: 16.08, d4_only: 8.86 });
      expect(result.summary[0]?.peakD3D4).toMatchObject({
        value: 24.94,
        mapDateRuns: [
          { startMapDate: '2024-02-13', endMapDate: '2024-02-13' },
          { startMapDate: '2024-02-27', endMapDate: '2024-02-27' },
        ],
      });
    }
  });
  it('ranks ties by canonical ID and omits areas without exact baseline values', async () => {
    const { service } = fixture((url) =>
      url.searchParams.get('startdate') === '2/6/2024'
        ? [
            raw('2024-02-06', { name: 'Alabama', dsci: 100 }),
            raw('2024-02-06', { name: 'Alaska', dsci: 50 }),
          ]
        : [
            raw(latest, { name: 'Alaska', dsci: 150 }),
            raw(latest, { name: 'Alabama', dsci: 200 }),
            raw(latest, { name: 'Arizona', dsci: 250 }),
          ],
    );
    const result = await service.produceComparison(
      { scope: 'states', date: latest, baselineDate: '2024-02-06' },
      signal(),
    );
    expect(result.rows.map((row) => [row.id, row.rank, row.rankedValue, row.change])).toEqual([
      ['01', 1, 100, 100],
      ['02', 1, 100, 100],
    ]);
    expect(result.metadata.excludedAreas).toContainEqual(
      expect.objectContaining({
        area: expect.objectContaining({ id: '04' }),
        missing: ['baseline'],
      }),
    );
  });
  it('uses competition ranks 1,1,3 and stages every row when limit is smaller', async () => {
    const { service } = fixture(() => [
      raw(latest, { name: 'Arizona', dsci: 10 }),
      raw(latest, { name: 'Alaska', dsci: 50 }),
      raw(latest, { name: 'Alabama', dsci: 50 }),
    ]);
    const requests: StageRequest[] = [];
    const result = await service.compare(
      { scope: 'states', limit: 1 },
      signal(),
      async (request) => {
        requests.push(request);
        return { rows: request.rows.slice(0, request.limit), staging: null };
      },
    );
    expect(requests[0]?.rows.map((row) => ('rank' in row ? row.rank : null))).toEqual([1, 1, 3]);
    expect(result.comparedCount).toBe(3);
    expect(result.rows).toHaveLength(1);
  });
  it('uses all supported postal selectors for nationwide county comparison', async () => {
    const { service, fetcher } = fixture(() =>
      referenceBundle.counties.map((area) =>
        raw(latest, { fips: area.id, county: area.name, state: area.state }),
      ),
    );
    const result = await service.produceComparison({ scope: 'counties' }, signal());
    expect(result.metadata.includedStates).toEqual(
      referenceBundle.states.map((area) => area.state),
    );
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get('aoi')?.split(',')).toEqual(
      result.metadata.includedStates,
    );
    expect(result.rows).toHaveLength(referenceBundle.counties.length - 8);
  });
  it('returns an empty unpublished nationwide comparison rather than metadata overflow', async () => {
    const { service, fetcher } = fixture();
    const result = await service.compare({ scope: 'counties', date: '2024-03-12' }, signal());
    expect(result).toMatchObject({ rows: [], comparedCount: 0, staging: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('authoritative weeks and immutable pagination', () => {
  const input = {
    startDate: '2024-02-20',
    endDate: latest,
    minCategory: 'D2' as const,
    minWeeks: 1,
    states: ['AL'],
  };
  const streaks = [
    {
      fips: '01001',
      county: 'Autauga County',
      state: 'AL',
      startDate: '2024-02-20',
      endDate: '2024-02-26',
      consecutiveWeeks: 1,
    },
    {
      fips: '01001',
      county: 'Autauga County',
      state: 'AL',
      startDate: latest,
      endDate: '2024-03-11',
      consecutiveWeeks: 1,
    },
    {
      fips: '01003',
      county: 'Baldwin County',
      state: 'AL',
      startDate: '2024-02-27',
      endDate: '2024-03-11',
      consecutiveWeeks: 2,
    },
  ];
  it('retains repeated county streaks, Monday endings and all rows across cached pages', async () => {
    const { service, fetcher } = fixture(() => [...streaks].reverse());
    const first = await service.weeks({ ...input, limit: 1 }, signal());
    const second = await service.weeks(
      { ...input, states: ['Alabama'], cursor: first.nextCursor ?? undefined, limit: 2 },
      signal(),
    );
    expect([...first.rows, ...second.rows]).toEqual(
      streaks.map((row) => ({
        ...row,
        startMayExtendEarlier: row.startDate === input.startDate,
        endMayContinue: row.endDate === addDays(input.endDate, 6),
      })),
    );
    expect(second).toMatchObject({ totalCount: 3, hasMore: false, nextCursor: null });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('continues county duration by FIPS after a suffix-free name', async () => {
    const { service, fetcher } = fixture((url) =>
      streaks.filter((row) => row.fips === url.searchParams.get('aoi')),
    );
    const countyInput = { ...input, states: undefined, limit: 1 };
    const first = await service.weeks({ ...countyInput, county: 'Autauga, AL' }, signal());
    expect(first).toMatchObject({ county: { id: '01001' }, totalCount: 2 });
    const last = await service.weeks(
      { ...countyInput, county: '01001', cursor: first.nextCursor ?? undefined },
      signal(),
    );
    expect(last).toMatchObject({ county: { id: '01001' }, hasMore: false, nextCursor: null });
    expect(last.rows[0]?.startDate).toBe('2024-03-05');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('uses the current spelling for selection guidance on cached duration pages', async () => {
    const { service, fetcher } = fixture(() =>
      streaks.map((streak) => ({
        ...streak,
        fips: '51159',
        county: 'Richmond County',
        state: 'VA',
      })),
    );
    const countyInput = { ...input, states: undefined, limit: 1 };
    const first = await service.weeks({ ...countyInput, county: 'Richmond, VA' }, signal());
    expect(first.guidance).toContain('Richmond City (51760)');
    const second = await service.weeks(
      { ...countyInput, county: '51159', cursor: first.nextCursor ?? undefined },
      signal(),
    );
    expect(second.guidance).toBeUndefined();
    const last = await service.weeks(
      { ...countyInput, county: 'Richmond, VA', cursor: second.nextCursor ?? undefined },
      signal(),
    );
    expect(last.guidance).toContain('Richmond City (51760)');
    expect(last).toMatchObject({ hasMore: false, nextCursor: null });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('rejects changed filters, forged offsets and expired cursors without network replay', async () => {
    const { service, fetcher, advance } = fixture(() => streaks);
    const first = await service.weeks({ ...input, limit: 1 }, signal());
    const cursor = first.nextCursor ?? '';
    await expect(
      service.weeks({ ...input, cursor, minCategory: 'D3' }, signal()),
    ).rejects.toMatchObject({ data: { reason: 'invalid_cursor' } });
    const forged: Record<string, unknown> = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    forged.offset = 3;
    await expect(
      service.weeks(
        { ...input, cursor: Buffer.from(JSON.stringify(forged)).toString('base64url') },
        signal(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'invalid_cursor' } });
    advance(300_000);
    await expect(service.weeks({ ...input, cursor }, signal())).rejects.toMatchObject({
      data: { reason: 'invalid_cursor' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('preserves nonconsecutive source counts and exact county filtering', async () => {
    const { service, fetcher } = fixture((url) =>
      [
        { fips: '01001', county: 'Autauga County', state: 'AL', nonConsecutiveWeeks: 2 },
        { fips: '01003', county: 'Baldwin County', state: 'AL', nonConsecutiveWeeks: 3 },
      ].filter((row) => row.fips === url.searchParams.get('aoi')),
    );
    const result = await service.weeks(
      { ...input, states: undefined, county: '01001', mode: 'non_consecutive' },
      signal(),
    );
    expect(result.rows).toEqual([
      { fips: '01001', county: 'Autauga County', state: 'AL', nonConsecutiveWeeks: 2 },
    ]);
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('GetNonConsecutiveStatisticsCounty');
  });
  it('returns empty without duration I/O when publication clipping makes minWeeks impossible', async () => {
    const { service, fetcher } = fixture();
    expect(
      await service.weeks(
        { ...input, startDate: latest, endDate: '2024-03-18', minWeeks: 2 },
        signal(),
      ),
    ).toMatchObject({ totalCount: 0, rows: [], nextCursor: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('returns the exact 200-row maximum page and its final remainder without losing rows', async () => {
    const rows = Array.from({ length: 201 }, (_, index) => ({
      fips: `01${String(index).padStart(3, '0')}`,
      county: `County ${index}`,
      state: 'AL',
      nonConsecutiveWeeks: 2,
    }));
    const { service, fetcher } = fixture(() => rows);
    const first = await service.weeks({ ...input, mode: 'non_consecutive', limit: 200 }, signal());
    expect(first.rows).toHaveLength(200);
    expect(first.hasMore).toBe(true);
    const last = await service.weeks(
      { ...input, mode: 'non_consecutive', limit: 200, cursor: first.nextCursor ?? undefined },
      signal(),
    );
    expect([...first.rows, ...last.rows]).toEqual(rows);
    expect(last).toMatchObject({
      totalCount: 201,
      rows: [rows[200]],
      hasMore: false,
      nextCursor: null,
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('returns a single oversized record intact without a nonadvancing cursor', async () => {
    const { service } = fixture(() => [{ ...streaks[0], county: 'X'.repeat(40_001) }]);
    await expect(service.weeks(input, signal())).resolves.toMatchObject({
      rows: [{ county: 'X'.repeat(40_001) }],
      nextCursor: null,
      hasMore: false,
    });
  });
  it('returns empty unknown numeric counties using their valid state prefix', async () => {
    const { service, fetcher } = fixture();
    expect(
      await service.weeks({ ...input, states: undefined, county: '01999' }, signal()),
    ).toMatchObject({ rows: [], totalCount: 0, states: ['AL'] });
    expect(new URL(String(fetcher.mock.calls[1]?.[0])).searchParams.get('aoi')).toBe('01999');
  });
  it('rejects unexpected FIPS and state in direct county responses', async () => {
    for (const mismatch of [{ fips: '01003' }, { state: 'TX' }]) {
      const { service } = fixture(() => [{ ...streaks[0], ...mismatch }]);
      await expect(
        service.weeks({ ...input, states: undefined, county: '01001' }, signal()),
      ).rejects.toMatchObject({ data: { reason: 'upstream_shape_invalid' } });
    }
  });
  it('orders all streaks before paging and binds the normalized sort', async () => {
    const { service, fetcher } = fixture(() => [...streaks].reverse());
    const first = await service.weeks({ ...input, limit: 1 }, signal());
    const county = await service.weeks(
      { ...input, cursor: first.nextCursor!, sort: 'county' },
      signal(),
    );
    expect(county.rows[0]?.startDate).toBe(latest);
    await expect(
      service.weeks({ ...input, cursor: first.nextCursor!, sort: 'longest' }, signal()),
    ).rejects.toMatchObject({ data: { reason: 'invalid_cursor' } });
    const sorted = { ...input, limit: 2, sort: 'longest' } as const;
    const page = await service.weeks(sorted, signal());
    const last = await service.weeks({ ...sorted, cursor: page.nextCursor! }, signal());
    expect([...page.rows, ...last.rows]).toMatchObject([
      { ...streaks[2], endMayContinue: true },
      { ...streaks[0], startMayExtendEarlier: true },
      { ...streaks[1], endMayContinue: true },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
