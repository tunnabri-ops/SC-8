---
name: api-review
description: Reviews an HTTP API design for consistency, errors, and versioning. Use when the user shares endpoints or an OpenAPI file and asks for an API review.
license: MIT
version: 1.0.0
tags: [api, review, design]
---

# API Review

## When to use

Use this skill when the user shares HTTP endpoints, an OpenAPI description,
or a request/response example and asks for an API design review.

## Steps

1. List the resources and check naming, pluralisation, and nesting depth.
2. Check status codes and the error body shape for consistency.
3. Check pagination, filtering, and sorting on every list endpoint.
4. Check authentication, rate limits, and idempotency on writes.
5. Report findings ordered by breakage risk, with a concrete fix each.

## Rules

- Judge the API as documented; do not assume undocumented behaviour.
- Prefer additive changes; call out anything that breaks existing clients.

## Example

Input: a list endpoint returning every record with no pagination.
Output: the risk, a cursor pagination sketch, and a compatible rollout note.
