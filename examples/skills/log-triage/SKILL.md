---
name: log-triage
description: Triages application and server logs to find the first real error. Use when the user pastes logs, asks why a service crashed, or wants error patterns grouped.
license: MIT
version: 1.0.0
tags: [debugging, logs, errors]
---

# Log Triage

## When to use

Use this skill when the user pastes application or server logs, asks why a
service crashed, or wants repeated errors grouped and counted.

## Steps

1. Find the first error in time order; later errors are often fallout.
2. Group identical messages and count them instead of listing every line.
3. Separate cause from symptom: name the earliest failing component.
4. Quote the exact log lines that support each claim, with timestamps.
5. End with the smallest next check that would confirm the cause.

## Rules

- Redact tokens, passwords, and personal data before quoting log lines.
- Never state a root cause the logs do not actually show.

## Example

Input: 400 log lines with a database timeout repeated 90 times.
Output: first timeout time, count, the service that failed first, next check.
