/**
 * @fileoverview Date-verified USDM weekly discussions and their original outlooks.
 * @module services/drought/weekly-summary
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import { XMLParser } from 'fast-xml-parser';
import { AVAILABLE_FROM, addDays, mapDate } from './dates.js';
import { droughtService } from './drought-service.js';
import { normalizeName } from './reference-data.js';
import { provenance } from './types.js';
import { RequestBudget, usdmClient } from './usdm-client.js';

const text = z.string().min(1);
const paragraphs = z.strictObject({ p: z.array(z.string()).min(1) });
const report = z.strictObject({
  Results: z.strictObject({
    week: z.strictObject({
      date: z.string().regex(/^\d{8}$/),
      disclaimer: text,
      intro: paragraphs.optional(),
      forecast: paragraphs,
      // The 2000-04-25 release includes a discussion with a blank region name.
      region: z.array(paragraphs.extend({ '@_name': z.string() })).min(1),
      author: z.array(z.strictObject({ name: text, affiliation: z.string().optional() })).min(1),
    }),
  }),
});
const parser = new XMLParser({
  ignoreAttributes: false,
  ignoreDeclaration: true,
  parseTagValue: false,
  htmlEntities: true,
  isArray: (name) => name === 'region' || name === 'author' || name === 'p',
});

function unavailable(): never {
  throw serviceUnavailable('The USDM narrative could not be verified for the requested map week.', {
    reason: 'map_source_unavailable',
    retryable: true,
  });
}

/** Validate the release against Tuesday–Monday. Holiday releases can fall on Wednesday. */
function parseDiscussion(xml: string, tuesday: string) {
  if (xml.includes('<!DOCTYPE')) return unavailable();
  // Published discussions contain literal comparisons and names such as Texas A&M.
  const repaired = xml
    .replaceAll(/<(?=[\d.\s])/g, '&lt;')
    .replaceAll(/&(?!(?:[a-zA-Z]+|#\d+|#x[\da-fA-F]+);)/g, '&amp;');
  let data: unknown;
  try {
    data = parser.parse(repaired, true);
  } catch {
    return unavailable();
  }
  const parsed = report.safeParse(data);
  if (!parsed.success) return unavailable();
  const week = parsed.data.Results.week;
  const date = week.date;
  const releaseDate = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
  if (
    !z.iso.date().safeParse(releaseDate).success ||
    releaseDate < tuesday ||
    releaseDate > addDays(tuesday, 6)
  )
    return unavailable();
  return {
    releaseDate,
    authors: week.author,
    introduction: week.intro?.p.join('\n\n') ?? null,
    regions: week.region.map((region) => ({ name: region['@_name'], text: region.p.join('\n\n') })),
    lookingAhead: week.forecast.p.join('\n\n'),
    disclaimer: week.disclaimer,
  };
}

/** Resolve publication before fetching the archive, which can serve stale files for future dates. */
export async function weeklySummary(
  input: { date?: string | undefined; region?: string | undefined },
  signal: AbortSignal,
) {
  const requested = input.date ? mapDate(input.date) : null;
  const budget = new RequestBudget(signal, 2);
  const latestMapDate = await droughtService.latest(budget);
  const tuesday = requested ?? latestMapDate;
  const region = input.region?.trim() || null;
  const base = {
    requestedDate: input.date || null,
    requestedRegion: region,
    mapDate: tuesday,
    latestMapDate,
    availableFrom: AVAILABLE_FROM,
  };
  const source = () => provenance([...budget.sourceUrls], budget.retrievedAt);
  if (tuesday < AVAILABLE_FROM || tuesday > latestMapDate)
    return {
      ...base,
      found: false,
      releaseDate: null,
      authors: [],
      introduction: null,
      regions: [],
      lookingAhead: null,
      historicalOutlook: null,
      disclaimer: null,
      guidance: `Published maps span ${AVAILABLE_FROM} through ${latestMapDate}. Call drought_list_reference with topic coverage.`,
      provenance: source(),
    };
  const url = new URL(
    `https://droughtmonitor.unl.edu/services/data/summary/xml/usdm_summary_${tuesday.replaceAll('-', '')}.xml`,
  );
  const body = await usdmClient.document(url, budget, 'application/xml');
  budget.signal.throwIfAborted();
  const discussion = parseDiscussion(body, tuesday);
  const key = region === null ? null : normalizeName(region);
  let regions = discussion.regions;
  if (key !== null) {
    regions = regions.filter((row) => key !== '' && normalizeName(row.name) === key);
    if (key && !regions.length) {
      const compact = key.replaceAll(' ', '');
      regions = discussion.regions.filter(
        (row) => normalizeName(row.name).replaceAll(' ', '') === compact,
      );
    }
  }
  const found = regions.length > 0;
  return {
    ...base,
    ...discussion,
    found,
    regions,
    historicalOutlook: tuesday < latestMapDate,
    guidance: found
      ? null
      : `No matching region for this week. Omit region for the full discussion or retry drought_get_weekly_summary with one of these names: ${discussion.regions
          .map((row) => row.name)
          .filter(Boolean)
          .join('; ')}.`,
    provenance: source(),
  };
}
