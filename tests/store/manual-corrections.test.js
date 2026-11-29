import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHARACTERS_KEY, MEMORIES_KEY, METADATA_KEY } from '../../src/constants.js';
import { resetDeps, setDeps } from '../../src/deps.js';
import { canonicalizeEventCharNames, updateCharacterStatesFromEvents } from '../../src/extraction/extract.js';
import { createEmptyGraph, mergeOrInsertEntity, resolveKey, shouldMergeEntities } from '../../src/graph/graph.js';
import { detectPresentCharactersFromMessages, filterMemoriesByPOV, getPOVCharacterState } from '../../src/pov.js';
import {
    createMemory,
    editCharacterState,
    editWorldState,
    getOpenVaultData,
    updateMemory,
} from '../../src/store/chat-data.js';
import { CURRENT_SCHEMA_VERSION, runSchemaMigrations } from '../../src/store/migrations/index.js';
import { renderMemoryEdit, renderStateEdit } from '../../src/ui/templates.js';
import { resolveWorldKitCharacter, worldKitIdentityPrompt } from '../../src/worldkit-identities.js';

let context;
let roster;
let saveChatConditional;

beforeEach(() => {
    context = { chatId: 'chat-a', chatMetadata: {}, chat: [] };
    roster = [
        { id: 'v1', name: 'Veta', aliases: [{ pattern: 'Vee', isRegex: false }] },
        { id: 'v2', name: 'Veta Quinn', aliases: [{ pattern: 'Veta', isRegex: false }] },
    ];
    saveChatConditional = vi.fn(async () => {});
    setDeps({
        getContext: () => context,
        getExtensionSettings: () => ({ sillynpc: { characters: roster } }),
        saveChatConditional,
    });
});

afterEach(resetDeps);

describe('manual state corrections', () => {
    it('migrates old automatic states and leaves existing corrections in place', () => {
        const data = {
            schema_version: 8,
            [CHARACTERS_KEY]: { Veta: { manual: true }, Quinn: {} },
            global_world_state: { summary: 'Generated world', last_updated: 1 },
        };
        expect(runSchemaMigrations(data, [])).toBe(true);
        expect(data.schema_version).toBe(CURRENT_SCHEMA_VERSION);
        expect(data.global_world_state.manual).toBe(false);
        expect(data[CHARACTERS_KEY]).toEqual({ Veta: { manual: true }, Quinn: { manual: false } });
        expect(runSchemaMigrations(data, [])).toBe(false);
    });

    it('retains the existing summary on a fresh chat with no state to migrate', () => {
        const data = { schema_version: 8, [CHARACTERS_KEY]: {} };
        expect(runSchemaMigrations(data, [])).toBe(false);
        expect(data.global_world_state).toBeUndefined();
    });

    it('saves manual corrections and preserves a pinned emotion during extraction', async () => {
        const data = getOpenVaultData();
        data.global_world_state = { summary: 'The wrong town', last_updated: 1 };
        data[CHARACTERS_KEY].Veta = { current_emotion: 'afraid', emotion_intensity: 5, known_events: [] };
        expect(await editWorldState('chat-a', 'The chapel is open', true)).toBe(true);
        expect(data.global_world_state).toMatchObject({ summary: 'The chapel is open', manual: true });
        expect(await editCharacterState('chat-a', 'Veta', 'calm', 0, true)).toBe(true);
        const event = {
            id: 'event-a',
            characters_involved: ['Veta'],
            witnesses: ['Veta'],
            emotional_impact: { Veta: 'afraid' },
        };
        await updateCharacterStatesFromEvents([event], data, ['Veta']);
        expect(data[CHARACTERS_KEY].Veta).toMatchObject({
            current_emotion: 'calm',
            emotion_intensity: 0,
            known_events: ['event-a'],
        });
        expect(await editCharacterState('chat-a', 'Veta', 'calm', 0, false)).toBe(true);
        await updateCharacterStatesFromEvents([event], data, ['Veta']);
        expect(data[CHARACTERS_KEY].Veta.current_emotion).toBe('afraid');
        expect(await editWorldState('another-chat', 'Wrong chat', true)).toBe(false);
    });
});

describe('manual memories', () => {
    it('creates a standalone memory, edits its location, and moves the witness index', async () => {
        const { success, id } = await createMemory(
            { summary: 'A letter was left on the altar', location: 'Chapel', witnesses: ['Veta'], tags: ['letter'] },
            'chat-a'
        );
        expect(success).toBe(true);
        let data = context.chatMetadata[METADATA_KEY];
        expect(data[MEMORIES_KEY][0]).toMatchObject({
            id,
            location: 'Chapel',
            message_fingerprints: [],
            type: 'event',
        });
        expect(data[CHARACTERS_KEY].Veta.known_events).toEqual([id]);
        expect(await updateMemory(id, { location: 'Library', witnesses: ['Veta Quinn'], is_secret: true })).toEqual({
            success: true,
        });
        data = context.chatMetadata[METADATA_KEY];
        expect(data[MEMORIES_KEY][0]).toMatchObject({ id, location: 'Library', is_secret: true });
        expect(data[CHARACTERS_KEY].Veta.known_events).toEqual([]);
        expect(data[CHARACTERS_KEY]['Veta Quinn'].known_events).toEqual([id]);
        expect(filterMemoriesByPOV(data[MEMORIES_KEY], ['Veta'], data)).toEqual([]);
    });

    it('renders editable values without interpreting markup in a memory or correction', () => {
        const root = document.createElement('div');
        root.innerHTML = renderMemoryEdit({
            location: '<chapel>',
            witnesses: ['Veta Quinn'],
            summary: '</textarea><img>',
        });
        expect(root.querySelector('[data-field="location"]').value).toBe('<chapel>');
        expect(root.querySelector('[data-field="witnesses"]').value).toBe('Veta Quinn');
        expect(root.querySelector('img')).toBeNull();
        root.innerHTML = renderStateEdit('Veta', { current_emotion: 'calm', emotion_intensity: 0 }, false);
        expect(root.querySelector('[data-field="intensity"]').value).toBe('0');
    });
});

