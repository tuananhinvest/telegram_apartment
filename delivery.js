const { settings, prepare } = require('./apartment')
const { setTimeout: sleep } = require('node:timers/promises')
const { helpers } = require('teleproto')
const { withDelivery } = require('./telegram')

const { compileRoutes, destinations } = require('./topics')

function readConfig(env, fileRules) {
    const routes = compileRoutes(
        fileRules ??
            (env.TG_ROUTES?.trim()
                ? JSON.parse(env.TG_ROUTES)
                : [{ sources: env.TG_SOURCES, targets: env.TG_TARGETS?.trim() || env.TG_TARGET }]),
    )

    function number(key, fallback, min, max) {
        const n = Number(env[key] ?? fallback)
        if (!Number.isInteger(n) || n < min || n > max) throw Error(key + ' không hợp lệ')
        return n
    }

    const mode = env.TG_MODE ?? 'copy'
    const mediaMode = env.MEDIA_MODE ?? 'download'
    if (!['copy', 'forward'].includes(mode) || !['download', 'reuse', 'auto'].includes(mediaMode))
        throw Error('Kiểm tra TG_MODE và MEDIA_MODE')

    return {
        routes,
        apartment: settings(env),
        mode,
        mediaMode,
        limit: number('MAX_CONCURRENT_SENDS', 3, 1, 100),
        delay: number('SEND_DELAY', 2000, 0, 2147483647),
        retries: number('MAX_RETRIES', 3, 0, 20),
    }
}

function waitSeconds(err) {
    const match = String(err.errorMessage || err.message).match(
        /(?:FLOOD(?:_PREMIUM)?|SLOWMODE)_WAIT(?:_(\d+))?/,
    )
    return match ? Number(err.seconds ?? match[1]) || 1 : 0
}

async function deliver(client, peers, batch, config) {
    const source = String(batch[0].chatId)
    const targets = destinations(config.routes, batch)
    if (!targets.length) return
    const label = source + ' [' + batch.map((m) => m.id).join(',') + ']'
    config.blockedUntil ??= 0

    const listing = config.apartment ? await prepare(batch, config.apartment) : null
    if (config.apartment && !listing) return

    return withDelivery(
        client,
        peers.get(source),
        batch,
        config.mode,
        config.mediaMode,
        async (send) => {
            async function sendTo(id) {
                const [chat, topic] = id.split(':')
                const peer = peers.get(chat)
                const randomIds = batch.map(() => helpers.generateRandomLong())

                for (let attempt = 0; ; attempt++) {
                    while (Date.now() < config.blockedUntil)
                        await sleep(Math.min(2147483647, config.blockedUntil - Date.now()))
                    try {
                        if (!peer) throw Error('Không tìm thấy đích')
                        await send(peer, randomIds, topic ? Number(topic) : undefined)
                        console.log('Đã gửi', label, '→', id)
                        return
                    } catch (err) {
                        const seconds = waitSeconds(err)
                        if (seconds)
                            config.blockedUntil = Math.max(
                                config.blockedUntil,
                                Date.now() + seconds * 1000,
                            )
                        const temporary =
                            seconds ||
                            err.code >= 500 ||
                            /TIMEOUT|ETIMEDOUT|ECONNRESET|EAI_AGAIN|ENETUNREACH/i.test(
                                [err.code, err.message].join(' '),
                            )
                        if (!temporary || attempt >= config.retries) throw err

                        const delay = seconds * 1000 || Math.min(30000, 1000 * 2 ** attempt)
                        console.warn('Thử lại', id, 'sau', delay, 'ms')
                        if (!seconds) await sleep(delay)
                    }
                }
            }

            for (let i = 0; i < targets.length; i += config.limit) {
                if (i) await sleep(config.delay)
                const group = targets.slice(i, i + config.limit)
                const results = await Promise.allSettled(group.map(sendTo))
                results.forEach((result, j) => {
                    if (result.status === 'rejected')
                        console.error(
                            'Gửi lỗi',
                            label,
                            '→',
                            group[j],
                            result.reason.errorMessage || result.reason.message,
                        )
                })
            }
        },
        listing,
    )
}

module.exports = { readConfig, deliver }
