/**
 * The heartbeat checks every app it names in one call (`accessMany`,
 * callerCanAccessProjects). Route tests describe access per app; this builds
 * the batch answer from that, one entry per id, and counts the batch calls.
 */
type Access = { allowed: boolean; role: never }

export function accessManyFrom<C, D>(access: (c: C, db: D, userId: string, projectId: string) => Promise<Access>) {
  const calls: string[][] = []
  const accessMany = async (c: C, db: D, userId: string, projectIds: string[]) => {
    calls.push([...projectIds])
    return new Map(await Promise.all(projectIds.map(async (id) => [id, await access(c, db, userId, id)] as const)))
  }
  return Object.assign(accessMany, { calls })
}
