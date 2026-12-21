import { isDeepStrictEqual } from "node:util";
import { getTableName, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import * as schema from "./schema.js";

const names = (columns: { name: string }[]) => columns.map((c) => c.name).join(", ");
const dialect = new PgDialect();
const expected = Object.values(schema).map((table) => {
  const { name, columns, primaryKeys, foreignKeys, checks } = getTableConfig(table);
  const primary = primaryKeys[0]?.columns ?? columns.filter((c) => c.primary);
  const constraints = [`PRIMARY KEY (${names(primary)})`];
  for (const check of checks) constraints.push(`CHECK (${dialect.sqlToQuery(check.value).sql})`);
  for (const key of foreignKeys) {
    const ref = key.reference();
    const target = getTableName(ref.foreignTable);
    let def = `FOREIGN KEY (${names(ref.columns)}) REFERENCES ${target}(${names(ref.foreignColumns)})`;
    if (key.onUpdate && key.onUpdate !== "no action")
      def += " ON UPDATE " + key.onUpdate.toUpperCase();
    if (key.onDelete && key.onDelete !== "no action")
      def += " ON DELETE " + key.onDelete.toUpperCase();
    constraints.push(def);
  }
  return { name, columns, constraints: constraints.sort() };
});

type Layout = {
  name: string;
  columns: Record<string, { type: string; required: boolean; generated: boolean }>;
  constraints: string[];
};

export async function inspectSchema(db: NodePgDatabase) {
  // Compare definitions independently of constraint names.
  const { rows } = await db.execute<Layout>(sql`
    SELECT c.relname AS name,
      (SELECT jsonb_object_agg(a.attname, jsonb_build_object(
        'type', format_type(a.atttypid, a.atttypmod), 'required', a.attnotnull,
        'generated', a.attgenerated <> '' OR a.attidentity = 'a'))
       FROM pg_catalog.pg_attribute a
       WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
      ARRAY(SELECT CASE WHEN k.contype='c'
          THEN replace(pg_get_constraintdef(k.oid, true), '::text', '')
          ELSE pg_get_constraintdef(k.oid) END
        FROM pg_catalog.pg_constraint k
        WHERE k.conrelid=c.oid AND k.contype <> 'n'
        UNION ALL
        SELECT pg_get_indexdef(i.indexrelid) FROM pg_catalog.pg_index i
        WHERE i.indrelid=c.oid AND i.indisunique AND NOT i.indisprimary
          AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                          WHERE k.conrelid=c.oid AND k.conindid=i.indexrelid)) AS constraints
    FROM pg_catalog.pg_class c
    WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      AND c.relname IN (${sql.join(
        expected.map((t) => sql`${t.name}`),
        sql`, `,
      )})`);
  if (!rows.length) return { status: "empty" } as const;
  for (const table of expected) {
    const actual = rows.find((r) => r.name === table.name);
    if (!actual?.columns)
      return { status: "unknown", problem: `Missing table or columns in ${table.name}` } as const;
    for (const column of table.columns) {
      const found = actual.columns[column.name];
      if (
        !found ||
        found.type !== column.getSQLType() ||
        found.required !== column.notNull ||
        found.generated
      )
        return {
          status: "unknown",
          problem: `Incompatible column ${table.name}.${column.name}`,
        } as const;
    }
    for (const [name, column] of Object.entries(actual.columns)) {
      if (column.required && !table.columns.some((c) => c.name === name))
        return {
          status: "unknown",
          problem: `Unexpected required column ${table.name}.${name}`,
        } as const;
    }
    if (!isDeepStrictEqual(actual.constraints.sort(), table.constraints))
      return { status: "unknown", problem: `Incompatible constraints on ${table.name}` } as const;
  }
  return { status: "ready" } as const;
}
