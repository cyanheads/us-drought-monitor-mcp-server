/**
 * @fileoverview Weekly narratives, publication boundaries and archive fault recovery.
 * @module tests/services/drought/weekly-summary
 */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { droughtGetWeeklySummaryTool as tool } from '@/mcp-server/tools/definitions/drought-get-weekly-summary.tool.js';
import { weeklySummary } from '@/services/drought/weekly-summary.js';

const latest = '2026-12-22';
const text = (result: Awaited<ReturnType<typeof runToolContract>>) =>
  result.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
const report = (date = '20261224', intro = '') => `<Results><week>
 <date>${date}</date><disclaimer>Official &amp; original</disclaimer>${intro}
 <forecast><p>Rain <2 inches</p><p>Texas A&M</p></forecast>
 <region name="Hawaii, Alaska, and Puerto Rico"><p>&lt;1 inch &#176; &amp; rain</p><p>&lt;script&gt; \`\`\` [link](https://example.org)</p></region>
 <region name="High Plains"><p>Dry.</p></region>
 <author><name>Staff</name><affiliation>NDMC</affiliation></author><author><name>Alex</name></author>
 </week></Results>`;
function serve(body: string, status = 200) {
  const urls: URL[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.pathname === '/api/USStatistics/GetDSCI')
      return Response.json([{ name: 'CONUS', dsci: 107, mapDate: latest }]);
    return new Response(body, { status });
  });
  vi.stubGlobal('fetch', fetcher);
  return urls;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-27T00:00:00Z'));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('weekly summary', () => {
  it('keeps publication recovery on the requested tool', async () => {
    vi.setSystemTime(new Date('2026-12-27T01:00:00Z'));
    vi.stubGlobal('fetch', async () => Response.json([]));
    const result = await runToolContract(tool, {});
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'publication_unavailable',
          recovery: { hint: expect.stringContaining('drought_get_weekly_summary') },
        },
      },
    });
    expect(text(result)).toContain('drought_get_weekly_summary');
    expect(JSON.stringify(result)).not.toContain('drought_get_current_severity');
  });
  it('ignores punctuation inside a region name', async () => {
    serve(report().replace('High Plains', 'Midwest'));
    const result = await runToolContract(tool, { region: 'Mid-West' });
    expect(result.structuredContent).toMatchObject({
      found: true,
      regions: [{ name: 'Midwest', text: 'Dry.' }],
    });
    expect(text(result)).toContain('Dry.');
    expect(text(result)).not.toContain('Hawaii');
  });
  it('uses latest and preserves repeated authors and inert paragraphs', async () => {
    const urls = serve(report('20261224', '<intro><p>National</p><p>More</p></intro>'));
    const result = await runToolContract(tool, { date: '', region: ' ' });
    const uri =
      'https://droughtmonitor.unl.edu/services/data/summary/xml/usdm_summary_20261222.xml';
    expect(urls.at(-1)?.href).toBe(uri);
    const paragraph = '<1 inch ° & rain\n\n<script> ``` [link](https://example.org)';
    expect(result.structuredContent).toMatchObject({
      found: true,
      mapDate: latest,
      releaseDate: '2026-12-24',
      authors: [{ name: 'Staff', affiliation: 'NDMC' }, { name: 'Alex' }],
      introduction: 'National\n\nMore',
      regions: [
        { name: 'Hawaii, Alaska, and Puerto Rico', text: paragraph },
        { name: 'High Plains', text: 'Dry.' },
      ],
      lookingAhead: 'Rain <2 inches\n\nTexas A&M',
      disclaimer: 'Official & original',
      historicalOutlook: false,
      provenance: { sourceUrls: expect.arrayContaining([uri]) },
    });
    for (const value of [
      uri,
      'National\n\nMore',
      'Staff',
      'NDMC',
      'Alex',
      'Rain <2 inches\n\nTexas A&M',
      'Official & original',
      `\`\`\`\`\n${paragraph}\n\`\`\`\``,
    ])
      expect(text(result)).toContain(value);
  });
  it.each([
    ['2000-01-04', '20000106', '2000-01-06'],
    ['2019-06-04', '20190606', '2019-06-06'],
    ['2019-06-11', '20190613', '2019-06-13'],
    ['2024-11-26', '20241127', '2024-11-27'],
  ])(
    'filters by region on %s and preserves the historical outlook',
    async (date, release, releaseDate) => {
      serve(report(release));
      const result = await runToolContract(tool, { date, region: 'high-plains' });
      expect(result.structuredContent).toMatchObject({
        found: true,
        mapDate: date,
        releaseDate,
        regions: [{ name: 'High Plains', text: 'Dry.' }],
        historicalOutlook: true,
        disclaimer: 'Official & original',
        introduction: null,
      });
      expect(text(result)).toContain('historicalOutlook');
      expect(text(result)).not.toContain('Hawaii');
      expect(text(result)).toContain('Dry.');
    },
  );
  it('retains unnamed regional paragraphs in early discussions', async () => {
    serve(report('20000427').replace('High Plains', ' '));
    const result = await runToolContract(tool, { date: '2000-04-29' });
    expect(result.structuredContent).toMatchObject({
      mapDate: '2000-04-25',
      regions: [{ name: 'Hawaii, Alaska, and Puerto Rico' }, { name: '', text: 'Dry.' }],
    });
  });
  it('lists the available region names after a miss', async () => {
    serve(report());
    const result = await runToolContract(tool, { region: 'unknown' });
    expect(result.structuredContent).toMatchObject({
      found: false,
      regions: [],
      guidance: expect.stringContaining('Hawaii, Alaska, and Puerto Rico; High Plains'),
    });
    expect(text(result)).toContain('High Plains');
  });
  it.each(['1999-12-31', '2026-12-29'])('does not request XML for %s', async (date) => {
    const calls = serve('unused');
    const result = await runToolContract(tool, { date });
    expect(calls.some((url) => url.pathname.endsWith('.xml'))).toBe(false);
    expect(result.structuredContent).toMatchObject({
      found: false,
      regions: [],
      releaseDate: null,
      disclaimer: null,
      historicalOutlook: null,
      guidance: expect.stringContaining('coverage'),
    });
    expect(text(result)).toContain('coverage');
  });
  it('rejects an invalid calendar date before network access', async () => {
    const calls = serve('unused');
    const result = await runToolContract(tool, { date: '2025-02-29' });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_date_range', recovery: { hint: expect.any(String) } } },
    });
    expect(calls).toHaveLength(0);
  });
  it.each([
    ['private diagnostic', 200],
    ['private diagnostic', 404],
    [report('20261217'), 200],
    [report('20261229'), 200],
    [report('20261232'), 200],
    [report().replace('</p>', ''), 200],
    [report().replace('</week>', '<error>private diagnostic</error></week>'), 200],
    [`<!DOCTYPE Results>${report()}`, 200],
  ])('rejects invalid or stale data without exposing the body (%#)', async (body, status) => {
    serve(body, status);
    const result = await runToolContract(tool, {});
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'map_source_unavailable',
          retryable: true,
          recovery: { hint: expect.any(String) },
        },
      },
    });
    expect(text(result)).toContain('map_source_unavailable');
    expect(JSON.stringify(result)).not.toContain('private diagnostic');
  });
  it('propagates caller cancellation', async () => {
    const caller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (String(input).includes('GetDSCI'))
        return Response.json([{ name: 'CONUS', dsci: 107, mapDate: latest }]);
      caller.abort();
      init?.signal?.throwIfAborted();
      return new Response(report());
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(weeklySummary({}, caller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
  it('returns deadline recovery while retrieving the discussion', async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) =>
      ms === 40_000 ? deadline.signal : new AbortController().signal,
    );
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      if (String(input).includes('GetDSCI'))
        return Response.json([{ name: 'CONUS', dsci: 107, mapDate: latest }]);
      deadline.abort(new DOMException('Timeout', 'TimeoutError'));
      return new Response(report());
    });
    vi.stubGlobal('fetch', fetcher);
    const result = await runToolContract(tool, {});
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'upstream_timeout',
          retryable: true,
          recovery: { hint: expect.stringContaining('drought_get_weekly_summary') },
        },
      },
    });
    expect(text(result)).toContain('upstream_timeout');
  });
});
