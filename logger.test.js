const test = require('node:test')
const assert = require('node:assert/strict')
const { trace, report, newCounters } = require('./logger')
const { readConfig, deliver } = require('./delivery')
const { Api } = require('teleproto')

test('Log theo nguồn, topic, lý do bỏ qua và thống kê luồng không có bài', async (t) => {
    const lines = []
    for (const method of ['log', 'error'])
        t.mock.method(console, method, (line) => lines.push(line))
    const config = readConfig({}, [
        {
            name: 'Pets Friendly',
            sources: [
                { chatId: '-1', topicId: 12 },
                { chatId: '-2', topicId: 15 },
            ],
            targets: [{ chatId: '-3', topicId: 7 }],
        },
    ])
    config.counters = newCounters(config)
    const peers = new Map([['-3', new Api.InputPeerSelf()]])
    async function simulate(id, topic, message, client) {
        const batch = [
            { chatId: -1, id, message, replyTo: { forumTopic: true, replyToMsgId: topic } },
        ]
        await trace(batch, config, () => deliver(client, peers, batch, config))
    }
    await simulate(1, 12, 'SECRET', { invoke() {} })
    await simulate(2, 12, 'SECRET', {
        invoke() {
            throw Error('SECRET')
        },
    })
    await simulate(3, 14, 'SECRET', {})
    config.apartment = {}
    await simulate(4, 12, '', {})
    report(config)
    const logs = lines.join('\n')
    assert.match(logs, /SENT.*src=-1:12.*Pets Friendly.*dst=-3:7/)
    assert.match(logs, /ERROR.*stage=send.*UNKNOWN_ERROR/)
    assert.match(logs, /SKIPPED.*NO_MATCHING_ROUTE/)
    assert.match(logs, /SKIPPED.*NO_CAPTION/)
    assert.match(logs, /SUMMARY.*src=-1:12.*RECEIVED=3 SENT=1 SKIPPED=1 ERROR=1/)
    assert.match(logs, /SUMMARY.*src=-2:15.*RECEIVED=0/)
    assert.doesNotMatch(logs, /SECRET/)
    assert.equal(config.counters.get('-1:12').RECEIVED, 0)
})
