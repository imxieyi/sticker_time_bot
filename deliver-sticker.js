const { TelegramApiError } = require('node-telegram-bot-api');

const unavailableChatReasons = [
    'blocked',
    'kicked',
    'not a member',
    'chat not found',
    'upgraded',
    'deactivated',
    'not enough rights',
    'have no rights',
    'initiate conversation',
    'chat_send_stickers_forbidden',
    'chat_restricted',
    'was deleted',
    'peer_id_invalid',
    'topic_closed'
];

function describeTelegramError(error) {
    if (error instanceof TelegramApiError) {
        return `${error.errorCode}: ${error.description}`;
    }
    return error?.code ?? error?.name ?? 'Unknown error';
}

async function deliverSticker({ api, data, chatId, sticker, saveData, logger }) {
    let message;
    try {
        message = await api.sendSticker({ chat_id: chatId, sticker });
    } catch (error) {
        logger.error(`Sticker send failed for chat ${chatId}: ${describeTelegramError(error)}`);
        if (!(error instanceof TelegramApiError) || (error.errorCode !== 400 && error.errorCode !== 403)) return;

        const description = error.description.toLowerCase();
        if (!unavailableChatReasons.some(reason => description.includes(reason))) return;
        const index = data.chatids.indexOf(chatId);
        if (index === -1) return;

        data.chatids.splice(index, 1);
        delete data.tzmap[chatId];
        delete data.lastid[chatId];
        delete data.autodelete[chatId];
        delete data.sleeptime[chatId];
        delete data.waketime[chatId];
        delete data.timelist[chatId];
        saveData();
        logger.info(`Removed unavailable chat ${chatId}`);
        return;
    }

    const recipient = message.chat.id;
    const previousMessage = data.lastid[recipient];
    data.lastid[recipient] = message.message_id;
    saveData();

    if (data.autodelete[recipient] && previousMessage) {
        try {
            await api.deleteMessage({ chat_id: recipient, message_id: previousMessage });
        } catch (error) {
            logger.warn(`Could not delete the previous sticker in chat ${recipient}: ${describeTelegramError(error)}`);
        }
    }
}

module.exports = { deliverSticker, describeTelegramError };
