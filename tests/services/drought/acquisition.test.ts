/**
 * @fileoverview Request budgets under shared discovery, contention and retries.
 * @module tests/services/drought/acquisition
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { DroughtService } from '@/services/drought/drought-service.js';
import { RequestBudget, UsdmClient } from '@/services/drought/usdm-client.js';

const dates = { startDate: '2024-03-05', endDate: '2024-03-05' };
const duration = { ...dates, minCategory: 'D1', minWeeks: 1 } as const;
const latest = () => Response.json([{ mapDate: dates.startDate, name: 'CONUS', dsci: 100 }]);
const now = () => new Date('2024-03-12');
const budget = () => new RequestBudget(new AbortController().signal);
const query = {
  ...dates,
  areaType: 'state' as const,
  aoi: '01',
  areas: [{ areaType: 'state' as const, id: '01', name: 'Alabama' }],
};
const failure = {
  code: JsonRpcErrorCode.Timeout,
  message: expect.stringContaining('40'),
  data: { reason: 'upstream_timeout', retryable: true },
};
function deadlines() {
  const workflows: AbortController[] = [];
  const attempts: AbortController[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    (ms === 40_000 ? workflows : attempts).push(controller);
    return controller.signal;
  });
  return { workflows, attempts };
}
const expire = (controller: AbortController) =>
  controller.abort(new DOMException('Timeout', 'TimeoutError'));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('delivers deadline recovery on both surfaces across USDM workflows', async () => {
  const { workflows } = deadlines();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
    expire(workflows.at(-1)!);
    return latest();
  });
  vi.stubGlobal('fetch', fetcher);
  const { droughtGetWeeksInDroughtTool: weeks } = await import(
    '@/mcp-server/tools/definitions/drought-get-weeks-in-drought.tool.js'
  );
  const { droughtCompareAreasTool: compare } = await import(
    '@/mcp-server/tools/definitions/drought-compare-areas.tool.js'
  );
  const { droughtGetTimeseriesTool: series } = await import(
    '@/mcp-server/tools/definitions/drought-get-timeseries.tool.js'
  );
  const { droughtGetCurrentSeverityTool: current } = await import(
    '@/mcp-server/tools/definitions/drought-get-current-severity.tool.js'
  );
  const area = { areaType: 'state', aoi: 'AL' } as const;
  for (const [result, hint] of [
    [await runToolContract(weeks, duration), 'fewer states'],
    [await runToolContract(compare, { scope: 'states' }), 'drought_compare_areas'],
    [await runToolContract(series, { areas: [area], ...dates }), 'fewer areas'],
    [await runToolContract(current, { area }), 'drought_get_current_severity'],
  ] as const) {
    expect(result.structuredContent).toMatchObject({
      error: {
        ...failure,
        data: { ...failure.data, recovery: { hint: expect.stringContaining(hint) } },
      },
    });
    expect(result.content).toContainEqual({ type: 'text', text: expect.stringContaining(hint) });
  }
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it('limits map reads to fixed origins, counts bytes, and surfaces permanent HTTP failures without retry', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('<map/>'))
    .mockResolvedValueOnce(new Response('missing', { status: 404 }));
  const client = new UsdmClient(fetcher);
  const ledger = budget();
  const read = (url: string) => client.document(new URL(url), ledger, 'application/xml');
  await expect(read('https://unlisted.example/')).rejects.toThrow(TypeError);
  await expect(read('https://droughtmonitor.unl.edu/map.xml')).resolves.toBe('<map/>');
  expect(ledger.bytes).toBe(6);
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({
    redirect: 'error',
    headers: { Accept: 'application/xml' },
  });
  await expect(read('https://droughtmonitor.unl.edu/missing')).rejects.toMatchObject({
    data: { reason: 'map_source_unavailable', retryable: true },
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each(['metric', 'dsci'] as const)(
  'applies the encoded query ceiling before %s I/O',
  async (kind) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json([]));
    const client = new UsdmClient(fetcher);
    const parameters = new URLSearchParams({
      aoi: '',
      startdate: '3/5/2024',
      enddate: '3/5/2024',
      ...(kind === 'metric' ? { statisticsType: '1' } : {}),
    });
    const aoi = ','.repeat(500) + 'a'.repeat(548 - parameters.toString().length);
    const run = (aoi: string) =>
      client[kind](
        { ...query, aoi, metric: 'area_percent', statisticsType: 'cumulative' },
        budget(),
      );
    await expect(run(aoi)).resolves.toEqual([]);
    await expect(run(`${aoi}a`)).rejects.toMatchObject({ data: { reason: 'dataset_too_large' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  },
);

it('isolates a caller-supplied timeout during shared discovery', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  const service = new DroughtService(new UsdmClient(fetcher), undefined, now);
  const caller = new AbortController();
  const first = service.latest(new RequestBudget(caller.signal));
  const second = service.latest(budget());
  expire(caller);
  await expect(first).rejects.toBe(caller.signal.reason);
  pending.resolve(latest());
  await expect(second).resolves.toBe(dates.startDate);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each(['individual', 'shared'])('identifies %s discovery deadline expiry', async (kind) => {
  const { workflows } = deadlines();
  const pending = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_, init) => {
    started.resolve();
    init?.signal?.addEventListener('abort', () => pending.reject(init.signal?.reason));
    return pending.promise;
  });
  const service = new DroughtService(new UsdmClient(fetcher), undefined, now);
  const first = service.latest(budget());
  const second = service.latest(budget());
  await started.promise;
  expire(workflows[kind === 'individual' ? 0 : 1]!);
  pending.resolve(latest());
  const [a, b] = await Promise.allSettled([first, second]);
  expect(a).toMatchObject({ status: 'rejected', reason: failure });
  expect(b).toMatchObject(
    kind === 'individual'
      ? { status: 'fulfilled', value: dates.startDate }
      : { status: 'rejected', reason: failure },
  );
});

it('expires queued work without making a fourth request', async () => {
  const { workflows } = deadlines();
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let count = 0;
  const client = new UsdmClient(
    vi.fn<typeof fetch>().mockImplementation(async () => {
      if (++count === 3) started.resolve();
      await pending.promise;
      return Response.json([]);
    }),
  );
  const run = () => client.dsci(query, budget());
  const active = Promise.all([run(), run(), run()]);
  await started.promise;
  const queued = run();
  expire(workflows[3]!);
  try {
    await expect(queued).rejects.toMatchObject(failure);
  } finally {
    pending.resolve();
    await active;
  }
  expect(count).toBe(3);
});

it('preserves the deadline while reading a response body', async () => {
  const { workflows } = deadlines();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            expire(workflows[0]!);
            controller.error(new Error('interrupted'));
          },
        }),
      ),
  );
  await expect(new UsdmClient(fetcher).dsci(query, budget())).rejects.toMatchObject(failure);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each(['caller', 'workflow'])('preserves %s abort during Retry-After', async (source) => {
  const { workflows } = deadlines();
  const caller = new AbortController();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
    setImmediate(() => expire(source === 'caller' ? caller : workflows[0]!));
    return new Response('', { status: 429, headers: { 'retry-after': '30' } });
  });
  const result = await Promise.allSettled([
    new UsdmClient(fetcher).dsci(query, new RequestBudget(caller.signal)),
  ]);
  expect(result[0]).toMatchObject({ status: 'rejected' });
  if (source === 'caller')
    expect(result[0]?.status === 'rejected' && result[0].reason).toBe(caller.signal.reason);
  else expect(result[0]).toMatchObject({ reason: failure });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('retries attempt timeouts under the same workflow budget', async () => {
  const { attempts } = deadlines();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(async (_, init) => {
      expire(attempts[0]!);
      throw init?.signal?.reason;
    })
    .mockResolvedValueOnce(Response.json([]));
  await expect(new UsdmClient(fetcher).dsci(query, budget())).resolves.toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('allows a snapshot to acquire the next freed slot during a nationwide streak request', async () => {
  const full = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const order: string[] = [];
  let active = 0;
  let peak = 0;
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const { pathname } = new URL(String(input));
    if (pathname === '/api/USStatistics/GetDSCI') return latest();
    order.push(pathname.includes('WeeksCounty') ? 'weeks' : 'snapshot');
    peak = Math.max(peak, ++active);
    if (active === 3) full.resolve();
    await release.promise;
    active--;
    return Response.json([]);
  });
  const service = new DroughtService(new UsdmClient(fetcher), undefined, now);
  const weeks = service.weeks(duration, new AbortController().signal);
  await full.promise;
  const current = service.current(
    { area: { areaType: 'county', aoi: '01001' } },
    new AbortController().signal,
  );
  release.resolve();
  await Promise.all([weeks, current]);
  expect(peak).toBe(3);
  expect(order.filter((x) => x === 'weeks')).toHaveLength(52);
  expect(order.indexOf('snapshot')).toBe(3);
});
