const { AsyncLocalStorage } = require('node:async_hooks')
const { messageTopic } = require('./topics')

const context = new AsyncLocalStorage()

function newCounters(config) {
    return new Map(
        [...config.routes.keys()].map((key) => [
            key,
            { RECEIVED: 0, SENT: 0, SKIPPED: 0, ERROR: 0, RETRY: 0 },
        ]),
    )
}

function report(config) {
    for (const [key, counts] of config.counters) {
        const totals = Object.entries(counts)
            .map(([name, value]) => name + '=' + value)
            .join(' ')
        write(
            'SUMMARY',
            'src=' + key + ' route=' + config.names.get(key).join(' + ') + ' ' + totals,
        )
    }
    config.counters = newCounters(config)
}

function write(event, detail = '') {
    const ctx = context.getStore()
    for (const key of ctx?.keys || []) {
        const counts = ctx.config.counters?.get(key)
        if (counts && Object.hasOwn(counts, event)) counts[event]++
    }
    const line = [new Date().toISOString(), '[' + event + ']', ctx?.label, detail]
        .filter(Boolean)
        .join(' ')
        .replace(/[\r\n]+/g, ' ')
    if (event === 'ERROR' || event === 'WARNING') console.error(line)
    else console.log(line)
}

function record(event, detail) {
    if (context.getStore()) write(event, detail)
}

function reason(err) {
    const message = String(err?.message || '')
    if (
        /^(OpenAI HTTP \d{3}|Không trích xuất được tin căn hộ|Nghi còn liên hệ nguồn|Sai thông tin (rent|payment|deposit|available)|Không xác định được tin cho thuê|Thiếu giá thuê trong kết quả AI|Nội dung vượt 1024 ký tự|Nội dung được bảo vệ|Loại tin không hỗ trợ|Tệp tải xuống không đầy đủ|Không tìm thấy đích)$/.test(
            message,
        )
    )
        return message
    for (const code of [err?.errorMessage, err?.cause?.code, err?.code]) {
        if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,60}$/.test(code)) return code
    }
    return err?.name === 'TimeoutError'
        ? 'TIMEOUT'
        : err?.name === 'SyntaxError'
          ? 'INVALID_JSON'
          : 'UNKNOWN_ERROR'
}

function trace(batch, config, run, queuedAt = Date.now()) {
    const first = batch[0]
    const chat = String(first.chatId)
    const key = chat + ':' + messageTopic(first)
    const names = [...new Set([chat, key].flatMap((k) => config.names.get(k) || []))]
    const source = config.forums?.has(chat) || first.replyTo?.forumTopic ? key : chat
    const label =
        'src=' +
        source +
        ' ids=' +
        batch.map((m) => m.id).join(',') +
        ' route=' +
        (names.join(' + ') || '-')
    return context.run({ label, config, keys: [chat, key] }, async () => {
        const start = Date.now()
        const photos = batch.filter(
            (m) => m.media?.photo || m.media?.document?.mimeType?.startsWith('image/'),
        ).length
        const videos = batch.filter((m) => m.media?.document?.mimeType?.startsWith('video/')).length
        write(
            'RECEIVED',
            'photos=' + photos + ' videos=' + videos + ' queue_ms=' + (start - queuedAt),
        )
        try {
            await run()
        } catch (err) {
            write('ERROR', 'stage=' + (err.relayStage || 'relay') + ' reason=' + reason(err))
        } finally {
            write('DONE', 'elapsed_ms=' + (Date.now() - start))
        }
    })
}

function diagnostics(config) {
    config.counters = newCounters(config)
    const seen = new Set()
    process.on('warning', (warning) => {
        if (warning.name !== 'MaxListenersExceededWarning') return
        const frames = String(warning.stack)
            .split('\n')
            .slice(1, 10)
            .map((s) => s.trim())
            .join(' | ')
        if (seen.has(frames)) return
        if (seen.size < 10) seen.add(frames)
        write('WARNING', 'MaxListenersExceededWarning count=' + warning.count + ' ' + frames)
    })
    const timer = setInterval(() => {
        report(config)
        const { rss, heapUsed } = process.memoryUsage()
        write(
            'HEARTBEAT',
            'uptime_s=' +
                Math.floor(process.uptime()) +
                ' rss_mb=' +
                Math.round(rss / 1048576) +
                ' heap_mb=' +
                Math.round(heapUsed / 1048576),
        )
    }, 3600000)
    timer.unref()
}

module.exports = { write, record, reason, trace, diagnostics, report, newCounters }
