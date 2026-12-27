/**
 * @fileoverview Resolve a WGS84 point against current Census boundaries and a dated USDM archive.
 * @module services/drought/point-severity
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { referenceBundle } from './reference-data.js';
import type { RequestBudget, UsdmClient } from './usdm-client.js';

const census =
  'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query';
const archive =
  'https://services5.arcgis.com/0OTVzJS4K09zlixn/arcgis/rest/services/USDM_archive/FeatureServer/0/query';
/** Decimal degrees, in WGS84. */
export const PointSchema = z.strictObject({
  latitude: z.number().min(-90).max(90).describe('Latitude in decimal degrees north.'),
  longitude: z.number().min(-180).max(180).describe('Longitude in decimal degrees east.'),
});
/** A zero-valued polygon is D0. None requires an independently verified archive week. */
export const CategorySchema = z.enum(['None', 'D0', 'D1', 'D2', 'D3', 'D4']);
const complete = {
  error: z.never().optional(),
  exceededTransferLimit: z.literal(false).optional(),
};
const counties = z.object({
  ...complete,
  features: z.array(z.object({ attributes: z.object({ GEOID: z.string().regex(/^\d{5}$/) }) })),
});
const polygons = z.object({
  ...complete,
  features: z.array(
    z.object({
      attributes: z.object({ DM: z.literal([0, 1, 2, 3, 4]), MapDate: z.number().int() }),
    }),
  ),
});
const confirmation = z.object({ ...complete, count: z.number().int().positive() });

function unavailable(): never {
  throw serviceUnavailable(
    'The county or drought archive could not confirm the requested map week.',
    { reason: 'map_source_unavailable', retryable: true },
  );
}

/** Use the same budget for spatial lookups, archive confirmation and subsequent statistics. */
export async function pointSeverity(
  point: z.infer<typeof PointSchema>,
  date: string,
  client: UsdmClient,
  budget: RequestBudget,
) {
  const location = {
    geometry: `${point.longitude},${point.latitude}`,
    geometryType: 'esriGeometryPoint',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    returnGeometry: 'false',
  };
  async function query<T>(
    endpoint: typeof census | typeof archive,
    params: Record<string, string>,
    schema: z.ZodType<T>,
  ) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams({ f: 'json', ...params }).toString();
    const body = await client.document(url, budget, 'application/json');
    budget.signal.throwIfAborted();
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      return unavailable();
    }
    const result = schema.safeParse(data);
    if (!result.success) return unavailable();
    return result.data;
  }
  const county = await query(census, { ...location, outFields: 'GEOID' }, counties);
  const ids = new Set(county.features.map((row) => row.attributes.GEOID));
  const [id] = ids;
  if (
    !id ||
    !referenceBundle.states.some((state) => state.id === id.slice(0, 2)) ||
    ids.size !== 1
  ) {
    return {
      category: null,
      guidance:
        ids.size > 1
          ? 'This point intersects more than one county. Choose a point away from the boundary.'
          : 'No covered county intersects this point. Choose a point in a US state, DC or Puerto Rico.',
    };
  }
  const where = `MapDate = DATE '${date}'`;
  const hits = await query(archive, { ...location, where, outFields: 'DM,MapDate' }, polygons);
  const categories = new Set(
    hits.features.map(({ attributes }) => {
      if (attributes.MapDate !== Date.parse(date)) return unavailable();
      return `D${attributes.DM}` as const;
    }),
  );
  const [category] = categories;
  if (categories.size > 1)
    return {
      id,
      category: null,
      guidance:
        'This point intersects different drought categories. Choose a point away from the boundary.',
    };
  if (!category) await query(archive, { where, returnCountOnly: 'true' }, confirmation);
  return { id, category: category ?? ('None' as const) };
}
