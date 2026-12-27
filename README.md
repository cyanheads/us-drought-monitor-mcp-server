<div align="center">
  <h1>@cyanheads/us-drought-monitor-mcp-server</h1>
  <p><b>Query U.S. Drought Monitor severity, DSCI, population, and drought duration via MCP. STDIO or Streamable HTTP.</b>
  <div>9 Tools (1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.3.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/us-drought-monitor-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/us-drought-monitor-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/us-drought-monitor-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0%2B-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/us-drought-monitor-mcp-server/releases/latest/download/us-drought-monitor-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22us-drought-monitor-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fus-drought-monitor-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://us-drought-monitor.caseyjhand.com/mcp](https://us-drought-monitor.caseyjhand.com/mcp)

</div>

---

## Overview

Use the [U.S. Drought Monitor](https://droughtmonitor.unl.edu/) to check a point or area, read the authors’ weekly account, compare states and counties, and count weeks in drought. Follow weekly statistics across watersheds, tribal lands, climate divisions, operational regions and urban areas. Large results stage as tables for read-only SQL. No API key is required.

The [caller guide](./skills/us-drought-monitor-guide/SKILL.md) covers interpretation and complete analytical retrieval; the server also serves it as a skill resource.

### Tools

| Tool | Description |
|:---|:---|
| `drought_list_reference` | Browse drought categories, DSCI formulas, coverage and exact geography identifiers |
| `drought_get_current_severity` | Check a point and its county, or get an area snapshot with 4- and 52-week DSCI changes |
| `drought_get_weekly_summary` | Read a map week’s national discussion, regional accounts and outlook |
| `drought_get_timeseries` | Weekly metrics and DSCI for explicit areas, with missing-data runs and peak summaries |
| `drought_compare_areas` | Rank states or counties by DSCI, any cumulative drought threshold, or change since a baseline |
| `drought_get_weeks_in_drought` | County consecutive streaks or non-consecutive week counts at a drought category or worse |
| `drought_dataframe_describe` | Inspect a staged canvas: tables, columns, expiry and full producer metadata |
| `drought_dataframe_query` | Page read-only SQL over staged drought tables |
| `drought_dataframe_drop` | Remove one disposable staged table; opt-in via `DROUGHT_DATAFRAME_DROP_ENABLED=true` |

## Capability reference

### `drought_list_reference` <sub>tool</sub>

- `topic`: `categories`, `dsci`, `area_types`, `coverage`, `states`, `counties`, `tribal`, `climate_divisions`, `river_forecast_centers` or `huc`; `nameContains` token filter, `state` for counties or climate divisions, `hucLevel` (2, 4, 6 or 8) required for `huc`. Optional `parentHuc` selects descendants of an existing shorter HUC at level 2, 4 or 6
- Regional topics include `fema_regions`, `nws_regions`, `weather_forecast_offices`, `climate_hubs`, `regional_climate_centers`, `drought_early_warning_systems`, `usace_districts`, `usace_divisions` and `urban_areas`. Use the returned identifier and singular `areaType` in snapshots and series. A reference entry can lack observations for a particular week.
- Name searches keep token matches first and add matches across punctuation and spaces at word starts. For example, `OBrien` finds O'Brien County. Blank filters are optional. Nonblank filters without searchable characters match nothing.
- Default 25 records per page, clamped to 200; continued via `nextCursor` with unchanged filters. Explicit pages return the effective count, fewer only at exhaustion; `totalCount` counts every match
- Records keep leading-zero identifiers, climate-state postal codes and source vintages; `bundleVersion` and topic-dependent `sourceMetadata` (source URLs and SHA-256 hashes) date the offline bundle. `provenance.sourceUrls` uses the same source selection

---

### `drought_get_current_severity` <sub>tool</sub>

- Supply either `point` or one `area` (`areaType` + `aoi`, plus `hucLevel` for HUC; `aoi` takes an exact identifier or exact state or `"County Name, ST"` name); county aliases accept `St.` and `Ste.` and omitted suffixes. `Richmond, VA` selects Richmond County and names the independent city and its FIPS. Use `Richmond City, VA` to select the city. Optional `date` defaults to the latest published map; `us` selects both CONUS and Total
- For a point, send WGS84 coordinates, for example `{"point":{"latitude":32.78,"longitude":-96.80},"date":"2026-12-22"}`. `pointCategory` describes the location. The accompanying percentages describe the county. `None` means the point was outside the mapped drought categories that week. A null category means the location or week could not be classified.
- National and state snapshots link the map for the resolved Tuesday in `mapImageUrl`.
- Each snapshot carries cumulative and categorical area percent, cumulative square miles, cumulative population (`populationStatus` `unsupported` outside US/state/county), `dsci`, and `dsciChange4Weeks` / `dsciChange52Weeks` against exactly 28 and 364 days earlier, each with an `available` / `missing` / `before_coverage` status
- A date outside published coverage returns `found: false` with `guidance`
- River Forecast Centers use `areaType: "river_forecast_center"` with an official code (for example `CBRFC`) or exact name (`Colorado Basin`); area percentages, square miles and DSCI are supported. Unknown RFCs fail local reference resolution

---

### `drought_get_weekly_summary` <sub>tool</sub>

- Omit `date` for the latest map, or specify any day in the map week. `mapDate` is the Tuesday. `releaseDate` comes from the published discussion.
- Omit `region` for the full discussion. Region names vary by week. An unknown name returns guidance listing that week’s choices.
- Keep the authors and disclaimer with the outlook. `historicalOutlook` identifies past reports. An unpublished week returns `found: false`.

---

### `drought_get_timeseries` <sub>tool</sub>

- 1–100 `areas` sharing one `areaType` and HUC level; inclusive `startDate` / `endDate`; `metric` `area_percent` (default), `area_sq_miles`, `population_percent` or `population_count` (US/state/county only); `statisticsType` `cumulative` (default) or `categorical`
- To request all counties in a state, include `{"areaType":"county","aoi":"CA"}` in `areas`. This counts as one selector. Combine codes and individual counties freely within the county series. Overlapping requests produce one row per county and week. Connecticut expands to planning regions. Split large requests by date if the acquisition or staging budget is exceeded.
- Rows carry the metric buckets plus `dsci`; `missingAreas`, `missingObservations` (date runs per metric and DSCI component) and per-area `summary` (every tied peak) cover the complete series
- Supply `limit` (up to 200) for a count-based row preview. With analytics enabled, follow `staging` to read the complete table. With analytics disabled, pass `nextCursor` back as `cursor` with the same selectors and dates to continue the snapshot. `rowCount` and summaries cover the full request.
- With `limit` omitted, rows past the inline budget stage behind a preview, with the table in `staging`; optional `canvas_id` stages into an existing canvas. Metadata remains complete inline whenever it fits. Overflow automatically retains complete rows and metadata, including zero-observation results; `metadata_pages` gives each array's total, returned count and next offset

---

### `drought_compare_areas` <sub>tool</sub>

- Choose `scope` of `states` or `counties`. Filter counties with `state` or omit it for nationwide results. Choose `metric` of `dsci` (default), `d0_d4`, `d1_d4`, `d2_d4`, `d3_d4` or `d4`. `date` defaults to latest and `direction` defaults to `desc`.
- A `baselineDate` defaults `rankBy` to `change`. Use `rankBy: "value"` to rank current conditions and still see change. A missing baseline then leaves the change null. `rankBy: "change"` requires a baseline. Ties share competition ranks. `excludedAreas` lists missing observations needed for the chosen ranking. Changes use index points or percentage points.
- Supply `limit` for a ranking page of up to 200 rows. Follow the staged table or, when analytics is disabled, send `nextCursor` as `cursor` with the same filters. Omitting `limit` keeps the default staged preview of 20 or returns the complete ranking with analytics disabled. `comparedCount` covers the full ranking.

---

### `drought_get_weeks_in_drought` <sub>tool</sub>

- `startDate`, `endDate`, `minCategory` (D0–D4) and `minWeeks` required; `mode` `consecutive` (default) or `non_consecutive`; `states` or one `county`, never both, or neither for nationwide counties
- `sort: "longest"` puts the longest streaks or highest qualifying totals first, breaking ties by FIPS then start date. The default `county` sort uses FIPS then start date. Keep the sort unchanged when paging.
- Rows give `fips`, `county`, `state`, and either `startDate` / `endDate` / `consecutiveWeeks` or `nonConsecutiveWeeks`; a county qualifies when any part of it reaches the category or worse, and streaks are bounded by the requested window
- Consecutive `startMayExtendEarlier` and `endMayContinue` flag boundaries touching the effective window; they express uncertainty about continuation. The Monday end is compared with the final map Tuesday plus six days. Non-consecutive rows omit these flags
- Default 25 rows per page, clamped to 200; `nextCursor` stays valid five minutes with unchanged filters. Explicit pages return the effective count, fewer only at exhaustion. Counts are duration statistics, not program eligibility

---

### `drought_dataframe_describe` <sub>tool</sub>

- `canvas_id` from a staging response; tables with SQL column types, row counts and expiry
- With `table_name`, that table's full producer metadata: requested and effective ranges, units, bucket-column mapping, missing data, summaries and provenance
- Oversized metadata returns first-page prefixes with `metadata_pages`. To read a complete retained collection, supply `table_name`, `metadata_field` (`areas`, `summary`, `missingAreas`, `missingObservations`), `metadata_offset` and `metadata_limit` (default 20, clamped to 100); follow `metadata_page.next_offset` until null. Explicit pages return the effective count, fewer only at exhaustion, from the same snapshot without fetching upstream again

---

### `drought_dataframe_query` <sub>tool</sub>

- `canvas_id` plus one DuckDB read expression with an optional terminal semicolon; writes, multiple statements, external reads and system catalogs are refused
- `tableMetadata` identifies staged sources named in the query. Use `drought_dataframe_describe` to list the whole canvas. SQL diagnostics include repair suggestions where available. Use `AS` before a keyword alias, for example `COUNT(*) AS weeks`.
- `histogram` and `histogram_values` take a static table source. Use the staged name or `main`-qualified name. Use an identifier for a three-part name. Serialized plan and execution functions are unavailable.
- DuckDB metadata-view names such as `duckdb_tables`, `pg_class`, and `sqlite_schema` are reserved as SQL identifiers. Use different names for projected aliases, columns, and CTEs. The same names can still appear as string values.
- A column named `current_schema` must be table-qualified (`t.current_schema`); unqualified references are refused because DuckDB can bind them as an engine-settings function
- `limit` (default 25, clamped to 500) and `offset` up to 250,000; continue `next_offset` with identical SQL until null. Explicit pages return the effective count, fewer only at exhaustion, regardless of cell width. `SELECT * FROM <table_name> ORDER BY row_id` returns the original rows in order
- `countIsExact` is true only when one page from offset 0 holds every row; use `SELECT COUNT(*)` for totals

---

### `drought_dataframe_drop` <sub>tool</sub>

- `canvas_id` and `table_name`; removes the analytical copy only, returning `dropped: false` when the table is already gone; an expired canvas fails as `canvas_not_found`
- Opt-in: absent from `tools/list` unless `DROUGHT_DATAFRAME_DROP_ENABLED=true`

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

USDM-specific:

- Statistics come from USDM, narratives and map links from NDMC, and point lookups from Census TIGERweb and NDMC’s map archive. Workflows share a 40-second deadline. An `upstream_timeout` includes recovery guidance. Selector errors name each failed entry and its zero-based position in a list.
- Dates snap to the containing Tuesday–Monday map week; coverage starts 2000-01-04, and the latest map (usually published Thursday) is discovered from upstream
- Cumulative buckets (`d1_d4` = D1 or worse) overlap; categorical buckets (`d1_only`) are exclusive. DSCI is upstream's experimental 0–500 index, never recomputed
- The offline reference bundle includes 52 states and jurisdictions, 3,230 counties and equivalents, 323 tribal areas, 357 climate divisions, 13 River Forecast Centers, 2,916 HUCs and 3,802 regional and urban records. Refresh it with `scripts/update-reference-data.ts`.
- Staged tables live in DuckDB with a 30-minute sliding lifetime renewed by queries; canvas tokens are tenant-scoped, shareable capabilities, so treat them as credentials
- At the four-canvas process cap, omitted-token staging reuses the tenant's most recently used service-owned canvas with a free slot (eight tables per canvas). Explicitly supplied canvases remain caller-owned; live tables are never evicted. `staging_capacity_exhausted` advises token reuse or expiry, while `staging_busy` advises waiting for active work. Producers and queries have separate pools of two active calls and eight FIFO waiters each. A full queue or a 15-second wait returns `staging_busy`. Fresh producer calls acquire a slot before fetching. Inline cursor reads use their retained snapshot directly
- Connecticut's eight legacy county FIPS remain discoverable but are omitted from comparison populations. Their empty observation lookups explain that USDM serves Connecticut by planning region; call `drought_list_reference` with `topic: counties`, `state: CT`. Counties are never mapped onto different planning-region boundaries; `currentUsdm: false` alone is not a historical-coverage rule
- Node acquisition uses a private reusable Undici HTTP/1.1 dispatcher, released during server teardown; Bun retains native fetch

Agent-friendly output:

- Reference records, query rows and describe columns use compact tables. An empty cell indicates an absent field. Scalar lists use JSON, source URLs use short links and nested JSON keeps complete values.
- Positive integer page/preview limits above 200 (references, time series, comparisons, duration), 500 (SQL), or 100 (metadata) are clamped; `effectiveLimit` and `limitNotice` disclose the result. Set `DROUGHT_CLAMP_LIMITS=false` to advertise and enforce these maxima instead. Clamps emit a request log and the `drought.limit_clamps` counter. Continuation retains every record. Nonpositive and fractional limits are rejected; count ceilings do not bound response bytes
- Date inputs advertise `YYYY-MM-DD` and validate real calendar dates; blank optional snapshot and comparison dates retain their defaults. A duration threshold beyond its window advises lowering `minWeeks` or widening the dates
- Provenance on every response: `sourceUrls`, `retrievedAt`, the USDM `credit` line and the experimental-DSCI citation
- Supported population snapshots and population series add `provenance.populationInterpretation`, retained through dataframe describe/query: [USDM population figures](https://droughtmonitor.unl.edu/About/AbouttheData/PopulationStatistics.aspx) are rough census-based estimates assuming uniform population within counties, with artificial precision rather than exact contemporary headcounts. Source values remain unchanged; no census vintage is inferred
- Missing data stays explicit: nulls with `dsciStatus` / `populationStatus`, `missingAreas`, `missingObservations` date runs and `excludedAreas`, never zero-filled
- Range and identity echo: `requestedRange` / `effectiveRange`, `latestMapDate`, `resolvedAreas`, and staging handles that name `drought_dataframe_describe` and `drought_dataframe_query`

## Getting started

Connect to the hosted instance:

```sh
claude mcp add --transport http us-drought-monitor-mcp-server https://us-drought-monitor.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add us-drought-monitor-mcp-server -- npx -y @cyanheads/us-drought-monitor-mcp-server
```

For other clients, add this to the MCP configuration file:

```json
{
  "mcpServers": {
    "us-drought-monitor-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/us-drought-monitor-mcp-server"]
    }
  }
}
```

No API key or account is required. Set `DROUGHT_DATAFRAME_DROP_ENABLED=true` to expose table removal. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `DROUGHT_DATAFRAME_DROP_ENABLED` | Expose `drought_dataframe_drop` for disposable staged tables. | `false` |
| `DROUGHT_CLAMP_LIMITS` | Clamp oversized positive limits; `false` advertises and enforces maxima. | `true` |
| `CANVAS_PROVIDER_TYPE` | Analytical engine: `duckdb`, or `none` to disable staging and SQL. | `duckdb` |
| `CANVAS_DEFAULT_MEMORY_LIMIT_MB` | Memory limit per canvas engine. | `128` |
| `CANVAS_MAX_CANVASES_PER_TENANT` | Provider canvas cap; the server separately admits four live canvases per process. | `4` |
| `CANVAS_DEFAULT_ROW_LIMIT` | Provider query row cap; at least `501` when the canvas is enabled. | `10000` |
| `CANVAS_TTL_MS` | Sliding canvas lifetime, in ms; staged tables expire after 30 minutes without use. | `86400000` |
| `CANVAS_ABSOLUTE_CAP_MS` | Absolute canvas lifetime, in ms. | `604800000` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_HOST` | HTTP bind address. | `127.0.0.1` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_HTTP_ENDPOINT_PATH` | HTTP endpoint path. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `warning`, `error`, etc.). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). Relative paths resolve from the server package. Set an absolute path to keep logs elsewhere. | `<app-root>/logs` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |

See [`.env.example`](./.env.example) for every server setting and the common framework overrides.

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

```sh
git clone https://github.com/cyanheads/us-drought-monitor-mcp-server.git
cd us-drought-monitor-mcp-server
bun install
cp .env.example .env
# optional: set DROUGHT_DATAFRAME_DROP_ENABLED or canvas limits
```

Staging and SQL need native DuckDB, included in npm and Docker installs. The portable Claude Desktop `.mcpb` bundle fixes `CANVAS_PROVIDER_TYPE=none`: producers return complete inline results within acquisition limits when `limit` is omitted, and cursor pages when supplied. Explicit canvas tokens and dataframe operations still require an analytical provider; invalid, expired or foreign tokens never fall back to inline success.

- **Build and run the production version**:

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:http
  # or
  bun run start:stdio
  ```

- **Run checks and tests**:
  ```sh
  bun run devcheck  # Lints, formats, type-checks, and more
  bun run test      # Runs the test suite
  ```

### Docker

```sh
docker run --rm -p 127.0.0.1:3010:3010 ghcr.io/cyanheads/us-drought-monitor-mcp-server:latest
```

The image runs on Bun with native DuckDB, defaults to HTTP on port 3010 in stateless session mode, and logs to `/var/log/us-drought-monitor-mcp-server`. OpenTelemetry peer dependencies are installed by default; build with `--build-arg OTEL_ENABLED=false` to omit them.

To build locally, run `docker build -t us-drought-monitor-mcp-server .`. For stdio clients, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/us-drought-monitor-mcp-server:latest"]`.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`). Nine drought and dataframe tools. |
| `src/services/drought` | USDM client, geography resolution, map-week dates, workflows, staging and rendering. |
| `src/services/canvas-accessor.ts` | Access to the framework DataCanvas configured at startup. |
| `src/config` | Environment loading, canvas defaults, count schemas and clamp telemetry. |
| `src/data` | Generated geography reference bundle (`reference.json`). |
| `scripts/update-reference-data.ts` | Maintainer refresh of the reference bundle from official sources. |
| `tests/` | Unit, contract and integration tests, mirroring the `src/` structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Service errors carry the `reason` declared in each tool's inline `errors[]` contract
- Register new tools in the `createApp()` arrays in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

The U.S. Drought Monitor is jointly produced by the National Drought Mitigation Center at the University of Nebraska-Lincoln, the U.S. Department of Agriculture, the National Oceanic and Atmospheric Administration and NASA. Map and data courtesy of NDMC, via https://droughtmonitor.unl.edu.

DSCI: Akyuz, F. A. 2017. *Drought Severity and Coverage Index*. United States Drought Monitor.
