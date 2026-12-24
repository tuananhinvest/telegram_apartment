const test = require('node:test')
const assert = require('node:assert/strict')
const { Api } = require('teleproto')
const { prepare } = require('./apartment')
const { withDelivery } = require('./telegram')
const opts = { phone: '0967577276', tele: '@tiencast' }
const peer = new Api.InputPeerSelf()
const footer = 'DM ☎️\nWS/Zalo: 0967577276\nTele: @tiencast'
const message =
    'Studio\nPrice: 12,000,000 VND/month\nMaps: https://maps.app.goo.gl/abc\nContact: +84 999 999 999\nTelegram: @example'

test('Thiếu mục thì ẩn, giữ link Maps và gửi chữ vào topic', async () => {
    const batch = [{ message }]
    const listing = await prepare(batch, opts, async (text) => {
        assert.doesNotMatch(text, /999|example|https/)
        return { type: 'Studio', rent: '12,000,000 VND/month' }
    })
    assert.ok(listing.message.endsWith(footer))
    assert.doesNotMatch(listing.message, /Deposit|example|Available/)
    assert.equal(listing.entities.find((e) => e.url).url, 'https://maps.app.goo.gl/abc')
    const req = await withDelivery(
        { invoke: (r) => r },
        peer,
        batch,
        'copy',
        'download',
        (send) => send(peer, [1n], 7),
        listing,
    )
    req.getBytes()
    assert.equal(req.replyTo.replyToMsgId, 7)
    assert.equal(req.message, listing.message)
})

test('Album chỉ xử lý một lần và đặt liên hệ ở ảnh đầu', async () => {
    let count = 0
    const batch = [
        { message: '', media: new Api.MessageMediaPhoto({}) },
        { message, media: new Api.MessageMediaPhoto({}) },
    ]
    const listing = await prepare(batch, opts, async () => {
        count++
        return { type: 'Studio', rent: '12,000,000 VND/month' }
    })
    const mock = {
        downloadMedia: (_, p) => require('node:fs/promises').writeFile(p.outputFile, 'abc'),
        uploadFile: () => new Api.InputFile({ id: 1n, parts: 1, name: 'a.jpg', md5Checksum: '' }),
        invoke: (r) => {
            r.getBytes()
            if (r instanceof Api.messages.UploadMedia)
                return {
                    photo: new Api.Photo({
                        id: 1n,
                        accessHash: 2n,
                        fileReference: Buffer.alloc(0),
                    }),
                }
            return r
        },
    }
    const req = await withDelivery(
        mock,
        peer,
        batch,
        'copy',
        'download',
        (send) => send(peer, [1n, 2n], 12),
        listing,
    )
    assert.equal(count, 1)
    assert.equal(req.replyTo.replyToMsgId, 12)
    assert.ok(req.multiMedia[0].message.endsWith(footer))
    assert.equal(req.multiMedia[1].message, '')
})

test('Chặn thông tin sai, liên hệ cũ, media bị bảo vệ', async () => {
    await assert.rejects(
        prepare([{ message }], opts, async () => ({ rent: '18 million' })),
        /Sai/,
    )
    await assert.rejects(
        prepare([{ message }], opts, async () => ({ details: '@old' })),
        /liên hệ/,
    )
    await assert.rejects(
        prepare([{ message, noforwards: true }], opts, () => assert.fail()),
        /bảo vệ/,
    )
    assert.equal(await prepare([{ message: '' }], opts, () => assert.fail()), null)
})
