const issued = new WeakSet();
/** Records that this service really has the community, so copies and objects that only imitate its method names do not pass. */
export function markCommunityRunner(service) {
    issued.add(service);
    return service;
}
export const hasCommunity = (service) => issued.has(service);
