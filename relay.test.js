const test = require('node:test')
const assert = require('node:assert/strict')
const { listenMessages, sendMessages } = require('./telegram')
const { Api } = require('teleproto')

test('lọc nguồn, gom album, giữ thứ tự và mã hóa yêu cầu Telegram', async () => {
    const sent = []
    const client = {
        addEventHandler(fn) {
            this.receive = fn
        },
        removeEventHandler() {},
        invoke(req) {
            req.getBytes()
            sent.push(req)
        },
    }

    const peer = new Api.InputPeerSelf()
    const stop = listenMessages(
        client,
        new Set(['-1']),
        (batch) => sendMessages(client, peer, peer, batch),
        5,
    )

    for (const [chatId, id, groupedId] of [
        [-2, 1],
        [-1, 2],
        [-1, 4, 8],
        [-1, 3, 8],
        [-1, 4, 8],
    ])
        client.receive({ message: { chatId, id, groupedId } })

    await new Promise((r) => setTimeout(r, 20))
    await stop()

    assert.deepEqual(
        sent.map((x) => x.id),
        [[2], [3, 4]],
    )
    assert.equal(sent[1].dropAuthor, true)

    sendMessages(client, peer, peer, [{ id: 6 }], 'forward')
    assert.equal(sent[2].dropAuthor, false)
    assert.throws(() => sendMessages(client, peer, peer, [{ noforwards: true }]))
})

const fs = require('node:fs/promises')
const peer = new Api.InputPeerSelf()
const photo = {
    media: new Api.MessageMediaPhoto({}),
    message: 'Ảnh **gốc**',
    entities: [new Api.MessageEntityBold({ offset: 0, length: 3 })],
}
const video = {
    media: new Api.MessageMediaDocument({
        document: new Api.Document({ mimeType: 'video/mp4', attributes: [] }),
    }),
    message: 'Video',
}

for (const batch of [[photo], [video], [photo, video]]) {
    test('Tải và gửi lại ' + batch.map((m) => m.message).join(', '), async () => {
        const paths = []
        const mock = {
            downloadMedia(m, { outputFile }) {
                paths.push(outputFile)
                return fs.writeFile(outputFile, 'abc')
            },
            async uploadFile({ file }) {
                assert.equal(await fs.readFile(file.path, 'utf8'), 'abc')
                return new Api.InputFile({ id: 1n, parts: 1, name: file.name, md5Checksum: '' })
            },
            invoke(req) {
                req.getBytes()
                if (req instanceof Api.messages.UploadMedia) {
                    const fields = { id: 1n, accessHash: 2n, fileReference: Buffer.alloc(0) }
                    return req.media instanceof Api.InputMediaUploadedPhoto
                        ? { photo: new Api.Photo(fields) }
                        : { document: new Api.Document(fields) }
                }
                return req
            },
        }

        const result = await sendMessages(mock, peer, peer, batch)
        const items = result.multiMedia || [result]
        assert.deepEqual(
            items.map((m) => m.message),
            batch.map((m) => m.message),
        )
        assert.deepEqual(items[0].entities, batch[0].entities || [])
        assert.equal(paths.length, batch.length)
        for (const file of paths) await assert.rejects(fs.stat(file), { code: 'ENOENT' })

        const routed = await require('./telegram').withDelivery(
            mock,
            peer,
            batch,
            'copy',
            'download',
            (send) =>
                send(
                    peer,
                    batch.map((_, i) => BigInt(i + 1)),
                    55,
                ),
        )
        assert.equal(routed.replyTo.replyToMsgId, 55)

        mock.invoke = () => {
            throw Error('send failed')
        }
        await assert.rejects(sendMessages(mock, peer, peer, batch), /send failed/)
        await assert.rejects(fs.stat(paths.at(-1)), { code: 'ENOENT' })
    })
}

const { readConfig, deliver } = require('./delivery')

test('Đích cũ, nhiều luồng và chống vòng lặp', () => {
    assert.deepEqual(
        [...readConfig({ TG_SOURCES: '-1', TG_TARGET: '-2' }).routes.get('-1')],
        ['-2'],
    )
    const rules = [
        { sources: ['-1', '-2'], targets: ['-3'] },
        { sources: ['-2'], targets: ['-4'] },
    ]
    const config = readConfig({ TG_ROUTES: JSON.stringify(rules) })
    assert.deepEqual([...config.routes.get('-2')], ['-3', '-4'])
    assert.throws(() => readConfig({ TG_SOURCES: '-1', TG_TARGETS: '-1,-2' }))
})

