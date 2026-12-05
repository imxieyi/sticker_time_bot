const config = require('./config');
const { Bot } = require('node-telegram-bot-api');
const { run } = require('node-telegram-bot-api/node');
const { createLogger, format, transports } = require('winston');
const { combine, timestamp, prettyPrint } = format;
const fs = require('node:fs');
const moment = require('moment-timezone');
const { CronJob } = require('cron');
const Bottleneck = require('bottleneck');
const { deliverSticker, describeTelegramError } = require('./deliver-sticker');

const logger = createLogger({
    level: (typeof config.level == 'undefined') ? 'info' : config.level,
    format: combine(
        timestamp(),
        prettyPrint()
    ),
    transports: [
        new transports.Console(),
        new transports.File({ filename: config.log_file })
    ]
});

const defaultTimeZone = 'Asia/Shanghai';

const stickers = [
    'CAADBQAD8wADDxXNGeYW5EDuT_6aAg',
    'CAADBQAD9AADDxXNGcJK3qzks8qLAg',
    'CAADBQAD9QADDxXNGZ6Uniz2IyF3Ag',
    'CAADBQAD9gADDxXNGRLp93L7_gSLAg',
    'CAADBQAD9wADDxXNGRU9qwR8J2NjAg',
    'CAADBQAD-AADDxXNGYQQoarLCyyeAg',
    'CAADBQAD-QADDxXNGe5M6q3FOIs_Ag',
    'CAADBQAD-gADDxXNGYlJ7FZM6M4rAg',
    'CAADBQAD-wADDxXNGe8aqxEu9OCLAg',
    'CAADBQAD_AADDxXNGSb44I6FN-UzAg',
    'CAADBQAD_QADDxXNGYGYV17DXBbkAg',
    'CAADBQAD_gADDxXNGWuj_Z6psGN4Ag'
];

// A sticker may have been delivered even if the client lost its response.
const bot = new Bot(config.tg_bot_token, { maxRetries: 0, timeoutMs: 30_000 });
const dataFile = './data.json';
const temporaryDataFile = './data.json.tmp';
const data = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) ?? {} : {};
let saveInProgress = false;
let savePending = false;

async function saveData() {
    savePending = true;
    if (saveInProgress) return;
    saveInProgress = true;

    try {
        while (savePending) {
            savePending = false;
            await fs.promises.writeFile(temporaryDataFile, JSON.stringify(data), { mode: 0o600 });
            await fs.promises.rename(temporaryDataFile, dataFile);
        }
    } catch (error) {
        logger.error('Failed to save data.json: ' + (error.code ?? error.name));
    } finally {
        saveInProgress = false;
    }
}

let addedDefaults = false;
for (const [key, value] of Object.entries({
    chatids: [], tzmap: {}, lastid: {}, autodelete: {}, timelist: {}, sleeptime: {}, waketime: {}
})) {
    if (data[key] == null) {
        data[key] = value;
        addedDefaults = true;
    }
}
if (addedDefaults) saveData();

bot.hears(/\/start/, async (ctx) => {
    const chatId = ctx.chat.id;
    let index = data.chatids.indexOf(chatId);
    if (index > -1) {
        await ctx.reply({ text: 'Already started, chat ID: ' + chatId });
        return;
    }
    data.chatids.push(chatId);
    delete data.lastid[chatId];
    saveData();
    logger.info(chatId + ' started');
    await ctx.reply({ text: 'Started, chat ID: ' + chatId });
});

bot.hears(/^\/timezone(@sticker_time_bot)?(\s+([^\s]+))?$/, async (ctx) => {
    const { match } = ctx;
    const chatId = ctx.chat.id;
    if (match[3]) {
        if (moment.tz.zone(match[3])) {
            logger.info(chatId + ' set timezone to ' + match[3]);
            data.tzmap[chatId] = match[3];
            saveData();
            await ctx.reply({ text: 'Set timezone to ' + match[3] });
        } else {
            await ctx.reply({ text: 'Invalid timezone: ' + match[3] });
        }
    } else {
        let tz = data.tzmap[chatId];
        if (tz) {
            await ctx.reply({ text: 'Current timezone: ' + data.tzmap[chatId] });
        } else {
            await ctx.reply({ text: 'Timezone not set, by default Asia/Shanghai.' });
        }
    }
});

