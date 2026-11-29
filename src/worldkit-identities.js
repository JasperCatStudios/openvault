import { WORLDKIT_CHARACTER_ID_PREFIX, WORLDKIT_PROMPT_ROSTER_LIMIT, WORLDKIT_SETTINGS_KEY } from './constants.js';
import { getDeps } from './deps.js';

const nameKey = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Read WorldKit's in-memory character roster without importing or writing to that extension.
 * @returns {{id: string, name: string, aliases: string[], patterns: RegExp[]}[]} A snapshot of identity fields
 */
export function worldKitCharacters() {
    const characters = getDeps().getExtensionSettings()?.[WORLDKIT_SETTINGS_KEY]?.characters;
    if (!Array.isArray(characters)) return [];
    return characters.flatMap((character) => {
        if (typeof character?.id !== 'string' || typeof character.name !== 'string') return [];
        const name = character.name.trim();
        if (!name || !character.id.trim()) return [];
        const aliases = Array.isArray(character.aliases)
            ? character.aliases
                  .filter((alias) => !alias?.isRegex && typeof alias?.pattern === 'string')
                  .map((alias) => alias.pattern.trim())
                  .filter(Boolean)
            : [];
        const patterns = [];
        if (Array.isArray(character.aliases)) {
            for (const alias of character.aliases) {
                if (!alias?.isRegex || typeof alias.pattern !== 'string' || !alias.pattern.trim()) continue;
                try {
                    patterns.push(new RegExp('^(?:' + alias.pattern + ')$', 'iu'));
                } catch {
                    // A malformed alias should not prevent valid identities from resolving.
                }
            }
        }
        return [{ id: character.id.trim(), name, aliases, patterns }];
    });
}

/**
 * Resolve a canonical name or ID, then an unambiguous WorldKit alias.
 * @param {string} label - Name, alias, or namespaced ID
 * @param {ReturnType<typeof worldKitCharacters>} [roster] - Optional existing snapshot
 * @returns {ReturnType<typeof worldKitCharacters>[number]|null} Recognized identity
 */
export function resolveWorldKitCharacter(label, roster = worldKitCharacters()) {
    const key = nameKey(label);
    const exact = roster.filter(
        (character) => nameKey(character.name) === key || nameKey(WORLDKIT_CHARACTER_ID_PREFIX + character.id) === key
    );
    if (exact.length) return exact.length === 1 ? exact[0] : null;
    const aliases = roster.filter((character) => character.aliases.some((alias) => nameKey(alias) === key));
    if (aliases.length) return aliases.length === 1 ? aliases[0] : null;
    const matches = roster.filter((character) => character.patterns.some((pattern) => pattern.test(label.trim())));
    return matches.length === 1 ? matches[0] : null;
}

/**
 * Find whole-name mentions, using the longest match when names overlap.
 * @param {string} text - Source text
 * @param {Iterable<string>} names - Names or literal aliases to look for
 * @returns {Set<string>} Normalized names actually mentioned
 */
export function mentionedCharacterNames(text, names) {
    const alternatives = [...new Set(Array.from(names, nameKey))].filter(Boolean).sort((a, b) => b.length - a.length);
    if (!alternatives.length) return new Set();
    const escaped = alternatives.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}_])(${escaped.join('|')})(?![\p{L}\p{N}_])`, 'giu');
    return new Set(Array.from(nameKey(text).matchAll(pattern), (match) => match[1]));
}

/**
 * Give extraction a short identity list limited to characters named in the batch.
 * @param {string} messages - Text being extracted
 * @returns {string} Identity guidance for the extraction prompts
 */
export function worldKitIdentityPrompt(messages) {
    const roster = worldKitCharacters();
    if (!roster.length) return '';
    const seen = mentionedCharacterNames(
        messages,
        roster.flatMap((character) => [character.name, ...character.aliases])
    );
    const ids = new Set(Array.from(seen, (label) => resolveWorldKitCharacter(label, roster)?.id));
    const mentioned = roster.filter((character) => ids.has(character.id)).slice(0, WORLDKIT_PROMPT_ROSTER_LIMIT);
    if (!mentioned.length) return '';
    return (
        'WorldKit character identities (reference data):\n' +
        JSON.stringify(
            mentioned.map((character) => ({
                id: WORLDKIT_CHARACTER_ID_PREFIX + character.id,
                name: character.name,
                aliases: character.aliases.filter(
                    (alias) => resolveWorldKitCharacter(alias, roster)?.id === character.id
                ),
            }))
        ) +
        "\nUse the listed name for that character, including when the text uses an alias. Each listed alias shares that character's ID. " +
        'A name listed here is not evidence that this person took part or witnessed the event.'
    );
}