test('Tải một lần, cô lập lỗi, giới hạn đồng thời, dọn sau đích cuối', async () => {
    const config = readConfig({
        TG_SOURCES: '-1',
        TG_TARGETS: '-2,-3,-2,-4',
        MAX_CONCURRENT_SENDS: 2,
        SEND_DELAY: 0,
    })
    let downloads = 0,
        active = 0,
        peak = 0,
        filePath
    const calls = []
    const peers = new Map(['-1', '-2', '-3', '-4'].map((id) => [id, id]))
    const mock = {
        downloadMedia(m, { outputFile }) {
            downloads++
            filePath = outputFile
            return fs.writeFile(outputFile, 'abc')
        },
        uploadFile() {
            return new Api.InputFile({ id: 1n, parts: 1, name: 'a.jpg', md5Checksum: '' })
        },
        async invoke(req) {
            calls.push(req.peer)
            peak = Math.max(peak, ++active)
            await new Promise((resolve) => setTimeout(resolve, 10))
            active--
            if (req.peer === '-2') throw Error('CHAT_WRITE_FORBIDDEN')
            await fs.access(filePath)
        },
    }

    await deliver(mock, peers, [{ ...photo, chatId: -1, id: 11 }], config)
    assert.equal(downloads, 1)
    assert.equal(peak, 2)
    assert.deepEqual(calls, ['-2', '-3', '-4'])
    await assert.rejects(fs.stat(filePath), { code: 'ENOENT' })
})

test('FLOOD_WAIT giữ nguyên randomId khi thử lại', async () => {
    const config = readConfig({ TG_SOURCES: '-1', TG_TARGET: '-2' })
    const calls = []
    const mock = {
        invoke(req) {
            calls.push(req.randomId[0])
            if (calls.length === 1) throw Error('FLOOD_WAIT_1')
        },
    }
    const start = Date.now()
    await deliver(mock, new Map([['-2', peer]]), [{ chatId: -1, id: 12 }], config)
    assert.equal(calls.length, 2)
    assert.equal(calls[0], calls[1])
    assert.ok(Date.now() - start >= 990)
})

const { compileRoutes, destinations, listTopics, validateTopics } = require('./topics')
test('Topic gốc, trả lời, General, topic không khớp', () => {
    const routes = compileRoutes(require('./routes.example.json'))
    const match = (replyTo) => destinations(routes, [{ chatId: '-1001111111111', replyTo }])
    assert.deepEqual(match({ forumTopic: true, replyToMsgId: 156 }), ['-1003333333333:100'])
    assert.deepEqual(match({ forumTopic: true, replyToMsgId: 987, replyToTopId: 189 }), [
        '-1003333333333:200',
    ])
    assert.deepEqual(match({ replyToMsgId: 156 }), [])
    assert.deepEqual(match({ forumTopic: true, replyToMsgId: 999 }), [])
    assert.deepEqual(match(undefined), [])
})

test('Cùng nhóm khác topic, nhiều đích và chống vòng lặp', async () => {
    const topic = (topicId) => ({ chatId: '-1', topicId })
    const rule = { sources: [topic(11)], targets: [topic(22), topic(33), topic(22)] }
    const config = readConfig({}, [rule, { enabled: false }])
    const ids = []
    const mock = {
        invoke(req) {
            req.getBytes()
            ids.push(req.topMsgId)
        },
    }
    await deliver(
        mock,
        new Map([['-1', peer]]),
        [{ id: 123, chatId: -1, replyTo: { forumTopic: true, replyToMsgId: 11 } }],
        config,
    )
    assert.deepEqual(ids, [22, 33])
    assert.throws(() => compileRoutes([rule, { sources: [topic(22)], targets: [topic(11)] }]))
    assert.throws(() => compileRoutes([{ sources: [topic(0)], targets: ['-2'] }]))
})

test('Danh sách topic nhiều trang và kiểm tra ID không tồn tại', async () => {
    const mock = {
        invoke(req) {
            req.getBytes()
            const id = req.offsetTopic ? 66 : 55
            return {
                topics: [{ id, title: 'Test', date: 10, topMessage: 12 }],
                count: 2,
                messages: [],
            }
        },
    }
    assert.deepEqual(
        (await listTopics(mock, peer)).map((t) => t.id),
        [55, 66],
    )
    await assert.rejects(
        validateTopics(mock, new Map([['-1', peer]]), new Map([['-1', [77]]])),
        /77/,
    )
})