bot.hears(/^\/autodelete(@sticker_time_bot)?(\s+([^\s]+))?$/, async (ctx) => {
    const { match } = ctx;
    const chatId = ctx.chat.id;
    let index = data.chatids.indexOf(chatId);
    if (index <= -1) {
        await ctx.reply({ text: 'Not started, chat ID: ' + chatId });
        return;
    }
    if (match[3]) {
        if (match[3] === 'on') {
            data.autodelete[chatId] = true;
            saveData();
            logger.info(chatId + ' set autodelete: on');
            await ctx.reply({ text: 'Enable auto deleting' });
        } else if (match[3] === 'off') {
            data.autodelete[chatId] = false;
            saveData();
            logger.info(chatId + ' set autodelete: off');
            await ctx.reply({ text: 'Disable auto deleting' });
        } else {
            await ctx.reply({ text: 'Unknown command' });
        }
    } else {
        if (chatId in data.autodelete) {
            await ctx.reply({ text: 'Auto deleting status: ' + (data.autodelete[chatId] ? 'on' : 'off') });
        } else {
            await ctx.reply({ text: 'Auto deleting not set, by default off.' });
        }
    }
});

bot.hears(/^\/sleeptime(@sticker_time_bot)?(\s+([^\s]+))?$/, async (ctx) => {
    const { match } = ctx;
    const chatId = ctx.chat.id;
    if (match[3]) {
        var num = parseInt(match[3], 10);
        if (num <= 23 && num >= 0){
            data.sleeptime[chatId] = num;
            var message = 'Set sleep time to ' + num + ':00';
            if (chatId in data.timelist) {
                delete data.timelist[chatId];
                message += ", list of hours has been deleted.";
            }
            saveData();
            logger.info(chatId + ' set sleeptime to '+ num +':00');
            await ctx.reply({ text: message });
        } else {
            await ctx.reply({ text: match[3]+' is an invalid time, 0-23 expected' });
        }
    } else {
        if (chatId in data.sleeptime) {
            await ctx.reply({ text: "Current sleep time: " + data.sleeptime[chatId] });
        } else {
            await ctx.reply({ text: "Sleep time not set" });
        }
    }
});

bot.hears(/^\/waketime(@sticker_time_bot)?(\s+([^\s]+))?$/, async (ctx) => {
    const { match } = ctx;
    const chatId = ctx.chat.id;
    if (match[3]) {
        var num = parseInt(match[3], 10);
        if (num <= 23 && num >= 0){
            data.waketime[chatId] = num;
            var message = "Set waketime to " + num + ":00";
            if (chatId in data.timelist) {
                delete data.timelist[chatId];
                message += ", list of hours has been deleted.";
            }
            saveData();
            logger.info(chatId + ' set waketime to '+ num +':00');
            await ctx.reply({ text: message });
        } else {
            await ctx.reply({ text: match[3]+' is an invalid time, 0-23 expected' });
        }
    } else {
        if (chatId in data.waketime) {
            await ctx.reply({ text: "Current wake time: " + data.waketime[chatId] });
        } else {
            await ctx.reply({ text: "Wake time not set" });
        }
    }
});

bot.hears(/\/nosleep(@sticker_time_bot)?/, async (ctx) => {
    const chatId = ctx.chat.id;
	if (!(chatId in data.sleeptime) && !(chatId in data.waketime)) {
		await ctx.reply({ text: 'Sleep time and wake time not set' });
		return;
	}
	if (chatId in data.sleeptime) {
		delete data.sleeptime[chatId];
	}
	if (chatId in data.waketime) {
		delete data.waketime[chatId];
	}
    saveData();
    logger.info(chatId + ' deleted sleep time and wake time');
    await ctx.reply({ text: 'Successfully deleted sleep time' });
});

bot.hears(/^\/addhour(@sticker_time_bot)?(\s+([^\s]+))?$/, async (ctx) => {
    const { match } = ctx;
    const chatId = ctx.chat.id;
    if (match[3]) {
        var num = parseInt(match[3], 10);
        if (num <= 23 && num >= 0){
            if (chatId in data.timelist) {
                if (data.timelist[chatId].indexOf(num) > -1) {
                    await ctx.reply({ text: 'Time '+ num +':00 already added' });
                    return;
                }
                data.timelist[chatId].push(num);
            } else {
                data.timelist[chatId] = [num];
            }
            var sleepDeleted = false;
            if (chatId in data.sleeptime) {
                delete data.sleeptime[chatId];
                sleepDeleted = true;
            }
            if (chatId in data.waketime) {
                delete data.waketime[chatId];
                sleepDeleted = true;
            }
            logger.info(chatId + ' added time '+ num +':00');
            var message = 'Added time '+ num +':00';
            if (sleepDeleted) {
                message += ', sleep time and wake time deleted';
            }
            saveData();
            await ctx.reply({ text: message });
        } else {
            await ctx.reply({ text: match[3]+' is an invalid time, 0-23 expected' });
        }
    } else {
        await ctx.reply({ text: 'Usage: /addhour [0-23]' });
    }
});

