import { prisma } from '../config/database.config.js'
import { Prisma } from '@prisma/client'
import embeddingService from './embedding.service.js'
import logger from '../config/logger.config.js'
import config from '../config/app.config.js'
import redisCacheService from './redis-cache.service.js'

class VectorSearchService {
    /**
     * Search courses using vector similarity
     * @param {string} query - User query
     * @param {Object} options - Search options
     * @returns {Promise<Array>} Similar courses with similarity scores
     */
    async searchCoursesByVector(query, options = {}) {
        const {
            limit = 20,
            threshold = config.RAG_SIMILARITY_THRESHOLD || 0.7, // Minimum similarity score (0-1)
            status = 'PUBLISHED', // Use uppercase to match database values
            filters = {}, // Dynamic filters injected from Router
        } = options

        try {
            // ✅ THÊM: Try to get cached embedding first (performance optimization)
            let queryEmbedding =
                await redisCacheService.getCachedQueryEmbedding(query)

            if (!queryEmbedding) {
                // 1. Generate embedding for query if not cached
                queryEmbedding = await embeddingService.generateEmbedding(query)
                // Cache it for future use
                await redisCacheService.cacheQueryEmbedding(
                    query,
                    queryEmbedding,
                )
            } else {
                logger.debug(
                    `Using cached embedding for query: "${query.substring(0, 50)}"`,
                )
            }

            const dimensions = embeddingService.getDimensions()

            // 2. Convert to PostgreSQL array format
            const embeddingString = `[${queryEmbedding.join(',')}]`

            // Build dynamic WHERE clauses for pre-filtering
            const conditions = [Prisma.sql`c.status = ${status}`]
            if (filters.level) {
                conditions.push(Prisma.sql`c.level = ${filters.level}`)
            }
            if (filters.categoryId) {
                conditions.push(
                    Prisma.sql`c.category_id = ${filters.categoryId}`,
                )
            }

            const finalWhere = Prisma.sql`${Prisma.join(conditions, ' AND ')}`

            // 3. Vector similarity search using cosine distance
            // Note: This requires pgvector extension to be installed
            // If embedding is TEXT (not vector type), this will fail and return empty array
            // <=> is cosine distance operator (lower = more similar)
            // 1 - (embedding <=> query) gives similarity score (higher = more similar)
            // Note: Don't select embedding column (vector type) as Prisma can't deserialize it
            const courses = await prisma.$queryRaw`
                SELECT 
                    c.id,
                    c.title,
                    c.slug,
                    c.description,
                    c.short_description as "shortDescription",
                    c.thumbnail_url as "thumbnailUrl",
                    c.video_preview_url as "videoPreviewUrl",
                    c.video_preview_duration as "videoPreviewDuration",
                    c.price,
                    c.discount_price as "discountPrice",
                    c.instructor_id as "instructorId",
                    c.category_id as "categoryId",
                    c.level,
                    c.duration_hours as "durationHours",
                    c.total_lessons as "totalLessons",
                    c.language,
                    c.requirements,
                    c.what_you_learn as "whatYouLearn",
                    c.course_objectives as "courseObjectives",
                    c.target_audience as "targetAudience",
                    c.status,
                    c.is_featured as "isFeatured",
                    c.rating_avg as "ratingAvg",
                    c.rating_count as "ratingCount",
                    c.enrolled_count as "enrolledCount",
                    c.views_count as "viewsCount",
                    c.completion_rate as "completionRate",
                    c.published_at as "publishedAt",
                    c.created_at as "createdAt",
                    c.updated_at as "updatedAt",
                    1 - (c.embedding::vector <=> ${embeddingString}::vector) as similarity
                FROM courses c
                WHERE 
                    ${finalWhere}
                    AND c.embedding IS NOT NULL
                    AND (1 - (c.embedding::vector <=> ${embeddingString}::vector)) >= ${threshold}
                ORDER BY c.embedding::vector <=> ${embeddingString}::vector
                LIMIT ${limit}
            `

            logger.info(
                `Vector search: Found ${courses.length} courses for query: "${query.substring(0, 50)}" (threshold: ${threshold})`,
            )

            // Convert Decimal to Number and format results
            return courses.map((course) => ({
                ...course,
                similarity: parseFloat(course.similarity),
                // Ensure numeric fields are properly converted
                ratingAvg: course.ratingAvg ? parseFloat(course.ratingAvg) : 0,
                price: course.price ? parseFloat(course.price) : 0,
                discountPrice: course.discountPrice
                    ? parseFloat(course.discountPrice)
                    : null,
            }))
        } catch (error) {
            logger.error('Error in vector search:', error)
            // If pgvector extension not installed or embedding column missing, return empty
            if (
                error.message?.includes('vector') ||
                error.message?.includes('embedding') ||
                error.message?.includes('operator does not exist')
            ) {
                logger.warn(
                    'Vector search failed - pgvector may not be installed or embedding column missing',
                )
                return []
            }
            throw error
        }
    }

