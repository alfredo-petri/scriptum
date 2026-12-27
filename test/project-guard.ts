/** Pure checks for the explicit project/shard plan; the guard test runs them against the real tree and negative cases. */

export interface PlanLike {
  projects: Record<string, readonly string[]>
  shards: Record<string, readonly (readonly string[])[]>
}

const sorted = (values: Iterable<string>) => [...values].sort()

/** Returns human-readable problems; an empty list means every test file has exactly one project and one shard. */
export function validateProjectPlan(plan: PlanLike, files: readonly string[]): string[] {
  const errors: string[] = []
  const disk = new Set(files)
  const owners = new Map<string, string[]>()

  for (const [project, projectFiles] of Object.entries(plan.projects)) {
    if (projectFiles.length === 0) errors.push(`empty project: ${project}`)
    if (new Set(projectFiles).size !== projectFiles.length) errors.push(`duplicate file in project: ${project}`)
    for (const file of projectFiles) {
      if (!disk.has(file)) errors.push(`project file missing from disk: ${project}: ${file}`)
      const list = owners.get(file) ?? []
      list.push(project)
      owners.set(file, list)
    }
    const shardList = plan.shards[project]
    if (!shardList) {
      errors.push(`project without shards: ${project}`)
      continue
    }
    const inShards: string[] = []
    shardList.forEach((shard, index) => {
      if (shard.length === 0) errors.push(`empty shard: ${project} shard ${index + 1}`)
      const seen = new Set<string>()
      for (const file of shard) {
        if (seen.has(file)) errors.push(`duplicate file in shard: ${project} shard ${index + 1}: ${file}`)
        seen.add(file)
        inShards.push(file)
      }
    })
    if (new Set(inShards).size !== inShards.length) errors.push(`file in more than one shard: ${project}`)
    const projectSet = sorted(projectFiles)
    for (const file of projectFiles) if (!inShards.includes(file)) errors.push(`file without shard: ${project}: ${file}`)
    for (const file of inShards) if (!projectFiles.includes(file)) errors.push(`shard file outside project: ${project}: ${file}`)
    if (sorted(inShards).join("\n") !== projectSet.join("\n")) errors.push(`shards do not match project files: ${project}`)
  }

  for (const [project, shardList] of Object.entries(plan.shards)) {
    if (!(project in plan.projects)) errors.push(`shard project without project files: ${project}`)
    if (shardList.length === 0) errors.push(`project without shards: ${project}`)
  }

  for (const file of files) {
    const assigned = owners.get(file) ?? []
    if (assigned.length === 0) errors.push(`unassigned test file: ${file}`)
    if (assigned.length > 1) errors.push(`file in more than one project: ${file} (${assigned.join(", ")})`)
  }
  return errors
}

/** Files of projects that do not use a database must not import the database setup or adapter. */
export function findDatabaseImports(files: readonly string[], read: (file: string) => string): string[] {
  const banned = [
    /(?:^|\/)src\/postgres(?:\/|$)/,
    /(?:^|\/)support\/(?:database|world|agents|community|global-setup)(?:\.ts)?$/,
    /^pg(?:\/|$)/,
  ]
  const imports = /^\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/gm
  const errors: string[] = []
  for (const file of files) {
    const text = read(file)
    for (const match of text.matchAll(imports)) {
      const specifier = match[1] ?? match[2] ?? ""
      if (banned.some(pattern => pattern.test(specifier))) errors.push(`${file} imports database module ${specifier}`)
    }
  }
  return errors
}
