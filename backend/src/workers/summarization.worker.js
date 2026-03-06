// src/workers/summarization.worker.js
import { Worker } from 'bullmq'
import config from '../config/app.config.js'
import logger from '../config/logger.config.js'
import { transcriptSummarizationService } from '../services/transcript-summarization.service.js'

const connection = {
    host: config.REDIS_HOST,
    port: config.REDIS_PORT,
    password: config.REDIS_PASSWORD || undefined,
    tls: config.REDIS_TLS === 'true' ? {} : undefined,
}

const worker = new Worker(
    'summarization',
    async (job) => {
        const { lessonId, chunksPath } = job.data

        if (!lessonId || !chunksPath) {
            throw new Error(
                'Invalid job data: requires lessonId and chunksPath',
            )
        }

        logger.info(
            `[Summarization Worker][Job ${job.id}] Started summarizing lesson ${lessonId}`,
        )

        try {
            const result = await transcriptSummarizationService.processChunks({
                lessonId,
                chunksPath,
            })

            logger.info(
                `[Summarization Worker][Job ${job.id}] Completed lesson ${lessonId}`,
            )
            return result
        } catch (error) {
            logger.error(
                `[Summarization Worker][Job ${job.id}] Error: ${error.message}`,
            )
            throw error
        }
    },
    // Chạy song song tùy cấu hình, thường ít hơn transcription do gọi model LLM
    { connection, concurrency: 1 },
)

worker.on('failed', (job, err) => {
    logger.error(
        `[Summarization Worker][Job ${job?.id}] Failed: ${err.message}`,
    )
})

worker.on('completed', (job) => {
    logger.info(`[Summarization Worker][Job ${job.id}] Completed`)
})

// Graceful shutdown
const shutdown = async () => {
    logger.info('[Summarization Worker] Shutting down...')
    await worker.close()
    process.exit(0)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
