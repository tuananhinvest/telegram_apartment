const { Api } = require('teleproto')
const fs = require('node:fs')
const path = require('node:path')

function readRoutes(file = path.join(__dirname, 'routes.json')) {
    if (!fs.existsSync(file)) return
    const rules = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (!Array.isArray(rules)) throw Error('routes.json phải là mảng')
    return rules.length ? rules : undefined
}

function endpoints(value) {
    const items = Array.isArray(value) ? value : String(value ?? '').split(',')
    return items.map((item) => {
        const chatId = String(item?.chatId ?? item).trim()
        const topicId = item?.topicId
        if (!/^-[1-9]\d*$/.test(chatId)) throw Error('Chat ID không hợp lệ: ' + chatId)
        if (topicId === undefined) return chatId
        if (!Number.isInteger(topicId) || topicId < 1 || topicId > 2147483647)
            throw Error('Topic ID không hợp lệ: ' + topicId)
        return chatId + ':' + topicId
    })
}

function compileRoutes(rules) {
    const routes = new Map()
    if (!Array.isArray(rules)) throw Error('Cần danh sách luồng')
    for (const rule of rules) {
        if (rule.enabled === false) continue
        if (rule.enabled !== undefined && rule.enabled !== true)
            throw Error('enabled phải là true hoặc false')
        const sources = endpoints(rule.sources)
        const targets = endpoints(rule.targets)
        if (!sources.length || !targets.length) throw Error('Thiếu nguồn hoặc đích')
        for (const source of sources) {
            const group = routes.get(source) || new Set()
            for (const target of targets) group.add(target)
            routes.set(source, group)
        }
    }

    if (!routes.size) throw Error('Không có luồng nào đang bật')
    for (const group of routes.values()) {
        for (const target of group) {
            const [chat, topic = '1'] = target.split(':')
            if (routes.has(chat) || routes.has(chat + ':' + topic))
                throw Error('Đích trùng nguồn: ' + target)
        }
    }
    return routes
}

function messageTopic(message) {
    const reply = message.replyTo
    if (!reply?.forumTopic) return 1
    return reply.replyToTopId || reply.replyToMsgId
}

function destinations(routes, batch) {
    const source = String(batch[0].chatId)
    const topic = messageTopic(batch[0])
    const targets = new Set()
    for (const key of [source, source + ':' + topic]) {
        for (const id of routes.get(key) || []) targets.add(id.replace(/:1$/, ''))
    }
    return [...targets]
}

async function listTopics(client, peer) {
    const topics = new Map()
    let offsetDate = 0,
        offsetId = 0,
        offsetTopic = 0
    while (true) {
        const page = await client.invoke(
            new Api.messages.GetForumTopics({
                peer,
                offsetDate,
                offsetId,
                offsetTopic,
                limit: 100,
            }),
        )
        const before = topics.size
        for (const topic of page.topics) if (topic.title) topics.set(topic.id, topic)
        const last = page.topics.at(-1)
        if (!last || topics.size === before || topics.size >= page.count) break
        offsetTopic = last.id
        offsetId = last.topMessage
        offsetDate = page.orderByCreateDate
            ? last.date
            : (page.messages.find((m) => m.id === offsetId)?.date ?? last.date)
    }
    return [...topics.values()]
}

async function validateTopics(client, peers, required) {
    for (const [chat, ids] of required) {
        const all = [...ids]
        for (let i = 0; i < all.length; i += 100) {
            const topics = all.slice(i, i + 100)
            const page = await client.invoke(
                new Api.messages.GetForumTopicsByID({ peer: peers.get(chat), topics }),
            )
            for (const id of topics) {
                if (!page.topics.some((t) => t.id === id && t.title))
                    throw Error('Không tìm thấy topic ' + chat + ':' + id)
            }
        }
    }
}

module.exports = {
    validateTopics,
    readRoutes,
    compileRoutes,
    messageTopic,
    destinations,
    listTopics,
}
