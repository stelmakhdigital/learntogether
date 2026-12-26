// Учебный план: цель и путь к ней. Путь один раз выводится из рёбер requires
// (detour через предков цели), порядок — предки раньше потомков. Статус шага
// нигде не хранится: он выводится из состояния узла в момент чтения.
import { newId, systemClock, type Clock } from "@lth/domain";
import { upsertNode } from "./graph.ts";
import type { Db } from "../migrate.ts";

export type RoadmapStep = { id: string; title: string; done: boolean; nodes: number };
export type RoadmapRow = {
  id: string;
  title: string;
  goal: string;
  goalTitle: string;
  steps: RoadmapStep[];
  created_at: string;
};

/** «Знаю»: узел пережит хотя бы раз и держится на четвёрке из пяти. */
function isDone(rating: number, reps: number): boolean {
  return reps > 0 && rating >= 4;
}

/**
 * Порядок шагов к цели: все транзитивные requires-предки цели, каждый после
 * своих собственных предков. Цикл в requires обрывается посещённым множеством —
 * узел внутрь пути не попадает дважды.
 */
export function pathToGoal(db: Db, goalId: string): string[] {
  const prereqs = db.prepare(
    "select to_node as prereq from edge where from_node = ? and kind = 'requires'",
  );
  const order: string[] = [];
  const seen = new Set<string>();
  const visiting = new Set<string>();
  const walk = (id: string): void => {
    if (seen.has(id) || visiting.has(id)) return; // готово или цикл — дальше не идём
    visiting.add(id);
    for (const row of prereqs.all(id) as { prereq: string }[]) walk(row.prereq);
    visiting.delete(id);
    seen.add(id);
    order.push(id);
  };
  walk(goalId);
  return order;
}

/** The goal arrives either as an address («nd_…») or as the wording a person
 * typed. An address that names nothing is a broken link and stays a 404; a
 * phrase becomes the aim node it describes — found by title, or born here,
 * because a stated goal is exactly what the map is for. */
function resolveGoal(db: Db, goal: string, now: Clock): string | undefined {
  const direct = db.prepare("select id from node where id = ?").get(goal);
  if (direct !== undefined) return (direct as { id: string }).id;
  const phrase = goal.trim();
  if (goal.startsWith("nd_") || phrase === "" || phrase.length > 200) return undefined;
  return upsertNode(db, { title: phrase, kind: "aim" }, now).id;
}

export function createRoadmap(
  db: Db,
  input: { title: string; goal: string },
  now: Clock = systemClock,
): RoadmapRow | undefined {
  const goalId = resolveGoal(db, input.goal, now);
  if (goalId === undefined) return undefined;
  const steps = pathToGoal(db, goalId);
  const id = newId("rm");
  db.prepare("insert into roadmap (id, title, goal, steps, created_at) values (?, ?, ?, ?, ?)").run(
    id,
    input.title,
    goalId,
    JSON.stringify(steps),
    now().toISOString(),
  );
  return listRoadmaps(db).find((r) => r.id === id);
}

export function listRoadmaps(db: Db, limit = 500): RoadmapRow[] {
  const rows = db
    .prepare("select id, title, goal, steps, created_at from roadmap order by created_at limit ?")
    .all(limit) as { id: string; title: string; goal: string; steps: string; created_at: string }[];
  const node = db.prepare("select title, rating, reps from node where id = ?");
  const prereq = db.prepare("select to_node as prereq from edge where from_node = ? and kind = 'requires'");
  /** сколько шагов этот шаг тянет за собой: транзитивные предки «требует» */
  const below = (goal: string): number => {
    const seen = new Set<string>();
    const walk = (id: string): void => {
      for (const row of prereq.all(id) as { prereq: string }[]) {
        if (seen.has(row.prereq)) continue;
        seen.add(row.prereq);
        walk(row.prereq);
      }
    };
    walk(goal);
    return seen.size;
  };
  return rows.map((r) => {
    const look = (id: string): RoadmapStep => {
      const n = node.get(id) as { title: string; rating: number; reps: number } | undefined;
      return {
        id,
        title: n?.title ?? "",
        done: n !== undefined && isDone(n.rating, n.reps),
        nodes: below(id),
      };
    };
    return {
      id: r.id,
      title: r.title,
      goal: r.goal,
      goalTitle: (node.get(r.goal) as { title: string } | undefined)?.title ?? "",
      steps: (JSON.parse(r.steps) as string[]).map(look),
      created_at: r.created_at,
    };
  });
}

export function renameRoadmap(db: Db, id: string, title: string): boolean {
  return db.prepare("update roadmap set title = ? where id = ?").run(title, id).changes > 0;
}

export function deleteRoadmap(db: Db, id: string): boolean {
  return db.prepare("delete from roadmap where id = ?").run(id).changes > 0;
}
