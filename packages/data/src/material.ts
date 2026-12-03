import { splitMaterial } from "@lth/domain";
import { systemClock, type Clock } from "@lth/domain";
import type { Db } from "./migrate.ts";

export type MaterialRow = {
  session_id: string;
  seq: number;
  name: string;
  chars: number;
  fragments: number;
  capped: boolean;
  created_at: string;
};

export type FragmentRow = {
  /** The address a human and a model see: «материал:фрагмент» inside one lesson. */
  id: string;
  session_id: string;
  material_seq: number;
  idx: number;
  chars: number;
  heading: string;
  excerpt: string;
  covered_by: string[];
};

const address = (materialSeq: number, idx: number): string => `${materialSeq}:${idx}`;

/** Split a material once, at the door. The transcript event stays the memory
 * (material rides the feed); these rows are its index — what can be pointed at,
 * marked covered, and named when the screen says how much is left (M-15). */
export function recordMaterial(
  db: Db,
  input: { sessionId: string; seq: number; name: string; text: string; createdAt?: string },
  now: Clock = systemClock,
): MaterialRow {
  const { fragments, capped } = splitMaterial(input.text);
  const created = input.createdAt ?? now().toISOString();
  db.transaction(() => {
    // Re-uploading a file rebuilds its index; old marks would point at prose
    // that is no longer there.
    db.prepare(
      `delete from node_fragment
       where fragment_session = ? and fragment_material = ?`,
    ).run(input.sessionId, input.seq);
    db.prepare("delete from fragment where session_id = ? and material_seq = ?").run(input.sessionId, input.seq);
    db.prepare(
      `insert into material (session_id, seq, name, chars, fragments, capped, created_at)
       values (?, ?, ?, ?, ?, ?, ?)
       on conflict (session_id, seq) do update set name = excluded.name, chars = excluded.chars,
         fragments = excluded.fragments, capped = excluded.capped`,
    ).run(input.sessionId, input.seq, input.name, input.text.length, fragments.length, capped ? 1 : 0, created);
    const insert = db.prepare(
      "insert into fragment (session_id, material_seq, idx, chars, heading, excerpt) values (?, ?, ?, ?, ?, ?)",
    );
    for (const fragment of fragments) {
      insert.run(input.sessionId, input.seq, fragment.idx, fragment.chars, fragment.heading, fragment.excerpt);
    }
  })();
  return {
    session_id: input.sessionId,
    seq: input.seq,
    name: input.name,
    chars: input.text.length,
    fragments: fragments.length,
    capped,
    created_at: created,
  };
}

/** Fragments of one material (or of all of them), each naming the nodes that
 * vouch for it. An empty `covered_by` is the interesting case: unread material. */
export function listFragments(db: Db, sessionId: string, materialSeq?: number): FragmentRow[] {
  const rows = (
    materialSeq === undefined
      ? db
          .prepare("select session_id, material_seq, idx, chars, heading, excerpt from fragment where session_id = ? order by material_seq, idx")
          .all(sessionId)
      : db
          .prepare(
            "select session_id, material_seq, idx, chars, heading, excerpt from fragment where session_id = ? and material_seq = ? order by idx",
          )
          .all(sessionId, materialSeq)
  ) as Omit<FragmentRow, "covered_by" | "id">[];
  const marks = db
    .prepare(
      `select nf.fragment_material as material_seq, nf.fragment_idx as idx, n.title as title
       from node_fragment nf join node n on n.id = nf.node_id
       where nf.fragment_session = ?`,
    )
    .all(sessionId) as { material_seq: number; idx: number; title: string }[];
  const byFragment = new Map<string, string[]>();
  for (const mark of marks) {
    const key = address(mark.material_seq, mark.idx);
    byFragment.set(key, [...(byFragment.get(key) ?? []), mark.title]);
  }
  return rows.map((row) => ({
    ...row,
    id: address(row.material_seq, row.idx),
    covered_by: byFragment.get(address(row.material_seq, row.idx)) ?? [],
  }));
}

