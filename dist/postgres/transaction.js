export function isUniqueViolation(error, constraint) {
    for (let current = error; current; current = current.cause) {
        const candidate = current;
        if (candidate.code === "23505" && candidate.constraint === constraint)
            return true;
    }
    return false;
}
