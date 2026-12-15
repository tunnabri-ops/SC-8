# SC-8

**Your agent skills, catalogued.** SC-8 scans a tree of skill folders
(each a `SKILL.md` with YAML front matter plus Markdown instructions),
validates every one, and tells you which skill should handle a task —
before an agent has to guess.

Inspired by [openai/skills](https://github.com/openai/skills), the skills
catalog for Codex. SC-8 is an original, agent-agnostic tool: it works on
any folder of `SKILL.md` skills, whichever agent you use them with.

Zero dependencies. Node.js 18+.

## Why

Skills only work if an agent picks them. That decision is made from the
`name` and `description` in the front matter, so a vague description, a
name that does not match its folder, a referenced file that is missing,
or two skills describing the same job all fail silently. SC-8 makes those
failures visible and gives every skill a 0-100 score with concrete fixes.

## Quick start

```bash
git clone https://github.com/tunnabri-ops/SC-8.git
cd SC-8
node src/cli.js demo          # scan the bundled examples + a recommendation
node --test                   # run the test suite
```

## Commands

```bash
node src/cli.js scan <dir> [--json]        # catalog every SKILL.md under a folder
node src/cli.js validate <skill-dir>       # score one skill (exit 1 on errors)
node src/cli.js search <dir> "<query>"     # rank skills for a query
node src/cli.js recommend <dir> "<task>"   # which skill should handle this?
node src/cli.js init <name> [dir]          # scaffold a new skill folder
node src/cli.js install <skill> <target>   # copy in with a checksum manifest
node src/cli.js verify <installed-dir>     # check an install against its manifest
node src/cli.js export <dir> --format md   # md | html | json catalog export
node src/cli.js serve                      # local web studio on 127.0.0.1:4188
node src/cli.js mcp                        # MCP stdio server for coding agents
```

Example:

```bash
$ node src/cli.js recommend examples/skills "write release notes from the changelog"
15.30  release-notes — Writes release notes from a changelog or commit list...
       matches "release", "notes", "changelog" in its name, description or instructions
```

## What validation checks

- Front matter parses (flat keys, lists, block scalars) with no duplicates
- `name` is a valid slug, within length, and matches the folder name
- `description` exists, fits the length limit, says **when** to use the
  skill, and is written in third person
- Instructions are present, structured with headings, and not bloated
- Files referenced from `SKILL.md` (`references/...`, `scripts/...`,
  Markdown links) actually exist in the folder
- No embedded secrets (common API-key, token, and private-key shapes)
- Across a catalog: duplicate skill names and descriptions that overlap
  enough that an agent could pick either one

Errors cost 25 points, warnings cost 6. A clean skill scores 100.

## Search and recommendation

Ranking is BM25 over name, description, tags, and instructions, with extra
weight for name and tag matches. Every result lists the terms that
matched, so a recommendation is explainable rather than a black box.

## Install with a manifest

`install` copies a skill into a target folder (for example your agent's
skills directory), refuses invalid skills and silent overwrites, and
writes a `.sc8.json` SHA-256 manifest. `verify` later reports missing,
changed, or extra files. Nothing from a skill is ever executed.

## Web studio

`node src/cli.js serve` opens a local studio (127.0.0.1 only) to scan a
folder, validate a pasted `SKILL.md`, get task recommendations, and
generate a scaffold. The bundled examples load by default.

## MCP server

`node src/cli.js mcp` speaks MCP over stdio with five tools:
`sc8_scan`, `sc8_validate`, `sc8_recommend`, `sc8_scaffold`, `sc8_export`.
Point your coding agent at it so it can check its own skills.

## Bundled examples

`examples/skills/` contains three complete skills — `release-notes`,
`log-triage`, and `api-review` — that all validate at 100/100 and double
as templates.

## Honest limits

- Front matter support is the flat YAML subset skills actually use
  (scalars, inline/block lists, block scalars). Deeply nested YAML is
  reported as an error rather than guessed at.
- Secret detection covers common key/token shapes; it is a safety net,
  not a full secret scanner.
- Recommendation is lexical (BM25), not embeddings: it explains itself
  well, but a task phrased with none of a skill's words will not match.
- SC-8 manages skill folders on disk. It does not download skills from
  the internet or run them.

## License

MIT
