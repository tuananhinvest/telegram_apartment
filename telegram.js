const { isVisual, withDownloads, sendFiles } = require('./media')
const { TelegramClient, sessions, Api, helpers, events } = require('teleproto')
const { input, password } = require('@inquirer/prompts')
const fs = require('node:fs')

const sessionFile = require('node:path').join(__dirname, '.session')

async function connectTelegram(id, hash) {
    if (!Number.isSafeInteger(+id) || +id <= 0 || !hash?.trim())
        throw Error('Thiếu TG_API_ID hoặc TG_API_HASH trong .env')

    const saved = fs.existsSync(sessionFile) ? fs.readFileSync(sessionFile, 'utf8').trim() : ''

    const client = new TelegramClient(new sessions.StringSession(saved), +id, hash, {
        connectionRetries: 5,
    })

    try {
        await client.start({
            phoneNumber: () => input({ message: 'Số điện thoại (+84...)' }),
            phoneCode: () => password({ message: 'Mã đăng nhập Telegram' }),
            password: () => password({ message: 'Mật khẩu 2FA' }),
            onError: (err) => {
                throw err
            },
        })

        const session = client.session.save()
        if (session !== saved) fs.writeFileSync(sessionFile, session, { mode: 0o600 })
        return client
    } catch (err) {
        await client.disconnect()
        throw err
    }
}

function listenMessages(client, sources, handle, delay = 1500) {
    const albums = new Map()
    let queue = Promise.resolve()

    function enqueue(batch) {
        const queuedAt = Date.now()
        queue = queue
            .then(() => handle(batch, queuedAt))
            .catch((err) =>
                console.error('[ERROR] queue', batch[0].id, require('./logger').reason(err)),
            )
    }

    function receive({ message: m }) {
        if (!sources.has(String(m.chatId)) || m.action) return
        if (m.groupedId == null) return enqueue([m])

        const key = String(m.chatId) + '/' + m.groupedId
        const album = albums.get(key) || { items: new Map() }
        albums.set(key, album)
        album.items.set(m.id, m)

        clearTimeout(album.timer)
        album.timer = setTimeout(() => {
            albums.delete(key)
            enqueue([...album.items.values()].sort((a, b) => a.id - b.id))
        }, delay)
    }

    const builder = new events.NewMessage({})
    client.addEventHandler(receive, builder)

    return async () => {
        client.removeEventHandler(receive, builder)
        for (const album of albums.values()) {
            clearTimeout(album.timer)
            enqueue([...album.items.values()].sort((a, b) => a.id - b.id))
        }
        albums.clear()
        await queue
    }
}

function withDelivery(client, fromPeer, messages, mode, mediaMode, run, listing) {
    if (!['copy', 'forward'].includes(mode)) throw Error('TG_MODE phải là copy hoặc forward')
    if (!['download', 'reuse', 'auto'].includes(mediaMode)) throw Error('MEDIA_MODE không hợp lệ')
    if (messages.some((m) => m.noforwards || m.media?.ttlSeconds))
        throw Error('Nội dung được bảo vệ')

    if (listing) {
        const { message, entities, visual } = listing
        if (!visual)
            return run((peer, ids, topic) =>
                client.invoke(
                    new Api.messages.SendMessage({
                        peer,
                        message,
                        entities,
                        randomId: ids[0],
                        noWebpage: true,
                        replyTo: topic
                            ? new Api.InputReplyToMessage({ replyToMsgId: topic })
                            : undefined,
                    }),
                ),
            )

        const edited = messages.map((m, i) => ({
            media: m.media,
            invertMedia: m.invertMedia,
            message: i ? '' : message,
            entities: i ? [] : entities,
        }))
        return withDownloads(client, messages, (files) =>
            run((peer, ids, topic) => sendFiles(client, peer, edited, files, ids, topic)),
        )
    }

    if (mode === 'copy' && mediaMode === 'download' && messages.every(isVisual)) {
        return withDownloads(client, messages, (files) =>
            run((peer, ids, topic) => sendFiles(client, peer, messages, files, ids, topic)),
        )
    }

    return run((toPeer, ids, topic) =>
        client.invoke(
            new Api.messages.ForwardMessages({
                fromPeer,
                toPeer,
                id: messages.map((m) => m.id),
                randomId: ids,
                topMsgId: topic,
                dropAuthor: mode === 'copy',
            }),
        ),
    )
}

function sendMessages(client, fromPeer, toPeer, messages, mode = 'copy', mediaMode = 'download') {
    return withDelivery(client, fromPeer, messages, mode, mediaMode, (send) =>
        send(
            toPeer,
            messages.map(() => helpers.generateRandomLong()),
        ),
    )
}

module.exports = { connectTelegram, listenMessages, sendMessages, withDelivery }
