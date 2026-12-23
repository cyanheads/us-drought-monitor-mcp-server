/**
 * @fileoverview Bounded published-week drought workflows and complete analytical producers.
 * @module services/drought/drought-service
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  configurationError,
  notFound,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { comparisonPreviewLimit } from '../../config/page-limits.js';
import { AVAILABLE_FROM, addDays, calendarDate, mapDate, mapRange } from './dates.js';
import { referenceBundle, resolveGeography, resolveState } from './reference-data.js';
import {
  type Area,
  type Geography,
  type Metric,
  type MetricObservation,
  metricUnit,
  POPULATION_INTERPRETATION,
  provenance,
  type StatisticsType,
  type WeeksObservation,
} from './types.js';
import {
  type ObservationQuery,
  RequestBudget,
  type UsdmClient,
  usdmClient,
} from './usdm-client.js';
import type {
  ComparisonRow,
  DateRun,
  MetadataPages,
  StageHandle,
  WeeklyRow,
} from './workflow-schema.js';
import { CategoricalBucketsSchema, CumulativeBucketsSchema } from './workflow-schema.js';

/** Complete producer rows cross this boundary before preview selection or staging. */
export interface StageRequest {
  canvas_id?: string;
  exactPreview?: true;
  kind: 'timeseries' | 'comparison';
  limit?: number;
  metadata: Record<string, unknown>;
  rows: WeeklyRow[] | ComparisonRow[];
  signal: AbortSignal;
}
/** Return every inline row or a preview with a handle to the complete table. */
export type StageProducer = (request: StageRequest) => Promise<{
  rows: WeeklyRow[] | ComparisonRow[];
  staging: StageHandle | null;
  metadata?: Record<string, unknown>;
}>;
/** Losslessly encode dates without merging gaps. */
export function dateRuns(dates: string[]): DateRun[] {
  const runs: DateRun[] = [];
  for (const date of [...new Set(dates)].sort()) {
    const last = runs.at(-1);
    if (last && addDays(last.endMapDate, 7) === date) last.endMapDate = date;
    else runs.push({ startMapDate: date, endMapDate: date, stepDays: 7 });
  }
  return runs;
}
const key = (area: Area, date: string) => `${area.areaType}:${area.id}:${date}`;
const legacyConnecticut = new Set([
  '09001',
  '09003',
  '09005',
  '09007',
  '09009',
  '09011',
  '09013',
  '09015',
]);
const legacyGuidance =
  'USDM serves Connecticut by planning region, whose boundaries differ from legacy counties. Call drought_list_reference with topic: counties, state: CT and select a planning-region identifier.';
