const issued = new WeakSet<object>()

/** Records that this service really has the community, so copies and objects that only imitate its method names do not pass. */
export function markCommunityRunner<T extends object>(service: T): T {
  issued.add(service)
  return service
}

export const hasCommunity = (service: object) => issued.has(service)
