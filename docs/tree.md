# us-drought-monitor-mcp-server - Directory Structure

Generated on: 2026-12-27 18:13:43

```text
us-drought-monitor-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   ├── tree.ts
│   └── update-reference-data.ts
├── skills/
│   └── us-drought-monitor-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   ├── canvas-config.ts
│   │   ├── load-env.ts
│   │   └── page-limits.ts
│   ├── data/
│   │   └── reference.json
│   ├── mcp-server/
│   │   ├── prompts/
│   │   │   └── definitions/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   └── tools/
│   │       └── definitions/
│   │           ├── drought-compare-areas.tool.ts
│   │           ├── drought-dataframe-describe.tool.ts
│   │           ├── drought-dataframe-drop.tool.ts
│   │           ├── drought-dataframe-query.tool.ts
│   │           ├── drought-get-current-severity.tool.ts
│   │           ├── drought-get-timeseries.tool.ts
│   │           ├── drought-get-weekly-summary.tool.ts
│   │           ├── drought-get-weeks-in-drought.tool.ts
│   │           └── drought-list-reference.tool.ts
│   ├── services/
│   │   ├── drought/
│   │   │   ├── analytical-admission.ts
│   │   │   ├── current-severity.ts
│   │   │   ├── dataframe-service.ts
│   │   │   ├── dates.ts
│   │   │   ├── drought-service.ts
│   │   │   ├── format.ts
│   │   │   ├── geography-plan.ts
│   │   │   ├── metadata-pages.ts
│   │   │   ├── observation-identity.ts
│   │   │   ├── point-severity.ts
│   │   │   ├── producer-pagination.ts
│   │   │   ├── query-expression.ts
│   │   │   ├── reference-bundle.ts
│   │   │   ├── reference-data.ts
│   │   │   ├── reference-schema.ts
│   │   │   ├── selector-errors.ts
│   │   │   ├── types.ts
│   │   │   ├── usdm-client.ts
│   │   │   ├── usdm-transport.ts
│   │   │   ├── weekly-summary.ts
│   │   │   ├── workflow-format.ts
│   │   │   └── workflow-schema.ts
│   │   └── canvas-accessor.ts
│   └── index.ts
├── tests/
│   ├── fuzz/
│   ├── integration/
│   ├── prompts/
│   ├── resources/
│   ├── scripts/
│   │   └── packaging-doc-entries.test.ts
│   ├── services/
│   │   └── drought/
│   │       ├── acquisition.test.ts
│   │       ├── datacanvas-contract.test.ts
│   │       ├── datacanvas.test.ts
│   │       ├── dates.test.ts
│   │       ├── domain-workflows.test.ts
│   │       ├── domain.test.ts
│   │       ├── map-severity.test.ts
│   │       ├── page-limits.test.ts
│   │       ├── producer-pagination.test.ts
│   │       ├── query-expression.test.ts
│   │       ├── reference-acquisition.test.ts
│   │       ├── reference-bundle.test.ts
│   │       ├── reference-data.test.ts
│   │       ├── reference-selectors.test.ts
│   │       ├── reference-tool.test.ts
│   │       ├── reference-workflows.test.ts
│   │       ├── statistics.test.ts
│   │       ├── usdm-client.test.ts
│   │       ├── usdm-transport.test.ts
│   │       ├── weekly-summary.test.ts
│   │       ├── workflow-contracts.test.ts
│   │       └── workflows.test.ts
│   ├── smoke/
│   └── tools/
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
