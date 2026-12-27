/**
 * @fileoverview Immutable official references, exact resolution and bound pagination.
 * @module services/drought/reference-data
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { notFound, validationError } from '@cyanheads/mcp-ts-core/errors';
import { decodeReferenceBundle } from './reference-bundle.js';
import type { GeographyRecord, ReferenceRecord, ReferenceTopic } from './reference-schema.js';
import { resolveSelectors } from './selector-errors.js';
import type { Area, Geography, HucLevel, RegionalType } from './types.js';
import { AreaTypeSchema, provenance, RegionalTypeSchema } from './types.js';

/** Load assets relative to the module, independently of the caller's cwd. */
export const referenceBundle = decodeReferenceBundle(
  JSON.parse(readFileSync(new URL('../../data/reference.json', import.meta.url), 'utf8')),
);

const regions = new Map<RegionalType, GeographyRecord[]>();
for (const areaType of RegionalTypeSchema.options) {
  const { names, sourceVintage } = referenceBundle.regions[areaType];
  regions.set(
    areaType,
    Object.entries(names).map(([id, name]) => ({ id, name, areaType, sourceVintage })),
  );
}
/** Exact-name normalization; does not infer boundaries or fuzzy-match. */
export function normalizeName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}
const countySuffix =
  / (?:City and Borough|Census Area|County|Parish|Borough|Municipality|Municipio|City)$/i;
const foldCountyWord = (word: string) =>
  word === 'st' ? 'saint' : word === 'ste' ? 'sainte' : word;
