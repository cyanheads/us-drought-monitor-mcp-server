/**
 * @fileoverview Bounded fixed-origin USDM acquisition and canonical observation parsing.
 * @module services/drought/usdm-client
 */
import { setTimeout as delay } from 'node:timers/promises';
import { z } from '@cyanheads/mcp-ts-core';
import {
  McpError,
  serviceUnavailable,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { addDays, calendarDate, sourceDate, upstreamDate } from './dates.js';
import { maxObservationQueryBytes, observationParameters } from './geography-plan.js';
import { families, observationIdentity, type Raw, RawRow, shape } from './observation-identity.js';
import { referenceBundle } from './reference-data.js';
import {
  type Area,
  type AreaType,
  type Buckets,
  type DsciObservation,
  type HucLevel,
  type Metric,
  type MetricObservation,
  metricUnit,
  type StatisticsType,
  type WeeksObservation,
} from './types.js';
import { usdmTransport } from './usdm-transport.js';

/** Fixed official API origin; no caller-configurable URL surface. */
export const USDM_ORIGIN = 'https://usdmdataservices.unl.edu';
const mapOrigins = new Set([
  'https://tigerweb.geo.census.gov',
  'https://services5.arcgis.com',
  'https://droughtmonitor.unl.edu',
]);
/** Process-wide number of upstream requests allowed in flight. */
export const upstreamConcurrency = 3;
const workflowTimeoutMs = 40_000;
const MiB = 1024 * 1024;
const endpoints: Record<Metric, string> = {
  area_percent: 'GetDroughtSeverityStatisticsByAreaPercent',
  area_sq_miles: 'GetDroughtSeverityStatisticsByArea',
  population_percent: 'GetDroughtSeverityStatisticsByPopulationPercent',
  population_count: 'GetDroughtSeverityStatisticsByPopulation',
};
function tooLarge(component: string) {
  return validationError(
    'USDM request exceeds its bounded dataset budget; narrow dates or areas and retry.',
    {
      reason: 'dataset_too_large',
      component,
      maxResponseBytes: 16 * MiB,
      maxWorkflowBytes: 64 * MiB,
    },
  );
}

/** Shared per-workflow cancellation, logical request count, bytes and source URLs. */
export class RequestBudget {
  readonly controller = new AbortController();
  readonly signal: AbortSignal;
  readonly sourceUrls = new Set<string>();
  readonly retrievedAt = new Date().toISOString();
  requests = 0;
  bytes = 0;
  normalizedRows = 0;
  normalizedBytes = 0;
  constructor(callerSignal: AbortSignal, plannedRequests = 1) {
    this.preflight(plannedRequests);
    const { controller } = this;
    this.signal = AbortSignal.any([callerSignal, controller.signal]);
    AbortSignal.timeout(workflowTimeoutMs).addEventListener(
      'abort',
      () => {
        controller.abort(
          timeout(
            `USDM acquisition exceeded the ${workflowTimeoutMs / 1000}-second workflow deadline.`,
            { reason: 'upstream_timeout', retryable: true },
          ),
        );
      },
      { once: true },
    );
  }
  /** Cancel and settle every acquisition before returning its original failure. */
  async all<const T extends readonly unknown[]>(
    operations: T,
  ): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
    try {
      return await Promise.all(operations);
    } catch (error) {
      this.controller.abort(error);
      await Promise.allSettled(operations);
      throw error;
    }
  }
  /** Reject a plan before the first network operation. */
  preflight(plannedRequests: number): void {
    if (plannedRequests > 64)
      throw validationError(
        'Request plan exceeds 64 upstream calls; use fewer explicit areas or a shorter drought_get_timeseries range.',
        { reason: 'dataset_too_large', plannedRequests, maxRequests: 64 },
      );
  }
  /** Account a logical request once, outside its retry loop. */
  claim(url: string): void {
    this.signal.throwIfAborted();
    if (++this.requests > 64) this.exceeded('request_plan');
    this.sourceUrls.add(url);
  }
  /** Account all source bytes, including discarded rows and retry bodies. */
  consume(bytes: number): void {
    this.bytes += bytes;
    if (this.bytes > 64 * MiB) this.exceeded('upstream_bytes');
  }
  /** Bound retained normalized observations across every call in this workflow. */
  retain(row: unknown): void {
    this.signal.throwIfAborted();
    this.normalizedRows++;
    this.normalizedBytes += Buffer.byteLength(JSON.stringify(row));
    if (this.normalizedRows > 250_000 || this.normalizedBytes > 64 * MiB)
      this.exceeded('normalized_data');
  }
  /** Abort sibling work with the same actionable dataset error. */
  exceeded(component: string): never {
    const error = tooLarge(component);
    this.controller.abort(error);
    throw error;
  }
}
/** One selector request, with the exact canonical identities allowed in its response. */
export interface ObservationQuery {
  aoi: string;
  areas: Area[];
  areaType: AreaType;
  endDate: string;
  filterToRequested?: boolean;
  hucLevel?: HucLevel;
  startDate: string;
}
/** Metrics add only the documented metric and statistics representation. */
export interface MetricQuery extends ObservationQuery {
  metric: Metric;
  statisticsType: StatisticsType;
}
/** One state, an exact county within that state, or nationwide totals. */
export interface WeeksQuery {
  endDate: string;
  minCategory: 'D0' | 'D1' | 'D2' | 'D3' | 'D4';
  minWeeks: number;
  mode: 'consecutive' | 'non_consecutive';
  selector: { state: string; county?: string } | { nationwide: true };
  startDate: string;
}

