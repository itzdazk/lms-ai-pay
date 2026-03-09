// backend/scripts/advanced-course-embeddings.js
import { PrismaClient } from '@prisma/client'
import { config } from 'dotenv'
import path from 'path'
import { fileURLToPath } from 'url'
import { dirname } from 'path'
import embeddingService from '../src/services/embedding.service.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// Load env vars
config({ path: path.join(__dirname, '../.env') })

const prisma = new PrismaClient()

async function resetAndRegenerateCourseEmbeddings() {
    console.log(
        '🚀 Bắt đầu quá trình nén và tái tạo Vector (Embedding) cho toàn bộ Khóa học',
    )

    try {
        // 1. Fetch tất cả các khóa học kèm theo Category và Tags
        const courses = await prisma.course.findMany({
            include: {
                category: true,
                courseTags: {
                    include: {
                        tag: true,
                    },
                },
                instructor: {
                    select: { fullName: true },
                },
            },
        })

        console.log(`📦 Đã lấy ${courses.length} khóa học. Bắt đầu xử lý...`)

        let successCount = 0
        let failCount = 0

        for (const course of courses) {
            try {
                // 2. Format TEXT tinh gọn theo công thức mới
                const categoryName =
                    course.category?.name || 'Không có danh mục'
                const tagNames =
                    course.courseTags.map((t) => t.tag.name).join(', ') ||
                    'Không có thẻ'
                const instructorName = course.instructor?.fullName || 'N/A'

                // Trích xuất metadata quan trọng
                const textToEmbed = `Course: ${course.title} | Category: ${categoryName} | Tags: ${tagNames} | Level: ${course.level || 'Mọi cấp độ'} | Target Audience: ${course.targetAudience || 'Mọi người'} | Instructor: ${instructorName} | Description: ${course.shortDescription || 'N/A'} | What you will learn: ${course.whatYouLearn || 'N/A'} | Course Objectives: ${course.courseObjectives || 'N/A'} | Requirements: ${course.requirements || 'N/A'}`

                // 3. Gọi model embedding (Ollama / OpenAI tùy config)
                console.log(
                    `\n⏳ Đang trích xuất: [${course.id}] ${course.title.substring(0, 30)}...`,
                )
                const embedding =
                    await embeddingService.generateEmbedding(textToEmbed)

                if (!embedding || embedding.length === 0) {
                    throw new Error('Dữ liệu Vector trả về rỗng')
                }

                const embeddingString = `[${embedding.join(',')}]`

                // 4. Update thông qua Prisma Raw SQL (bắt buộc dùng raw)
                await prisma.$executeRawUnsafe(
                    `UPDATE courses SET embedding = $1::vector, embedding_model = $2, embedding_updated_at = NOW() WHERE id = $3`,
                    embeddingString,
                    embeddingService.getProvider() || 'default',
                    course.id,
                )

                console.log(`✅ Thành công: ${course.id}`)
                successCount++
            } catch (err) {
                console.error(
                    `❌ Thất bại ở khóa học ${course.id}:`,
                    err.message,
                )
                failCount++
            }
        }

        console.log('\n================================')
        console.log('🎉 QUÁ TRÌNH HOÀN TẤT 🎉')
        console.log(`✅ Thành công: ${successCount}`)
        console.log(`❌ Thất bại: ${failCount}`)
        console.log('================================')
    } catch (error) {
        console.error('Lỗi nghiêm trọng:', error)
    } finally {
        await prisma.$disconnect()
    }
}

resetAndRegenerateCourseEmbeddings()
