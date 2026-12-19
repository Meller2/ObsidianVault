package net.aliasvault.app.gdrive

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Decoded binary frame returned by [GDriveBinaryFrame.decode].
 *
 * @property header Parsed UTF-8 JSON frame header.
 * @property data Concatenated raw binary payload bytes following the JSON header.
 */
class DecodedGDriveFrame(
    val header: JSONObject,
    val data: ByteArray,
)

/**
 * Binary frame codec matching `core/rust/src/vault_sync/frame.rs` and `core/client/src/storage/gdrive/BinaryFrame.ts`.
 *
 * Frame layout: `[4-byte big-endian uint32 headerLen][UTF-8 JSON header][concatenated raw ciphertext parts]`.
 */
object GDriveBinaryFrame {
    private const val HEADER_LENGTH_BYTES = 4

    /**
     * Encode a JSON header and ordered raw byte parts into a single binary frame.
     */
    fun encode(header: JSONObject, parts: List<ByteArray>): ByteArray {
        val headerBytes = header.toString().toByteArray(Charsets.UTF_8)
        val totalPartsSize = parts.sumOf { it.size }
        val output = ByteArrayOutputStream(HEADER_LENGTH_BYTES + headerBytes.size + totalPartsSize)

        val lenBytes = ByteBuffer.allocate(HEADER_LENGTH_BYTES)
            .order(ByteOrder.BIG_ENDIAN)
            .putInt(headerBytes.size)
            .array()
        output.write(lenBytes)
        output.write(headerBytes)
        for (part in parts) {
            output.write(part)
        }
        return output.toByteArray()
    }

    /**
     * Decode a binary frame into its parsed JSON header and trailing raw payload bytes.
     */
    fun decode(frame: ByteArray): DecodedGDriveFrame {
        require(frame.size >= HEADER_LENGTH_BYTES) {
            "Invalid binary frame: missing 4-byte header length"
        }

        val headerLength = ByteBuffer.wrap(frame, 0, HEADER_LENGTH_BYTES)
            .order(ByteOrder.BIG_ENDIAN)
            .int
        require(headerLength >= 0) {
            "Invalid binary frame: negative header length $headerLength"
        }

        val headerEnd = HEADER_LENGTH_BYTES + headerLength
        require(headerEnd <= frame.size) {
            "Invalid binary frame: header length $headerLength exceeds frame size ${frame.size}"
        }

        val headerJson = String(frame, HEADER_LENGTH_BYTES, headerLength, Charsets.UTF_8)
        val data = frame.copyOfRange(headerEnd, frame.size)
        return DecodedGDriveFrame(JSONObject(headerJson), data)
    }

    /**
     * Extract a bounds-checked byte slice for one frame part from [data].
     */
    fun extractSlice(data: ByteArray, offset: Int, size: Int): ByteArray {
        require(offset >= 0 && size >= 0) {
            "Invalid frame part location: offset=$offset, size=$size"
        }
        val end = offset + size
        require(end <= data.size) {
            "Frame part out of bounds: offset=$offset, size=$size, dataLength=${data.size}"
        }
        return data.copyOfRange(offset, end)
    }
}