const countyFields = z.object({
  fips: z.string().regex(/^\d{5}$/),
  county: z.string(),
  state: z.string(),
});
const streakSchema = countyFields.extend({
  startDate: z.string(),
  endDate: z.string(),
  consecutiveWeeks: z.number().int().positive(),
});
const totalSchema = countyFields.extend({ nonConsecutiveWeeks: z.number().int().positive() });

let active = 0;
const waiters: (() => void)[] = [];
async function slot(signal: AbortSignal): Promise<() => void> {
  while (active >= upstreamConcurrency) {
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      const abort = () => {
        const index = waiters.indexOf(wake);
        if (index >= 0) waiters.splice(index, 1);
        reject(signal.reason);
      };
      signal.throwIfAborted();
      waiters.push(wake);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  signal.throwIfAborted();
  active++;
  return () => {
    active--;
    waiters.shift()?.();
  };
}
/** Small typed boundary replacing repeated upstream path, query and identity logic. */
export class UsdmClient {
  constructor(private readonly fetcher: typeof fetch = usdmTransport.fetch) {}

  private async request(
    path: string,
    parameters: Record<string, string>,
    budget: RequestBudget,
  ): Promise<unknown[]> {
    const url = new URL(`/api/${path}`, USDM_ORIGIN);
    const encoded = new URLSearchParams(parameters).toString();
    if (encoded.length > maxObservationQueryBytes) throw tooLarge('query_length');
    url.search = encoded;
    const body = await this.read(url, budget, 'application/json', 'statistics');
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      return shape('USDM returned malformed JSON.');
    }
    if (!Array.isArray(json)) return shape('USDM success response was not an array.');
    return json;
  }
  /** Read map documents from the fixed public providers under the workflow budget. */
  async document(
    url: URL,
    budget: RequestBudget,
    accept: 'application/json' | 'application/xml',
  ): Promise<string> {
    if (!mapOrigins.has(url.origin) || url.username || url.password)
      throw new TypeError('Unsupported map provider.');
    return await this.read(new URL(url), budget, accept, 'map');
  }
  private async read(
    url: URL,
    budget: RequestBudget,
    accept: 'application/json' | 'application/xml',
    source: 'statistics' | 'map',
  ): Promise<string> {
    budget.claim(url.href);
    const release = await slot(budget.signal);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const signal = AbortSignal.any([budget.signal, AbortSignal.timeout(15_000)]);
        let retryAfterMs = 500;
        let retryStatus = true;
        try {
          signal.throwIfAborted();
          const response = await this.fetcher(url, {
            headers: { Accept: accept },
            redirect: 'error',
            signal,
          });
          const retryAfter = response.headers.get('retry-after');
          if (retryAfter) {
            const seconds = Number(retryAfter);
            retryAfterMs = Number.isFinite(seconds)
              ? Math.max(500, seconds * 1000)
              : Math.max(500, Date.parse(retryAfter) - Date.now());
          }
          const reader = response.body?.getReader();
          const chunks: Uint8Array[] = [];
          let bytes = 0;
          if (reader) {
            try {
              while (true) {
                signal.throwIfAborted();
                const chunk = await reader.read();
                if (chunk.done) break;
                bytes += chunk.value.byteLength;
                budget.consume(chunk.value.byteLength);
                if (bytes > 16 * MiB) budget.exceeded('upstream_response');
                chunks.push(chunk.value);
              }
            } finally {
              await reader.cancel().catch(() => undefined);
              reader.releaseLock();
            }
          }
          signal.throwIfAborted();
          const body = Buffer.concat(chunks).toString('utf8');
          if (!response.ok) {
            if (source === 'map') {
              retryStatus =
                response.status === 429 || response.status === 408 || response.status >= 500;
              throw serviceUnavailable(`Map source returned HTTP ${response.status}.`, {
                reason: 'map_source_unavailable',
                retryable: true,
              });
            }
            if (response.status === 429 || response.status >= 500)
              throw serviceUnavailable(
                `USDM returned HTTP ${response.status}; retry the drought tool later.`,
                { retryable: true },
              );
            throw validationError(
              `USDM rejected the selector or date request (HTTP ${response.status}); check the drought reference identifiers.`,
              {
                reason: 'upstream_request_rejected',
                retryable: false,
                recovery: {
                  hint: 'Call drought_list_reference for supported identifiers and coverage, then retry the drought tool with those selectors and dates.',
                },
              },
            );
          }
          if (source === 'statistics' && /^\s*<(?:!doctype\s+html|html[\s>])/i.test(body))
            throw serviceUnavailable(
              'USDM returned an HTML response; retry the drought tool later.',
              { retryable: true },
            );
          return body;
        } catch (error) {
          budget.signal.throwIfAborted();
          const retryable = error instanceof McpError ? error.data?.retryable === true : true;
          if (!retryStatus || !retryable || attempt === 1) {
            if (error instanceof McpError) throw error;
            if (source === 'map')
              throw serviceUnavailable('Could not retrieve the map document.', {
                reason: 'map_source_unavailable',
                retryable: true,
              });
            throw serviceUnavailable(
              'USDM could not complete the request; retry the drought tool later.',
              { retryable: true },
            );
          }
          try {
            await delay(Math.min(retryAfterMs, workflowTimeoutMs), undefined, {
              signal: budget.signal,
            });
          } catch (delayError) {
            // timers/promises wraps the original abort reason in AbortError.
            budget.signal.throwIfAborted();
            throw delayError;
          }
        }
      }
      throw new Error('Unreachable retry state');
    } finally {
      release();
    }
  }
  private parameters(query: ObservationQuery): Record<string, string> {
    calendarDate(query.startDate);
    calendarDate(query.endDate);
    if (query.startDate > query.endDate)
      throw validationError('startDate must not follow endDate.', { reason: 'invalid_date_range' });
    if (
      !query.aoi ||
      !query.areas.length ||
      query.areas.some((area) => area.areaType !== query.areaType)
    )
      throw validationError('A canonical selector and its resolved areas are required.', {
        reason: 'invalid_area',
      });
    if (query.areaType === 'huc' && !query.hucLevel)
      throw validationError('HUC calls require hucLevel.', { reason: 'invalid_area' });
    return observationParameters(query);
  }
  private normalize<T>(
    rows: unknown[],
    query: ObservationQuery,
    budget: RequestBudget,
    component: 'metric' | 'dsci',
    project: (raw: Raw, area: Area, date: string) => T,
  ): T[] {
    const seen = new Set<string>();
    const output: T[] = [];
    for (const value of rows) {
      budget.signal.throwIfAborted();
      const parsed = RawRow.safeParse(value);
      if (!parsed.success) return shape();
      const raw = parsed.data;
      let date: string;
      try {
        date = sourceDate(raw.mapDate);
      } catch {
        return shape();
      }
      if (
        date < query.startDate ||
        date > query.endDate ||
        new Date(`${date}T00:00:00Z`).getUTCDay() !== 2
      )
        return shape();
      const area = observationIdentity(raw, query, component);
      if (!area) continue;
      const key = `${area.id}:${date}`;
      if (seen.has(key)) return shape('USDM returned duplicate geography/date observations.');
      seen.add(key);
      const row = project(raw, area, date);
      budget.retain(row);
      output.push(row);
    }
    return output;
  }
  /** Fetch metric observations with explicit bucket names and units. */
  async metric(query: MetricQuery, budget: RequestBudget): Promise<MetricObservation[]> {
    if (
      query.metric.startsWith('population_') &&
      !['us', 'state', 'county'].includes(query.areaType)
    )
      throw validationError('Population is supported only for US, state and county areas.', {
        reason: 'unsupported_metric',
      });
    const rows = await this.request(
      `${families[query.areaType]}/${endpoints[query.metric]}`,
      {
        ...this.parameters(query),
        statisticsType: query.statisticsType === 'cumulative' ? '1' : '2',
      },
      budget,
    );
    return this.normalize(rows, query, budget, 'metric', (raw, area, date) => {
      if (['none', 'd0', 'd1', 'd2', 'd3', 'd4'].some((key) => !Object.hasOwn(raw, key)))
        return shape('USDM omitted required metric buckets.');
      try {
        if (
          (raw.validStart && sourceDate(raw.validStart) !== date) ||
          (raw.validEnd && sourceDate(raw.validEnd) !== addDays(date, 6))
        )
          return shape('USDM returned an incompatible map validity interval.');
      } catch {
        return shape('USDM returned a malformed map validity interval.');
      }
      const values = [raw.none, raw.d0, raw.d1, raw.d2, raw.d3, raw.d4].map(
        (value) => value ?? null,
      );
      if (
        values.some(
          (value) =>
            value !== null && (value < 0 || (query.metric.endsWith('percent') && value > 100)),
        )
      )
        return shape();
      const keys =
        query.statisticsType === 'cumulative'
          ? ['none', 'd0_d4', 'd1_d4', 'd2_d4', 'd3_d4', 'd4']
          : ['none', 'd0_only', 'd1_only', 'd2_only', 'd3_only', 'd4_only'];
      return {
        ...area,
        mapDate: date,
        validStart: date,
        validEnd: addDays(date, 6),
        metric: query.metric,
        statisticsType: query.statisticsType,
        unit: metricUnit(query.metric),
        buckets: Object.fromEntries(keys.map((key, index) => [key, values[index]])) as Buckets,
      };
    });
  }
  /** Fetch upstream DSCI, never derive an index from rounded buckets. */
  async dsci(query: ObservationQuery, budget: RequestBudget): Promise<DsciObservation[]> {
    const rows = await this.request(
      `${families[query.areaType]}/GetDSCI`,
      this.parameters(query),
      budget,
    );
    return this.normalize(rows, query, budget, 'dsci', (raw, area, date) => ({
      ...area,
      mapDate: date,
      dsci: raw.dsci ?? null,
    }));
  }
  /** Fetch authoritative county week counts or window-bounded streaks. */
  async weeks(query: WeeksQuery, budget: RequestBudget): Promise<WeeksObservation[]> {
    calendarDate(query.startDate);
    calendarDate(query.endDate);
    if (query.startDate > query.endDate)
      throw validationError('startDate must not follow endDate.', { reason: 'invalid_date_range' });
    const selected = 'state' in query.selector ? query.selector : null;
    const state = selected
      ? referenceBundle.states.find((row) => row.state === selected.state)
      : undefined;
    if (
      (selected
        ? !state ||
          (selected.county !== undefined &&
            (!/^\d{5}$/.test(selected.county) || !selected.county.startsWith(state.id)))
        : query.mode !== 'non_consecutive') ||
      !Number.isSafeInteger(query.minWeeks) ||
      query.minWeeks < 1
    )
      throw validationError('Supply supported state postal codes and a positive minWeeks.', {
        reason: 'invalid_area',
      });
    const consecutive = query.mode === 'consecutive';
    const rows = await this.request(
      `ConsecutiveNonConsecutiveStatistics/${consecutive ? 'GetConsecutiveWeeksCounty' : 'GetNonConsecutiveStatisticsCounty'}`,
      {
        aoi: selected ? (selected.county ?? selected.state) : '',
        startdate: upstreamDate(query.startDate),
        enddate: upstreamDate(query.endDate),
        dx: query.minCategory.slice(1),
        minimumweeks: String(query.minWeeks),
      },
      budget,
    );
    const schema = consecutive ? streakSchema : totalSchema;
    const finalMonday = addDays(query.endDate, 6);
    const seen = new Set<string>();
    return rows.map((row) => {
      const parsed = schema.safeParse(row);
      if (!parsed.success) return shape();
      const raw = parsed.data;
      const jurisdiction = state ?? referenceBundle.states.find((row) => row.state === raw.state);
      if (
        !jurisdiction ||
        jurisdiction.state !== raw.state ||
        !raw.fips.startsWith(jurisdiction.id) ||
        (selected?.county !== undefined && raw.fips !== selected.county)
      )
        return shape();
      let item: WeeksObservation;
      if ('consecutiveWeeks' in raw) {
        let startDate: string;
        let endDate: string;
        try {
          startDate = sourceDate(raw.startDate);
          endDate = sourceDate(raw.endDate);
        } catch {
          return shape();
        }
        if (
          startDate < query.startDate ||
          endDate > finalMonday ||
          endDate < startDate ||
          addDays(startDate, raw.consecutiveWeeks * 7 - 1) !== endDate
        )
          return shape();
        item = {
          ...raw,
          startDate,
          endDate,
          startMayExtendEarlier: startDate === query.startDate,
          endMayContinue: endDate === finalMonday,
        };
      } else item = raw;
      const key = `${item.fips}:${item.startDate ?? ''}`;
      if (seen.has(key)) return shape();
      seen.add(key);
      budget.retain(item);
      return item;
    });
  }
}
/** Process-shared default client; tests can inject fetch through the constructor. */
export const usdmClient = new UsdmClient();
