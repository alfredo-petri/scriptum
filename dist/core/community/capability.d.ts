/** Records that this service really has the community, so copies and objects that only imitate its method names do not pass. */
export declare function markCommunityRunner<T extends object>(service: T): T;
export declare const hasCommunity: (service: object) => boolean;
