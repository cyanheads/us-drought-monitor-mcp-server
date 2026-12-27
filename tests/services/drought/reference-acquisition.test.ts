/**
 * @fileoverview Official reference parsing and cwd-independent bundle lookup.
 * @module tests/services/drought/reference-acquisition
 */
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { parseAoi, parsePipe, regionalTable } from '../../../scripts/update-reference-data.js';

describe('official reference acquisition boundaries', () => {
  it('walks NDMC pages in FID order and joins AOI aliases by GEOID', async () => {
    const table =
      '<table><tr><th>Area</th><th>AOI Value</th></tr><tr><td>Ca±on City, CO</td><td>13267</td></tr><tr><td>Example</td><td>00631</td></tr></table>';
    const feature = (GEOID10: string, NAME10: string) => ({ attributes: { GEOID10, NAME10 } });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(table))
      .mockResolvedValueOnce(
        Response.json({ features: [feature('00631', 'Example')], exceededTransferLimit: true }),
      )
      .mockResolvedValueOnce(Response.json({ features: [feature('13267', 'Cañon City, CO')] }));
    vi.stubGlobal('fetch', fetcher);
    try {
      expect(await regionalTable('urban_area')).toMatchObject({
        names: { '00631': 'Example', '13267': 'Cañon City, CO' },
        observationAliases: { '13267': 'Ca±on City, CO' },
      });
      const urls = fetcher.mock.calls.slice(1).map(([url]) => new URL(String(url)));
      expect(urls.map((url) => url.searchParams.get('resultOffset'))).toEqual(['0', '1']);
      expect(urls.map((url) => url.searchParams.get('orderByFields'))).toEqual(['FID', 'FID']);
      for (const features of [
        [feature('00631', 'Example')],
        [feature('00631', 'Example'), feature('00631', 'Example')],
        [feature('00631', 'Example'), feature('13266', 'Wrong')],
        [feature('00631', 'Example'), feature('13267', 'Example')],
      ]) {
        fetcher
          .mockResolvedValueOnce(new Response(table))
          .mockResolvedValueOnce(Response.json({ features }));
        await expect(regionalTable('urban_area')).rejects.toThrow();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('preserves pipe-delimited leading zeroes and rejects malformed records', () => {
    expect(parsePipe('STATE|STATEFP|COUNTYFP|COUNTYNAME\r\nAL|01|001|Autauga County\r\n')).toEqual([
      { STATE: 'AL', STATEFP: '01', COUNTYFP: '001', COUNTYNAME: 'Autauga County' },
    ]);
    expect(() => parsePipe('STATE|STATEFP\nAL')).toThrow('Malformed Census record');
  });
  it('extracts only the official AOI table and decodes names losslessly', () => {
    const text =
      '<table><tr><td>unrelated</td></tr></table><table><tr><th>Area</th><th>AOI Value</th></tr><tr><td>Saint &amp; River &#233;</td><td>0101</td></tr><tr><td>Same name</td><td>0102</td></tr></table>';
    expect(parseAoi(text)).toEqual([
      { name: 'Saint & River é', id: '0101' },
      { name: 'Same name', id: '0102' },
    ]);
    expect(() => parseAoi(text.replace('0102', '0101'))).toThrow('duplicate');
    expect(() => parseAoi('<table><tr><th>Not AOI</th></tr></table>')).toThrow('headers');
  });
  it('loads the shipped source bundle relative to the module from another cwd', () => {
    const modulePath = fileURLToPath(
      new URL('../../../src/services/drought/reference-data.ts', import.meta.url),
    );
    const output = execFileSync(
      'bun',
      [
        '-e',
        `const {resolveState} = await import(${JSON.stringify(modulePath)}); console.log(resolveState('AL').id);`,
      ],
      { cwd: tmpdir(), encoding: 'utf8' },
    );
    expect(output.trim()).toBe('01');
  });
});