bot.hears(/^\/delhour(@sticker_time_bot)?(\s+([^\s]+))?$/, async (ctx) => {
    const { match } = ctx;
    const chatId = ctx.chat.id;
    if (match[3]) {
        var num = parseInt(match[3], 10);
        if (num <= 23 && num >= 0){
            if (chatId in data.timelist) {
                var index = data.timelist[chatId].indexOf(num);
                if (index > -1) {
                    data.timelist[chatId].splice(index, 1);
                    var message = 'Deleted time '+ num +':00';
                    if (data.timelist[chatId].length == 0) {
                        delete data.timelist[chatId];
                        message += ', list of hours deleted';
                    }
                    logger.info(chatId + ' deleted time '+ num +':00');
                    saveData();
                    await ctx.reply({ text: message });
                    return;
                }
            }
            await ctx.reply({ text: 'Time '+ num +':00 not added' });
        } else {
            await ctx.reply({ text: match[3]+' is an invalid time, 0-23 expected' });
        }
    } else {
        await ctx.reply({ text: 'Usage: /delhour [0-23]' });
    }
});

bot.hears(/^\/listhours/, async (ctx) => {
    const chatId = ctx.chat.id;
    if (chatId in data.timelist) {
        var list = data.timelist[chatId];
        var str = '';
        for (var i = 0; i < list.length; i++) {
            str += list[i] + ':00\n';
        }
        await ctx.reply({ text: 'List of hours:\n'+str });
    } else {
        await ctx.reply({ text: 'No hours added' });
    }
});

bot.hears(/^\/clearhours/, async (ctx) => {
    const chatId = ctx.chat.id;
    if (chatId in data.timelist) {
        delete data.timelist[chatId];
        logger.info(chatId + ' deleted list of hours');
        await ctx.reply({ text: 'Successfully deleted list of hours' });
    } else {
        await ctx.reply({ text: 'No hours added' });
    }
});


bot.hears(/\/stop/, async (ctx) => {
    const chatId = ctx.chat.id;
    let index = data.chatids.indexOf(chatId);
    if (index > -1) {
        data.chatids.splice(index, 1);
        delete data.lastid[chatId];
        saveData();
    } else {
        await ctx.reply({ text: 'Not started, chat ID: ' + chatId });
        return;
    }
    logger.info(chatId + ' stopped');
    await ctx.reply({ text: 'Stopped, chat ID: ' + chatId });
});

const limiter = new Bottleneck({
    maxConcurrent: 30,
    minTime: 33
});

function sendHourlyStickers() {
    const now = Date.now();
    let chatsSent = 0;
    data.chatids.forEach(id => {
        const timezone = data.tzmap[id] || defaultTimeZone;
        const hour = moment.tz(now, timezone).hours();

        if (id in data.sleeptime && id in data.waketime) {
            let sleep = data.sleeptime[id];
            let wake = data.waketime[id];
            if (sleep < wake) {
                if (hour > sleep && hour < wake) return;
            }
            if (sleep > wake) {
                if (hour > sleep || hour < wake) return;
            }
        }
        if (id in data.timelist) {
            if (data.timelist[id].indexOf(hour) === -1) {
                return;
            }
        }
        logger.debug('Send to ' + id);
        limiter.schedule(() => deliverSticker({
            api: bot.api, data, chatId: id, sticker: stickers[hour % 12], saveData, logger
        })).catch(error => {
            logger.error(`Could not schedule sticker for chat ${id}: ${describeTelegramError(error)}`);
        });
        chatsSent++;
    });
    logger.info('Cron triggered. Send stickers to ' + chatsSent + '/' + data.chatids.length + ' chats');
}

const cron = CronJob.from({
    cronTime: '0 0 * * * *',
    onTick: sendHourlyStickers,
    timeZone: defaultTimeZone
});

bot.catch(error => {
    logger.error('Telegram update failed: ' + describeTelegramError(error));
});

async function start() {
    await bot.init();
    cron.start();
    logger.info('Authenticated with Telegram and started hourly sticker scheduling.');
    try {
        await run(bot, {
            allowedUpdates: ['message'],
            retryDelayMs: 5000,
            onError: error => logger.warn('Telegram polling will retry: ' + describeTelegramError(error))
        });
    } finally {
        cron.stop();
    }
}

start().catch(error => {
    logger.error('Sticker Time Bot stopped: ' + describeTelegramError(error));
    process.exitCode = 1;
});
