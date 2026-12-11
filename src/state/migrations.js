/**
 * @fileoverview Campaign schema versioning, forward migration pipeline,
 * and JSON export/import helpers.
 */

import {
    extractJsonPayload,
    isPlainObject,
    sanitizeJsonValue,
    validateCampaignState,
} from './validators.js';

export const CURRENT_SCHEMA_VERSION = 2;
export const EXPORT_FORMAT_ID = 'st-adventure-mode';

/**
 * Migrates a raw campaign payload forward to CURRENT_SCHEMA_VERSION.
 * @param {unknown} raw
 * @returns {{ ok: true, value: Record<string, any> } | { ok: false, errors: string[] }}
 */
export function migrateCampaignState(raw) {
    if (!isPlainObject(raw)) {
        return { ok: false, errors: ['Cannot migrate non-object campaign data.'] };
    }
    const working = sanitizeJsonValue(raw);
    const version =
        typeof working.schemaVersion === 'number' && Number.isFinite(working.schemaVersion)
            ? Math.floor(working.schemaVersion)
            : 1;

    if (version < 1) {
        return { ok: false, errors: [`Invalid schemaVersion: ${version}`] };
    }
    if (version > CURRENT_SCHEMA_VERSION) {
        return {
            ok: false,
            errors: [
                `Campaign schemaVersion ${version} is newer than supported version ${CURRENT_SCHEMA_VERSION}.`,
            ],
        };
    }

    // Forward-migrate schema v1 -> v2 (standalone chat mode)
    if (version < 2) {
        if (!working.status) working.status = 'active';
        if (!working.chat || typeof working.chat !== 'object') {
            working.chat = { messages: [], undoEntries: [] };
        }
        delete working.meta;
    }

    working.schemaVersion = CURRENT_SCHEMA_VERSION;
    return validateCampaignState(working);
}

/**
 * Generates a unique campaign identifier.
 * @param {string} [prefix]
 * @returns {string}
 */
export function generateCampaignId(prefix = 'camp') {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
    }
    const rand = Math.random().toString(36).slice(2, 10);
    return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

/**
 * Exports a single CampaignState into a versioned JSON bundle string.
 * @param {Record<string, any>} campaign
 * @param {{ exportedAt?: string }} [options]
 * @returns {string}
 */
export function exportCampaignToJson(campaign, options = {}) {
    const validated = validateCampaignState(campaign);
    if (!validated.ok) {
        throw new Error(`Cannot export invalid campaign: ${validated.errors.join('; ')}`);
    }
    const bundle = {
        format: EXPORT_FORMAT_ID,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        exportedAt: options.exportedAt ?? new Date().toISOString(),
        campaign: validated.value,
    };
    return JSON.stringify(bundle, null, 2);
}

/**
 * Imports and validates a campaign from a JSON string (either wrapped bundle or raw campaign).
 * Handles ID collisions safely without overwriting existing campaigns unless requested.
 * @param {string} jsonText
 * @param {{ existingIds?: Iterable<string>, regenerateId?: boolean }} [options]
 * @returns {{ ok: true, campaign: Record<string, any>, renamedId: boolean } | { ok: false, errors: string[] }}
 */
export function importCampaignFromJson(jsonText, options = {}) {
    const extracted = extractJsonPayload(jsonText);
    if (!extracted.ok) {
        return { ok: false, errors: [extracted.error] };
    }
    const parsed = extracted.data;
    if (!isPlainObject(parsed)) {
        return { ok: false, errors: ['Imported JSON root must be an object.'] };
    }

    let rawCampaign = parsed;
    if (parsed.format !== undefined) {
        if (parsed.format !== EXPORT_FORMAT_ID) {
            return {
                ok: false,
                errors: [`Unrecognized export format "${String(parsed.format)}".`],
            };
        }
        if (!isPlainObject(parsed.campaign)) {
            return { ok: false, errors: ['Export bundle is missing campaign payload.'] };
        }
        rawCampaign = parsed.campaign;
    }

    const migrated = migrateCampaignState(rawCampaign);
    if (!migrated.ok) {
        return { ok: false, errors: migrated.errors };
    }

    const existingSet = new Set(options.existingIds ?? []);
    let renamedId = false;
    if (options.regenerateId || existingSet.has(migrated.value.campaignId)) {
        let nextId = generateCampaignId();
        while (existingSet.has(nextId)) {
            nextId = generateCampaignId();
        }
        migrated.value.campaignId = nextId;
        renamedId = true;
    }

    return { ok: true, campaign: migrated.value, renamedId };
}
