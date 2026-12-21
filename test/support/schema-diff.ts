import { getTableConfig, PgDialect, type PgColumn, type PgTable } from "drizzle-orm/pg-core"
import { is, SQL } from "drizzle-orm"

type Query = (text: string) => Promise<object[]>

const dialect = new PgDialect()
/** Renders a Drizzle default the way PostgreSQL prints it back (`'x'::text`, `'{}'::jsonb`, `0`). */
const render = (value: unknown, type: string) => {
  if (is(value, SQL)) return dialect.sqlToQuery(value).sql
  if (typeof value === "number") return String(value)
  const literal = typeof value === "string" ? value : JSON.stringify(value)
  return `'${literal.replaceAll("'", "''")}'::${type}`
}

/** One line per schema fact, so a difference names the exact table, column or constraint. */
export function drizzleFacts(tables: Record<string, PgTable>): string[] {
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
      if (column.enumValues) facts.push(`${t}_${column.name}_check enum ${[...column.enumValues].sort().join("|")}`)
    }
    for (const unique of config.uniqueConstraints) facts.push(`${unique.getName()} unique (${unique.columns.map(column => column.name).join(", ")})`)
    for (const key of config.foreignKeys) {
      const ref = key.reference()
      facts.push(`${key.getName()} FOREIGN KEY (${ref.columns.map(c => c.name).join(", ")}) REFERENCES ${getTableConfig(ref.foreignTable).name}(${ref.foreignColumns.map(c => c.name).join(", ")})`)
    }
    for (const check of config.checks) facts.push(`${check.name} check`)
    for (const index of config.indexes) {
      const { name, unique, where, columns } = index.config
      facts.push(`${name} index ${unique ? "unique" : "plain"} ${where ? "partial" : "full"} (${columns.map(c => ("name" in c ? c.name : "expression")).join(", ")})`)
    }
  }
  return facts.sort()
}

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
    else if (constraint.type === "c") {
      facts.push(`${constraint.name} check`)
      const values = [...constraint.def.matchAll(/'([^']*)'::text/g)].map(match => match[1]!)
      if (values.length > 0 && /ARRAY/.test(constraint.def)) facts.push(`${constraint.name} enum ${values.sort().join("|")}`)
    }
  }
  const indexes = await query(`
    SELECT i.relname AS name, x.indisunique AS unique, x.indpred IS NOT NULL AS partial, pg_get_indexdef(x.indexrelid) AS def
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${scope} AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = x.indexrelid)`) as
    { name: string; unique: boolean; partial: boolean; def: string }[]
  for (const index of indexes) {
    const list = index.def.slice(index.def.indexOf("USING btree (") + "USING btree (".length)
    let depth = 1
    let end = 0
    while (depth > 0) { const ch = list[end++]; if (ch === "(") depth++; else if (ch === ")") depth-- }
    const parts: string[] = []
    let current = ""
    let level = 0
    for (const ch of list.slice(0, end - 1)) {
      if (ch === "," && level === 0) { parts.push(current.trim()); current = ""; continue }
      if (ch === "(") level++
      if (ch === ")") level--
      current += ch
    }
    parts.push(current.trim())
    const names = parts.map(part => (/^[a-z_]+$/.test(part) ? part : "expression"))
    facts.push(`${index.name} index ${index.unique ? "unique" : "plain"} ${index.partial ? "partial" : "full"} (${names.join(", ")})`)
  }
  return facts.sort()
}
