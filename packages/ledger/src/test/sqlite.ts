import { DatabaseSync } from "node:sqlite";

import type { Sql, SqlRow } from "../sql.ts";

/** A ledger's database in memory, bound as a Durable Object binds one. */
export function memorySql(): Sql {
  const db = new DatabaseSync(":memory:");
  const check = (params: unknown[]) => {
    if (params.length > 100) throw new Error("A Durable Object binds at most 100 values.");
  };
  return {
    all(query, ...params) {
      check(params);
      return db.prepare(query).all(...params) as SqlRow[];
    },
    run(query, ...params) {
      check(params);
      db.prepare(query).run(...params);
    },
    atomic(work) {
      db.exec("BEGIN");
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
