// src/queues/summarization.queue.js
import { Queue } from 'bullmq'
import config from '../config/app.config.js'
import logger from '../config/logger.config.js'

const connection = {
    host: config.REDIS_HOST || '127.0.0.1',
    port: config.REDIS_PORT || 6379,
    password: config.REDIS_PASSWORD || undefined,
    tls: config.REDIS_TLS === 'true' ? {} : undefined,
}

export const summarizationQueue = new Queue('summarization', {
    connection,
    defaultJobOptions: {
        attempts: 3, // Retry 3 lần nếu có lỗi liên quan đến LLM Service
        backoff: {
            type: 'exponential',
            delay: 5000, // Đợi 5s, 10s, 20s giữa các lần retry để LLM rảnh tải
        },
        removeOnComplete: { age: 3600 }, // Keep completed jobs for 1 hour
        removeOnFail: { age: 24 * 3600 }, // Keep failed jobs for 24 hours
    },
})

/**
 * Thêm job summarization vào queue
 * @param {Object} data Job data
 * @param {number} data.lessonId ID của lesson
 * @param {string} data.courseId ID của course
 * @param {string} data.transcriptChunksJsonUrl URL để parse _chunks.json
 * @param {string} data.chunksPath Đường dẫn absolute tới file local
 */
export const enqueueSummarizationJob = async (data) => {
    try {
        const job = await summarizationQueue.add('summarize-transcript', data)
        logger.info(
            `Enqueued summarization job ${job.id} for lesson ${data.lessonId}`,
        )
        return job
    } catch (error) {
        logger.error('Error enqueueing summarization job:', error)
        throw error
    }
}
