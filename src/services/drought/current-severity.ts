/**
 * @fileoverview Exact-week severity and its four- and 52-week DSCI baselines.
 * @module services/drought/current-severity
 */
import type { z } from '@cyanheads/mcp-ts-core';
import { AVAILABLE_FROM, addDays, calendarDate, mapDate } from './dates.js';
import { legacyNotice, observationQueries, resolveAreas } from './geography-plan.js';
import { type PointSchema, pointSeverity } from './point-severity.js';
import {
  type Area,
  type Geography,
  MAP_CREDIT,
  type MetricObservation,
  POPULATION_INTERPRETATION,
  provenance,
} from './types.js';
import { RequestBudget, type UsdmClient } from './usdm-client.js';
import { CategoricalBucketsSchema, CumulativeBucketsSchema } from './workflow-schema.js';

/** One exact-week snapshot by area or WGS84 point. */
export type CurrentInput = { date?: string | undefined } & (
  | { area: Geography; point?: never }
  | { point: z.infer<typeof PointSchema>; area?: never }
);

function mapImage(area: Area, date: string) {
  const code =
    area.areaType === 'us'
      ? area.id
      : area.areaType === 'state'
        ? area.state?.toLowerCase()
        : undefined;
  if (!code) return {};
  const stamp = date.replaceAll('-', '');
  return {
    mapImageUrl: `https://droughtmonitor.unl.edu/data/png/${stamp}/${stamp}_${code}_trd.png`,
  };
}
/** Use a shared publication lookup and client for every component. */
export async function currentSeverity(
  input: CurrentInput,
  signal: AbortSignal,
  client: UsdmClient,
  latest: (budget: RequestBudget) => Promise<string>,
) {
  const selected = input.area && resolveAreas([input.area], 'area');
  if (input.date) calendarDate(input.date);
  const budget = new RequestBudget(signal, input.point ? 9 : 6);
  const latestMapDate = await latest(budget);
  const effectiveMapDate = input.date ? mapDate(input.date) : latestMapDate;
  const published = effectiveMapDate >= AVAILABLE_FROM && effectiveMapDate <= latestMapDate;
  const location =
    input.point && published
      ? await pointSeverity(input.point, effectiveMapDate, client, budget)
      : undefined;
  const resolved =
    selected ??
    (location?.id ? resolveAreas([{ areaType: 'county', aoi: location.id }], 'area') : undefined);
  const areas = resolved?.areas ?? [];
  const notices = resolved?.notices ?? [];
  if (location?.guidance) notices.push(location.guidance);
  const populationSupported = areas.some((area) =>
    ['us', 'state', 'county'].includes(area.areaType),
  );
  const source = () => ({
    ...provenance([...budget.sourceUrls], budget.retrievedAt),
    ...(populationSupported ? { populationInterpretation: POPULATION_INTERPRETATION } : {}),
  });
  const base = {
    found: false,
    ...(input.point
      ? { requestedPoint: input.point, pointCategory: location?.category ?? null }
      : { requestedArea: input.area }),
    resolvedAreas: areas,
    requestedDate: input.date || null,
    effectiveMapDate,
    latestMapDate,
    availableFrom: AVAILABLE_FROM,
  };
  if (!published)
    notices.push(
      legacyNotice(areas) ??
        `Published maps span ${AVAILABLE_FROM} through ${latestMapDate}. Call drought_list_reference with topic coverage.`,
    );
  if (!published || !resolved)
    return {
      ...base,
      snapshots: [],
      guidance: notices.join(' '),
      provenance: source(),
    };
  const queries = observationQueries(resolved, effectiveMapDate, effectiveMapDate);
  budget.preflight(budget.requests + queries.length * (populationSupported ? 5 : 4));
  let baselineStart = addDays(effectiveMapDate, -364);
  if (baselineStart < AVAILABLE_FROM) baselineStart = AVAILABLE_FROM;
  const components = await budget.all(
    queries.map(async (query) => {
      const [cumulative, categorical, miles, population, dsci] = await budget.all([
        client.metric({ ...query, metric: 'area_percent', statisticsType: 'cumulative' }, budget),
        client.metric({ ...query, metric: 'area_percent', statisticsType: 'categorical' }, budget),
        client.metric({ ...query, metric: 'area_sq_miles', statisticsType: 'cumulative' }, budget),
        populationSupported
          ? client.metric(
              { ...query, metric: 'population_count', statisticsType: 'cumulative' },
              budget,
            )
          : Promise.resolve([] as MetricObservation[]),
        client.dsci(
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
      dsciRows.find((row) => row.id === area.id && row.mapDate === effectiveMapDate)?.dsci ?? null;
    const population = match('population');
    const delta = (days: number) => {
      const baselineMapDate = addDays(effectiveMapDate, -days);
      const baselineDsci =
        baselineMapDate < AVAILABLE_FROM
          ? null
          : (dsciRows.find((row) => row.id === area.id && row.mapDate === baselineMapDate)?.dsci ??
            null);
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
        ...mapImage(area, effectiveMapDate),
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
    provenance: {
      ...source(),
      ...(snapshots.some((snapshot) => snapshot.mapImageUrl) ? { credit: MAP_CREDIT } : {}),
    },
  };
}
