// Tools of the knowledge graph: what the learner holds, what clashes with
// what, and the reading of the graph the teacher is allowed to see.
import { MODEL_FIELD_LIMITS, systemClock } from "@lth/domain";
import {
  heldClaims,
  isoSecond,
  openContradiction,
  placeNewClaim,
  recordClaim,
  RefusedError,
  resolveContradiction,
  reviewQueue,
  searchClaims,
  type ClaimView,
} from "@lth/data";
import { optionalFlag, optionalList, optionalText, requiredChoice, requiredText } from "../args.ts";
import { capField, GRAPH_LOOKUP_LIMIT, lastAcceptedStep, object, STRING, withNow, type ToolSpec } from "./shared.ts";

/** The teacher reads a handful of hits, not a page of them. */
export const GRAPH_SEARCH_LIMIT = 10;

/**
 * How many due nodes one `review_due` read may name. Deliberately smaller
 * than the repository's queue ceiling: this list is meant to be taught from,
 * one node at a time, not browsed. The cap is pinned by a test.
 */
export const REVIEW_TOOL_LIMIT = 20;

/** Default page of the queue when the model does not ask for a size. */
const REVIEW_TOOL_DEFAULT = 10;

export const graphTools: readonly ToolSpec[] = [
  {
    name: "node_record",
    capability: "graph.write",
    purpose: "записать узел знания из принятого шага; у не-корня обязательны опоры",
    parameters: object({ text: STRING, dependsOn: { type: "array", items: STRING }, isRoot: { type: "boolean" }, originStepId: STRING }, ["text"]),
    run: (db, ctx) => {
      const given = optionalText(ctx.args, "originStepId");
      const originStepId = given ?? lastAcceptedStep(db, ctx.sessionId)?.id ?? "";
      if (originStepId === "") {
        throw new RefusedError("claim_needs_accepted_step", "примите шаг: узел знания рождается из принятого шага");
      }
      const claim = recordClaim(
        db,
        withNow({
          sessionId: ctx.sessionId,
          text: capField(requiredText(ctx.args, "text"), MODEL_FIELD_LIMITS.claim),
          dependsOn: optionalList(ctx.args, "dependsOn"),
          isRoot: optionalFlag(ctx.args, "isRoot"),
          originStepId,
        }, ctx.now),
      );
      // The node appears on the map at once: right under its parent's layer,
      // not after somebody remembers to rebuild the layout.
      placeNewClaim(db, claim.id);
      return { claim_id: claim.id, text: claim.text, depends_on: claim.depends_on, is_root: claim.is_root === 1 };
    },
  },
  {
    name: "contradiction_open",
    capability: "graph.write",
    purpose: "записать противоречие между двумя узлами с основанием в ответах ученика",
    parameters: object({ claimId: STRING, againstClaimId: STRING, evidence: STRING }, ["claimId", "againstClaimId", "evidence"]),
    run: (db, ctx) => {
      const clash = openContradiction(
        db,
        withNow({
          sessionId: ctx.sessionId,
          claimId: requiredText(ctx.args, "claimId"),
          againstClaimId: requiredText(ctx.args, "againstClaimId"),
          evidence: capField(requiredText(ctx.args, "evidence"), MODEL_FIELD_LIMITS.evidence),
        }, ctx.now),
      );
      return { contradiction_id: clash.id, claim_id: clash.claim_id, against_claim_id: clash.against_claim_id };
    },
  },
  {
    name: "contradiction_resolve",
    capability: "graph.write",
    purpose: "закрыть противоречие с исходом: kept (оставили прежний узел) или replaced (заменили)",
    parameters: object({ contradictionId: STRING, outcome: { type: "string", enum: ["kept", "replaced"] } }, ["contradictionId", "outcome"]),
    run: (db, ctx) => {
      const resolved = resolveContradiction(
        db,
        withNow({
          id: requiredText(ctx.args, "contradictionId"),
          outcome: requiredChoice(ctx.args, "outcome", ["kept", "replaced"] as const),
        }, ctx.now),
      );
      return { contradiction_id: resolved.id, outcome: resolved.outcome, resolved_at: resolved.resolved_at };
    },
  },
  {
    name: "graph_lookup",
    capability: "graph.read",
    purpose: "посмотреть, что человек уже удерживает; узлы с открытым противоречием сюда не попадают",
    parameters: object({ limit: { type: "integer", minimum: 1 } }),
    run: (db, ctx) => {
      const asked = ctx.args.limit;
      if (asked !== undefined && (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1)) {
        throw new RefusedError("bad_args", "поле «limit»: нужно целое число от 1");
      }
      const limit = Math.min(typeof asked === "number" ? asked : GRAPH_LOOKUP_LIMIT, GRAPH_LOOKUP_LIMIT);
      const rows: ClaimView[] = heldClaims(db, ctx.sessionId);
      return {
        claims: rows.slice(0, limit).map((claim) => ({ id: claim.id, text: claim.text, depends_on: claim.depends_on })),
        shown: Math.min(rows.length, limit),
        total: rows.length,
        cap: GRAPH_LOOKUP_LIMIT,
      };
    },
  },
  {
    name: "graph_search",
    capability: "graph.read",
    purpose: "найти в удержанном по словам: что уже держит человек и в каком уроке",
    parameters: object({ q: { type: "string" }, limit: { type: "integer", minimum: 1 } }),
    run: (db, ctx) => {
      const raw = capField(requiredText(ctx.args, "q").trim(), MODEL_FIELD_LIMITS.q);
      if (raw === "") {
        throw new RefusedError("bad_args", "поле «q»: поисковому запросу нужны слова");
      }
      const asked = ctx.args.limit;
      if (asked !== undefined && (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1)) {
        throw new RefusedError("bad_args", "поле «limit»: нужно целое число от 1");
      }
      const limit = Math.min(typeof asked === "number" ? asked : GRAPH_SEARCH_LIMIT, GRAPH_SEARCH_LIMIT);
      const rows = searchClaims(db, raw, limit);
      return {
        results: rows.map((row) => ({ id: row.id, text: row.text, group: row.group, layer: row.layer, session_id: row.session_id })),
        shown: rows.length,
        cap: GRAPH_SEARCH_LIMIT,
      };
    },
  },
  {
    name: "review_due",
    capability: "graph.read",
    purpose:
      "очередь повторения: какие узлы созрели вернуться ученику и почему; " +
      "назови этот узел в check_ask(claimId) — вердикт пересчитает его срок",
    parameters: object({ limit: { type: "integer", minimum: 1 } }),
    run: (db, ctx) => {
      const asked = ctx.args.limit;
      if (asked !== undefined && (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1)) {
        throw new RefusedError("bad_args", "поле «limit»: нужно целое число от 1");
      }
      const limit = Math.min(typeof asked === "number" ? asked : REVIEW_TOOL_DEFAULT, REVIEW_TOOL_LIMIT);
      // The clock is the server's, same as the HTTP queue: a model cannot
      // invent a «today» and call tomorrow's cards overdue.
      const at = (ctx.now ?? systemClock)();
      const read = reviewQueue(db, at, limit);
      return {
        // Only the fields the queue says out loud. Memory numbers (stability,
        // difficulty, reps) and lesson coordinates stay in the row: the teacher
        // needs the node, its text, why it came back, and when.
        reviews: read.reviews.map((row) => ({
          id: row.id,
          text: row.text,
          reason: row.reason,
          due_at: row.due_at,
          retrievability: row.retrievability,
        })),
        // Rows the queue had but could not name a reason for: said, not swallowed.
        skipped: read.skipped,
        at: isoSecond(at),
      };
    },
  },
];