    /**
     * Hybrid search: Combine vector search + keyword search
     * @param {string} query - User query
     * @param {Object} options - Search options
     * @returns {Promise<Array>} Combined results with weighted scores
     */
    async hybridSearch(query, options = {}) {
        const {
            vectorWeight = config.RAG_VECTOR_WEIGHT || 0.6,
            keywordWeight = config.RAG_KEYWORD_WEIGHT || 0.15,
            limit = 20,
            filters = {},
        } = options

        try {
            // Import keyword search from knowledge-base service
            const knowledgeBaseService = (
                await import('./knowledge-base.service.js')
            ).default

            // Run both searches in parallel
            // ✅ TỐI ƯU: Tăng limit để có đủ courses sau khi combine (fix issue: hybrid chỉ tìm được 4 courses)
            const searchLimit = Math.max(limit * 3, 20) // Tăng từ 2x lên 3x để có đủ courses
            const [vectorResults, keywordResults] = await Promise.all([
                this.searchCoursesByVector(query, {
                    ...options,
                    limit: searchLimit,
                }), // Get more for ranking
                knowledgeBaseService.searchCoursesByQuery(query, {
                    published: false,
                    limit: searchLimit,
                    ...filters,
                }),
            ])

            if (vectorResults.length === 0 && keywordResults.length > 0) {
                logger.warn(
                    `[Hybrid Search Alert] Vector Search trả về 0 kết quả cho Query: "${query}". Hệ thống đã Fallback 100% sang Keyword Search. Vui lòng kiểm tra lại quá trình sinh Embeddings cho khóa học!`,
                )
            }

            // Hydrate vectorResults with courseTags and category for tagMatchBonus
            if (vectorResults.length > 0) {
                const vectorIds = vectorResults.map((c) => c.id)
                const enrichedCourses = await prisma.course.findMany({
                    where: { id: { in: vectorIds } },
                    include: {
                        courseTags: { include: { tag: true } },
                        category: true,
                    },
                })
                const enrichMap = new Map(enrichedCourses.map((c) => [c.id, c]))
                vectorResults.forEach((c) => {
                    const extra = enrichMap.get(c.id)
                    if (extra) {
                        c.courseTags = extra.courseTags
                        c.category = extra.category
                    }
                })
            }

            logger.debug(
                `Hybrid search: Vector=${vectorResults.length} results, Keyword=${keywordResults.length} results`,
            )

            // Combine and re-rank results
            // ✅ TỐI ƯU: Tăng limit khi combine để có đủ courses (fix issue: hybrid chỉ tìm được 4 courses)
            const combined = this._combineResults(
                vectorResults,
                keywordResults,
                vectorWeight,
                keywordWeight,
                Math.max(limit, 8), // Đảm bảo có ít nhất 8 courses để chọn top limit
                query,
            )

            return combined
        } catch (error) {
            logger.error('Error in hybrid search:', error)
            // Fallback to vector search only
            return await this.searchCoursesByVector(query, options)
        }
    }

