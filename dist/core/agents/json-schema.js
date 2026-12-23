/** Internal validator/canonicalizer for the supported JSON Schema 2020-12 subset (spec 004, R4). */
const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const KEYWORDS = new Set([
    "type", "properties", "required", "additionalProperties", "items", "enum", "const",
    "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems",
    "minProperties", "maxProperties", "description", "title", "default", "$schema",
]);
const OBJECT_ONLY = new Set(["properties", "required", "additionalProperties", "minProperties", "maxProperties"]);
const ARRAY_ONLY = new Set(["items", "minItems", "maxItems"]);
const STRING_ONLY = new Set(["minLength", "maxLength"]);
const NUMERIC_ONLY = new Set(["minimum", "maximum"]);
const SCHEMA_2020_12 = "https://json-schema.org/draft/2020-12/schema";
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
function canonicalize(schema, path, root) {
    if (!isObject(schema))
        return { ok: false, message: `${path}: schema must be an object` };
    const keys = Object.keys(schema);
    for (const key of keys) {
        if (!KEYWORDS.has(key))
            return { ok: false, message: `${path}.${key}: unsupported keyword` };
    }
    const type = schema.type;
    if (root && type !== "object")
        return { ok: false, message: `${path}: root schema must have type object` };
    if (type !== undefined && (typeof type !== "string" || !TYPES.has(type))) {
        return { ok: false, message: `${path}.type: unsupported type` };
    }
    for (const key of keys) {
        if (key === "$schema") {
            if (schema[key] !== SCHEMA_2020_12)
                return { ok: false, message: `${path}.$schema: unsupported dialect` };
        }
        if (OBJECT_ONLY.has(key) && type !== "object")
            return { ok: false, message: `${path}.${key}: requires type object` };
        if (ARRAY_ONLY.has(key) && type !== "array")
            return { ok: false, message: `${path}.${key}: requires type array` };
        if (STRING_ONLY.has(key) && type !== "string")
            return { ok: false, message: `${path}.${key}: requires type string` };
        if (NUMERIC_ONLY.has(key) && type !== "number" && type !== "integer") {
            return { ok: false, message: `${path}.${key}: requires a numeric type` };
        }
    }
    const out = {};
    if (type !== undefined)
        out.type = type;
    if (schema.$schema !== undefined)
        out.$schema = schema.$schema;
    if (schema.title !== undefined) {
        if (typeof schema.title !== "string")
            return { ok: false, message: `${path}.title: must be a string` };
        out.title = schema.title;
    }
    if (schema.description !== undefined) {
        if (typeof schema.description !== "string")
            return { ok: false, message: `${path}.description: must be a string` };
        out.description = schema.description;
    }
    if (schema.default !== undefined)
        out.default = schema.default;
    if (schema.enum !== undefined) {
        if (!Array.isArray(schema.enum))
            return { ok: false, message: `${path}.enum: must be an array` };
        out.enum = schema.enum;
    }
    if (schema.const !== undefined)
        out.const = schema.const;
    if (schema.minimum !== undefined) {
        if (typeof schema.minimum !== "number" || !Number.isFinite(schema.minimum))
            return { ok: false, message: `${path}.minimum: must be a finite number` };
        out.minimum = schema.minimum;
    }
    if (schema.maximum !== undefined) {
        if (typeof schema.maximum !== "number" || !Number.isFinite(schema.maximum))
            return { ok: false, message: `${path}.maximum: must be a finite number` };
        out.maximum = schema.maximum;
    }
    for (const key of ["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties"]) {
        if (schema[key] !== undefined) {
            const value = schema[key];
            if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
                return { ok: false, message: `${path}.${key}: must be a non-negative integer` };
            }
            out[key] = value;
        }
    }
    let propertyKeys = new Set();
    if (schema.properties !== undefined) {
        if (!isObject(schema.properties))
            return { ok: false, message: `${path}.properties: must be an object` };
        const properties = {};
        for (const [key, value] of Object.entries(schema.properties)) {
            const child = canonicalize(value, `${path}.properties.${key}`, false);
            if (!child.ok)
                return child;
            properties[key] = child.value;
        }
        propertyKeys = new Set(Object.keys(properties));
        out.properties = properties;
    }
    if (schema.required !== undefined) {
        if (!Array.isArray(schema.required) || schema.required.some(item => typeof item !== "string")) {
            return { ok: false, message: `${path}.required: must be an array of strings` };
        }
        if (new Set(schema.required).size !== schema.required.length)
            return { ok: false, message: `${path}.required: duplicate names` };
        if (schema.required.some(name => !propertyKeys.has(name))) {
            return { ok: false, message: `${path}.required: every name must exist in properties` };
        }
        out.required = schema.required;
    }
    if (schema.additionalProperties !== undefined) {
        const additional = schema.additionalProperties;
        if (typeof additional === "boolean")
            out.additionalProperties = additional;
        else {
            const child = canonicalize(additional, `${path}.additionalProperties`, false);
            if (!child.ok)
                return child;
            out.additionalProperties = child.value;
        }
    }
    else if (type === "object") {
        out.additionalProperties = false;
    }
    if (schema.items !== undefined) {
        const child = canonicalize(schema.items, `${path}.items`, false);
        if (!child.ok)
            return child;
        out.items = child.value;
    }
    return { ok: true, value: out };
}
export function validateToolInputSchema(schema) {
    return canonicalize(schema, "inputSchema", true);
}
