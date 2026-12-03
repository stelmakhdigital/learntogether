#!/usr/bin/env python3
"""Собирает concepts/data.js из data/design.db — шаблоны показывают продукт, а не выдумку."""
import sqlite3, json, pathlib

db = sqlite3.connect("data/design.db"); db.row_factory = sqlite3.Row
j = lambda x: (json.loads(x) if isinstance(x, str) and x.strip().startswith(("{", "[")) else {})

sessions = []
for r in db.execute("select s.id, s.title, s.created_at, l.phase, l.kind, l.aim from session s "
                    "left join lesson l on l.session_id = s.id order by s.created_at desc limit 14"):
    w = db.execute("select count(*) c from check_item where session_id=? and graded_at is null", (r["id"],)).fetchone()["c"]
    sessions.append({"id": r["id"], "title": r["title"], "phase": r["phase"] or "start",
                     "kind": r["kind"] or "teach", "waiting": w, "aim": r["aim"], "at": r["created_at"]})

rich = db.execute("select session_id, count(*) c from event group by session_id order by c desc limit 1").fetchone()["session_id"]
keep = ("text", "aim", "ready_when", "verdict", "why", "check_id", "title", "node_id", "quote", "question", "tool", "round")
feed = [{"seq": e["seq"], "type": e["type"], "actor": e["actor"], "at": e["created_at"],
         **{k: v for k, v in j(e["payload"]).items() if k in keep}}
        for e in db.execute("select seq, type, actor, payload, created_at from event where session_id=? order by seq", (rich,))]

checks = [{"id": c["id"], "prompt": c["prompt"], "kind": c["kind"], "verdict": c["verdict"],
           "options": j(c["options"]) if isinstance(j(c["options"]), list) else []}
          for c in db.execute("select * from check_item where session_id=? limit 6", (rich,))]

pos = {r["node_id"]: (r["x"], r["y"]) for r in db.execute("select node_id, x, y from layout")}
nodes = [{"id": n["id"], "title": n["title"], "kind": n["kind"], "summary": n["summary"], "rating": n["rating"],
          "due": n["due_at"], "session": n["source_session"], "x": pos.get(n["id"], (0, 0))[0], "y": pos.get(n["id"], (0, 0))[1]}
         for n in db.execute("select * from node limit 30")]
edges = [{"from": e["from_node"], "to": e["to_node"], "kind": e["kind"]} for e in db.execute("select * from edge")]
cards = [{"cue": c["cue"], "points": c["points"], "result": c["last_result"], "deck": c["deck_id"]}
         for c in db.execute("select * from card limit 8")]
decks = [{"id": d["id"], "title": d["title"],
          "cards": db.execute("select count(*) c from card where deck_id=?", (d["id"],)).fetchone()["c"]}
         for d in db.execute("select * from deck")]

payload = {"sessions": sessions, "feed": feed, "checks": checks, "nodes": nodes, "edges": edges,
           "cards": cards, "decks": decks, "session": rich}
head = "// Настоящие данные из data/design.db — шаблоны показывают продукт, а не выдумку.\n" \
       "// Собирается скриптом scripts/concepts-data.py. Менять руками бессмысленно — пересобери.\n"
pathlib.Path("concepts/data.js").write_text(head + "window.LTH = " + json.dumps(payload, ensure_ascii=False, indent=1) + ";\n", encoding="utf-8")
print(f"concepts/data.js: сессий {len(sessions)}, событий {len(feed)}, узлов {len(nodes)}, рёбер {len(edges)}, карточек {len(cards)}")
