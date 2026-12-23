/** Internal error type shared by the core modules; not re-exported from the package entry. */
export class Failure extends Error {
    error;
    constructor(code, message, issues, reason, retryable = code === "unavailable") {
        super(message);
        this.error = { code, message, retryable, ...(issues ? { issues } : {}), ...(reason ? { reason } : {}) };
    }
}
export const fail = (code, message, issues) => { throw new Failure(code, message, issues); };
export const conflict = (reason, message) => { throw new Failure("conflict", message, undefined, reason); };
/** Something this instance does not offer: repeating the same request cannot help. */
export const unsupported = (message) => new Failure("unavailable", message, undefined, undefined, false);
