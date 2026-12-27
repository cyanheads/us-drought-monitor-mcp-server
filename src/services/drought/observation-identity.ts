/**
 * @fileoverview Match upstream statistics and DSCI rows to their requested geography.
 * @module services/drought/observation-identity
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { normalizeName, referenceBundle } from './reference-data.js';
import { type Area, type AreaType, type RegionalType, RegionalTypeSchema } from './types.js';
import type { ObservationQuery } from './usdm-client.js';

/** USDM endpoint family for each geography. */
export const families: Record<AreaType, string> = {
  us: 'USStatistics',
  state: 'StateStatistics',
  county: 'CountyStatistics',
  huc: 'HUCStatistics',
  tribal: 'TribalStatistics',
  climate_division: 'ClimateDivisionStatistics',
  river_forecast_center: 'RiverForecastCenterStatistics',
  fema_region: 'FEMARegionStatistics',
  nws_region: 'NWSRegionStatistics',
  weather_forecast_office: 'WeatherForecastOfficeStatistics',
  climate_hub: 'ClimateHubStatistics',
  regional_climate_center: 'RegionalClimateCenterStatistics',
  drought_early_warning_system: 'RegionalDroughtEarlyWarningSystemStatistics',
  usace_district: 'USACEDistrictStatistics',
  usace_division: 'USACEDivisionStatistics',
  urban_area: 'UrbanAreaStatistics',
};

const metricFields: Record<RegionalType, string> = {
  fema_region: 'regionName',
  nws_region: 'nwsRegionName',
  weather_forecast_office: 'weatherForecastOffice',
  climate_hub: 'name',
  regional_climate_center: 'region',
  drought_early_warning_system: 'name',
  usace_district: 'usaceDistrictName',
  usace_division: 'usaceDivisionName',
  urban_area: 'urbanArea',
};

// USDM emits literal backslash-n suffixes and misspells Northern Plains on both endpoints.
const hubLabels = new Map([
  ['5', 'Northern Forests\\n'],
  ['6', 'Nothern Plains\\n'],
  ['9', 'Southern Plains\\n'],
]);
const labelsByType = new Map<AreaType, { field: string; ids: Map<string, string> }>();
for (const type of RegionalTypeSchema.options) {
  const { names, observationAliases } = referenceBundle.regions[type];
  const ids = new Map<string, string>();
  for (const [id, name] of Object.entries(names)) {
    const alias =
      type === 'fema_region'
        ? name.slice('Region '.length)
        : type === 'weather_forecast_office'
          ? id
          : type === 'climate_hub'
            ? hubLabels.get(id)
            : observationAliases[id];
    for (const label of alias ? [name, alias] : [name]) {
      if (ids.has(label) && ids.get(label) !== id)
        throw new Error(`Ambiguous observation label in ${type}.`);
      ids.set(label, id);
    }
  }
  labelsByType.set(type, { field: metricFields[type], ids });
}

/** Source row before the metric-specific projection. */
export const RawRow = z
  .object({
    mapDate: z.string(),
    validStart: z.string().optional(),
    validEnd: z.string().optional(),
    name: z.string().nullable().optional(),
    riverForecastCenterName: z.string().nullable().optional(),
    state: z.string().nullable().optional(),
    stateAbbreviation: z.string().nullable().optional(),
    county: z.string().nullable().optional(),
    fips: z.string().nullable().optional(),
    hucid: z.string().nullable().optional(),
    hucId: z.string().nullable().optional(),
    huc: z.string().nullable().optional(),
    areaOfInterest: z.string().nullable().optional(),
    none: z.number().finite().nullable().optional(),
    d0: z.number().finite().nullable().optional(),
    d1: z.number().finite().nullable().optional(),
    d2: z.number().finite().nullable().optional(),
    d3: z.number().finite().nullable().optional(),
    d4: z.number().finite().nullable().optional(),
    dsci: z.number().int().min(0).max(500).nullable().optional(),
  })
  .passthrough();
export type Raw = z.infer<typeof RawRow>;
export function shape(
  message = 'USDM returned data incompatible with the requested geography or dates.',
): never {
  throw serviceUnavailable(message, { reason: 'upstream_shape_invalid', retryable: false });
}
/** Discard only explicitly excluded county rows. Reject unknown identities. */
export function observationIdentity(
  raw: Raw,
  query: ObservationQuery,
  component: 'metric' | 'dsci',
): Area | undefined {
  let id: string | undefined;
  const regional = labelsByType.get(query.areaType);
  if (regional) {
    const label = raw[component === 'metric' ? regional.field : 'name'];
    if (typeof label !== 'string') return shape();
    const matched = regional.ids.get(label);
    const area = query.areas.find((candidate) => candidate.id === matched);
    if (!area) return shape();
    return area;
  }
  if (query.areaType === 'us') id = (raw.areaOfInterest ?? raw.name)?.toLowerCase();
  else if (query.areaType === 'county') id = raw.fips ?? undefined;
  else if (query.areaType === 'huc') id = raw.hucid ?? raw.hucId ?? undefined;
  else if (query.areaType === 'state') {
    const label = raw.stateAbbreviation ?? raw.name ?? raw.state;
    const state = referenceBundle.states.find(
      (area) =>
        area.id === label ||
        area.state === label ||
        (label && normalizeName(area.name) === normalizeName(label)),
    );
    if (!state) return shape('USDM returned an unmatched state label.');
    id = state.id;
  } else if (query.areaType === 'river_forecast_center') {
    const label = raw.riverForecastCenterName ?? raw.name;
    const area = query.areas.find(
      (area) => label && normalizeName(area.name) === normalizeName(label),
    );
    if (!area) return shape('USDM returned an unmatched River Forecast Center name.');
    id = area.id;
  } else if (query.areaType === 'climate_division' && query.areas.length > 1) {
    if (component === 'metric') {
      id = typeof raw.climateDivisionsID === 'string' ? raw.climateDivisionsID : undefined;
    } else {
      const division =
        typeof raw.climateDivision === 'number' ? String(raw.climateDivision) : raw.climateDivision;
      if (!raw.state || typeof division !== 'string' || !/^\d{1,2}$/.test(division))
        return shape('USDM omitted the state or within-state climate division number.');
      id = query.areas.find(
        (area) => area.state === raw.state && area.id.slice(2) === division.padStart(2, '0'),
      )?.id;
    }
  } else {
    if (query.areas.length !== 1)
      return shape('Tribal requests require a single canonical selector.');
    id = query.areas[0]?.id;
  }
  if (!id) return shape('USDM omitted the geography identity.');
  const area = query.areas.find((area) => area.id === id);
  if (!area) {
    if (
      query.areaType === 'county' &&
      query.filterToRequested &&
      /^\d{5}$/.test(id) &&
      raw.state &&
      query.aoi.split(',').includes(raw.state)
    )
      return undefined;
    return shape();
  }
  const tribalName = typeof raw.tribalName === 'string' ? raw.tribalName : undefined;
  const climateName = typeof raw.region === 'string' ? raw.region : undefined;
  return {
    ...area,
    name:
      raw.county ??
      (query.areaType === 'state'
        ? area.name
        : (raw.huc ?? raw.riverForecastCenterName ?? raw.name ?? tribalName ?? climateName)) ??
      area.name,
    ...(raw.state ? { state: raw.state } : {}),
  };
}
