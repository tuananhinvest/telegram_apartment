const { record, reason } = require('./logger')
const { settings, prepare } = require('./apartment')
const { setTimeout: sleep } = require('node:timers/promises')
const { helpers } = require('teleproto')
const { withDelivery } = require('./telegram')

const { compileRoutes, destinations } = require('./topics')

function readConfig(env, fileRules) {
    const rules =
        fileRules ??
        (env.TG_ROUTES?.trim()
            ? JSON.parse(env.TG_ROUTES)
            : [{ sources: env.TG_SOURCES, targets: env.TG_TARGETS?.trim() || env.TG_TARGET }])

    const routes = compileRoutes(rules)
    const names = new Map()
    for (const rule of rules) {
        if (rule.enabled === false) continue
        for (const key of compileRoutes([rule]).keys()) {
            const list = names.get(key) || []
            list.push(String(rule.name || key))
            names.set(key, list)
        }
    }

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
        names,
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
    if (!targets.length) return record('SKIPPED', 'reason=NO_MATCHING_ROUTE')
    record('ROUTED', 'targets=' + targets.join(','))
    if (
        config.protectedChats?.has(source) ||
        batch.some((m) => m.chat?.noforwards || m.noforwards || m.media?.ttlSeconds)
    )
        return record('SKIPPED', 'reason=PROTECTED_CONTENT')
    config.blockedUntil ??= 0

    let listing = null
    if (config.apartment) {
        try {
            listing = await prepare(batch, config.apartment)
        } catch (err) {
            const why = reason(err)
            const rejected = /^(Nghi|Sai|Không xác định|Thiếu|Nội dung|Loại tin)/.test(why)
            return record(rejected ? 'SKIPPED' : 'ERROR', 'stage=apartment reason=' + why)
        }
        if (!listing)
            return record(
                'SKIPPED',
                batch.some((m) => m.message?.trim())
                    ? 'reason=NO_USABLE_TEXT'
                    : 'reason=NO_CAPTION',
            )
        record('OPENAI', 'status=validated')
    }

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
                        record('SENT', 'dst=' + id + ' attempt=' + (attempt + 1))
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
                        record(
                            'RETRY',
                            'dst=' +
                                id +
                                ' retry=' +
                                (attempt + 1) +
                                ' wait_ms=' +
                                delay +
                                ' reason=' +
                                reason(err),
                        )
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
                        record(
                            'ERROR',
                            'stage=send dst=' + group[j] + ' reason=' + reason(result.reason),
                        )
                })
            }
        },
        listing,
    )
}

module.exports = { readConfig, deliver }
