/**
 * Deferred revision archive.
 * New inserts perform 0 writes here; revisions are only recorded when an existing
 * document is updated or deleted, preserving full audit / API v3 history semantics.
 */

import type { CollectionName } from "../types";

export function archiveRevision(
  sql: SqlStorage,
  collection: CollectionName,
  docId: string,
  previousModifiedMs: number,
  previousDoc: Record<string, unknown>,
): void {
  const row = sql.exec<{ max_rev: number | null }>(
    "SELECT MAX(rev) AS max_rev FROM revisions WHERE collection = ? AND doc_id = ?",
    collection,
    docId,
  ).one();
  const nextRev = (row.max_rev ?? 0) + 1;
  sql.exec(
    "INSERT INTO revisions (collection, doc_id, rev, modified_ms, payload_json) VALUES (?, ?, ?, ?, ?)",
    collection,
    docId,
    nextRev,
    previousModifiedMs,
    JSON.stringify(previousDoc),
  );
}

export function listRevisions(
  sql: SqlStorage,
  collection: CollectionName,
  docId: string,
): Array<{ rev: number; modifiedMs: number; doc: Record<string, unknown> }> {
  const out: Array<{ rev: number; modifiedMs: number; doc: Record<string, unknown> }> = [];
  for (const row of sql.exec<{ rev: number; modified_ms: number; payload_json: string }>(
    "SELECT rev, modified_ms, payload_json FROM revisions WHERE collection = ? AND doc_id = ? ORDER BY rev ASC",
    collection,
    docId,
  )) {
    out.push({
      rev: row.rev,
      modifiedMs: row.modified_ms,
      doc: JSON.parse(row.payload_json) as Record<string, unknown>,
    });
  }
  return out;
}
