require('dotenv').config({ quiet: true })
const { connectTelegram, listenMessages } = require('./telegram')

const { readConfig, deliver } = require('./delivery')

const { readRoutes, listTopics, validateTopics } = require('./topics')

const { trace, write, diagnostics } = require('./logger')

async function main() {
    const { TG_API_ID, TG_API_HASH } = process.env
    const showTopics = process.argv.includes('--topics')
    const list = showTopics || process.argv.includes('--chats')
    const config = list ? null : readConfig(process.env, readRoutes())

    if (!list) diagnostics(config)
    const client = await connectTelegram(TG_API_ID, TG_API_HASH)
    let stop

    try {
        const peers = new Map()
        const forums = new Set()
        const protectedChats = new Set()

        for await (const chat of client.iterDialogs({})) {
            if (!chat.isGroup && !chat.isChannel) continue

            const id = String(chat.id)
            if (chat.entity?.forum) {
                forums.add(id)
                if (showTopics) {
                    console.log('\n', id, chat.title)
                    try {
                        for (const topic of await listTopics(client, chat.inputEntity))
                            console.log(topic.id, topic.title, topic.closed ? '[đã đóng]' : '')
                    } catch (err) {
                        console.error(id, err.message)
                    }
                }
            }
            if (list && !showTopics) console.log(id, chat.title)
            peers.set(id, chat.inputEntity)
            if (chat.entity?.noforwards) protectedChats.add(id)
        }

        if (list) return

        const ids = new Set([...config.routes.keys()].map((key) => key.split(':')[0]))
        const required = new Map()
        for (const [source, targets] of config.routes) {
            for (const key of [source, ...targets]) {
                const [chat, topic] = key.split(':')
                if (topic && topic !== '1') {
                    if (!required.has(chat)) required.set(chat, new Set())
                    required.get(chat).add(Number(topic))
                }
                if (topic && !forums.has(chat)) throw Error('Không tìm thấy nhóm forum: ' + chat)
            }
        }
        await validateTopics(client, peers, required)

        for (const id of ids)
            if (!peers.get(id))
                throw Error('Không tìm thấy nhóm/kênh ' + id + '. Chạy npm run chats')

        config.forums = forums
        config.protectedChats = protectedChats
        stop = listenMessages(client, ids, (batch, queuedAt) =>
            trace(batch, config, () => deliver(client, peers, batch, config), queuedAt),
        )

        for (const [key, targets] of config.routes) {
            write(
                'ROUTE',
                'src=' +
                    key +
                    ' route=' +
                    config.names.get(key).join(' + ') +
                    ' targets=' +
                    [...targets].join(','),
            )
        }
        write('READY', 'sources=' + config.routes.size + ' ai=' + Boolean(config.apartment))

        await new Promise((resolve) => {
            process.once('SIGINT', resolve)
            process.once('SIGTERM', resolve)
        })
    } finally {
        if (stop) await stop()

        await client.disconnect()
    }
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error(err.errorMessage || err.message)
        process.exit(1)
    })
