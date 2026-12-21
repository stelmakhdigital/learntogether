import { createCheck, gradeCheck, type Db } from "@lth/data";
import type { CheckPurpose } from "@lth/domain";

/** Правку держит сервер: в planned пускает после трёх оценённых пробов
 * (check_ask purpose=probe). Тестам про карточки, покрытие и материалы ритуал
 * не предмет — пробы заводятся и оцениваются напрямую в базе, чтобы дверь
 * была открыта там, где её проверяют отдельно (lesson.test.ts). */
export function seedGradedProbes(db: Db, sessionId: string, count: number, purpose: CheckPurpose = "probe"): void {
  for (let i = 0; i < count; i += 1) {
    const check = createCheck(db, {
      sessionId,
      prompt: `проб ${i + 1}: что уже держишь`,
      reference: "эталон проба",
      options: ["держу", "не держу"],
      correctIndex: 0,
      purpose,
    });
    gradeCheck(db, check.id, 0);
  }
}
