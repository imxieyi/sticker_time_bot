const assert = require('node:assert/strict');
const test = require('node:test');
const { Bot } = require('node-telegram-bot-api');
const { deliverSticker } = require('../deliver-sticker');

function fixture(fetchTelegram) {
    const chatId = '@sticker_test_chat';
    const recipient = -100001;
    const data = {
        chatids: [chatId, recipient],
        tzmap: { [chatId]: 'Asia/Tokyo' },
        lastid: { [recipient]: 14 },
        autodelete: { [recipient]: true },
        sleeptime: {},
        waketime: {},
        timelist: { [chatId]: [7] }
    };
    const requests = [];
    const logger = { error() {}, warn() {}, info() {} };
    let saves = 0;
    const { api } = new Bot('123456:fixture', {
        maxRetries: 0,
        fetch: async (url, init) => {
            const method = new URL(url).pathname.split('/').pop();
            requests.push({ method, payload: Object.fromEntries(init.body) });
            return fetchTelegram(method);
        }
    });
    return {
        data, requests, recipient, chatId,
        saveCount: () => saves,
        deliver: (id = chatId) => deliverSticker({
            api, data, chatId: id, sticker: 'fixture-sticker', logger,
            saveData: () => { saves++; }
        })
    };
}

function telegramError(errorCode, description) {
    return new Response(JSON.stringify({ ok: false, error_code: errorCode, description }), { status: errorCode });
}

test('a transport failure does not reject delivery or remove the subscription', async () => {
    const bot = fixture(() => { throw new TypeError('fetch failed'); });

    await bot.deliver();

    assert.deepEqual(bot.data.chatids, [bot.chatId, bot.recipient]);
    assert.deepEqual(bot.requests, [{ method: 'sendSticker', payload: { chat_id: bot.chatId, sticker: 'fixture-sticker' } }]);
    assert.equal(bot.saveCount(), 0);
});

test('a confirmed unavailable chat is removed using the requested chat ID', async () => {
    const bot = fixture(() => telegramError(400, 'Bad Request: TOPIC_CLOSED'));

    await bot.deliver();

    assert.deepEqual(bot.data.chatids, [bot.recipient]);
    assert.equal(bot.data.tzmap[bot.chatId], undefined);
    assert.equal(bot.data.timelist[bot.chatId], undefined);
    assert.equal(bot.saveCount(), 1);
});

test('an unrelated Telegram error keeps the subscription', async () => {
    const bot = fixture(() => telegramError(400, 'Bad Request: wrong file identifier'));

    await bot.deliver();

    assert.deepEqual(bot.data.chatids, [bot.chatId, bot.recipient]);
    assert.equal(bot.saveCount(), 0);
});

test('a missing previous sticker does not discard a successful new delivery', async () => {
    const bot = fixture(method => {
        if (method === 'deleteMessage') return telegramError(400, 'Bad Request: message to delete not found');
        return new Response(JSON.stringify({ ok: true, result: { chat: { id: -100001 }, message_id: 15 } }));
    });

    await bot.deliver(bot.recipient);

    assert.equal(bot.data.lastid[bot.recipient], 15);
    assert.deepEqual(bot.requests[1], {
        method: 'deleteMessage', payload: { chat_id: String(bot.recipient), message_id: '14' }
    });
    assert.equal(bot.saveCount(), 1);
});
