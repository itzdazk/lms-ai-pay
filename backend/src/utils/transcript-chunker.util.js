// src/utils/transcript-chunker.util.js
import logger from '../config/logger.config.js'

class TranscriptChunker {
    /**
     * Chunk transcripts into semantic blocks
     * @param {Array} segments - Array of cleaned transcript segments
     * @param {Object} options - Chunking options
     * @returns {Array} Array of chunks
     */
    static chunk(segments, options = {}) {
        if (!segments || segments.length === 0) return []

        const {
            targetWords = 400, // Mục tiêu: 400 từ mỗi chunk (range 300-500)
            overlapWords = 50, // Mục tiêu: 50 từ overlap
        } = options

        try {
            const chunks = []
            let currentChunkSegments = []
            let currentWordCount = 0

            for (let i = 0; i < segments.length; i++) {
                const seg = segments[i]
                const wordsInSeg = seg.text
                    .split(/\s+/)
                    .filter((w) => w.length > 0).length

                currentChunkSegments.push(seg)
                currentWordCount += wordsInSeg

                // Nếu đạt mục tiêu từ, ta kết thúc chunk này (hoặc nếu là segment cuối cùng)
                if (
                    currentWordCount >= targetWords ||
                    i === segments.length - 1
                ) {
                    chunks.push(
                        this._buildChunk(
                            currentChunkSegments,
                            chunks.length + 1,
                        ),
                    )

                    if (i < segments.length - 1) {
                        // Tính toán overlap cho chunk tiếp theo
                        // Đi lùi từ cuối chunk hiện tại để lấy đủ overlapWords
                        const overlapSegments = []
                        let overlapCount = 0

                        for (
                            let j = currentChunkSegments.length - 1;
                            j >= 0;
                            j--
                        ) {
                            const oSeg = currentChunkSegments[j]
                            const oSegWords = oSeg.text
                                .split(/\s+/)
                                .filter((w) => w.length > 0).length

                            overlapSegments.unshift(oSeg)
                            overlapCount += oSegWords

                            if (overlapCount >= overlapWords) {
                                break
                            }
                        }

                        // Setup cho chunk tiếp theo
                        currentChunkSegments = [...overlapSegments]
                        currentWordCount = overlapCount
                    }
                }
            }

            return chunks
        } catch (error) {
            logger.error('Error in TranscriptChunker.chunk:', error)
            // Trả về chunk cơ bản toàn bộ bài nếu có lỗi
            return [
                {
                    index: 1,
                    startTime:
                        segments[0]?.startTime || segments[0]?.start || 0,
                    endTime:
                        segments[segments.length - 1]?.endTime ||
                        segments[segments.length - 1]?.end ||
                        0,
                    text: segments.map((s) => s.text).join(' '),
                    wordCount: segments.reduce(
                        (sum, s) =>
                            sum +
                            s.text.split(/\s+/).filter((w) => w.length > 0)
                                .length,
                        0,
                    ),
                    segments: segments, // Optionally keep segments for detailed inspection
                },
            ]
        }
    }

    /**
     * Xây dựng một chunk block từ mảng các đoạn
     */
    static _buildChunk(segments, index) {
        if (!segments || segments.length === 0) return null

        const text = segments.map((s) => s.text).join(' ')

        return {
            index,
            startTime:
                segments[0].startTime !== undefined
                    ? segments[0].startTime
                    : segments[0].start || 0,
            endTime:
                segments[segments.length - 1].endTime !== undefined
                    ? segments[segments.length - 1].endTime
                    : segments[segments.length - 1].end || 0,
            text,
            wordCount: text.split(/\s+/).filter((w) => w.length > 0).length,
            // (Optional) có thể gỡ segments ra để giảm size JSON, nhưng giữ lại cũng tiện cho debug
            segments: segments,
        }
    }
}

export default TranscriptChunker
