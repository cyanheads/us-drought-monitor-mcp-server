/**
 * @fileoverview Report selector failures in submission order before grouping or expansion.
 * @module services/drought/selector-errors
 */
import { McpError } from '@cyanheads/mcp-ts-core/errors';

type Failure = { selector: string; index?: number; reason: string };

/** Keep the original service code and contract reason for the first failed selector. */
export function resolveSelectors<R>(
  field: 'state' | 'county',
  inputs: [string],
  resolve: (input: string) => R,
): [R];
export function resolveSelectors<T extends string | { aoi: string }, R>(
  field: 'area' | 'areas' | 'states',
  inputs: T[],
  resolve: (input: T) => R,
): R[];
export function resolveSelectors<T extends string | { aoi: string }, R>(
  field: 'area' | 'areas' | 'state' | 'states' | 'county',
  inputs: T[],
  resolve: (input: T) => R,
): R[] {
  const failures: Failure[] = [];
  let first: McpError | undefined;
  const results: R[] = [];
  for (const [index, input] of inputs.entries()) {
    try {
      results.push(resolve(input));
    } catch (error) {
      if (!(error instanceof McpError)) throw error;
      const reason = error.data?.reason;
      if (reason !== 'invalid_area' && reason !== 'unknown_area' && reason !== 'ambiguous_area')
        throw error;
      first ??= error;
      failures.push({
        selector: typeof input === 'string' ? input : input.aoi,
        ...(field === 'areas' || field === 'states' ? { index } : {}),
        reason,
      });
    }
  }
  if (first) {
    const detail = failures
      .map(
        ({ selector, index, reason }) =>
          `${field}${index === undefined ? '' : `[${index}]`} ${JSON.stringify(selector)} (${reason})`,
      )
      .join(', ');
    throw new McpError(
      first.code,
      `${first.message} ${detail}`,
      { ...first.data, ...failures[0], failures },
      { cause: first },
    );
  }
  return results;
}
