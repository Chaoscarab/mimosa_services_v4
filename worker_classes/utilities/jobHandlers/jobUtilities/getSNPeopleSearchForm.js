const { readRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD');

const DEFAULT_EXCLUDE_FIELDS = [
    'id',
    'mediaAccountId',
    'name',
    'createdAt',
    'updatedAt',
    'formState',
    'selectedParams',
    'cursor'
];

const isPlainObject = (value) => {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
};

const isEmptyValue = (value) => {
    if (value === null || value === undefined) {
        return true;
    }
    if (typeof value === 'string' && value.trim() === '') {
        return true;
    }
    if (Array.isArray(value) && value.length === 0) {
        return true;
    }
    if (isPlainObject(value) && Object.keys(value).length === 0) {
        return true;
    }
    return false;
};

const safeJsonParse = (value) => {
    if (typeof value !== 'string') {
        return value;
    }

    const trimmed = value.trim();
    if (!trimmed) {
        return value;
    }

    const looksLikeJson =
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'));

    if (!looksLikeJson) {
        return value;
    }

    try {
        return JSON.parse(trimmed);
    } catch (error) {
        return value;
    }
};

const mapArrayToIds = (arr) => {
    return arr
        .map((item) => {
            if (item === null || item === undefined) {
                return null;
            }
            if (typeof item === 'object') {
                const idValue = item.id ?? item.value ?? item.key ?? null;
                return idValue === null || idValue === undefined ? null : String(idValue);
            }
            return String(item);
        })
        .filter((item) => item !== null && item !== undefined && item !== '');
};

const normalizeValue = (value) => {
    const parsedValue = safeJsonParse(value);

    if (Array.isArray(parsedValue)) {
        return mapArrayToIds(parsedValue);
    }

    if (isPlainObject(parsedValue)) {
        const normalizedObject = { ...parsedValue };
        if (Array.isArray(normalizedObject.include)) {
            normalizedObject.include = mapArrayToIds(normalizedObject.include);
        }
        if (Array.isArray(normalizedObject.exclude)) {
            normalizedObject.exclude = mapArrayToIds(normalizedObject.exclude);
        }
        return normalizedObject;
    }

    return parsedValue;
};

const getSNPeopleSearchFormById = async (id, logger, options = {}) => {
    if (!logger) {
        throw new Error('Logger is required for getSNPeopleSearchFormById');
    }

    if (!id) {
        return { success: false, message: 'Form id is required', form: null };
    }

    const tableName = options.tableName || 'snpeoplesearch';
    const excludeFields = new Set([...(options.excludeFields || DEFAULT_EXCLUDE_FIELDS)]);

    const formResult = await readRecord(tableName, { id }, logger);
    if (!formResult || !formResult.success || !formResult.data || formResult.data.length === 0) {
        return { success: false, message: 'Form not found', form: null };
    }

    const rawForm = formResult.data[0];
    const normalizedForm = {};

    for (const [key, rawValue] of Object.entries(rawForm)) {
        if (excludeFields.has(key)) {
            continue;
        }

        const normalizedValue = normalizeValue(rawValue);

        if (isEmptyValue(normalizedValue)) {
            continue;
        }

        normalizedForm[key] = normalizedValue;
    }

    return { success: true, message: 'Form retrieved', form: normalizedForm };
};

module.exports = { getSNPeopleSearchFormById };