const countyName = (value: string) => normalizeName(value).split(' ').map(foldCountyWord).join(' ');
function ambiguousArea(): never {
  throw validationError(
    'The exact geography name matches multiple identifiers; supply its identifier.',
    { reason: 'ambiguous_area' },
  );
}
const compact = (name: string) => name.replaceAll(' ', '');
function uniqueMatch(
  rows: GeographyRecord[],
  value: string,
  normalize = normalizeName,
): GeographyRecord | undefined {
  const normalized = normalize(value);
  const matches = rows.filter((row) => normalize(row.name) === normalized);
  if (matches.length > 1) return ambiguousArea();
  return matches[0];
}
const compactName = (name: string) => compact(normalizeName(name));
/** Resolve a state postal code, exact full name or two-digit FIPS inside a larger selector. */
export function lookupState(value: string): GeographyRecord {
  const key = value.trim();
  const row =
    referenceBundle.states.find((state) => state.id === key || state.state === key.toUpperCase()) ??
    uniqueMatch(referenceBundle.states, key) ??
    uniqueMatch(referenceBundle.states, key, compactName);
  if (!row)
    throw notFound('State is not in the supported reference set.', { reason: 'unknown_area' });
  return row;
}
/** Resolve a single state filter, retaining the submitted value on failure. */
export function resolveState(value: string) {
  return resolveSelectors('state', [value], lookupState)[0];
}
/** A shape-valid identifier outside the bundle requires direct upstream lookup. */
export interface AreaResolution {
  areas: Area[];
  notice?: string;
  requiresLookup: boolean;
}
/** Resolve exact names and codes; never reject a new shape-valid numeric id permanently. */
export function resolveGeography(input: Geography): AreaResolution {
  const value = input.aoi.trim();
  const unknown = (): AreaResolution => ({
    areas: [
      {
        areaType: input.areaType,
        id: value,
        name: value,
        ...(input.areaType === 'huc' ? { hucLevel: input.hucLevel } : {}),
      },
    ],
    requiresLookup: true,
  });
  const invalid = (): never => {
    throw validationError('Geography does not match its documented identifier format.', {
      reason: 'invalid_area',
    });
  };
  if (input.areaType === 'us') {
    const selector = value.toLowerCase();
    if (!['us', 'conus', 'total'].includes(selector)) return invalid();
    return {
      areas: (selector === 'us' ? ['conus', 'total'] : [selector]).map((id) => ({
        areaType: 'us',
        id,
        name: id === 'conus' ? 'CONUS' : 'Total',
      })),
      requiresLookup: false,
    };
  }
  if (input.areaType === 'state') {
    if (/^\d+$/.test(value) && !/^\d{2}$/.test(value)) return invalid();
    if (/^\d{2}$/.test(value) && !referenceBundle.states.some((row) => row.id === value))
      return unknown();
    return { areas: [lookupState(value)], requiresLookup: false };
  }
  if (input.areaType === 'county') {
    if (/^\d+$/.test(value)) {
      if (!/^\d{5}$/.test(value)) return invalid();
      const row = referenceBundle.counties.find((county) => county.id === value);
      return row ? { areas: [row], requiresLookup: false } : unknown();
    }
    const comma = value.lastIndexOf(',');
    if (comma < 1) return invalid();
    const state = lookupState(value.slice(comma + 1));
    const counties = referenceBundle.counties.filter((county) => county.state === state.state);
    const name = value.slice(0, comma);
    const exact = uniqueMatch(counties, name);
    if (exact) return { areas: [exact], requiresLookup: false };
    const normalized = countyName(name);
    const full = counties.filter((row) => countyName(row.name) === normalized);
    if (full.length > 1) return ambiguousArea();
    const spelled = full[0];
    if (spelled) return { areas: [spelled], requiresLookup: false };
    let aliases = counties.filter(
      (row) => countyName(row.name.replace(countySuffix, '')) === normalized,
    );
    if (!aliases.length) {
      const match = uniqueMatch(counties, name, (text) => compact(countyName(text)));
      if (match) return { areas: [match], requiresLookup: false };
      const key = compact(normalized);
      aliases = counties.filter(
        (row) => compact(countyName(row.name.replace(countySuffix, ''))) === key,
      );
    }
    if (aliases.length === 2) {
      const county = aliases.find((row) => / County$/i.test(row.name));
      const city = aliases.find((row) => / City$/i.test(row.name));
      if (county && city)
        return {
          areas: [county],
          requiresLookup: false,
          notice: `Selected ${county.name} (${county.id}) for the shared name. Use ${city.name} (${city.id}) to select the independent city.`,
        };
    }
    if (aliases.length > 1) return ambiguousArea();
    const row = aliases[0];
    if (!row)
      throw notFound('County name is not in the reference set for the specified state.', {
        reason: 'unknown_area',
      });
    return { areas: [row], requiresLookup: false };
  }
  if (input.areaType === 'huc') {
    if (!new RegExp(`^\\d{${input.hucLevel}}$`).test(value)) return invalid();
    const row = referenceBundle.huc.find(
      (huc) => huc.id === value && huc.hucLevel === input.hucLevel,
    );
    return row ? { areas: [row], requiresLookup: false } : unknown();
  }
  if (input.areaType === 'climate_division') {
    if (!/^\d{4}$/.test(value)) return invalid();
    const row = referenceBundle.climateDivisions.find((division) => division.id === value);
    return row ? { areas: [row], requiresLookup: false } : unknown();
  }
  if (input.areaType === 'river_forecast_center') {
    const row =
      referenceBundle.riverForecastCenters.find((area) => area.id === value.toUpperCase()) ??
      uniqueMatch(referenceBundle.riverForecastCenters, value) ??
      uniqueMatch(referenceBundle.riverForecastCenters, value, compactName);
    if (!row)
      throw notFound('River Forecast Center is not in the official reference set.', {
        reason: 'unknown_area',
      });
    return { areas: [row], requiresLookup: false };
  }
  if (input.areaType !== 'tribal') {
    const family = regions.get(input.areaType);
    assert(family);
    const row =
      family.find((area) => area.id === value.toUpperCase()) ??
      (input.areaType === 'fema_region'
        ? family.find((area) => area.name === `Region ${value.toUpperCase()}`)
        : undefined) ??
      uniqueMatch(family, value);
    if (!row)
      throw notFound('No matching identifier or name in the official reference set.', {
        reason: 'unknown_area',
      });
    return { areas: [row], requiresLookup: false };
  }
  if (!/^\d{4}[A-Za-z]$/.test(value)) return invalid();
  const row = referenceBundle.tribal.find((tribal) => tribal.id === value.toUpperCase());
  return row
    ? { areas: [row], requiresLookup: false }
    : {
        areas: [{ areaType: 'tribal', id: value.toUpperCase(), name: value.toUpperCase() }],
        requiresLookup: true,
      };
}
const allMetrics = ['area_percent', 'area_sq_miles', 'population_percent', 'population_count'];
const definitions: Partial<Record<ReferenceTopic, ReferenceRecord[]>> = {
  categories: [
    ...[
      ['None', 'Normal or wet conditions', '30.01 or Above', '-0.49 or above'],
      ['D0', 'Abnormally Dry', '20.01 to 30.00', '-0.5 to -0.79'],
      ['D1', 'Moderate Drought', '10.01 to 20.00', '-0.8 to -1.29'],
      ['D2', 'Severe Drought', '5.01 to 10.00', '-1.3 to -1.59'],
      ['D3', 'Extreme Drought', '2.01 to 5.00', '-1.6 to -1.99'],
      ['D4', 'Exceptional Drought', '0.00 to 2.00', '-2.0 or less'],
    ].map(([id, description, percentile, spiSpei]) => ({
      id: id ?? '',
      name: id ?? '',
      description: description ?? '',
      percentile: percentile ?? '',
      spiSpei: spiSpei ?? '',
    })),
    {
      id: 'S',
      name: 'Short-term impacts',
      description: 'Typically less than 6 months; agriculture and grasslands.',
    },
    {
      id: 'L',
      name: 'Long-term impacts',
      description: 'Typically more than 6 months; hydrology and ecology.',
    },
    {
      id: 'SL',
      name: 'Short- and long-term impacts',
      description: 'Both short- and long-term drought impacts.',
    },
  ],
  dsci: [
    {
      id: 'dsci',
      name: 'Drought Severity and Coverage Index',
      description:
        'Experimental upstream integer index from 0 to 500. Formulas describe the index; returned DSCI is always the authoritative upstream value.',
      cumulativeFormula: 'D0-D4 + D1-D4 + D2-D4 + D3-D4 + D4',
      categoricalFormula: '1 × D0-only + 2 × D1-only + 3 × D2-only + 4 × D3-only + 5 × D4-only',
    },
  ],
  coverage: [
    {
      id: 'coverage',
      name: 'Published weekly coverage',
      description:
        'Coverage begins 2000-01-04. Maps represent Tuesday through Monday and are usually published Thursday. This offline reference does not determine the latest published map.',
    },
  ],
  area_types: AreaTypeSchema.options.map((id) => ({
    id,
    name: id,
    description:
      id === 'us'
        ? 'us returns both conus and total.'
        : 'Exact identifiers preserve leading zeroes; no fuzzy name or boundary substitution.',
    identifierFormat: {
      us: 'us | conus | total',
      state: 'postal code | two-digit FIPS | exact full name',
      county:
        'five-digit FIPS | county or independent-city name, state | state postal code in time series only (excludes legacy Connecticut counties). Exact names first, shared bare names select the county with a notice. St./Ste. aliases accepted.',
      huc: 'exact 2/4/6/8 digits plus matching hucLevel',
      tribal: 'bundled GEOID including suffix',
      climate_division: 'four-digit bundled AOI id (not state FIPS)',
      river_forecast_center: 'bundled RFC code | exact RFC name',
      fema_region: 'region number | Roman numeral | exact region name',
      nws_region: 'two-letter NWS code | exact region name',
      weather_forecast_office: 'three-letter WFO code | exact office name',
      climate_hub: 'hub ID | exact hub name',
      regional_climate_center: 'center ID | exact center name',
      drought_early_warning_system: 'DEWS ID | exact system name',
      usace_district: 'three-letter USACE code | exact district name',
      usace_division: 'three-letter USACE code | exact division name',
      urban_area: 'five-digit GEOID | exact urban area name including state',
    }[id],
    metrics: ['us', 'state', 'county'].includes(id) ? allMetrics : allMetrics.slice(0, 2),
  })),
};
/** Local filtering and cursor inputs. */
export interface ReferenceQuery {
  cursor?: string;
  hucLevel?: HucLevel;
  limit?: number;
  nameContains?: string;
  parentHuc?: string;
  state?: string;
  topic: ReferenceTopic;
}
/** Filter the complete family before applying a query-bound continuation. */
export function listReference(input: ReferenceQuery) {
  const parentHuc = input.parentHuc?.trim() || undefined;
  if (
    (input.state && !['counties', 'climate_divisions'].includes(input.topic)) ||
    (parentHuc && input.topic !== 'huc') ||
    (input.hucLevel !== undefined && input.topic !== 'huc') ||
    (input.topic === 'huc' && input.hucLevel === undefined)
  )
    throw validationError(
      'Use state for counties or climate_divisions; huc requires hucLevel 2, 4, 6 or 8.',
      {
        reason: 'invalid_reference_filter',
      },
    );
  const state = input.state ? resolveState(input.state).state : undefined;
  if (
    parentHuc &&
    (!/^(?:\d{2}|\d{4}|\d{6})$/.test(parentHuc) ||
      !input.hucLevel ||
      parentHuc.length >= input.hucLevel ||
      !referenceBundle.huc.some((row) => row.id === parentHuc && row.hucLevel === parentHuc.length))
  )
    throw validationError(
      'parentHuc must identify an existing HUC at level 2, 4 or 6, shorter than hucLevel.',
      { reason: 'invalid_reference_filter' },
    );
  const tokens = normalizeName(input.nameContains ?? '')
    .split(' ')
    .filter(Boolean);
  const tokenless = Boolean(input.nameContains?.trim()) && !tokens.length;
  const compactQuery = (input.topic === 'counties' ? tokens.map(foldCountyWord) : tokens).join('');
  const regionalType = RegionalTypeSchema.options.find((type) => `${type}s` === input.topic);
  const family =
    (regionalType ? regions.get(regionalType) : undefined) ??
    (
      {
        states: referenceBundle.states,
        counties: referenceBundle.counties,
        tribal: referenceBundle.tribal,
        climate_divisions: referenceBundle.climateDivisions,
        river_forecast_centers: referenceBundle.riverForecastCenters,
        huc: referenceBundle.huc,
      } as Partial<Record<ReferenceTopic, ReferenceRecord[]>>
    )[input.topic] ??
    definitions[input.topic] ??
    [];
  const extra: ReferenceRecord[] = [];
  const rows: ReferenceRecord[] = tokenless
    ? []
    : family.filter((row) => {
        if (
          (state && (!('state' in row) || row.state !== state)) ||
          (input.hucLevel !== undefined &&
            (!('hucLevel' in row) || row.hucLevel !== input.hucLevel)) ||
          (parentHuc && !row.id.startsWith(parentHuc))
        )
          return false;
        if (!tokens.length) return true;
        const name = normalizeName(row.name);
        const countyWords = input.topic === 'counties' ? name.split(' ').map(foldCountyWord) : [];
        const matched = tokens.every((token) => {
          if (name.includes(token)) return true;
          const folded = foldCountyWord(token);
          return (folded === 'saint' || folded === 'sainte') && countyWords.includes(folded);
        });
        if (matched) return true;
        const words = input.topic === 'counties' ? countyWords : name.split(' ');
        const joined = words.join('');
        let start = 0;
        for (const word of words) {
          if (joined.startsWith(compactQuery, start)) {
            extra.push(row);
            break;
          }
          start += word.length;
        }
        return false;
      });
  rows.push(...extra);
  const binding = createHash('sha256')
    .update(
      JSON.stringify({
        topic: input.topic,
        tokens: tokenless ? null : tokens,
        state,
        hucLevel: input.hucLevel,
        parentHuc,
        version: referenceBundle.bundleVersion,
      }),
    )
    .digest('hex');
  let offset = 0;
  if (input.cursor) {
    try {
      const decoded: unknown = JSON.parse(Buffer.from(input.cursor, 'base64url').toString());
      if (
        !decoded ||
        typeof decoded !== 'object' ||
        !('binding' in decoded) ||
        decoded.binding !== binding ||
        !('offset' in decoded) ||
        typeof decoded.offset !== 'number' ||
        !Number.isSafeInteger(decoded.offset) ||
        decoded.offset < 0 ||
        decoded.offset >= rows.length
      )
        throw new Error('cursor');
      offset = decoded.offset;
    } catch {
      throw validationError('Reference cursor is invalid or its filters changed.', {
        reason: 'invalid_cursor',
      });
    }
  }
  const records = rows.slice(offset, offset + (input.limit ?? 25));
  const sourceMetadata = referenceBundle.sourceMetadata.filter((source) => {
    const url = source.url;
    if (url.endsWith('/Permission.aspx') || url.endsWith('/DSCI.aspx')) return true;
    switch (input.topic) {
      case 'states':
        return url.endsWith('/state.txt');
      case 'counties':
        return (
          url.endsWith('/state.txt') ||
          url.includes('national_county2020') ||
          url.includes('/CountyStatistics/')
        );
      case 'climate_divisions':
        return (
          url.endsWith('/state.txt') ||
          url.includes('?climdiv') ||
          url.includes('/usclimdivs/') ||
          url.includes('/ClimateDivisionStatistics/')
        );
      case 'tribal':
        return url.endsWith('?tribal');
      case 'river_forecast_centers':
        return url.endsWith('?rfc');
      case 'fema_regions':
        return url.endsWith('?fema');
      case 'nws_regions':
        return url.endsWith('?nwsreg');
      case 'weather_forecast_offices':
        return url.includes('/NWS_WFO/');
      case 'climate_hubs':
        return url.endsWith('?climhubs');
      case 'regional_climate_centers':
        return url.endsWith('?rcc');
      case 'drought_early_warning_systems':
        return url.endsWith('?rdews');
      case 'usace_districts':
        return url.endsWith('?usacedist');
      case 'usace_divisions':
        return url.endsWith('?usacediv');
      case 'urban_areas':
        return url.endsWith('?urban') || url.includes('/Urban_Areas/');
      case 'huc':
        return url.endsWith(`?huc${input.hucLevel}`);
      case 'dsci':
        return url.endsWith('/DSCI.aspx');
      case 'categories':
        return url.endsWith('/DroughtClassification.aspx');
      case 'coverage':
        return false;
      case 'area_types':
        return true;
      default: {
        const unhandled: never = input.topic;
        throw new TypeError(`Unhandled reference topic: ${unhandled}`);
      }
    }
  });
  const next = offset + records.length;
  return {
    topic: input.topic,
    records,
    totalCount: rows.length,
    nextCursor:
      next < rows.length
        ? Buffer.from(JSON.stringify({ binding, offset: next })).toString('base64url')
        : null,
    hasMore: next < rows.length,
    bundleVersion: referenceBundle.bundleVersion,
    sourceMetadata,
    provenance: provenance(
      sourceMetadata.map((source) => source.url),
      sourceMetadata[0]?.fetchedAt,
    ),
  };
}
