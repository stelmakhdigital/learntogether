// Учебный план: цель и путь к ней. Путь один раз выводится из рёбер requires
// (detour через предков цели), порядок — предки раньше потомков. Статус шага
// нигде не хранится: он выводится из состояния узла в момент чтения.
import { newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "../migrate.ts";

export type RoadmapStep = { id: string; title: string; done: boolean };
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

export function createRoadmap(
  db: Db,
  input: { title: string; goal: string },
  now: Clock = systemClock,
): RoadmapRow | undefined {
  const goal = db.prepare("select id from node where id = ?").get(input.goal);
  if (goal === undefined) return undefined;
  const steps = pathToGoal(db, input.goal);
  const id = newId("rm");
  db.prepare("insert into roadmap (id, title, goal, steps, created_at) values (?, ?, ?, ?, ?)").run(
    id,
    input.title,
    input.goal,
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
  return rows.map((r) => {
    const look = (id: string): RoadmapStep => {
      const n = node.get(id) as { title: string; rating: number; reps: number } | undefined;
      return { id, title: n?.title ?? "", done: n !== undefined && isDone(n.rating, n.reps) };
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
