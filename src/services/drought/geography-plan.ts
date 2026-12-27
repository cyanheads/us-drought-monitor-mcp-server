/**
 * @fileoverview Canonical selector resolution and bounded observation requests.
 * @module services/drought/geography-plan
 */

import assert from 'node:assert/strict';
import { notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { addDays, upstreamDate } from './dates.js';
import {
  type AreaResolution,
  lookupState,
  referenceBundle,
  resolveGeography,
} from './reference-data.js';
import { resolveSelectors } from './selector-errors.js';
import type { Area, Geography } from './types.js';
import type { ObservationQuery } from './usdm-client.js';

/** Local budget for the URL-encoded query string, excluding the question mark. */
export const maxObservationQueryBytes = 2048;

/** Shared encoded query fields for planning and transmission. */
export function observationParameters(query: ObservationQuery): Record<string, string> {
  return {
    aoi: query.aoi,
    startdate: upstreamDate(query.startDate),
    enddate: upstreamDate(query.endDate),
    ...(query.areaType === 'huc' ? { hucLevel: String(query.hucLevel) } : {}),
  };
}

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
export function legacyNotice(areas: Area[]): string | undefined {
  return areas.some(isLegacyConnecticutCounty) ? legacyGuidance : undefined;
}
export function rangeWeeks(start: string, end: string): number {
  return Math.floor((Date.parse(end) - Date.parse(start)) / 604800000) + 1;
}

type ResolvedGeographies = { areas: Area[]; unbundled: Set<string>; notices: string[] };
/** Conservative allowance above the largest captured county, HUC and climate metric rows. */
const batchRowBytes = 320;
const plannedResponseBytes = 8 * 1024 * 1024;
/** Resolve selectors before deduplicating canonical areas. */
export function resolveAreas(inputs: Geography[], field: 'area' | 'areas'): ResolvedGeographies {
  const first = inputs[0];
  if (!first || inputs.length > 100)
    throw validationError('Supply one to 100 explicit areas.', { reason: 'invalid_area' });
  for (const [mismatch, area] of inputs.entries()) {
    if (
      area.areaType === first.areaType &&
      (area.areaType !== 'huc' || (first.areaType === 'huc' && area.hucLevel === first.hucLevel))
    )
      continue;
    const selector = area.aoi;
    const failure = { selector, index: mismatch, reason: 'invalid_area' };
    throw validationError(
      `All areas must share their geography type and HUC level. areas[${mismatch}] ${JSON.stringify(selector)} differs from areas[0] (invalid_area).`,
      { ...failure, failures: [failure] },
    );
  }
  const areas = new Map<string, Area>();
  const unbundled = new Set<string>();
  const notices = new Set<string>();
  const resolved = resolveSelectors(field, inputs, (input): AreaResolution => {
    const code = input.aoi.trim().toUpperCase();
    if (field !== 'areas' || input.areaType !== 'county' || !/^[A-Z]{2}$/.test(code))
      return resolveGeography(input);
    if (!referenceBundle.states.some((state) => state.state === code))
      throw notFound('Unknown state postal code.', { reason: 'unknown_area' });
    return {
      areas: referenceBundle.counties.filter(
        (county) => county.state === code && !isLegacyConnecticutCounty(county),
      ),
      requiresLookup: false,
    };
  });
  for (const resolution of resolved) {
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
/** Plan homogeneous selectors across the inclusive date window. */
export function observationQueries(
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
  // Reserve both full-width dates and the metric-only field before splitting by week.
  const fixed = new URLSearchParams({
    ...observationParameters(query([], '', '2000-12-31', '2000-12-31')),
    statisticsType: '1',
  }).toString().length;
  const separator = encodeURIComponent(',').length;
  const weeks = rangeWeeks(startDate, endDate);
  const groups: Area[][] = [];
  let bytes = fixed;
  let group: Area[] = [];
  for (const area of known) {
    const length = encodeURIComponent(area.id).length;
    if (bytes + separator + length > maxObservationQueryBytes) {
      groups.push(group);
      group = [];
      bytes = fixed;
    }
    bytes += length + (group.length ? separator : 0);
    group.push(area);
  }
  groups.push(group);
  for (const group of groups) {
    const aoi = group.map((area) => area.id).join(',');
    const windowWeeks = Math.floor(plannedResponseBytes / (group.length * batchRowBytes));
    for (let offset = 0; offset < weeks; offset += windowWeeks) {
      const start = addDays(startDate, offset * 7);
      const end = addDays(startDate, (Math.min(weeks, offset + windowWeeks) - 1) * 7);
      queries.push(query(group, aoi, start, end));
    }
  }
  return queries;
}

/** Resolve submitted state filters before canonical sorting. */
export function resolveStates(inputs: string[]) {
  return resolveSelectors('states', inputs, lookupState);
}

/** Resolve a single duration selector without expanding a county group. */
export function resolveCounty(county: string) {
  return resolveSelectors('county', [county], (aoi) => {
    const result = resolveGeography({ areaType: 'county', aoi });
    const area = result.areas[0];
    assert(area);
    const state =
      area.state ?? referenceBundle.states.find((row) => row.id === area.id.slice(0, 2))?.state;
    if (!state)
      throw notFound(
        'County state cannot be resolved. Use a supported county identifier from drought_list_reference.',
        { reason: 'unknown_area' },
      );
    return { ...result, areas: [{ ...area, state }] as const };
  })[0];
}
