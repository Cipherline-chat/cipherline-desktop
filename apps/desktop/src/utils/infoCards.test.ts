import { describe, it, expect, vi, beforeEach } from 'vitest';

const get = vi.fn();
const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), delete: (...a: unknown[]) => del(...a) } }));

const { parseInfoCards, listInfoCards, invalidateInfoCards, removeInfoCard, loadInfoCardContent, stripTitle, INFO_CARD_TTL_MS } = await import('./infoCards');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const MSG = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f64';

beforeEach(() => { get.mockReset(); del.mockReset(); invalidateInfoCards(); });

describe('parseInfoCards', () => {
    it('keeps good rows, drops bad ones, defaults the position', () => {
        const r = parseInfoCards({ pending_migration: false, cards: [{ channel_id: CH, message_id: MSG, position: 'bottom' }, { channel_id: CH, message_id: MSG }, { channel_id: 'x', message_id: MSG }, null, 5] });
        expect(r.cards.map(c => c.position)).toEqual(['bottom', 'top']);
    });
    it.each([null, undefined, 5, { cards: 'no' }])('%j', v => expect(parseInfoCards(v)).toEqual({ pending_migration: false, cards: [] }));
    it('passes the pending flag', () => expect(parseInfoCards({ pending_migration: true, cards: [] }).pending_migration).toBe(true));
});

describe('listInfoCards cache', () => {
    it('asks once within the window, again after it or when forced or invalidated', async () => {
        get.mockResolvedValue({ data: { cards: [{ channel_id: CH, message_id: MSG, position: 'top' }] } });
        await listInfoCards(SID, 't', { now: 1000 });
        await listInfoCards(SID, 't', { now: 1000 + INFO_CARD_TTL_MS - 1 });
        expect(get).toHaveBeenCalledTimes(1);
        await listInfoCards(SID, 't', { now: 1000 + INFO_CARD_TTL_MS });
        expect(get).toHaveBeenCalledTimes(2);
        await listInfoCards(SID, 't', { now: 1000 + INFO_CARD_TTL_MS, force: true });
        expect(get).toHaveBeenCalledTimes(3);
        invalidateInfoCards(SID);
        await listInfoCards(SID, 't', { now: 1000 + INFO_CARD_TTL_MS });
        expect(get).toHaveBeenCalledTimes(4);
    });
    it('a failure is not cached', async () => {
        get.mockRejectedValueOnce(new Error('down')).mockResolvedValue({ data: { cards: [] } });
        await expect(listInfoCards(SID, 't')).rejects.toThrow();
        await expect(listInfoCards(SID, 't')).resolves.toEqual({ pending_migration: false, cards: [] });
    });
    it('unpinning clears the cache', async () => {
        get.mockResolvedValue({ data: { cards: [] } });
        del.mockResolvedValue({ data: { ok: true } });
        await listInfoCards(SID, 't');
        await removeInfoCard(SID, CH, 't');
        expect(String(del.mock.calls[0][0])).toContain(`/servers/${SID}/channels/${CH}/info-card`);
        await listInfoCards(SID, 't');
        expect(get).toHaveBeenCalledTimes(2);
    });
});

describe('loadInfoCardContent', () => {
    const row = { id: MSG, epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's', sender_device_id: 'd' };
    const card = { client_msg_id: 'x', type: 'card', card: { title: 'Rules', body: '' }, fallback_text: 'Rules' };
    it('fetches by id and returns a decrypted card', async () => {
        get.mockResolvedValue({ data: [row] });
        const dec = vi.fn(async () => JSON.stringify(card));
        expect(await loadInfoCardContent(CH, MSG, 't', dec)).toEqual({ kind: 'ok', content: card });
        expect(get.mock.calls[0][1].params).toEqual({ ids: MSG, limit: 1 });
        expect(dec).toHaveBeenCalledWith(row, CH);
    });
    it('a missing row is gone; a row that will not decrypt is locked (retryable)', async () => {
        get.mockResolvedValue({ data: [] });
        expect(await loadInfoCardContent(CH, MSG, 't', async () => '{}')).toEqual({ kind: 'gone' });
        get.mockResolvedValue({ data: [row] });
        expect(await loadInfoCardContent(CH, MSG, 't', async () => { throw new Error('no key'); })).toEqual({ kind: 'locked' });
    });
    it('a pinned message that is not a card is refused, as is unparsable content', async () => {
        get.mockResolvedValue({ data: [row] });
        expect(await loadInfoCardContent(CH, MSG, 't', async () => JSON.stringify({ type: 'text', text: 'hi' }))).toEqual({ kind: 'not_a_card' });
        expect(await loadInfoCardContent(CH, MSG, 't', async () => 'not json')).toEqual({ kind: 'not_a_card' });
    });
    it('ignores a row with a different id', async () => {
        get.mockResolvedValue({ data: [{ ...row, id: 'other' }] });
        expect(await loadInfoCardContent(CH, MSG, 't', async () => JSON.stringify(card))).toEqual({ kind: 'gone' });
    });
});

describe('stripTitle', () => {
    it('the card title, or a neutral name for one that cannot be shown', () => {
        expect(stripTitle({ card: { title: 'Rules', body: '' }, fallback_text: '' })).toBe('Rules');
        expect(stripTitle({ card: { title: '', body: '' } })).toBe('Pinned card');
    });
});
