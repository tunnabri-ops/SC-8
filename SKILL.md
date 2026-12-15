---
name: sc8
description: Manages a catalog of agent skills (SKILL.md folders) - scan, validate, search, recommend, scaffold, install, and export. Use when the user asks which skill fits a task, wants a skill checked, or is organising a skills folder.
license: MIT
version: 1.0.0
tags: [agent-skills, catalog, validation, mcp]
---

# SC-8

## When to use

Use this skill when the user has a folder of agent skills and wants it
scanned, a SKILL.md validated, a skill recommended for a task, a new skill
scaffolded, or the catalog exported.

## Steps

1. Run `node src/cli.js scan <dir>` to catalog every SKILL.md under a folder.
2. Fix anything reported as an error first; warnings explain why an agent
   might never pick the skill (short description, no trigger wording).
3. Use `node src/cli.js recommend <dir> "<task>"` before inventing a new
   skill; scaffold one with `init` only when nothing matches.
4. Install with `install` so the checksum manifest can verify it later.

## Rules

- SC-8 never executes skill scripts; validation is static only.
- A skill whose description never says when to use it will rarely trigger.
- Never publish a skill containing a secret; the validator flags common
  key and token shapes, but it is not a full secret scanner.