describe('WorldKit identities', () => {
    it('treats Veta Quinn as Veta when the WorldKit card declares the alias', async () => {
        roster = [
            {
                id: 'v1',
                name: 'Veta',
                aliases: [{ pattern: 'Veta Quinn' }, { pattern: 'Lady Veta(?: Quinn)?', isRegex: true }],
            },
        ];
        expect(resolveWorldKitCharacter('Veta Quinn').id).toBe('v1');
        expect(resolveWorldKitCharacter('Lady Veta Quinn').id).toBe('v1');
        expect(worldKitIdentityPrompt('Veta Quinn waved')).toContain('"aliases":["Veta Quinn"]');

        context.chat = [{ name: 'Veta Quinn', mes: 'Veta waved' }];
        expect(detectPresentCharactersFromMessages()).toEqual(['Veta']);

        const graph = createEmptyGraph();
        await mergeOrInsertEntity(graph, 'Veta Quinn', 'PERSON', 'Archivist', 3, {});
        expect(Object.keys(graph.nodes)).toEqual(['veta']);
        const event = { witnesses: ['Veta Quinn', 'Veta'], emotional_impact: { 'Lady Veta Quinn': 'curious' } };
        await canonicalizeEventCharNames([event], [], graph.nodes);
        expect(event.witnesses).toEqual(['Veta']);
        expect(event.emotional_impact).toEqual({ Veta: 'curious' });

        const memories = [
            { id: 'old', summary: 'A memory under her full name' },
            { id: 'new', witnesses: ['Veta'] },
        ];
        const data = {
            graph,
            [CHARACTERS_KEY]: { 'Veta Quinn': { known_events: ['old'], current_emotion: 'calm', manual: true } },
        };
        expect(filterMemoriesByPOV(memories, ['Veta'], data)).toEqual(memories);
        expect(getPOVCharacterState('Veta', data).current_emotion).toBe('calm');
    });

    it('uses OpenVault entity aliases when WorldKit is absent', async () => {
        setDeps({ getExtensionSettings: () => ({}) });
        const graph = createEmptyGraph();
        await mergeOrInsertEntity(graph, 'Veta', 'PERSON', 'Archivist', 3, {});
        graph.nodes.veta.aliases = ['Veta Quinn'];
        expect(resolveWorldKitCharacter('Veta Quinn')).toBeNull();
        expect(worldKitIdentityPrompt('Veta Quinn waved')).toBe('');
        expect(resolveKey(graph, 'Veta Quinn')).toBe('veta');
        await mergeOrInsertEntity(graph, 'Veta Quinn', 'PERSON', 'Archivist', 3, {});
        expect(Object.keys(graph.nodes)).toEqual(['veta']);
        const event = { witnesses: ['Veta Quinn'] };
        await canonicalizeEventCharNames([event], [], graph.nodes);
        expect(event.witnesses).toEqual(['Veta']);
        const memory = { witnesses: ['Veta'] };
        expect(filterMemoriesByPOV([memory], ['Veta Quinn'], { graph })).toEqual([memory]);
    });

    it('uses IDs and exact names ahead of ambiguous aliases and picks the longest mention', () => {
        expect(resolveWorldKitCharacter('Veta').id).toBe('v1');
        expect(resolveWorldKitCharacter('worldkit:v2').name).toBe('Veta Quinn');
        expect(resolveWorldKitCharacter('Vee').id).toBe('v1');
        expect(worldKitIdentityPrompt('Veta Quinn looked at the door')).toContain('worldkit:v2');
        expect(worldKitIdentityPrompt('Veta Quinn looked at the door')).not.toContain('worldkit:v1');
        context.chat = [{ mes: 'Veta Quinn looked at the door' }];
        expect(detectPresentCharactersFromMessages()).toEqual(['Veta Quinn']);
    });

    it('keeps distinct graph nodes even when an older redirect linked the names', async () => {
        const graph = createEmptyGraph();
        await mergeOrInsertEntity(graph, 'Veta', 'PERSON', 'The archivist', 3, {});
        graph._mergeRedirects = { 'veta quinn': 'veta' };
        expect(resolveKey(graph, 'Veta Quinn')).toBe('veta quinn');
        await mergeOrInsertEntity(graph, 'worldkit:v2', 'PERSON', 'The courier', 3, {});
        expect(Object.keys(graph.nodes)).toEqual(['veta', 'veta quinn']);
        expect(await shouldMergeEntities(0.99, 0.8, new Set(['veta']), 'veta', 'veta quinn', 'PERSON')).toBe(false);
        graph.nodes.veta.aliases = ['Veta Quinn'];
        const memory = { id: 'quinn-only', witnesses: ['Veta Quinn'] };
        expect(filterMemoriesByPOV([memory], ['Veta'], { graph })).toEqual([]);
    });
});
