---
name: release-notes
description: Writes release notes from a changelog or commit list. Use when the user asks for release notes, a changelog summary, or a version announcement.
license: MIT
version: 1.0.0
tags: [writing, changelog, release]
---

# Release Notes

## When to use

Use this skill when the user wants release notes, a changelog summary, or a
version announcement written from commits, merged pull requests, or a
CHANGELOG file.

## Steps

1. Read the source material the user actually provided; do not invent entries.
2. Group changes into Added, Changed, Fixed, and Removed.
3. Write one plain sentence per change, user-facing first, internals last.
4. Keep version numbers, dates, and links exactly as given.
5. Flag anything that looks like a breaking change at the top.

## Rules

- Never claim a fix shipped unless the source says so.
- If the source is empty or unclear, say so and ask for the commit range.

## Example

Input: three fix commits and one new export feature.
Output: a short Added/Fixed list with the feature first and no invented dates.