/** Return whether an area is one of the eight legacy Connecticut county FIPS. */
export function isLegacyConnecticutCounty(area: Area | null | undefined): boolean {
  return area?.areaType === 'county' && legacyConnecticut.has(area.id);
}
function legacyNotice(areas: Area[]): string | undefined {
  return areas.some(isLegacyConnecticutCounty) ? legacyGuidance : undefined;
}
function rangeWeeks(start: string, end: string): number {
  return Math.floor((Date.parse(end) - Date.parse(start)) / 604800000) + 1;
}
function failLarge(component: string): never {
  throw validationError(
    'The complete dataset exceeds acquisition or cache quotas; use fewer areas or a shorter date range in the same drought tool.',
    { reason: 'dataset_too_large', component },
  );
}
const inlineProducer: StageProducer = (request) => {
  request.signal.throwIfAborted();
  if (request.canvas_id)
    throw configurationError(
      'This complete result requires analytical staging; enable the drought dataframe installation and retry the same request.',
      { reason: 'canvas_unavailable' },
    );
  return Promise.resolve({ rows: request.rows, staging: null });
};
/** Inputs use canonical public names; blank optional strings are unset. */
export interface TimeseriesInput {
  areas: Geography[];
  canvas_id?: string | undefined;
  endDate: string;
  limit?: number | undefined;
  metric?: Metric | undefined;
  startDate: string;
  statisticsType?: StatisticsType | undefined;
}
export interface CompareInput {
  baselineDate?: string | undefined;
  canvas_id?: string | undefined;
  date?: string | undefined;
  direction?: 'asc' | 'desc' | undefined;
  limit?: number | undefined;
  metric?: 'dsci' | 'd2_d4' | 'd3_d4' | undefined;
  scope: 'states' | 'counties';
  state?: string | undefined;
}
export interface WeeksInput {
  county?: string | undefined;
  cursor?: string | undefined;
  endDate: string;
  limit?: number | undefined;
  minCategory: 'D0' | 'D1' | 'D2' | 'D3' | 'D4';
  minWeeks: number;
  mode?: 'consecutive' | 'non_consecutive' | undefined;
  startDate: string;
  states?: string[] | undefined;
}
type LatestPublication = { date: string; expires: number; urls: string[]; retrievedAt: string };
type ResolvedGeographies = { areas: Area[]; unbundled: Set<string>; notices: string[] };
/** Conservative allowance above the largest captured county, HUC and climate metric rows. */
const batchRowBytes = 320;
const plannedResponseBytes = 8 * 1024 * 1024;
/** Orchestrates immutable references and the fixed upstream client, without user-store writes. */
export class DroughtService {
  private latestCache: LatestPublication | undefined;
  private latestFlight:
    | {
        controller: AbortController;
        budget: RequestBudget;
        users: number;
        promise: Promise<LatestPublication>;
      }
    | undefined;
  private readonly weeksCache = new Map<
    string,
    {
      binding: string;
      expires: number;
      bytes: number;
      result: Awaited<ReturnType<DroughtService['fetchWeeks']>>;
    }
  >();
  constructor(
    private readonly client: UsdmClient = usdmClient,
    private readonly stage: StageProducer = inlineProducer,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async latest(budget: RequestBudget): Promise<string> {
    budget.signal.throwIfAborted();
    if (!this.latestCache || this.latestCache.expires <= this.now().getTime()) {
      if (!this.latestFlight) {
        const controller = new AbortController();
        const sharedBudget = new RequestBudget(controller.signal);
        const promise = (async () => {
          const today = this.now().toISOString().slice(0, 10);
          const rows = await this.client.dsci(
            {
              areaType: 'us',
              aoi: 'conus',
              areas: [{ areaType: 'us', id: 'conus', name: 'CONUS' }],
              startDate: mapDate(addDays(today, -14)),
              endDate: mapDate(today),
            },
            sharedBudget,
          );
          const date = rows
            .map((row) => row.mapDate)
            .sort()
            .at(-1);
          if (!date)
            throw serviceUnavailable(
              'USDM has no usable latest publication; retry drought_get_current_severity later.',
              { reason: 'publication_unavailable', retryable: true },
            );
          return {
            date,
            expires: this.now().getTime() + 300_000,
            urls: [...sharedBudget.sourceUrls],
            retrievedAt: sharedBudget.retrievedAt,
          };
        })();
        this.latestFlight = { controller, budget: sharedBudget, users: 0, promise };
      }
      const flight = this.latestFlight;
      flight.users++;
      try {
        const publication = await new Promise<LatestPublication>((resolve, reject) => {
          const abort = () => reject(budget.signal.reason);
          budget.signal.addEventListener('abort', abort, { once: true });
          flight.promise.then(
            (value) => {
              budget.signal.removeEventListener('abort', abort);
              resolve(value);
            },
            (error: unknown) => {
              budget.signal.removeEventListener('abort', abort);
              reject(error);
            },
          );
        });
        budget.signal.throwIfAborted();
        for (const url of publication.urls) budget.claim(url);
        budget.consume(flight.budget.bytes);
        this.latestCache = publication;
      } finally {
        if (--flight.users === 0 && this.latestFlight === flight) {
          this.latestFlight = undefined;
          flight.controller.abort();
        }
      }
    }
    budget.signal.throwIfAborted();
    for (const url of this.latestCache.urls) budget.sourceUrls.add(url);
    return this.latestCache.date;
  }
  private resolve(inputs: Geography[]): ResolvedGeographies {
    if (!inputs.length || inputs.length > 100)
      throw validationError('Supply one to 100 explicit areas.', { reason: 'invalid_area' });
    const first = inputs[0];
    if (
      !first ||
      inputs.some(
        (area) =>
          area.areaType !== first.areaType ||
          (area.areaType === 'huc' && first.areaType === 'huc' && area.hucLevel !== first.hucLevel),
      )
    )
      throw validationError('All areas must share their geography type and HUC level.', {
        reason: 'invalid_area',
      });
    const areas = new Map<string, Area>();
    const unbundled = new Set<string>();
    const notices = new Set<string>();
    for (const input of inputs) {
      const resolution = resolveGeography(input);
      if (resolution.notice) notices.add(resolution.notice);
      for (const area of resolution.areas) {
        areas.set(area.id, area);
        if (resolution.requiresLookup) unbundled.add(area.id);
      }
    }
    return {
      areas: [...areas.values()].sort((a, b) => a.id.localeCompare(b.id)),
      unbundled,
      notices: [...notices],
    };
  }
  private queries(
    { areas, unbundled }: ResolvedGeographies,
    startDate: string,
    endDate: string,
  ): ObservationQuery[] {
    const first = areas[0];
    if (!first) return [];
    const query = (
      selected: Area[],
      aoi: string,
      start = startDate,
      end = endDate,
    ): ObservationQuery => ({
      areaType: first.areaType,
      areas: selected,
      aoi,
      startDate: start,
      endDate: end,
      ...(first.hucLevel ? { hucLevel: first.hucLevel } : {}),
    });
    if (first.areaType === 'state' || first.areaType === 'us')
      return [
        query(
          areas,
          first.areaType === 'us' &&
            areas.length === 2 &&
            areas.some((area) => area.id === 'conus') &&
            areas.some((area) => area.id === 'total')
            ? 'us'
            : areas.map((area) => area.id).join(','),
        ),
      ];
    if (
      first.areaType === 'tribal' ||
      first.areaType === 'river_forecast_center' ||
      areas.length === 1
    )
      return areas.map((area) => query([area], area.id));
    const known = areas.filter((area) => !unbundled.has(area.id));
    const queries = areas
      .filter((area) => unbundled.has(area.id))
      .map((area) => query([area], area.id));
    if (!known.length) return queries;
    const aoi = known.map((area) => area.id).join(',');
    const windowWeeks = Math.floor(plannedResponseBytes / (known.length * batchRowBytes));
    const weeks = rangeWeeks(startDate, endDate);
    for (let offset = 0; offset < weeks; offset += windowWeeks) {
      const start = addDays(startDate, offset * 7);
      const end = addDays(startDate, (Math.min(weeks, offset + windowWeeks) - 1) * 7);
      queries.push(query(known, aoi, start, end));
    }
    return queries;
  }
  private clipped(startDate: string, endDate: string, latest: string) {
    const start = startDate < AVAILABLE_FROM ? AVAILABLE_FROM : startDate;
    const end = endDate > latest ? latest : endDate;
    return start <= end ? { startDate: start, endDate: end } : null;
  }
  private source(budget: RequestBudget, population = false) {
    return {
      ...provenance([...budget.sourceUrls], budget.retrievedAt),
      ...(population ? { populationInterpretation: POPULATION_INTERPRETATION } : {}),
    };
  }

  /** Full normalized series producer, before staging or preview selection. */
  async produceTimeseries(input: TimeseriesInput, signal: AbortSignal) {
    const resolved = this.resolve(input.areas);
    const { areas, notices } = resolved;
    const metric = input.metric ?? 'area_percent';
    const statisticsType = input.statisticsType ?? 'cumulative';
    if (
      metric.startsWith('population_') &&
      !['us', 'state', 'county'].includes(areas[0]?.areaType ?? '')
    )
      throw validationError('Population is available only for US, states and counties.', {
        reason: 'unsupported_metric',
      });
    const snapped = mapRange(input.startDate, input.endDate);
    const budget = new RequestBudget(signal);
    let acquisitionStart = snapped.startDate;
    if (acquisitionStart < AVAILABLE_FROM) acquisitionStart = AVAILABLE_FROM;
    const preliminary = this.queries(resolved, acquisitionStart, snapped.endDate);
    budget.preflight(1 + preliminary.length * 2);
    const latestMapDate = await this.latest(budget);
    const effectiveRange = this.clipped(snapped.startDate, snapped.endDate, latestMapDate);
    const queries = effectiveRange
      ? this.queries(resolved, effectiveRange.startDate, effectiveRange.endDate)
      : [];
    budget.preflight(budget.requests + queries.length * 2);
    const parts = await budget.all(
      queries.map(async (query) =>
        budget.all([
          this.client.metric({ ...query, metric, statisticsType }, budget),
          this.client.dsci(query, budget),
        ]),
      ),
    );
    const metrics = parts.flatMap(([rows]) => rows);
    const indexes = new Map(
      parts.flatMap(([, rows]) => rows).map((row) => [key(row, row.mapDate), row.dsci]),
    );
    const rows: WeeklyRow[] = metrics
      .sort((a, b) => a.id.localeCompare(b.id) || a.mapDate.localeCompare(b.mapDate))
      .map((row, index) => {
        const dsci = indexes.get(key(row, row.mapDate)) ?? null;
        return {
          ...row,
          row_id: index + 1,
          dsci,
          dsciStatus: dsci === null ? 'missing' : 'available',
        };
      });
    const observed = new Set(rows.map((row) => key(row, row.mapDate)));
    const missingObservations: {
      area: Area;
      component: 'metric' | 'dsci';
      count: number;
      mapDateRuns: DateRun[];
    }[] = [];
    if (effectiveRange) {
      const calendar: string[] = [];
      for (
        let date = effectiveRange.startDate;
        date <= effectiveRange.endDate;
        date = addDays(date, 7)
      )
        calendar.push(date);

      for (const area of areas) {
        budget.signal.throwIfAborted();
        for (const component of ['metric', 'dsci'] as const) {
          const mapDateRuns: DateRun[] = [];
          let count = 0;
          let run: DateRun | undefined;
          for (const date of calendar) {
            const observation = key(area, date);
            const missing =
              component === 'metric'
                ? !observed.has(observation)
                : indexes.get(observation) == null;
            if (!missing) {
              run = undefined;
              continue;
            }
            count++;
            if (run) run.endMapDate = date;
            else {
              run = { startMapDate: date, endMapDate: date, stepDays: 7 };
              mapDateRuns.push(run);
            }
          }
          if (count) missingObservations.push({ area, component, count, mapDateRuns });
        }
      }
    }
    const peak = (values: { date: string; value: number | null }[]) => {
      const available = values.filter(
        (item): item is { date: string; value: number } => item.value !== null,
      );
      if (!available.length) return null;
      const value = Math.max(...available.map((item) => item.value));
      return {
        value,
        mapDateRuns: dateRuns(
          available.filter((item) => item.value === value).map((item) => item.date),
        ),
      };
    };
    const summary = areas.map((area) => {
      const selected = rows.filter((row) => row.id === area.id);
      const severity = peak(
        selected.map((row) => ({
          date: row.mapDate,
          value:
            'd3_d4' in row.buckets
              ? row.buckets.d3_d4
              : row.buckets.d3_only === null || row.buckets.d4_only === null
                ? null
                : row.buckets.d3_only + row.buckets.d4_only,
        })),
      );
      return {
        area,
        observationCount: selected.length,
        firstMapDate: selected[0]?.mapDate ?? null,
        lastMapDate: selected.at(-1)?.mapDate ?? null,
        peakDsci: peak(selected.map((row) => ({ date: row.mapDate, value: row.dsci }))),
        peakD3D4: severity ? { ...severity, unit: metricUnit(metric) } : null,
      };
    });
    const guidance = [...notices, legacyNotice(areas)].filter(Boolean).join(' ');
    const metadata = {
      areas,
      requestedRange: { startDate: input.startDate, endDate: input.endDate },
      effectiveRange,
      latestMapDate,
      metric,
      statisticsType,
      unit: metricUnit(metric),
      rowCount: rows.length,
      missingAreas: areas.filter((area) => !rows.some((row) => row.id === area.id)),
      missingObservations,
      summary,
      ...(guidance ? { guidance } : {}),
      provenance: this.source(budget, metric.startsWith('population_')),
    };
    return { rows, metadata, signal: budget.signal };
  }
  /** Stage complete rows only when needed; otherwise return every inline observation. */
  async timeseries(input: TimeseriesInput, signal: AbortSignal, stage: StageProducer = this.stage) {
    const full = await this.produceTimeseries(input, signal);
    const staged = await stage({
      kind: 'timeseries',
      ...full,
      ...(input.limit === undefined ? {} : { limit: input.limit, exactPreview: true as const }),
      ...(input.canvas_id ? { canvas_id: input.canvas_id } : {}),
    });
    return {
      ...full.metadata,
      ...staged.metadata,
      ...(staged.metadata && 'metadata_pages' in staged.metadata
        ? { metadata_pages: staged.metadata.metadata_pages as MetadataPages }
        : {}),
      rows: staged.rows as WeeklyRow[],
      staging: staged.staging,
    };
  }

  /** Bind an inline cursor to all filters that affect the series or its metadata. */
  timeseriesBinding(input: TimeseriesInput): string {
    const { areas, notices } = this.resolve(input.areas);
    return JSON.stringify([
      areas,
      notices,
      input.startDate,
      input.endDate,
      input.metric ?? 'area_percent',
      input.statisticsType ?? 'cumulative',
    ]);
  }

  /** Exact-week snapshot with authoritative 4/52-week DSCI baselines. */
  async current(input: { area: Geography; date?: string | undefined }, signal: AbortSignal) {
    const resolved = this.resolve([input.area]);
    const { areas, notices } = resolved;
    if (input.date) calendarDate(input.date);
    const budget = new RequestBudget(signal, 7);
    const latestMapDate = await this.latest(budget);
    const effectiveMapDate = input.date ? mapDate(input.date) : latestMapDate;
    const populationSupported = ['us', 'state', 'county'].includes(input.area.areaType);
    const base = {
      found: false,
      requestedArea: input.area,
      resolvedAreas: areas,
      requestedDate: input.date || null,
      effectiveMapDate,
      latestMapDate,
      availableFrom: AVAILABLE_FROM,
    };
    if (effectiveMapDate < AVAILABLE_FROM || effectiveMapDate > latestMapDate)
      return {
        ...base,
        snapshots: [],
        guidance: [
          ...notices,
          legacyNotice(areas) ??
            `Published maps span ${AVAILABLE_FROM} through ${latestMapDate}; call drought_list_reference with topic coverage.`,
        ].join(' '),
        provenance: this.source(budget, populationSupported),
      };
    const queries = this.queries(resolved, effectiveMapDate, effectiveMapDate);
    budget.preflight(budget.requests + queries.length * (populationSupported ? 5 : 4));
    let baselineStart = addDays(effectiveMapDate, -364);
    if (baselineStart < AVAILABLE_FROM) baselineStart = AVAILABLE_FROM;
    const components = await budget.all(
      queries.map(async (query) => {
        const [cumulative, categorical, miles, population, dsci] = await budget.all([
          this.client.metric(
            { ...query, metric: 'area_percent', statisticsType: 'cumulative' },
            budget,
          ),
          this.client.metric(
            { ...query, metric: 'area_percent', statisticsType: 'categorical' },
            budget,
          ),
          this.client.metric(
            { ...query, metric: 'area_sq_miles', statisticsType: 'cumulative' },
            budget,
          ),
          populationSupported
            ? this.client.metric(
                { ...query, metric: 'population_count', statisticsType: 'cumulative' },
                budget,
              )
            : Promise.resolve([] as MetricObservation[]),
          this.client.dsci(
            {
              ...query,
              startDate: baselineStart,
            },
            budget,
          ),
        ]);
        return { cumulative, categorical, miles, population, dsci };
      }),
    );
    const missing: string[] = [];
    const snapshots = areas.flatMap((area) => {
      const match = (name: 'cumulative' | 'categorical' | 'miles' | 'population') =>
        components
          .flatMap((part) => part[name])
          .find((row) => row.id === area.id && row.mapDate === effectiveMapDate);
      const cumulative = match('cumulative');
      const categorical = match('categorical');
      const miles = match('miles');
      for (const [name, row] of [
        ['areaPercentCumulative', cumulative],
        ['areaPercentCategorical', categorical],
        ['areaSqMilesCumulative', miles],
      ] as const)
        if (!row) missing.push(`${area.id}: ${name}`);
      if (!cumulative || !categorical || !miles) return [];
      const dsciRows = components.flatMap((part) => part.dsci);
      const dsci =
        dsciRows.find((row) => row.id === area.id && row.mapDate === effectiveMapDate)?.dsci ??
        null;
      const population = match('population');
      const delta = (days: number) => {
        const baselineMapDate = addDays(effectiveMapDate, -days);
        const baselineDsci =
          baselineMapDate < AVAILABLE_FROM
            ? null
            : (dsciRows.find((row) => row.id === area.id && row.mapDate === baselineMapDate)
                ?.dsci ?? null);
        return {
          baselineMapDate,
          baselineDsci,
          delta: dsci !== null && baselineDsci !== null ? dsci - baselineDsci : null,
          status:
            baselineMapDate < AVAILABLE_FROM
              ? ('before_coverage' as const)
              : dsci === null || baselineDsci === null
                ? ('missing' as const)
                : ('available' as const),
        };
      };
      return [
        {
          ...area,
          mapDate: effectiveMapDate,
          validStart: effectiveMapDate,
          validEnd: addDays(effectiveMapDate, 6),
          areaPercentCumulative: CumulativeBucketsSchema.parse(cumulative.buckets),
          areaPercentCategorical: CategoricalBucketsSchema.parse(categorical.buckets),
          areaSqMilesCumulative: CumulativeBucketsSchema.parse(miles.buckets),
          populationCountCumulative: population
            ? CumulativeBucketsSchema.parse(population.buckets)
            : null,
          populationStatus: !populationSupported
            ? ('unsupported' as const)
            : population
              ? ('available' as const)
              : ('missing' as const),
          dsci,
          dsciStatus: dsci === null ? ('missing' as const) : ('available' as const),
          dsciChange4Weeks: delta(28),
          dsciChange52Weeks: delta(364),
        },
      ];
    });
    return {
      ...base,
      found: snapshots.length > 0,
      snapshots,
      guidance:
        [
          ...notices,
          legacyNotice(areas) ??
            (missing.length
              ? `Missing required observations: ${missing.join('; ')}. Missing data does not mean no drought; call drought_list_reference for the geography type.`
              : snapshots.length
                ? null
                : 'No snapshot observations are available for this geography and week; call drought_list_reference for the geography type.'),
        ]
          .filter(Boolean)
          .join(' ') || null,
      provenance: this.source(budget, populationSupported),
    };
  }

  /** Produce the entire comparable population before any top-limit preview. */
  async produceComparison(input: CompareInput, signal: AbortSignal) {
    if (input.scope === 'states' && input.state)
      throw validationError('state is valid only for county scope.', { reason: 'invalid_area' });
    const state = input.state ? resolveState(input.state).state : undefined;
    const includedStates = referenceBundle.states
      .map((area) => area.state)
      .filter((value): value is string => !!value && (!state || value === state));
    const areas: Area[] = (
      input.scope === 'states' ? referenceBundle.states : referenceBundle.counties
    ).filter(
      (area) =>
        (!state || area.state === state) &&
        !(area.areaType === 'county' && legacyConnecticut.has(area.id)),
    );
    if (input.date) calendarDate(input.date);
    if (input.baselineDate) calendarDate(input.baselineDate);
    if (input.date && input.baselineDate && input.baselineDate > input.date)
      throw validationError('baselineDate must not follow date.', { reason: 'invalid_date_range' });
    const budget = new RequestBudget(signal, input.baselineDate ? 3 : 2);
    const latestMapDate = await this.latest(budget);
    const targetMapDate = input.date ? mapDate(input.date) : latestMapDate;
    const baselineMapDate = input.baselineDate ? mapDate(input.baselineDate) : null;
    if (baselineMapDate && baselineMapDate > targetMapDate)
      throw validationError('baselineDate must not follow the target.', {
        reason: 'invalid_date_range',
      });
    const metric = input.metric ?? 'dsci';
    const acquire = async (date: string) => {
      if (date < AVAILABLE_FROM || date > latestMapDate) return new Map<string, number | null>();
      const query: ObservationQuery = {
        areaType: input.scope === 'states' ? 'state' : 'county',
        aoi:
          input.scope === 'states'
            ? areas.map((area) => area.id).join(',')
            : includedStates.join(','),
        areas,
        filterToRequested: input.scope === 'counties',
        startDate: date,
        endDate: date,
      };
      const rows =
        metric === 'dsci'
          ? await this.client.dsci(query, budget)
          : await this.client.metric(
              { ...query, metric: 'area_percent', statisticsType: 'cumulative' },
              budget,
            );
      return new Map(
        rows.map((row) => [
          row.id,
          'dsci' in row
            ? row.dsci
            : 'd2_d4' in row.buckets
              ? row.buckets[metric === 'd2_d4' ? 'd2_d4' : 'd3_d4']
              : null,
        ]),
      );
    };
    const publishedDates =
      targetMapDate >= AVAILABLE_FROM &&
      targetMapDate <= latestMapDate &&
      (baselineMapDate === null ||
        (baselineMapDate >= AVAILABLE_FROM && baselineMapDate <= latestMapDate));
    const [target, baseline] = publishedDates
      ? await budget.all([
          acquire(targetMapDate),
          baselineMapDate
            ? acquire(baselineMapDate)
            : Promise.resolve(new Map<string, number | null>()),
        ])
      : [new Map<string, number | null>(), new Map<string, number | null>()];
    const excludedAreas: { area: Area; missing: ('target' | 'baseline')[] }[] = [];
    const rows: ComparisonRow[] = [];
    for (const area of publishedDates ? areas : []) {
      const targetValue = target.get(area.id) ?? null;
      const baselineValue = baseline.get(area.id) ?? null;
      const missing: ('target' | 'baseline')[] = [];
      if (targetValue === null) missing.push('target');
      if (baselineMapDate && baselineValue === null) missing.push('baseline');
      if (missing.length) {
        excludedAreas.push({ area, missing });
        continue;
      }
      if (targetValue === null) continue;
      const change = baselineValue === null ? null : targetValue - baselineValue;
      rows.push({
        ...area,
        row_id: 0,
        targetValue,
        baselineValue,
        change,
        rankedValue: baselineMapDate ? (change as number) : targetValue,
        rank: 0,
      });
    }
    rows.sort(
      (a, b) =>
        (input.direction === 'asc' ? 1 : -1) * (a.rankedValue - b.rankedValue) ||
        a.id.localeCompare(b.id),
    );
    rows.forEach((row, index) => {
      row.row_id = index + 1;
      row.rank =
        index > 0 && rows[index - 1]?.rankedValue === row.rankedValue
          ? (rows[index - 1]?.rank as number)
          : index + 1;
    });
    const metadata = {
      scope: input.scope,
      state: state ?? null,
      includedStates,
      metric,
      unit: metric === 'dsci' ? ('index' as const) : ('percent' as const),
      changeUnit: metric === 'dsci' ? ('index' as const) : ('percentage_points' as const),
      targetMapDate,
      baselineMapDate,
      comparedCount: rows.length,
      excludedAreas,
      provenance: this.source(budget),
    };
    return { rows, metadata, signal: budget.signal };
  }
  /** Return complete ranked rows inline, or pass all rows to the staging adapter. */
  async compare(input: CompareInput, signal: AbortSignal, stage: StageProducer = this.stage) {
    const full = await this.produceComparison(input, signal);
    const staged = await stage({
      kind: 'comparison',
      ...full,
      ...(input.limit === undefined
        ? { limit: comparisonPreviewLimit }
        : { limit: input.limit, exactPreview: true as const }),
      ...(input.canvas_id ? { canvas_id: input.canvas_id } : {}),
    });
    return {
      ...full.metadata,
      rows: staged.rows as ComparisonRow[],
      staging: staged.staging,
    };
  }

  /** Bind a ranking cursor without looking up the latest publication again. */
  comparisonBinding(input: CompareInput): string {
    if (input.date) calendarDate(input.date);
    if (input.baselineDate) calendarDate(input.baselineDate);
    if (input.date && input.baselineDate && input.baselineDate > input.date)
      throw validationError('baselineDate must not follow date.', { reason: 'invalid_date_range' });
    return JSON.stringify([
      input.scope,
      input.state ? resolveState(input.state).id : null,
      input.date ? mapDate(input.date) : null,
      input.baselineDate ? mapDate(input.baselineDate) : null,
      input.metric ?? 'dsci',
      input.direction ?? 'desc',
    ]);
  }

  private async fetchWeeks(
    input: WeeksInput,
    resolvedCounty: Area | undefined,
    signal: AbortSignal,
  ) {
    if (input.states?.length && input.county)
      throw validationError('Supply states or county, never both.', { reason: 'invalid_area' });
    const countyState =
      resolvedCounty?.state ??
      referenceBundle.states.find((area) => area.id === resolvedCounty?.id.slice(0, 2))?.state;
    const county =
      resolvedCounty && countyState ? { ...resolvedCounty, state: countyState } : resolvedCounty;
    if (county && !county.state)
      throw notFound(
        'County state cannot be resolved; use a supported county identifier from drought_list_reference.',
        { reason: 'unknown_area' },
      );
    const states = [
      ...new Set(
        county
          ? [county.state as string]
          : input.states?.length
            ? input.states.map((state) => resolveState(state).state as string)
            : referenceBundle.states.map((state) => state.state as string),
      ),
    ].sort();
    const snapped = mapRange(input.startDate, input.endDate);
    if (input.minWeeks > rangeWeeks(snapped.startDate, snapped.endDate))
      throw validationError(
        'minWeeks exceeds the inclusive requested map weeks; lower minWeeks or widen startDate and endDate.',
        {
          reason: 'invalid_date_range',
        },
      );
    const budget = new RequestBudget(signal, 1 + states.length);
    const latestMapDate = await this.latest(budget);
    const effectiveRange = this.clipped(snapped.startDate, snapped.endDate, latestMapDate);
    const mode = input.mode ?? 'consecutive';
    const rows =
      effectiveRange &&
      input.minWeeks <= rangeWeeks(effectiveRange.startDate, effectiveRange.endDate)
        ? (
            await budget.all(
              states.map((state) =>
                this.client.weeks(
                  {
                    states: [state],
                    ...effectiveRange,
                    minCategory: input.minCategory,
                    minWeeks: input.minWeeks,
                    mode,
                  },
                  budget,
                ),
              ),
            )
          ).flat()
        : [];
    const filtered = rows
      .filter((row) => !county || row.fips === county.id)
      .sort(
        (a, b) =>
          a.fips.localeCompare(b.fips) || (a.startDate ?? '').localeCompare(b.startDate ?? ''),
      );
    const metadata = {
      mode,
      minCategory: input.minCategory,
      minWeeks: input.minWeeks,
      thresholdRule: 'any_area_at_or_above' as const,
      states,
      county: county ?? null,
      requestedRange: { startDate: input.startDate, endDate: input.endDate },
      effectiveRange,
      latestMapDate,
      totalCount: filtered.length,
      ...(county && legacyNotice([county]) ? { guidance: legacyNotice([county]) } : {}),
      provenance: this.source(budget),
    };
    return { metadata, rows: filtered };
  }
  /** Immutable five-minute query-bound paging; cursors never refresh publication windows. */
  async weeks(input: WeeksInput, signal: AbortSignal) {
    const requestedCounty = input.county
      ? resolveGeography({ areaType: 'county', aoi: input.county })
      : undefined;
    const county = requestedCounty?.areas[0];
    const binding = createHash('sha256')
      .update(
        JSON.stringify({
          ...input,
          cursor: undefined,
          limit: undefined,
          mode: input.mode ?? 'consecutive',
          states: input.states
            ? [...new Set(input.states.map((state) => resolveState(state).id))].sort()
            : undefined,
          county: county?.id,
        }),
      )
      .digest('hex');
    const now = this.now().getTime();
    for (const [id, entry] of this.weeksCache) if (entry.expires <= now) this.weeksCache.delete(id);
    let id: string;
    let offset = 0;
    let cached: {
      binding: string;
      expires: number;
      bytes: number;
      result: Awaited<ReturnType<DroughtService['fetchWeeks']>>;
    };
    if (input.cursor) {
      try {
        const cursor: unknown = JSON.parse(Buffer.from(input.cursor, 'base64url').toString());
        if (
          !cursor ||
          typeof cursor !== 'object' ||
          !('id' in cursor) ||
          typeof cursor.id !== 'string' ||
          !('offset' in cursor) ||
          typeof cursor.offset !== 'number' ||
          !Number.isSafeInteger(cursor.offset) ||
          cursor.offset < 0
        )
          throw new Error('cursor');
        const entry = this.weeksCache.get(cursor.id);
        if (!entry || entry.binding !== binding || cursor.offset >= entry.result.rows.length)
          throw new Error('cursor');
        id = cursor.id;
        offset = cursor.offset;
        cached = entry;
        this.weeksCache.delete(id);
        this.weeksCache.set(id, entry);
      } catch {
        throw validationError(
          'Weeks cursor is invalid, expired or its filters changed; restart without cursor.',
          { reason: 'invalid_cursor' },
        );
      }
    } else {
      const result = await this.fetchWeeks(input, county, signal);
      const bytes = Buffer.byteLength(JSON.stringify(result));
      if (bytes > 64 * 1024 * 1024) failLarge('weeks_cache');
      while (
        this.weeksCache.size >= 32 ||
        [...this.weeksCache.values()].reduce((sum, entry) => sum + entry.bytes, 0) + bytes >
          64 * 1024 * 1024
      ) {
        const oldest = this.weeksCache.keys().next().value;
        if (oldest) this.weeksCache.delete(oldest);
        else break;
      }
      id = randomUUID();
      cached = { binding, expires: now + 300_000, bytes, result };
      this.weeksCache.set(id, cached);
    }
    const rows: WeeksObservation[] = cached.result.rows.slice(offset, offset + (input.limit ?? 25));
    signal.throwIfAborted();
    const guidance = [requestedCounty?.notice, cached.result.metadata.guidance]
      .filter(Boolean)
      .join(' ');
    return {
      ...cached.result.metadata,
      ...(guidance ? { guidance } : {}),
      rows,
      nextCursor:
        offset + rows.length < cached.result.rows.length
          ? Buffer.from(JSON.stringify({ id, offset: offset + rows.length })).toString('base64url')
          : null,
      hasMore: offset + rows.length < cached.result.rows.length,
    };
  }
}
/** Process-local workflow service, with no persistent user state. */
export const droughtService = new DroughtService();