    /**
     * Combine vector and keyword results with weighted scoring
     * @private
     */
    _combineResults(
        vectorResults,
        keywordResults,
        vectorWeight,
        keywordWeight,
        limit,
        query = '',
    ) {
        const courseMap = new Map()

        // Add vector results with normalized score
        const maxVectorScore = vectorResults.length > 0 ? 1.0 : 1.0
        vectorResults.forEach((course, index) => {
            // Use similarity score from vector search, normalized by position
            const positionPenalty = (index / vectorResults.length) * 0.1 // Small penalty for lower rank
            const score =
                (course.similarity || 1 - positionPenalty) * vectorWeight
            courseMap.set(course.id, {
                course,
                vectorScore: score,
                keywordScore: 0,
                vectorSimilarity: course.similarity || 0,
            })
        })

        // Add keyword results with normalized score
        keywordResults.forEach((course, index) => {
            const positionPenalty = (index / keywordResults.length) * 0.1
            const score = (1 - positionPenalty) * keywordWeight
            const existing = courseMap.get(course.id)
            if (existing) {
                existing.keywordScore = score
            } else {
                courseMap.set(course.id, {
                    course,
                    vectorScore: 0,
                    keywordScore: score,
                    vectorSimilarity: 0,
                })
            }
        })

        // Normalize query with synonyms
        let queryLower = (query || '').toLowerCase()
        const synonyms = {
            nodejs: 'node.js',
            reactjs: 'react js',
            nextjs: 'next.js',
            vuejs: 'vue.js',
            'dot net': '.net',
            dotnet: '.net',
            'c sharp': 'c#',
            csharp: 'c#',
            cpp: 'c++',
            'c plus plus': 'c++',
            ai: 'trí tuệ nhân tạo',
            ml: 'machine learning',
        }
        for (const [key, value] of Object.entries(synonyms)) {
            queryLower = queryLower.replace(
                new RegExp(`\\b${key}\\b`, 'g'),
                value,
            )
        }

        const queryWords = queryLower
            .split(/[^\p{L}\p{N}+#.-]+/u)
            .filter((w) => w.length > 2)

        // Calculate final score and sort
        const combined = Array.from(courseMap.values())
            .map((item) => {
                const course = item.course
                const ratingAvg = parseFloat(course.ratingAvg || 0)
                const enrolledCount = parseFloat(course.enrolledCount || 0)

                // Rating bonus: up to 0.15 for 5-star
                const ratingBonus = (ratingAvg / 5) * 0.15
                // Popularity bonus: up to 0.10 for 1000+ students
                const enrollBonus = Math.min(enrolledCount / 1000, 1) * 0.1

                // Tag/Title exact match bonus
                let tagMatchBonus = 0
                if (queryWords.length > 0) {
                    const tagNamesStr = (
                        course.courseTags
                            ?.map((ct) => ct.tag?.name)
                            .join(' ') || ''
                    ).toLowerCase()
                    const tagSlugsStr = (
                        course.courseTags
                            ?.map((ct) => ct.tag?.slug)
                            .join(' ') || ''
                    ).toLowerCase()
                    const catName = (course.category?.name || '').toLowerCase()
                    const catSlug = (course.category?.slug || '').toLowerCase()
                    const titleStr = (course.title || '').toLowerCase()

                    for (const word of queryWords) {
                        if (
                            tagNamesStr.includes(word) ||
                            tagSlugsStr.includes(word) ||
                            catName.includes(word) ||
                            catSlug.includes(word) ||
                            titleStr.includes(word)
                        ) {
                            tagMatchBonus = 0.8
                            break
                        }
                    }
                }

                return {
                    ...course,
                    finalScore:
                        item.vectorScore +
                        item.keywordScore +
                        ratingBonus +
                        enrollBonus +
                        tagMatchBonus,
                    vectorSimilarity: item.vectorSimilarity,
                }
            })
            .sort((a, b) => b.finalScore - a.finalScore)
            .slice(0, limit)

        logger.debug(
            `Hybrid search: Combined ${combined.length} results (top score: ${combined[0]?.finalScore?.toFixed(3)})`,
        )

        return combined
    }

    /**
     * Check if vector search is available
     * @returns {Promise<boolean>} True if pgvector is installed and embeddings exist
     */
    async isAvailable() {
        try {
            // Check if extension exists and embedding column exists
            const result = await prisma.$queryRaw`
                SELECT 
                    EXISTS(
                        SELECT 1 FROM pg_extension WHERE extname = 'vector'
                    ) as has_extension,
                    EXISTS(
                        SELECT 1 FROM information_schema.columns 
                        WHERE table_name = 'courses' AND column_name = 'embedding'
                    ) as has_column
            `
            const { has_extension, has_column } = result[0]
            return has_extension && has_column
        } catch (error) {
            logger.error('Error checking vector search availability:', error)
            return false
        }
    }
}

export default new VectorSearchService()
