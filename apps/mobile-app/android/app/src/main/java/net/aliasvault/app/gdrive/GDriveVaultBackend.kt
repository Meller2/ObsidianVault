package net.aliasvault.app.gdrive

import net.aliasvault.app.webapi.WebApiResponse
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Serverless AliasVault v2 virtual backend backed by Google Drive `appDataFolder`.
 *
 * Mirrors `core/client/src/storage/gdrive/GDriveVaultBackend.ts` byte-for-byte so Web, Gecko/Chromium extensions,
 * and Android share the exact same encrypted vault container and merge semantics.
 */
class GDriveVaultBackend(
    private val store: IGDriveFileStore,
    private val authStore: GDriveAuthConfigStore? = null,
    private val base64Encoder: (ByteArray) -> String = { bytes ->
        android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    },
) {
    companion object {
        /** Sentinel API URL indicating the vault is backed by Google Drive `appDataFolder`. */
        const val GDRIVE_API_URL = "gdrive://appDataFolder"
        private const val SCHEMA_VERSION = 1
        private const val VIRTUAL_SERVER_VERSION = "0.33.0"
        private const val ACCOUNT_FILE = "av_account.json"
        private const val VAULT_STATE_FILE = "av_vault_state.json"
        private const val FILE_PREFIX = "av_"

        private const val STATUS_OK = 200
        private const val STATUS_NOT_FOUND = 404

        private fun manifestBlobFileName(manifestId: String): String = "av_manifest_$manifestId.bin"

        private fun bucketBlobFileName(manifestId: String, category: String): String = "av_bucket_${manifestId}_$category.bin"

        private fun attachmentBlobFileName(manifestId: String, hash: String): String = "av_blob_${manifestId}_$hash.avb"

        private fun bucketStateKey(manifestId: String, category: String): String = "$manifestId:$category"
    }

    /**
     * Route an AliasVault v2 or local `gdrive/` control request against Google Drive `appDataFolder`.
     */
    fun handleRequest(
        method: String,
        endpoint: String,
        body: String?,
        bodyBytes: ByteArray?,
        rawBinaryResponse: Boolean,
    ): WebApiResponse {
        val verb = method.uppercase()
        val route = normalizeRoute(endpoint)

        return when {
            verb == "GET" && route == "status" -> handleGetStatus()
            verb == "GET" && route == "vault" -> handleGetVault(rawBinaryResponse)
            verb == "POST" && route == "vault" -> handlePostVault(bodyBytes ?: ByteArray(0))
            verb == "POST" && route == "vault/blobs" -> handleUploadBlobs(bodyBytes ?: ByteArray(0))
            verb == "POST" && route == "vault/blobs/missing" -> handleMissingBlobs(parseJson(body, bodyBytes))
            verb == "POST" && route == "vault/blobs/download" -> handleDownloadBlobs(parseJson(body, bodyBytes), rawBinaryResponse)
            verb == "GET" && (route == "vaultkey/password" || route == "unlockmethod/password") -> handleGetVaultKeyPassword()
            verb == "GET" && route == "public/status" -> jsonResponse(
                STATUS_OK,
                JSONObject()
                    .put("publicRegistrationEnabled", true)
                    .put("version", VIRTUAL_SERVER_VERSION),
            )
            verb == "POST" && (route == "auth/revoke" || route == "auth/revoke-token") -> jsonResponse(STATUS_OK, JSONObject())
            verb == "GET" && route == "security/authlogs" -> jsonResponse(STATUS_OK, JSONObject().put("authLogs", JSONArray()))
            verb == "GET" && route == "security/sessions" -> jsonResponse(STATUS_OK, JSONObject().put("sessions", JSONArray()))
            verb == "POST" && route == "vault/reset" -> handleResetVault()
            verb == "POST" && route == "gdrive/oauth-config" -> handleSaveOAuthConfig(parseJson(body, bodyBytes))
            verb == "GET" && route == "gdrive/oauth-config" -> handleGetOAuthConfig()
            verb == "GET" && route == "gdrive/account" -> handleGetAccount()
            verb == "PUT" && route == "gdrive/account" -> handlePutAccount(parseJson(body, bodyBytes))
            else -> jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "NOT_FOUND").put("statusCode", STATUS_NOT_FOUND))
        }
    }

    private fun handleGetStatus(): WebApiResponse {
        val account = store.downloadJson(ACCOUNT_FILE)
            ?: return jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "ACCOUNT_NOT_FOUND"))
        val personalManifestId = account.getString("personalManifestId")
        val state = loadOrInitState(personalManifestId)
        val manifestsObj = state.getJSONObject("manifests")
        val bucketsObj = state.getJSONObject("buckets")

        val manifestRevisions = JSONArray()
        for (id in manifestsObj.keys()) {
            val m = manifestsObj.getJSONObject(id)
            manifestRevisions.put(
                JSONObject()
                    .put("manifestId", m.getString("manifestId"))
                    .put("revision", m.getInt("revision"))
                    .put("keyVersion", m.optInt("keyVersion", 1)),
            )
        }

        val bucketRevisions = JSONArray()
        for (key in bucketsObj.keys()) {
            val b = bucketsObj.getJSONObject(key)
            bucketRevisions.put(
                JSONObject()
                    .put("manifestId", b.getString("manifestId"))
                    .put("category", b.getString("category"))
                    .put("revision", b.getInt("revision")),
            )
        }

        val emailDomains = JSONObject()
            .put("privateEmailDomainList", JSONArray())
            .put("hiddenPrivateEmailDomainList", JSONArray())
            .put("publicEmailDomainList", JSONArray())

        return jsonResponse(
            STATUS_OK,
            JSONObject()
                .put("clientVersionSupported", true)
                .put("serverVersion", VIRTUAL_SERVER_VERSION)
                .put("personalManifestId", personalManifestId)
                .put("srpSalt", account.optString("salt", ""))
                .put("manifestRevisions", manifestRevisions)
                .put("bucketRevisions", bucketRevisions)
                .put("capabilities", JSONObject())
                .put("emailDomains", emailDomains),
        )
    }

    private fun handleGetVault(rawBinaryResponse: Boolean): WebApiResponse {
        val account = store.downloadJson(ACCOUNT_FILE)
            ?: return jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "ACCOUNT_NOT_FOUND"))
        val personalManifestId = account.getString("personalManifestId")
        val state = loadOrInitState(personalManifestId)
        val manifestsObj = state.getJSONObject("manifests")
        val bucketsObj = state.getJSONObject("buckets")

        val parts = mutableListOf<ByteArray>()
        var cursor = 0

        val manifestsHeader = JSONArray()
        for (id in manifestsObj.keys()) {
            val m = manifestsObj.getJSONObject(id)
            val blobFileName = m.optString("blobFileName", "").takeIf { it.isNotEmpty() && it != "null" }
            val bytes = blobFileName?.let { store.downloadBytes(it) } ?: ByteArray(0)
            manifestsHeader.put(
                JSONObject()
                    .put("manifestId", m.getString("manifestId"))
                    .put("offset", cursor)
                    .put("size", bytes.size)
                    .put("ciphertextHash", if (m.isNull("ciphertextHash")) JSONObject.NULL else m.optString("ciphertextHash"))
                    .put("revision", m.getInt("revision"))
                    .put("blobReferences", m.optJSONArray("blobReferences") ?: JSONArray())
                    .put("canAdminister", m.optBoolean("canAdminister", true))
                    .put("keyType", m.optString("keyType", "account-key"))
                    .put("keyVersion", m.optInt("keyVersion", 1)),
            )
            parts.add(bytes)
            cursor += bytes.size
        }

        val bucketsHeader = JSONArray()
        for (key in bucketsObj.keys()) {
            val b = bucketsObj.getJSONObject(key)
            val bytes = store.downloadBytes(b.getString("blobFileName")) ?: ByteArray(0)
            bucketsHeader.put(
                JSONObject()
                    .put("manifestId", b.getString("manifestId"))
                    .put("category", b.getString("category"))
                    .put("offset", cursor)
                    .put("size", bytes.size)
                    .put("ciphertextHash", b.optString("ciphertextHash", ""))
                    .put("revision", b.getInt("revision")),
            )
            parts.add(bytes)
            cursor += bytes.size
        }

        val header = JSONObject()
            .put("storageFormat", "manifest")
            .put("personalManifestId", personalManifestId)
            .put("manifests", manifestsHeader)
            .put("buckets", bucketsHeader)
        val frame = GDriveBinaryFrame.encode(header, parts)

        return if (rawBinaryResponse) {
            WebApiResponse(STATUS_OK, "", emptyMap(), frame)
        } else {
            WebApiResponse(STATUS_OK, base64Encoder(frame), emptyMap(), null)
        }
    }

    private fun handlePostVault(frameBytes: ByteArray): WebApiResponse {
        val account = store.downloadJson(ACCOUNT_FILE)
            ?: return jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "ACCOUNT_NOT_FOUND"))
        val personalManifestId = account.getString("personalManifestId")
        val decoded = GDriveBinaryFrame.decode(frameBytes)
        val manifests = decoded.header.optJSONArray("manifests") ?: JSONArray()
        val buckets = decoded.header.optJSONArray("buckets") ?: JSONArray()
        val state = loadOrInitState(personalManifestId)
        val stateManifests = state.getJSONObject("manifests")
        val stateBuckets = state.getJSONObject("buckets")

        // Reject unknown manifest IDs atomically.
        for (i in 0 until manifests.length()) {
            val id = manifests.getJSONObject(i).getString("manifestId")
            if (!stateManifests.has(id)) {
                return jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "SHARED_MANIFEST_NOT_FOUND").put("statusCode", STATUS_NOT_FOUND))
            }
        }
        for (i in 0 until buckets.length()) {
            val id = buckets.getJSONObject(i).getString("manifestId")
            if (!stateManifests.has(id)) {
                return jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "SHARED_MANIFEST_NOT_FOUND").put("statusCode", STATUS_NOT_FOUND))
            }
        }

        // Optimistic concurrency check.
        var stale = false
        for (i in 0 until manifests.length()) {
            val w = manifests.getJSONObject(i)
            val currentRev = stateManifests.getJSONObject(w.getString("manifestId")).getInt("revision")
            if (currentRev != w.getInt("currentRevision")) {
                stale = true
                break
            }
        }
        if (!stale) {
            for (i in 0 until buckets.length()) {
                val w = buckets.getJSONObject(i)
                val key = bucketStateKey(w.getString("manifestId"), w.getString("category"))
                val currentRev = stateBuckets.optJSONObject(key)?.getInt("revision") ?: 0
                if (currentRev != w.getInt("currentRevision")) {
                    stale = true
                    break
                }
            }
        }

        if (stale) {
            return buildOutdatedResponse(stateManifests, stateBuckets)
        }

        // Verify referenced blobs exist before advancing revisions.
        val blobSizes = checkReferencedBlobs(manifests)
            ?: return missingBlobsWriteResponse(manifests)

        val updatedManifestRevs = JSONArray()
        for (i in 0 until manifests.length()) {
            val w = manifests.getJSONObject(i)
            val manifestId = w.getString("manifestId")
            val bytes = GDriveBinaryFrame.extractSlice(decoded.data, w.getInt("offset"), w.getInt("size"))
            val fileName = manifestBlobFileName(manifestId)
            store.uploadBytes(fileName, bytes)

            val prev = stateManifests.getJSONObject(manifestId)
            val nextRev = prev.getInt("revision") + 1
            val refsOut = JSONArray()
            val refsIn = w.optJSONArray("blobReferences") ?: JSONArray()
            for (j in 0 until refsIn.length()) {
                val r = refsIn.getJSONObject(j)
                val hash = r.getString("hash")
                val blobFile = attachmentBlobFileName(manifestId, hash)
                refsOut.put(
                    JSONObject()
                        .put("hash", hash)
                        .put("category", r.getString("category"))
                        .put("sizeBytes", blobSizes[blobFile] ?: 0),
                )
            }

            stateManifests.put(
                manifestId,
                JSONObject()
                    .put("manifestId", manifestId)
                    .put("revision", nextRev)
                    .put("ciphertextHash", w.getString("manifestCiphertextHash"))
                    .put("blobFileName", fileName)
                    .put("blobReferences", refsOut)
                    .put("canAdminister", prev.optBoolean("canAdminister", true))
                    .put("keyType", prev.optString("keyType", "account-key"))
                    .put("keyVersion", prev.optInt("keyVersion", 1)),
            )
            updatedManifestRevs.put(JSONObject().put("manifestId", manifestId).put("revision", nextRev))
        }

        val updatedBucketRevs = JSONArray()
        for (i in 0 until buckets.length()) {
            val w = buckets.getJSONObject(i)
            val manifestId = w.getString("manifestId")
            val category = w.getString("category")
            val bytes = GDriveBinaryFrame.extractSlice(decoded.data, w.getInt("offset"), w.getInt("size"))
            val fileName = bucketBlobFileName(manifestId, category)
            store.uploadBytes(fileName, bytes)

            val key = bucketStateKey(manifestId, category)
            val nextRev = (stateBuckets.optJSONObject(key)?.getInt("revision") ?: 0) + 1
            stateBuckets.put(
                key,
                JSONObject()
                    .put("manifestId", manifestId)
                    .put("category", category)
                    .put("revision", nextRev)
                    .put("ciphertextHash", w.getString("ciphertextHash"))
                    .put("blobFileName", fileName),
            )
            updatedBucketRevs.put(
                JSONObject()
                    .put("manifestId", manifestId)
                    .put("category", category)
                    .put("revision", nextRev),
            )
        }

        state.put("updatedAt", nowIso())
        store.uploadJson(VAULT_STATE_FILE, state)

        return jsonResponse(
            STATUS_OK,
            JSONObject()
                .put("status", "ok")
                .put("manifestRevisions", updatedManifestRevs)
                .put("bucketRevisions", updatedBucketRevs)
                .put("missingBlobHashes", JSONArray()),
        )
    }

    private fun checkReferencedBlobs(manifests: JSONArray): Map<String, Int>? {
        val needed = mutableListOf<String>()
        for (i in 0 until manifests.length()) {
            val w = manifests.getJSONObject(i)
            val manifestId = w.getString("manifestId")
            val refs = w.optJSONArray("blobReferences") ?: continue
            for (j in 0 until refs.length()) {
                needed.add(attachmentBlobFileName(manifestId, refs.getJSONObject(j).getString("hash")))
            }
        }
        if (needed.isEmpty()) {
            return emptyMap()
        }
        val existing = store.listFiles("av_blob_").map { it.name }.toSet()
        val sizes = mutableMapOf<String, Int>()
        for (fileName in needed) {
            if (fileName !in existing) {
                return null
            }
            if (fileName !in sizes) {
                sizes[fileName] = store.downloadBytes(fileName)?.size ?: 0
            }
        }
        return sizes
    }

    private fun missingBlobsWriteResponse(manifests: JSONArray): WebApiResponse {
        val existing = store.listFiles("av_blob_").map { it.name }.toSet()
        val missing = JSONArray()
        for (i in 0 until manifests.length()) {
            val w = manifests.getJSONObject(i)
            val manifestId = w.getString("manifestId")
            val refs = w.optJSONArray("blobReferences") ?: continue
            for (j in 0 until refs.length()) {
                val hash = refs.getJSONObject(j).getString("hash")
                if (attachmentBlobFileName(manifestId, hash) !in existing) {
                    missing.put(hash)
                }
            }
        }
        return jsonResponse(
            STATUS_OK,
            JSONObject()
                .put("status", "ok")
                .put("manifestRevisions", JSONArray())
                .put("bucketRevisions", JSONArray())
                .put("missingBlobHashes", missing),
        )
    }

    private fun buildOutdatedResponse(stateManifests: JSONObject, stateBuckets: JSONObject): WebApiResponse {
        val mRevs = JSONArray()
        for (id in stateManifests.keys()) {
            val m = stateManifests.getJSONObject(id)
            mRevs.put(JSONObject().put("manifestId", m.getString("manifestId")).put("revision", m.getInt("revision")))
        }
        val bRevs = JSONArray()
        for (key in stateBuckets.keys()) {
            val b = stateBuckets.getJSONObject(key)
            bRevs.put(
                JSONObject()
                    .put("manifestId", b.getString("manifestId"))
                    .put("category", b.getString("category"))
                    .put("revision", b.getInt("revision")),
            )
        }
        return jsonResponse(
            STATUS_OK,
            JSONObject()
                .put("status", "outdated")
                .put("manifestRevisions", mRevs)
                .put("bucketRevisions", bRevs)
                .put("missingBlobHashes", JSONArray()),
        )
    }

    private fun handleUploadBlobs(frameBytes: ByteArray): WebApiResponse {
        val decoded = GDriveBinaryFrame.decode(frameBytes)
        val manifestId = decoded.header.getString("manifestId")
        val overwrite = decoded.header.optBoolean("overwrite", false)
        val blobs = decoded.header.optJSONArray("blobs") ?: JSONArray()
        val existing = store.listFiles("av_blob_${manifestId}_").map { it.name }.toMutableSet()

        var accepted = 0
        for (i in 0 until blobs.length()) {
            val blob = blobs.getJSONObject(i)
            val hash = blob.getString("hash")
            val fileName = attachmentBlobFileName(manifestId, hash)
            if (!overwrite && fileName in existing) {
                continue
            }
            val cipher = GDriveBinaryFrame.extractSlice(decoded.data, blob.getInt("offset"), blob.getInt("size"))
            val blobHeader = JSONObject()
                .put("hash", hash)
                .put("category", blob.getString("category"))
                .put("encryptedBlobKey", blob.getString("encryptedBlobKey"))
            store.uploadBytes(fileName, GDriveBinaryFrame.encode(blobHeader, listOf(cipher)))
            existing.add(fileName)
            accepted++
        }
        return jsonResponse(STATUS_OK, JSONObject().put("acceptedCount", accepted))
    }

    private fun handleMissingBlobs(request: JSONObject): WebApiResponse {
        val manifestId = request.getString("manifestId")
        val existing = store.listFiles("av_blob_${manifestId}_").map { it.name }.toSet()
        val hashes = request.optJSONArray("hashes") ?: JSONArray()
        val missing = JSONArray()
        for (i in 0 until hashes.length()) {
            val hash = hashes.getString(i)
            if (attachmentBlobFileName(manifestId, hash) !in existing) {
                missing.put(hash)
            }
        }
        return jsonResponse(STATUS_OK, JSONObject().put("missing", missing))
    }

    private fun handleDownloadBlobs(request: JSONObject, rawBinaryResponse: Boolean): WebApiResponse {
        val manifestId = request.getString("manifestId")
        val hashes = request.optJSONArray("hashes") ?: JSONArray()
        val blobsHeader = JSONArray()
        val parts = mutableListOf<ByteArray>()
        var cursor = 0

        for (i in 0 until hashes.length()) {
            val hash = hashes.getString(i)
            val packed = store.downloadBytes(attachmentBlobFileName(manifestId, hash)) ?: continue
            val decoded = GDriveBinaryFrame.decode(packed)
            blobsHeader.put(
                JSONObject()
                    .put("hash", decoded.header.getString("hash"))
                    .put("category", decoded.header.getString("category"))
                    .put("encryptedBlobKey", decoded.header.getString("encryptedBlobKey"))
                    .put("offset", cursor)
                    .put("size", decoded.data.size),
            )
            parts.add(decoded.data)
            cursor += decoded.data.size
        }

        val frame = GDriveBinaryFrame.encode(JSONObject().put("blobs", blobsHeader), parts)
        return if (rawBinaryResponse) {
            WebApiResponse(STATUS_OK, "", emptyMap(), frame)
        } else {
            WebApiResponse(STATUS_OK, base64Encoder(frame), emptyMap(), null)
        }
    }

    private fun handleGetVaultKeyPassword(): WebApiResponse {
        val account = store.downloadJson(ACCOUNT_FILE)
            ?: return jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "ACCOUNT_NOT_FOUND"))
        return jsonResponse(STATUS_OK, JSONObject().put("vaultKey", account.getJSONObject("vaultKey")))
    }

    private fun handleResetVault(): WebApiResponse {
        val account = store.downloadJson(ACCOUNT_FILE)
            ?: return jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "ACCOUNT_NOT_FOUND"))
        val personalManifestId = account.getString("personalManifestId")
        val prevRev = store.downloadJson(VAULT_STATE_FILE)
            ?.optJSONObject("manifests")
            ?.optJSONObject(personalManifestId)
            ?.optInt("revision", 0) ?: 0

        store.listFiles(FILE_PREFIX)
            .map { it.name }
            .filter { it.startsWith("av_manifest_") || it.startsWith("av_bucket_") || it.startsWith("av_blob_") }
            .forEach { store.deleteFile(it) }

        store.uploadJson(VAULT_STATE_FILE, createEmptyState(personalManifestId, prevRev + 1))
        return jsonResponse(STATUS_OK, JSONObject())
    }

    private fun handleSaveOAuthConfig(payload: JSONObject): WebApiResponse {
        val config = authStore ?: return jsonResponse(STATUS_OK, JSONObject().put("saved", false))
        config.saveConfig(
            clientId = payload.optString("clientId", "").takeIf { it.isNotEmpty() },
            accessToken = payload.optString("accessToken", "").takeIf { it.isNotEmpty() },
            refreshToken = payload.optString("refreshToken", "").takeIf { it.isNotEmpty() },
            expiresAt = payload.optLong("expiresAt", 0L).takeIf { it > 0L },
            email = payload.optString("email", "").takeIf { it.isNotEmpty() },
        )
        return jsonResponse(STATUS_OK, JSONObject().put("saved", true))
    }

    private fun handleGetOAuthConfig(): WebApiResponse {
        val config = authStore ?: return jsonResponse(STATUS_OK, JSONObject())
        return jsonResponse(
            STATUS_OK,
            JSONObject()
                .put("clientId", config.getClientId())
                .put("email", config.getUserEmail() ?: JSONObject.NULL)
                .put("hasToken", config.getValidAccessToken() != null)
                .put("hasRefreshToken", !config.getRefreshToken().isNullOrBlank()),
        )
    }

    private fun handleGetAccount(): WebApiResponse {
        val account = store.downloadJson(ACCOUNT_FILE)
            ?: return jsonResponse(STATUS_NOT_FOUND, JSONObject().put("code", "ACCOUNT_NOT_FOUND"))
        return jsonResponse(STATUS_OK, account)
    }

    private fun handlePutAccount(account: JSONObject): WebApiResponse {
        val personalManifestId = account.getString("personalManifestId")
        store.uploadJson(ACCOUNT_FILE, account)
        if (store.downloadJson(VAULT_STATE_FILE) == null) {
            store.uploadJson(VAULT_STATE_FILE, createEmptyState(personalManifestId, 0))
        }
        return jsonResponse(STATUS_OK, JSONObject().put("saved", true))
    }

    private fun loadOrInitState(personalManifestId: String): JSONObject {
        store.downloadJson(VAULT_STATE_FILE)?.let { return it }
        val state = createEmptyState(personalManifestId, 0)
        store.uploadJson(VAULT_STATE_FILE, state)
        return state
    }

    private fun createEmptyState(personalManifestId: String, revision: Int): JSONObject {
        val personalManifest = JSONObject()
            .put("manifestId", personalManifestId)
            .put("revision", revision)
            .put("ciphertextHash", JSONObject.NULL)
            .put("blobFileName", JSONObject.NULL)
            .put("blobReferences", JSONArray())
            .put("canAdminister", true)
            .put("keyType", "account-key")
            .put("keyVersion", 1)

        return JSONObject()
            .put("schemaVersion", SCHEMA_VERSION)
            .put("personalManifestId", personalManifestId)
            .put("manifests", JSONObject().put(personalManifestId, personalManifest))
            .put("buckets", JSONObject())
            .put("updatedAt", nowIso())
    }

    private fun normalizeRoute(rawEndpoint: String): String {
        return rawEndpoint
            .substringBefore("?")
            .trim('/')
            .replace(Regex("^v\\d+/", RegexOption.IGNORE_CASE), "")
            .lowercase()
    }

    private fun parseJson(body: String?, bodyBytes: ByteArray?): JSONObject {
        if (!body.isNullOrBlank()) {
            return JSONObject(body)
        }
        if (bodyBytes != null && bodyBytes.isNotEmpty()) {
            return JSONObject(String(bodyBytes, Charsets.UTF_8))
        }
        return JSONObject()
    }

    private fun jsonResponse(status: Int, json: JSONObject): WebApiResponse {
        return WebApiResponse(
            statusCode = status,
            body = json.toString(),
            headers = mapOf("Content-Type" to "application/json"),
            bodyBytes = null,
        )
    }

    private fun nowIso(): String {
        val formatter = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        formatter.timeZone = TimeZone.getTimeZone("UTC")
        return formatter.format(Date())
    }
}