export function materials(db: Db, sessionId: string): MaterialRow[] {
  return (
    db
      .prepare("select * from material where session_id = ? order by seq")
      .all(sessionId) as (Omit<MaterialRow, "capped"> & { capped: number })[]
  ).map((row) => ({ ...row, capped: row.capped === 1 }));
}

/**
 * A node closes fragments. Refusing is the point: an address that is not a
 * fragment of this lesson's material is named, not silently ignored — coverage
 * cannot be inflated by inventing `999:1` (M-16).
 */
export function markCovered(
  db: Db,
  input: { sessionId: string; nodeId: string; fragmentIds: string[]; seq: number },
  now: Clock = systemClock,
): { marked: number; unknown: string[] } {
  const unknown: string[] = [];
  const wanted: { material: number; idx: number }[] = [];
  for (const raw of input.fragmentIds) {
    const match = /^(\d+):(\d+)$/.exec(raw.trim());
    const known =
      match === null
        ? undefined
        : (db
            .prepare("select idx from fragment where session_id = ? and material_seq = ? and idx = ?")
            .get(input.sessionId, Number(match[1]), Number(match[2])) as { idx: number } | undefined);
    if (known === undefined || match === null) unknown.push(raw);
    else wanted.push({ material: Number(match[1]), idx: known.idx });
  }
  const created = now().toISOString();
  db.transaction(() => {
    const insert = db.prepare(
      `insert into node_fragment (node_id, fragment_session, fragment_material, fragment_idx, seq, created_at)
       values (?, ?, ?, ?, ?, ?) on conflict do nothing`,
    );
    for (const fragment of wanted) {
      insert.run(input.nodeId, input.sessionId, fragment.material, fragment.idx, input.seq, created);
    }
  })();
  return { marked: wanted.length, unknown };
}

export type Coverage = {
  materialSeq: number;
  name: string;
  fragments: number;
  covered: number;
  capped: boolean;
  uncovered: { id: string; heading: string; excerpt: string }[];
};

/** Per-material coverage, from rows only: the number and the uncovered list come
 * from the same query, so the screen cannot show a share that disagrees with
 * what it lists (M-17, M-18). */
export function coverage(db: Db, sessionId: string): Coverage[] {
  const fragments = listFragments(db, sessionId);
  const byMaterial = new Map<number, FragmentRow[]>();
  for (const fragment of fragments) {
    byMaterial.set(fragment.material_seq, [...(byMaterial.get(fragment.material_seq) ?? []), fragment]);
  }
  return materials(db, sessionId).map((material) => {
    const rows = byMaterial.get(material.seq) ?? [];
    const uncovered = rows.filter((row) => row.covered_by.length === 0);
    return {
      materialSeq: material.seq,
      name: material.name,
      fragments: rows.length,
      covered: rows.length - uncovered.length,
      capped: material.capped,
      uncovered: uncovered.map((row) => ({ id: row.id, heading: row.heading, excerpt: row.excerpt })),
    };
  });
}

/** Fragments a node vouches for — the node dock names them, so a person can
 * check the claim instead of trusting it. */
export function nodeFragments(
  db: Db,
  nodeId: string,
): { id: string; material_seq: number; heading: string; excerpt: string }[] {
  const rows = db
    .prepare(
      `select nf.fragment_material as material_seq, nf.fragment_idx as idx, f.heading as heading, f.excerpt as excerpt
       from node_fragment nf join fragment f
         on f.session_id = nf.fragment_session and f.material_seq = nf.fragment_material and f.idx = nf.fragment_idx
       where nf.node_id = ? order by nf.fragment_material, nf.fragment_idx`,
    )
    .all(nodeId) as { material_seq: number; idx: number; heading: string; excerpt: string }[];
  return rows.map((row) => ({
    id: address(row.material_seq, row.idx),
    material_seq: row.material_seq,
    heading: row.heading,
    excerpt: row.excerpt,
  }));
}
