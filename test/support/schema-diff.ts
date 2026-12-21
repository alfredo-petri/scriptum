import { getTableConfig, PgDialect, type PgColumn, type PgTable } from "drizzle-orm/pg-core"
import { is, SQL } from "drizzle-orm"

type Query = (text: string) => Promise<object[]>

const dialect = new PgDialect()
/** Renders a Drizzle default the way PostgreSQL prints it back (`'x'::text`, `'{}'::jsonb`, `0`). */
const render = (value: unknown, type: string) => {
  if (is(value, SQL)) return dialect.sqlToQuery(value).sql
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  const literal = typeof value === "string" ? value : JSON.stringify(value)
  return `'${literal.replaceAll("'", "''")}'::${type}`
}

/**
 * One line per schema fact, so a difference names the exact table, column or constraint.
 * CHECK expressions and index definitions are canonicalized by PostgreSQL itself: they are created on
 * temporary copies of the tables in the given session and read back like the real ones (P06).
 */
export async function drizzleFacts(tables: Record<string, PgTable>, session: Query): Promise<string[]> {
  const facts: string[] = []
  for (const table of Object.values(tables)) {
    const config = getTableConfig(table)
    const t = config.name
    const primary = config.primaryKeys.flatMap(key => key.columns.map(column => column.name))
    const columnPrimary = config.columns.filter(column => column.primary).map(column => column.name)
    facts.push(`${t} primary key (${[...primary, ...columnPrimary].join(", ")})`)
    for (const column of config.columns) {
      const identity = (column as PgColumn & { generatedIdentity?: unknown }).generatedIdentity ? "identity" : null
      const fallback = column.default === undefined ? "none" : render(column.default, column.getSQLType())
      facts.push(`${t}.${column.name} ${column.getSQLType()} ${column.notNull || column.primary || primary.includes(column.name) ? "not null" : "null"} default ${identity ?? fallback}`)
    }
    for (const unique of config.uniqueConstraints) facts.push(`${unique.getName()} unique (${unique.columns.map(column => column.name).join(", ")})`)
    for (const key of config.foreignKeys) {
      const ref = key.reference()
      facts.push(`${key.getName()} FOREIGN KEY (${ref.columns.map(c => c.name).join(", ")}) REFERENCES ${getTableConfig(ref.foreignTable).name}(${ref.foreignColumns.map(c => c.name).join(", ")})`)
    }
    const copy = `scriptum_parity_${t}`
    await session(`CREATE TEMP TABLE IF NOT EXISTS ${copy} (LIKE ${t})`)
    for (const check of config.checks) {
      await session(`ALTER TABLE ${copy} ADD CONSTRAINT ${check.name} CHECK (${dialect.sqlToQuery(check.value).sql})`)
      const [row] = await session(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'pg_temp.${copy}'::regclass AND conname = '${check.name}'`) as { def: string }[]
      facts.push(`${check.name} ${row!.def}`)
    }
    for (const index of config.indexes) {
      const { name, unique, where, columns } = index.config
      const list = columns.map(c => ("name" in c ? `"${c.name}"` : `(${dialect.sqlToQuery(c as SQL).sql})`)).join(", ")
      const predicate = where ? ` WHERE ${dialect.sqlToQuery(where).sql}` : ""
      await session(`CREATE ${unique ? "UNIQUE " : ""}INDEX ${name} ON pg_temp.${copy} (${list})${predicate}`)
      const [row] = await session(`SELECT pg_get_indexdef(i.oid) AS def FROM pg_class i
        WHERE i.relname = '${name}' AND i.relnamespace = pg_my_temp_schema()`) as { def: string }[]
      facts.push(`${name} ${indexShape(row!.def)}`)
    }
    await session(`DROP TABLE ${copy}`)
  }
  return facts.sort()
}

/** `CREATE [UNIQUE] INDEX name ON table USING ...` without the names, so copies compare with originals. */
const indexShape = (def: string) => `${/^CREATE UNIQUE/.test(def) ? "unique" : "plain"} ${def.slice(def.indexOf(" USING "))}`

export async function databaseFacts(query: Query): Promise<string[]> {
  const scope = `n.nspname = 'public' AND c.relname LIKE 'scriptum\\_%' AND c.relname <> 'scriptum_migrations'`
  const facts: string[] = []
  const columns = await query(`
    SELECT c.relname AS t, a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
           a.attidentity AS identity, pg_get_expr(d.adbin, d.adrelid) AS def
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE ${scope} AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`) as
    { t: string; col: string; type: string; notnull: boolean; identity: string; def: string | null }[]
  for (const column of columns) {
    const fallback = column.identity ? "identity" : column.def ?? "none"
    facts.push(`${column.t}.${column.col} ${column.type} ${column.notnull ? "not null" : "null"} default ${fallback}`)
  }
  const constraints = await query(`
    SELECT c.relname AS t, k.conname AS name, k.contype AS type, pg_get_constraintdef(k.oid) AS def
    FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${scope}`) as { t: string; name: string; type: string; def: string }[]
  for (const constraint of constraints) {
    const columnsOf = (def: string) => /\(([^)]*)\)/.exec(def)![1]!.replaceAll('"', "")
    if (constraint.type === "p") facts.push(`${constraint.t} primary key (${columnsOf(constraint.def)})`)
    else if (constraint.type === "u") facts.push(`${constraint.name} unique (${columnsOf(constraint.def)})`)
    else if (constraint.type === "f") facts.push(`${constraint.name} ${constraint.def.replace(/\s+/g, " ")}`)
    else if (constraint.type === "c") facts.push(`${constraint.name} ${constraint.def}`)
  }
  const indexes = await query(`
    SELECT i.relname AS name, pg_get_indexdef(x.indexrelid) AS def
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${scope} AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = x.indexrelid)`) as { name: string; def: string }[]
  for (const index of indexes) facts.push(`${index.name} ${indexShape(index.def)}`)
  return facts.sort()
}
