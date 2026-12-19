package net.aliasvault.app.gdrive

import org.json.JSONArray
import org.json.JSONObject
import org.junit.jupiter.api.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull

/**
 * JVM unit tests verifying cross-platform binary frame compatibility and Google Drive backend semantics.
 */
class GDriveVaultBackendTest {
    @Test
    fun binaryFrameRoundTripsMultiplePartsAndUtf8() {
        val partA = byteArrayOf(1, 2, 3, 4)
        val partB = byteArrayOf(127, 0, -1)
        val header = JSONObject()
            .put("title", "Сейф паролей")
            .put(
                "parts",
                JSONArray()
                    .put(JSONObject().put("offset", 0).put("size", partA.size))
                    .put(JSONObject().put("offset", partA.size).put("size", partB.size)),
            )

        val encoded = GDriveBinaryFrame.encode(header, listOf(partA, partB))
        val decoded = GDriveBinaryFrame.decode(encoded)

        assertEquals("Сейф паролей", decoded.header.getString("title"))
        val p0 = decoded.header.getJSONArray("parts").getJSONObject(0)
        val p1 = decoded.header.getJSONArray("parts").getJSONObject(1)
        assertContentEquals(partA, GDriveBinaryFrame.extractSlice(decoded.data, p0.getInt("offset"), p0.getInt("size")))
        assertContentEquals(partB, GDriveBinaryFrame.extractSlice(decoded.data, p1.getInt("offset"), p1.getInt("size")))
    }

    @Test
    fun binaryFrameRejectsTruncatedAndOutOfBoundsInputs() {
        assertFailsWith<IllegalArgumentException> {
            GDriveBinaryFrame.decode(byteArrayOf(0, 1))
        }
        assertFailsWith<IllegalArgumentException> {
            GDriveBinaryFrame.decode(byteArrayOf(0, 0, 0, 20, 123, 125))
        }
        assertFailsWith<IllegalArgumentException> {
            GDriveBinaryFrame.extractSlice(byteArrayOf(1, 2), 1, 5)
        }
    }

    @Test
    fun vaultPushPullAndOptimisticConcurrencyWork() {
        val store = InMemoryGDriveFileStore()
        val backend = GDriveVaultBackend(store = store, base64Encoder = { "" })
        val manifestId = "11111111-1111-4111-8111-111111111111"

        val account = JSONObject()
            .put("schemaVersion", 1)
            .put("personalManifestId", manifestId)
            .put("username", "alice@gmail.com")
            .put("salt", "SALT123")
            .put("encryptionType", "Argon2IdHkdf")
            .put("encryptionSettings", "{}")
            .put(
                "vaultKey",
                JSONObject()
                    .put("type", "password")
                    .put("algorithm", "aes256-gcm")
                    .put("keyVersion", 1)
                    .put("encryptedAccountKey", "enc-ak")
                    .put("encryptedVek", "enc-vek"),
            )

        assertEquals(200, backend.handleRequest("PUT", "gdrive/account", account.toString(), null, false).statusCode)

        val status = JSONObject(backend.handleRequest("GET", "status", null, null, false).body)
        assertEquals(true, status.getBoolean("clientVersionSupported"))
        assertEquals(0, status.getJSONArray("manifestRevisions").getJSONObject(0).getInt("revision"))

        val cipherBytes = "encrypted-manifest-v1".toByteArray(Charsets.UTF_8)
        val writeHeader = JSONObject()
            .put("username", "alice@gmail.com")
            .put(
                "manifests",
                JSONArray().put(
                    JSONObject()
                        .put("manifestId", manifestId)
                        .put("offset", 0)
                        .put("size", cipherBytes.size)
                        .put("manifestCiphertextHash", "hash-1")
                        .put("currentRevision", 0)
                        .put("blobReferences", JSONArray()),
                ),
            )
            .put("buckets", JSONArray())

        val writeFrame = GDriveBinaryFrame.encode(writeHeader, listOf(cipherBytes))
        val writeRes = JSONObject(backend.handleRequest("POST", "vault", null, writeFrame, false).body)
        assertEquals("ok", writeRes.getString("status"))
        assertEquals(1, writeRes.getJSONArray("manifestRevisions").getJSONObject(0).getInt("revision"))

        // Second write claiming stale revision 0 must report outdated.
        val staleRes = JSONObject(backend.handleRequest("POST", "vault", null, writeFrame, false).body)
        assertEquals("outdated", staleRes.getString("status"))

        // Pulling vault returns exact uploaded ciphertext in binary frame.
        val getVault = backend.handleRequest("GET", "vault", null, null, rawBinaryResponse = true)
        assertEquals(200, getVault.statusCode)
        assertNotNull(getVault.bodyBytes)
        val decodedVault = GDriveBinaryFrame.decode(getVault.bodyBytes!!)
        val m0 = decodedVault.header.getJSONArray("manifests").getJSONObject(0)
        assertEquals(1, m0.getInt("revision"))
        assertContentEquals(cipherBytes, GDriveBinaryFrame.extractSlice(decodedVault.data, m0.getInt("offset"), m0.getInt("size")))
    }

    @Test
    fun blobUploadMissingAndDownloadRoundTrip() {
        val store = InMemoryGDriveFileStore()
        val backend = GDriveVaultBackend(store = store, base64Encoder = { "" })
        val manifestId = "22222222-2222-4222-8222-222222222222"
        val blobBytes = "cipher-blob-bytes".toByteArray(Charsets.UTF_8)

        val uploadFrame = GDriveBinaryFrame.encode(
            JSONObject()
                .put("manifestId", manifestId)
                .put("overwrite", false)
                .put(
                    "blobs",
                    JSONArray().put(
                        JSONObject()
                            .put("hash", "deadbeef")
                            .put("category", "attachment")
                            .put("encryptedBlobKey", "wrapped-key")
                            .put("offset", 0)
                            .put("size", blobBytes.size),
                    ),
                ),
            listOf(blobBytes),
        )

        val uploadRes = JSONObject(backend.handleRequest("POST", "vault/blobs", null, uploadFrame, false).body)
        assertEquals(1, uploadRes.getInt("acceptedCount"))

        val missingRes = JSONObject(
            backend.handleRequest(
                "POST",
                "vault/blobs/missing",
                JSONObject().put("manifestId", manifestId).put("hashes", JSONArray().put("deadbeef").put("absent")).toString(),
                null,
                false,
            ).body,
        )
        assertEquals(1, missingRes.getJSONArray("missing").length())
        assertEquals("absent", missingRes.getJSONArray("missing").getString(0))

        val dlRes = backend.handleRequest(
            "POST",
            "vault/blobs/download",
            JSONObject().put("manifestId", manifestId).put("hashes", JSONArray().put("deadbeef")).toString(),
            null,
            rawBinaryResponse = true,
        )
        assertNotNull(dlRes.bodyBytes)
        val decoded = GDriveBinaryFrame.decode(dlRes.bodyBytes!!)
        val b0 = decoded.header.getJSONArray("blobs").getJSONObject(0)
        assertEquals("wrapped-key", b0.getString("encryptedBlobKey"))
        assertContentEquals(blobBytes, GDriveBinaryFrame.extractSlice(decoded.data, b0.getInt("offset"), b0.getInt("size")))
    }
}
