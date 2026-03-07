import { PrismaClient } from '@prisma/client'
import embeddingService from '../src/services/embedding.service.js'
import logger from '../src/config/logger.config.js'

const prisma = new PrismaClient()

// Chạy lệnh: node scripts/backfill-course-embeddings.js

async function backfillCourseEmbeddings() {
    try {
        logger.info(
            'Bắt đầu quy trình quét và điền Course Embedding (AI Advisor) bị NULL...',
        )

        // 1. Tìm các record Course thiếu Embedding
        const missingCourses = await prisma.course.findMany({
            where: {
                embeddingModel: null,
            },
            select: {
                id: true,
                title: true,
                shortDescription: true,
                description: true,
                whatYouLearn: true,
                courseObjectives: true,
                targetAudience: true,
                level: true,
                price: true,
                category: {
                    select: {
                        id: true,
                        name: true,
                        description: true,
                    },
                },
                courseTags: {
                    select: {
                        tag: {
                            select: {
                                id: true,
                                name: true,
                            },
                        },
                    },
                },
            },
        })

        if (!missingCourses || missingCourses.length === 0) {
            logger.info(
                'Mọi thứ đều hoàn hảo. Không có Khóa Học (Course) nào bị thiếu Embedding.',
            )
            process.exit(0)
        }

        logger.info(
            `Phát hiện ${missingCourses.length} khóa học bị thiếu Embedding. Đang tiến hành khôi phục bằng mô hình Vector...`,
        )

        let successCount = 0

        // 2. Chạy vòng lặp bổ sung
        for (const course of missingCourses) {
            try {
                // Gọi hàm Generate Embedding tổng hợp nhiều trường Text của Course
                const embeddingVector =
                    await embeddingService.generateCourseEmbedding(course)

                const embeddingString = `[${embeddingVector.join(',')}]`
                const embeddingModel = embeddingService.getModel()

                // 3. Lưu lại Database bằng RawSQL vì Prisma kén pgvector (Cast vector)
                await prisma.$executeRawUnsafe(
                    `
                    UPDATE courses
                    SET embedding = $1::vector,
                        embedding_model = $2,
                        embedding_updated_at = NOW()
                    WHERE id = $3
                `,
                    embeddingString,
                    embeddingModel,
                    course.id,
                )

                logger.info(
                    `✅ Khôi phục thành công Vector Embedding cho Khóa Học ID: ${course.id} - ${course.title}`,
                )
                successCount++

                // Ngủ 1 giây để tránh Rate Limit của API Ollama
                await new Promise((resolve) => setTimeout(resolve, 1000))
            } catch (err) {
                logger.error(
                    `❌ Bỏ qua Khóa học ID ${course.id}. Lỗi API: ${err.message}`,
                )
            }
        }

        logger.info(
            `🎉 Hoàn tất Backfill AI Advisor! Thành công ${successCount}/${missingCourses.length} courses. AI Advisor đã sẵn sàng phục vụ!`,
        )
        process.exit(0)
    } catch (error) {
        logger.error('Lỗi Exception Toàn cục:', error)
        process.exit(1)
    }
}

backfillCourseEmbeddings()
