/**
 * @fileoverview Original SQL text gates and terminal delimiter normalization.
 * @module services/drought/query-expression
 */
import {
  assertNoDeniedFunctions,
  assertNoSystemCatalogs,
  SQL_GATE_REASONS,
} from '@cyanheads/mcp-ts-core/canvas';
import { validationError } from '@cyanheads/mcp-ts-core/errors';

const fromTerminators = new Set([
  'select',
  'where',
  'order',
  'group',
  'having',
  'qualify',
  'limit',
  'union',
  'except',
  'intersect',
]);

type QueryScope = {
  inFrom: boolean;
  aliases: string[];
  pendingAlias?: string;
  definesAlias?: boolean;
  groupedRelation?: boolean;
};

/**
 * Collect the names of staged relations in the submitted expression. The provider's
 * result carries no lineage. Keep this lexical, including DuckDB's FROM-first syntax,
 * histogram sources and nested query literals. Never execute a second query.
 */
function stagedNames(tokens: string[]): Set<string> {
  const names = new Set<string>();
  // A WITH name shadows an unqualified table only inside its own query.
  const scopes: QueryScope[] = [];
  const shadowed = new Map<string, number>();
  let scope: QueryScope = { inFrom: false, aliases: [] };
  for (const [index, token] of tokens.entries()) {
    const previous = tokens[index - 1];
    const opener = tokens[index - 2];
    if (token === '(') {
      scopes.push(scope);
      const groupedRelation =
        (previous === 'from' && opener !== 'distinct') ||
        previous === 'join' ||
        (previous === ',' && scope.inFrom) ||
        (previous === '(' && scope.groupedRelation === true);
      scope = {
        inFrom: groupedRelation,
        groupedRelation,
        definesAlias: previous === 'as' || previous === 'materialized',
        aliases: [],
      };
    } else if (token === ')') {
      for (const alias of scope.aliases) shadowed.set(alias, (shadowed.get(alias) ?? 1) - 1);
      const definesAlias = scope.definesAlias;
      scope = scopes.pop() ?? scope;
      // Non-recursive CTEs can read the base table with their own name.
      if (definesAlias && scope.pendingAlias) {
        const alias = scope.pendingAlias;
        delete scope.pendingAlias;
        scope.aliases.push(alias);
        shadowed.set(alias, (shadowed.get(alias) ?? 0) + 1);
      }
    } else if (token === 'from' && previous !== 'distinct') scope.inFrom = true;
    else if (fromTerminators.has(token)) scope.inFrom = false;
    if (!token.includes('drought_')) continue;
    if (previous === '(' && opener === 'query' && token.startsWith("'")) {
      const inner = queryExpression(token.slice(1).replaceAll("''", "'"));
      for (const name of inner.sources) names.add(name);
      continue;
    }
    const name = token.replace(/^'?(?:main\.)?"?/, '').replace(/"$/, '');
    if (!/^drought_[0-9a-f]{32}$/.test(name)) continue;
    const next = tokens[index + 1];
    if (
      (previous === 'with' || previous === 'recursive' || (previous === ',' && !scope.inFrom)) &&
      (next === 'as' || next === '(')
    ) {
      if (previous === 'recursive') {
        scope.aliases.push(name);
        shadowed.set(name, (shadowed.get(name) ?? 0) + 1);
      } else scope.pendingAlias = name;
      continue;
    }
    const qualified = previous === '.' || token.startsWith("'main.");
    if (!qualified && shadowed.get(name)) continue;
    // Skip schema and optional catalog qualifiers before checking the relation position.
    let position = index - 1;
    if (tokens[position] === '.') position -= 2;
    if (tokens[position] === '.') position -= 2;
    const context = tokens[position];
    const prefix = tokens[position - 1];
    if (
      (context === '(' &&
        (scope.groupedRelation || prefix === 'histogram' || prefix === 'histogram_values')) ||
      (context === 'from' && prefix !== 'distinct') ||
      context === 'join' ||
      context === 'table' ||
      context === 'lateral' ||
      (context === ',' && scope.inFrom)
    )
      names.add(name);
  }
  return names;
}

/** Normalize the terminal delimiter and retain only source names outside comments and data. */
export function queryExpression(sql: string) {
  assertNoDeniedFunctions(sql);
  assertNoSystemCatalogs(sql);
  const tokens: string[] = [];
  let last = -1;
  let first = -1;
  const delimiters: number[] = [];
  let index = 0;
  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];
    if (char === '-' && next === '-') {
      index += 2;
      while (index < sql.length && sql[index] !== '\n' && sql[index] !== '\r') index++;
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      let depth = 1;
      while (index < sql.length && depth) {
        if (sql[index] === '/' && sql[index + 1] === '*') {
          depth++;
          index += 2;
        } else if (sql[index] === '*' && sql[index + 1] === '/') {
          depth--;
          index += 2;
        } else index++;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      if (first < 0) first = index;
      const start = index;
      const quote = char;
      const escaped =
        quote === "'" &&
        /[eE]/.test(sql[index - 1] ?? '') &&
        !/[A-Za-z0-9_]/.test(sql[index - 2] ?? '');
      index++;
      while (index < sql.length) {
        if (escaped && sql[index] === '\\') {
          index += 2;
          continue;
        }
        if (sql[index++] !== quote) continue;
        if (sql[index] !== quote) break;
        index++;
      }
      const text = sql.slice(start + 1, index - 1).toLowerCase();
      tokens.push(quote === '"' ? text : `'${text}`);
      last = index - 1;
      continue;
    }
    if (char === '$') {
      if (first < 0) first = index;
      let end = index + 1;
      while (end < sql.length && /[A-Za-z0-9_]/.test(sql.charAt(end))) end++;
      if (sql[end] === '$' && (end === index + 1 || /[A-Za-z_]/.test(sql.charAt(index + 1)))) {
        const delimiter = sql.slice(index, end + 1);
        const closing = sql.indexOf(delimiter, end + 1);
        tokens.push(`'${sql.slice(end + 1, closing < 0 ? sql.length : closing).toLowerCase()}`);
        index = closing < 0 ? sql.length : closing + delimiter.length;
        last = index - 1;
        continue;
      }
      // The tag candidate has already been consumed; never rescan overlapping prefixes.
      last = end - 1;
      index = end;
      continue;
    }
    if (char !== ' ' && char !== '\t' && char !== '\n' && char !== '\r' && char !== '\f') {
      if (first < 0) first = index;
      if (char === ';') delimiters.push(index);
      const start = index;
      if (/[a-zA-Z_0-9]/.test(sql.charAt(index))) {
        while (index + 1 < sql.length && /[a-zA-Z_0-9$]/.test(sql.charAt(index + 1))) index++;
      }
      tokens.push(sql.slice(start, index + 1).toLowerCase());
      last = index;
    }
    index++;
  }
  if (delimiters.length > 1 || (delimiters.length === 1 && delimiters[0] !== last))
    throw validationError('Supply exactly one SQL read expression.', {
      reason: SQL_GATE_REASONS.multiStatement,
    });
  const command = /^[A-Za-z]+/.exec(sql.slice(first))?.[0]?.toUpperCase();
  if (
    command &&
    [
      'DROP',
      'DELETE',
      'INSERT',
      'UPDATE',
      'ALTER',
      'CREATE',
      'COPY',
      'ATTACH',
      'DETACH',
      'INSTALL',
      'LOAD',
      'PRAGMA',
      'SET',
      'RESET',
      'CALL',
      'VACUUM',
      'TRUNCATE',
      'EXPORT',
      'IMPORT',
      'GRANT',
      'REVOKE',
      'CHECKPOINT',
    ].includes(command)
  )
    throw validationError('Use a read expression over staged drought tables.', {
      reason: SQL_GATE_REASONS.nonSelectStatement,
    });
  return {
    sql: sql[last] === ';' ? sql.slice(0, last) + sql.slice(last + 1) : sql,
    sources: stagedNames(tokens),
  };
}
