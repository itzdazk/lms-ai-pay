import fs from 'fs'
import path from 'path'
import { prisma } from '../src/config/database.config.js'
import logger from '../src/config/logger.config.js'
import pathUtil from '../src/utils/path.util.js'
import TranscriptCleaner from '../src/utils/transcript-cleaner.util.js'
import TranscriptChunker from '../src/utils/transcript-chunker.util.js'
import { parse } from 'node-webvtt'
import { enqueueSummarizationJob } from '../src/queues/summarization.queue.js'

/**
 * Hàm đọc file SRT và chuyển sang JSON tương đương logic bên trong TranscriptionService
 */
function readSrtToJson(srtPath) {
    const srtContent = fs.readFileSync(srtPath, 'utf-8')
    let webvttContent =
        'WEBVTT\n\n' +
        srtContent.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')

    try {
        const parsed = parse(webvttContent, { strict: false })
        if (parsed.valid) {
            return parsed.cues.map((cue, index) => ({
                index: index + 1,
                start: cue.start,
                end: cue.end,
                text: cue.text.trim(),
            }))
        }
    } catch (e) {
        logger.warn(`Lỗi parse SRT file ${srtPath}: ${e.message}`)
    }
    return null
}

async function migrateLegacyTranscripts() {
    logger.info('=== BẮT ĐẦU MIGRATION TRANSCRIPT SANG VECTOR CƠ CHẾ MỚI ===')

    try {
        // 1. Tìm tất cả các lesson hợp lệ (Có transcript cũ, chưa có chunk mới)
        const lessons = await prisma.lesson.findMany({
            where: {
                OR: [
                    { transcriptJsonUrl: { not: null } },
                    { transcriptUrl: { not: null } },
                ],
                // Chưa từng chạy cơ chế chunking
                transcriptChunksJsonUrl: null,
            },
            include: {
                // Ta có thể check xem có bị lọt chunk rác nào chưa bị xóa không (Idempotent)
                transcriptChunks: { select: { id: true }, take: 1 },
            },
        })

        logger.info(`Tìm thấy ${lessons.length} bài học cần được migrate.`)

        let successCount = 0
        let errorCount = 0

        // 2. Xử lý qua từng Lesson
        for (const lesson of lessons) {
            try {
                // Bỏ qua nếu bằng cách nào đó db đã bị vướng (Idempotent Check bổ sung)
                if (lesson.transcriptChunks.length > 0) {
                    logger.info(
                        `Bỏ qua Lesson ${lesson.id}: Đã tồn tại row trong bảng transcript_chunks. Mặc dù URL rỗng.`,
                    )
                    continue
                }

                logger.info(
                    `Đang xử lý Lesson ID: ${lesson.id} - ${lesson.title}`,
                )

                let segments = null

                // Cố gắng đọc từ JSON file trước
                if (lesson.transcriptJsonUrl) {
                    const absoluteJsonPath = path.join(
                        process.cwd(),
                        lesson.transcriptJsonUrl,
                    )
                    if (fs.existsSync(absoluteJsonPath)) {
                        segments = JSON.parse(
                            fs.readFileSync(absoluteJsonPath, 'utf-8'),
                        )
                    }
                }

                // Đọc từ SRT Nếu chưa có JSON
                if (!segments && lesson.transcriptUrl) {
                    const absoluteSrtPath = path.join(
                        process.cwd(),
                        lesson.transcriptUrl,
                    )
                    if (fs.existsSync(absoluteSrtPath)) {
                        segments = readSrtToJson(absoluteSrtPath)
                    }
                }

                if (!segments || segments.length === 0) {
                    logger.warn(
                        `Lesson ${lesson.id}: Không thể load dữ liệu segments từ file vật lý! (Lỗi đường dẫn)`,
                    )
                    errorCount++
                    continue
                }

                // 3. Sử dụng Utilities sẵn có để tạo Chunk (400 words / chunk)
                const cleanedSegments = TranscriptCleaner.clean(segments)
                const semanticChunks = TranscriptChunker.chunk(
                    cleanedSegments,
                    {
                        targetWords: 400,
                        overlapWords: 50,
                    },
                )

                if (!semanticChunks || semanticChunks.length === 0) {
                    logger.warn(`Lesson ${lesson.id}: Lỗi khi Chunking file.`)
                    errorCount++
                    continue
                }

                // 4. Lưu lại thành file chunk tĩnh
                let courseTranscriptDir = pathUtil.getTranscriptDir(
                    lesson.courseId,
                )
                if (!path.isAbsolute(courseTranscriptDir)) {
                    courseTranscriptDir = path.join(
                        process.cwd(),
                        courseTranscriptDir,
                    )
                }

                if (!fs.existsSync(courseTranscriptDir)) {
                    fs.mkdirSync(courseTranscriptDir, { recursive: true })
                }

                const baseUrlPath =
                    lesson.transcriptJsonUrl || lesson.transcriptUrl
                const baseNameFileName = path.basename(baseUrlPath)
                const extension = path.extname(baseNameFileName)
                const baseName = path.basename(baseNameFileName, extension)

                const chunksFilename = `${baseName}_chunks.json`
                const finalChunksPath = path.join(
                    courseTranscriptDir,
                    chunksFilename,
                )

                fs.writeFileSync(
                    finalChunksPath,
                    JSON.stringify(semanticChunks, null, 2),
                    'utf-8',
                )

                const transcriptChunksJsonUrl = `/uploads/courses/${lesson.courseId}/transcripts/${chunksFilename}`

                // 5. Cập nhật record Lesson (chỉ định rằng file đã tạo xong)
                await prisma.lesson.update({
                    where: { id: lesson.id },
                    data: { transcriptChunksJsonUrl },
                })

                // 6. Gửi lệnh Trigger BullMQ chạy ngầm (Summary + Embedding)
                await enqueueSummarizationJob({
                    lessonId: lesson.id,
                    courseId: lesson.courseId,
                    transcriptChunksJsonUrl,
                    chunksPath: finalChunksPath,
                })

                logger.info(
                    `Đã đẩy Lesson ${lesson.id} thành công vào Summarization/Vector Queue.`,
                )
                successCount++
            } catch (jobErr) {
                logger.error(
                    `Lỗi xử lý Migration trong dòng lặp cho Lesson ${lesson.id}`,
                    jobErr,
                )
                errorCount++
            }
        }

        logger.info(`=== HOÀN TẤT QÚA TRÌNH QUÉT ====================`)
        logger.info(
            `Thành công: ${successCount} files. Bắn vào Queue ngầm định LLM và PgVector.`,
        )
        logger.info(`Lỗi: ${errorCount} files (Xem log chi tiết).`)
    } catch (err) {
        logger.error('Lỗi khi truy xuất DB tìm Lesson', err)
    } finally {
        await prisma.$disconnect()
        process.exit(0)
    }
}

migrateLegacyTranscripts()
