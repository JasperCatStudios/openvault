import { CHARACTERS_KEY } from '../../constants.js';

/**
 * Existing generated states remain eligible for automatic updates.
 * @param {Object} data - OpenVault chat metadata
 * @returns {boolean} Whether a state was backfilled
 */
export function migrateToV9(data) {
    let changed = false;
    if (data.global_world_state && data.global_world_state.manual === undefined) {
        data.global_world_state.manual = false;
        changed = true;
    }
    for (const state of Object.values(data[CHARACTERS_KEY] || {})) {
        if (state && state.manual === undefined) {
            state.manual = false;
            changed = true;
        }
    }
    return changed;
}
