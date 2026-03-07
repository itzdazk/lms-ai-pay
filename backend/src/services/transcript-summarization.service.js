// src/services/transcript-summarization.service.js
import fs from 'fs/promises'
import { prisma } from '../config/database.config.js'
import logger from '../config/logger.config.js'
import llmService from './llm.service.js'
import embeddingService from './embedding.service.js'

class TranscriptSummarizationService {
    /**
     * Process all semantic chunks for a lesson, summarize them and save to DB
     * @param {Object} data
     * @param {number} data.lessonId
     * @param {string} data.chunksPath
     * @returns {Promise<Object>}
     */
    async processChunks({ lessonId, chunksPath }) {
        try {
            logger.info(`Starting summarization for lesson ${lessonId}`)

            // 1. Read chunks from file
            const chunksData = await fs.readFile(chunksPath, 'utf8')
            const chunks = JSON.parse(chunksData)

            if (!chunks || chunks.length === 0) {
                logger.warn(
                    `No chunks found for lesson ${lessonId} at ${chunksPath}`,
                )
                return { success: true, processed: 0 }
            }

            // 2. Clear old chunks for this lesson (Idempotency)
            // Or we could use upsert in a loop, but deleteMany + createMany is cleaner
            // if we just want to replace all old ones.
            await prisma.transcriptChunk.deleteMany({
                where: { lessonId },
            })

            const systemPrompt = `Bạn là một trợ lý AI phân tích và tóm tắt nội dung học tập.
Nhiệm vụ của bạn: Tóm tắt đoạn Transcript (đã được cắt theo ngữ nghĩa) dưới đây thành nội dung ngắn gọn và súc tích, PHẢI thỏa mãn:
- Chỉ dài tối đa 2-3 câu.
- Dùng tiếng Việt tự nhiên, giữ trọn vẹn ý chính của giảng viên.
- TUYỆT ĐỐI KHÔNG thêm thắt thông tin, kiến thức từ bên ngoài, chỉ dựa trên nội dung được cung cấp.`

            let processedCount = 0
            const savedChunks = []

            // 3. Process each chunk
            for (const chunk of chunks) {
                try {
                    // Call LLM
                    const userPrompt = `Đoạn transcript cần tóm tắt:\n"${chunk.text}"`
                    const summary = await llmService.generateResponse(
                        userPrompt,
                        [],
                        systemPrompt,
                    )

                    // Save to DB
                    const savedChunk = await prisma.transcriptChunk.create({
                        data: {
                            lessonId,
                            chunkIndex: chunk.index,
                            startTime:
                                chunk.startTime !== undefined
                                    ? chunk.startTime
                                    : chunk.start || 0,
                            endTime:
                                chunk.endTime !== undefined
                                    ? chunk.endTime
                                    : chunk.end || 0,
                            text: chunk.text,
                            summary:
                                summary && typeof summary === 'string'
                                    ? summary.trim()
                                    : '',
                        },
                    })

                    // Generate Vector Embedding for Semantic Search
                    try {
                        const contentToEmbed =
                            `${chunk.text} ${summary && typeof summary === 'string' ? summary.trim() : ''}`.trim()
                        const embeddingVector =
                            await embeddingService.generateEmbedding(
                                contentToEmbed,
                            )

                        // Use pgvector to store
                        const embeddingString = `[${embeddingVector.join(',')}]`
                        const embeddingModel = embeddingService.getModel()

                        await prisma.$executeRawUnsafe(
                            `
                            UPDATE transcript_chunks
                            SET embedding = $1::vector,
                                embedding_model = $2
                            WHERE id = $3
                        `,
                            embeddingString,
                            embeddingModel,
                            savedChunk.id,
                        )

                        logger.debug(
                            `Generated and saved embedding for chunk ${chunk.index} of lesson ${lessonId}`,
                        )
                    } catch (embError) {
                        logger.warn(
                            `Failed to generate embedding for chunk ${chunk.index} of lesson ${lessonId}:`,
                            embError.message,
                        )
                    }

                    savedChunks.push(savedChunk)
                    processedCount++

                    // Throttling / Delay nhỏ giữa các lần gọi để LLM thở
                    await new Promise((resolve) => setTimeout(resolve, 500))
                } catch (chunkError) {
                    logger.error(
                        `Error summarizing chunk ${chunk.index} for lesson ${lessonId}:`,
                        chunkError,
                    )

                    // Lưu raw chunk không có summary nếu lỗi để không chết pipeline
                    const fallbackChunk = await prisma.transcriptChunk.create({
                        data: {
                            lessonId: parseInt(lessonId, 10),
                            chunkIndex: parseInt(chunk.index, 10),
                            startTime: parseFloat(
                                chunk.startTime ?? chunk.start ?? 0,
                            ),
                            endTime: parseFloat(
                                chunk.endTime ?? chunk.end ?? 0,
                            ),
                            text: chunk.text,
                            summary: '', // Dùng chuỗi rỗng thay vì null để Prisma String? không kén kiểu
                        },
                    })

                    // Fallback Embedding
                    try {
                        const embeddingVector =
                            await embeddingService.generateEmbedding(chunk.text)
                        const embeddingString = `[${embeddingVector.join(',')}]`
                        const embeddingModel = embeddingService.getModel()

                        await prisma.$executeRawUnsafe(
                            `
                            UPDATE transcript_chunks
                            SET embedding = $1::vector,
                                embedding_model = $2
                            WHERE id = $3
                        `,
                            embeddingString,
                            embeddingModel,
                            fallbackChunk.id,
                        )
                    } catch (embError) {
                        logger.warn(
                            `Failed fallback embedding for chunk ${chunk.index}, throwing error to retry job:`,
                            embError.message,
                        )
                        throw embError // THÉM DÒNG NÀY ĐỂ BULLMQ RETRY
                    }

                    processedCount++
                }
            }

            logger.info(
                `Completed summarization for lesson ${lessonId}. Processed ${processedCount}/${chunks.length} chunks.`,
            )
            return {
                success: true,
                processed: processedCount,
                total: chunks.length,
            }
        } catch (error) {
            logger.error(
                `Failed to process summarization for lesson ${lessonId}:`,
                error,
            )
            throw error
        }
    }
}

export const transcriptSummarizationService =
    new TranscriptSummarizationService()
