// src/utils/transcript-cleaner.util.js
import logger from '../config/logger.config.js'

class TranscriptCleaner {
    /**
     * Dọn dẹp và chuẩn hóa transcripts
     * @param {Array} segments - Array of transcript segments (id, startTime, endTime, text)
     * @returns {Array} Cleaned segments
     */
    static clean(segments) {
        if (!segments || segments.length === 0) return []

        try {
            // Bước 1: Xóa filler words và chuẩn hóa khoảng trắng cho từng segment
            const normalizedSegments = segments
                .map((seg) => ({
                    ...seg,
                    text: this.removeFillerWords(seg.text),
                }))
                .filter((seg) => seg.text.length > 0)

            if (normalizedSegments.length === 0) return []

            // Bước 2: Nối các câu bị vỡ
            const mergedSegments = []
            let currentMerged = null

            for (let i = 0; i < normalizedSegments.length; i++) {
                const seg = normalizedSegments[i]

                if (!currentMerged) {
                    currentMerged = {
                        text: seg.text.trim(),
                        startTime:
                            seg.startTime !== undefined
                                ? seg.startTime
                                : seg.start,
                        endTime:
                            seg.endTime !== undefined ? seg.endTime : seg.end,
                    }
                    continue // Start a new merged segment
                }

                // Kiểm tra xem segment trước đó có kết thúc bằng dấu câu kết thúc câu không
                // Thêm một số ký tự kết thúc chung (., !, ?)
                const endsWithPunctuation = /[.!?]$/.test(currentMerged.text)

                // Nếu không kết thúc bằng dấu câu, hoặc câu quá ngắn, ta có xu hướng gộp tiếp
                // Hoặc nếu segment hiện tại bắt đầu bằng chữ thường (thường là nối tiếp câu)
                const isShort = currentMerged.text.split(' ').length < 30 // 30 từ là tương đối dài cho 1 câu nói

                if (!endsWithPunctuation && isShort) {
                    currentMerged.text = `${currentMerged.text} ${seg.text.trim()}`
                    currentMerged.endTime =
                        seg.endTime !== undefined ? seg.endTime : seg.end
                } else {
                    // Đã thành 1 câu hoàn chỉnh, hoặc không nên gộp
                    // Push the current merged segment
                    mergedSegments.push(currentMerged)
                    // Start a new merged segment with the current 'seg'
                    currentMerged = {
                        text: seg.text.trim(),
                        startTime:
                            seg.startTime !== undefined
                                ? seg.startTime
                                : seg.start,
                        endTime:
                            seg.endTime !== undefined ? seg.endTime : seg.end,
                    }
                }
            }

            if (currentMerged) {
                mergedSegments.push(currentMerged)
            }

            return mergedSegments
        } catch (error) {
            logger.error('Error in TranscriptCleaner.clean:', error)
            // Fallback trả về raw data nếu gặp lỗi
            return segments
        }
    }

    /**
     * Loại bỏ các từ đệm tiếng Việt phổ biến
     */
    static removeFillerWords(text) {
        if (!text) return ''

        // Danh sách các từ đệm, từ thừa (case insensitive, full word match)
        // Các từ đệm thường gặp trong văn nói
        const fillerWords = [
            'à',
            'ừm',
            'ờ',
            'ừ',
            'nhé',
            'nhá',
            'nha',
            'ha',
            'thế là',
            'kiểu như',
            'có nghĩa là',
            'như là',
            'nhỉ',
            'hả',
            'á',
            'đó mà',
            'bởi vì',
            'thực ra là',
            'cái kiểu',
            'thì là mà',
            'uhm',
            'ohm',
            'ah',
            'um',
            'đó',
        ]

        let result = text

        // 1. Remove specific filler patterns
        fillerWords.forEach((word) => {
            // Check word boundary with unicode support roughly
            // Loại bỏ từ đệm nếu nó đứng độc lập (không nằm trong từ khác)
            // Cần thận trọng để không xóa nhầm chữ "à" trong "nàng à" (mặc dù à là từ đệm, xóa đi đôi khi mất tự nhiên nhưng ở đây chấp nhận)
            const regex = new RegExp(`(^|\\s)${word}(?=\\s|[.,!?]|$)`, 'gi')
            result = result.replace(regex, '$1')
        })

        // 2. Remove filler sounds (e.g. repeated letters like 'ừm...')
        result = result.replace(/\b(à+|ừm+|ờ+|ừ+)[.?!,]*\b/gi, ' ')

        // 3. Normalize whitespace and punctuation
        result = result
            .replace(/\s+/g, ' ') // Multiple spaces to single
            .replace(/\s+([.,!?])/g, '$1') // Remove space before punctuation
            .trim()

        // Capitalize first letter if it starts with a letter
        if (result.length > 0) {
            result = result.charAt(0).toUpperCase() + result.slice(1)
        }

        return result
    }
}

export default TranscriptCleaner
