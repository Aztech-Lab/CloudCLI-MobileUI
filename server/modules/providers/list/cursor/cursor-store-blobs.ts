import type { AnyRecord } from '@/shared/types.js';

/**
 * Cursor's store.db keeps a chat as content-addressed blobs: JSON blobs are the
 * messages, and binary tree blobs link to their parents and name the messages
 * they hold. This module turns the blob table into messages in conversation
 * order.
 */

export type CursorDbBlob = {
  rowid: number;
  id: string;
  data?: Buffer;
};

type CursorJsonBlob = CursorDbBlob & {
  parsed: AnyRecord;
};

export type CursorMessageBlob = {
  id: string;
  sequence: number;
  rowid: number;
  content: AnyRecord;
};

const JSON_OPEN_BRACE = 0x7B;
const PARENT_REF_TAG = [0x0A, 0x20];
const PARENT_HASH_BYTES = 32;

const isJsonBlob = (blob: CursorDbBlob): boolean => blob.data?.[0] === JSON_OPEN_BRACE;
const isTreeBlob = (blob: CursorDbBlob): blob is CursorDbBlob & { data: Buffer } =>
  Boolean(blob.data) && !isJsonBlob(blob);

function parseJsonBlob(blob: CursorDbBlob): CursorJsonBlob[] {
  try {
    return [{ ...blob, parsed: JSON.parse((blob.data as Buffer).toString('utf8')) as AnyRecord }];
  } catch {
    // Cursor can include binary or partial blobs; only JSON blobs become messages.
    return [];
  }
}

function treeNamesBlob(tree: CursorDbBlob & { data: Buffer }, json: CursorJsonBlob): boolean {
  try {
    return tree.data.includes(Buffer.from(json.id, 'hex'));
  } catch {
    // Ignore malformed blob ids that cannot be decoded as hex.
    return false;
  }
}

/** Scans a tree blob for `0x0A 0x20 <32-byte hash>` parent references to known blobs. */
function readParentIds(data: Buffer, known: Map<string, CursorDbBlob>): string[] {
  const parents: string[] = [];
  let i = 0;
  while (i < data.length - (PARENT_HASH_BYTES + 1)) {
    if (data[i] !== PARENT_REF_TAG[0] || data[i + 1] !== PARENT_REF_TAG[1]) {
      i++;
      continue;
    }
    const parentHash = data.slice(i + 2, i + 2 + PARENT_HASH_BYTES).toString('hex');
    if (known.has(parentHash)) {
      parents.push(parentHash);
    }
    i += 2 + PARENT_HASH_BYTES;
  }
  return parents;
}

/** Blobs parents-first: the roots' subtrees in table order, then whatever is left. */
function topologicalOrder(
  allBlobs: CursorDbBlob[],
  blobMap: Map<string, CursorDbBlob>,
  parentRefs: Map<string, string[]>,
): CursorDbBlob[] {
  const visited = new Set<string>();
  const sorted: CursorDbBlob[] = [];
  const visit = (nodeId: string): void => {
    if (visited.has(nodeId)) {
      return;
    }
    visited.add(nodeId);
    for (const parentId of parentRefs.get(nodeId) || []) {
      visit(parentId);
    }
    const blob = blobMap.get(nodeId);
    if (blob) {
      sorted.push(blob);
    }
  };
  [...allBlobs.filter((blob) => !parentRefs.has(blob.id)), ...allBlobs].forEach((blob) => visit(blob.id));
  return sorted;
}

/**
 * Orders the JSON blobs by the first tree blob, in topological order, that
 * names them; blobs no tree names follow, by rowid. System messages are
 * dropped after numbering, so a message keeps its position in the sequence.
 */
export function orderCursorMessageBlobs(allBlobs: CursorDbBlob[]): CursorMessageBlob[] {
  const blobMap = new Map(allBlobs.map((blob) => [blob.id, blob]));
  const jsonBlobs = allBlobs.filter(isJsonBlob).flatMap(parseJsonBlob);

  const parentRefs = new Map<string, string[]>();
  for (const blob of allBlobs.filter(isTreeBlob)) {
    const parents = readParentIds(blob.data, blobMap);
    if (parents.length > 0) {
      parentRefs.set(blob.id, parents);
    }
  }

  const referencedIds = topologicalOrder(allBlobs, blobMap, parentRefs)
    .filter(isTreeBlob)
    .flatMap((tree) => jsonBlobs.filter((json) => treeNamesBlob(tree, json)).map((json) => json.id));
  const messageOrder = new Map([...new Set(referencedIds)].map((id, index) => [id, index]));

  const sortedJsonBlobs = jsonBlobs.sort((a, b) => {
    const aOrder = messageOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const bOrder = messageOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return aOrder !== bOrder ? aOrder - bOrder : a.rowid - b.rowid;
  });

  return sortedJsonBlobs
    .map((blob, idx) => ({ id: blob.id, sequence: idx + 1, rowid: blob.rowid, content: blob.parsed }))
    .filter((message) => (message.content?.role || message.content?.message?.role) !== 'system');
}
