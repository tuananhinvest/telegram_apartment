const { record } = require('./logger')
const fs = require('node:fs/promises')
const path = require('node:path')
const { Api, client, utils } = require('teleproto')

function isVisual(m) {
    return (
        m.media instanceof Api.MessageMediaPhoto ||
        (m.media instanceof Api.MessageMediaDocument &&
            /^(image|video)\//.test(m.media.document?.mimeType))
    )
}

async function downloadMedia(connection, message, folder, index) {
    const doc = message.media.document
    const extension = doc ? (utils.getExtension(doc) || 'bin').replace(/[^a-z0-9]/gi, '') : 'jpg'
    const outputFile = path.join(folder, index + '.' + extension)

    await connection.downloadMedia(message, { outputFile })
    const { size } = await fs.stat(outputFile)
    if (!size || (doc?.size && Number(doc.size) !== size)) throw Error('Tệp tải xuống không đầy đủ')

    return new client.uploads.CustomFile(path.basename(outputFile), size, outputFile)
}

async function uploadMedia(connection, source, localFile) {
    const file = await connection.uploadFile({ file: localFile, workers: 2 })
    const { document, spoiler } = source

    if (!document) return new Api.InputMediaUploadedPhoto({ file, spoiler })

    return new Api.InputMediaUploadedDocument({
        file,
        spoiler,
        mimeType: document.mimeType,
        attributes: document.attributes,
    })
}

async function withDownloads(connection, messages, run, root = path.join(__dirname, 'temp')) {
    await fs.mkdir(root, { recursive: true })
    const folder = await fs.mkdtemp(path.join(root, 'relay-'))

    try {
        record('MEDIA', 'download=start count=' + messages.length)
        const files = []
        for (const [index, message] of messages.entries()) {
            try {
                files.push(await downloadMedia(connection, message, folder, index))
            } catch (err) {
                err.relayStage = 'download media_id=' + message.id
                throw err
            }
        }

        record('MEDIA', 'download=complete count=' + files.length)
        return await run(files)
    } finally {
        try {
            await fs.rm(folder, { recursive: true, force: true, maxRetries: 3 })
            record('CLEANUP', 'status=complete')
        } catch (err) {
            err.relayStage = 'cleanup'
            throw err
        }
    }
}

async function sendFiles(connection, peer, messages, files, randomIds, topic) {
    const replyTo = topic ? new Api.InputReplyToMessage({ replyToMsgId: topic }) : undefined
    const multiMedia = []

    for (const [index, original] of messages.entries()) {
        const localFile = files[index]
        const content = {
            message: original.message ?? '',
            entities: original.entities ?? [],
            randomId: randomIds[index],
        }

        const uploaded = await uploadMedia(connection, original.media, localFile)

        if (messages.length === 1) {
            return await connection.invoke(
                new Api.messages.SendMedia({
                    replyTo,
                    peer,
                    media: uploaded,
                    ...content,
                    invertMedia: original.invertMedia,
                }),
            )
        }

        // Telegram yêu cầu tham chiếu media cho từng phần tử của album.
        const result = await connection.invoke(
            new Api.messages.UploadMedia({ peer, media: uploaded }),
        )
        const media = utils.getInputMedia(result.photo ?? result.document, {
            spoiler: original.media.spoiler,
        })
        multiMedia.push(new Api.InputSingleMedia({ media, ...content }))
    }

    return await connection.invoke(
        new Api.messages.SendMultiMedia({
            replyTo,
            peer,
            multiMedia,
            invertMedia: messages.some((m) => m.invertMedia),
        }),
    )
}

module.exports = { isVisual, downloadMedia, uploadMedia, withDownloads, sendFiles }
