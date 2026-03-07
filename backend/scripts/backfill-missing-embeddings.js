import { PrismaClient } from '@prisma/client'
import llmService from '../src/services/llm.service.js'
import embeddingService from '../src/services/embedding.service.js'
import logger from '../src/config/logger.config.js'

const prisma = new PrismaClient()

// Chạy lệnh: node scripts/backfill-missing-embeddings.js

async function backfillEmbeddings() {
    try {
        logger.info('Bắt đầu quy trình quét và điền Embedding bị NULL...')

        // 1. Tìm các record thiếu Embedding
        const missingChunks = await prisma.$queryRawUnsafe(`
            SELECT id, lesson_id as "lessonId", text, summary
            FROM transcript_chunks
            WHERE embedding IS NULL
        `)

        if (!missingChunks || missingChunks.length === 0) {
            logger.info(
                'Mọi thứ đều hoàn hảo. Không có Chunk nào bị thiếu Embedding.',
            )
            process.exit(0)
        }

        logger.info(
            `Phát hiện ${missingChunks.length} chunk bị thiếu Embedding. Đang tiến hành khôi phục...`,
        )

        const systemPrompt = `Bạn là một trợ lý AI phân tích và tóm tắt nội dung học tập.
          Nhiệm vụ của bạn: Tóm tắt đoạn Transcript dưới đây thành 2-3 câu ngắn gọn.
          Dùng tiếng Việt tự nhiên. KHÔNG thêm thắt thông tin.`

        let successCount = 0

        // 2. Chạy vòng lặp bổ sung
        for (const chunk of missingChunks) {
            try {
                let currentSummary = chunk.summary

                // Gọi LLM bù Summary nếu bị rỗng
                if (!currentSummary || currentSummary.trim() === '') {
                    const userPrompt = `Đoạn transcript cần tóm tắt:\n"${chunk.text}"`
                    currentSummary = await llmService.generateResponse(
                        userPrompt,
                        [],
                        systemPrompt,
                    )
                    currentSummary = currentSummary?.trim() || ''
                }

                // Chạy thuật toán tạo Embeddings Vector
                const contentToEmbed = `${chunk.text} ${currentSummary}`.trim()
                const embeddingVector =
                    await embeddingService.generateEmbedding(contentToEmbed)

                const embeddingString = `[${embeddingVector.join(',')}]`
                const embeddingModel = embeddingService.getModel()

                // Lưu lại Database bằng RawSQL vì Prisma kén pgvector
                await prisma.$executeRawUnsafe(
                    `
                    UPDATE transcript_chunks
                    SET summary = $1,
                        embedding = $2::vector,
                        embedding_model = $3
                    WHERE id = $4
                `,
                    currentSummary,
                    embeddingString,
                    embeddingModel,
                    chunk.id,
                )

                logger.info(
                    `✅ Khôi phục thành công Chunk ID: ${chunk.id} thuộc Lesson ${chunk.lessonId}`,
                )
                successCount++

                // Ngủ 1 giây để tránh Rate Limit của Ollama / LLM API
                await new Promise((resolve) => setTimeout(resolve, 1000))
            } catch (err) {
                logger.error(
                    `❌ Bỏ qua Chunk ID ${chunk.id}. Lỗi API: ${err.message}`,
                )
            }
        }

        logger.info(
            `🎉 Hoàn tất Backfill! Thành công ${successCount}/${missingChunks.length} chunks.`,
        )
        process.exit(0)
    } catch (error) {
        logger.error('Lỗi Exception Toàn cục:', error)
        process.exit(1)
    }
}

backfillEmbeddings()
