package net.aliasvault.app.gdrive

import android.content.Context
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Thrown when Google Drive requests require interactive OAuth re-authentication.
 */
class GDriveAuthException(message: String) : Exception(message)

/**
 * Lightweight descriptor for a file inside Google Drive `appDataFolder`.
 *
 * @property id Google Drive file ID.
 * @property name File name within `appDataFolder`.
 * @property modifiedTime Last modified timestamp reported by Google Drive.
 */
data class GDriveFileEntry(
    val id: String,
    val name: String,
    val modifiedTime: String = "",
)

/**
 * Minimal file-store contract backing [GDriveVaultBackend].
 */
interface IGDriveFileStore {
    /** List files in `appDataFolder`, optionally filtered by filename prefix. */
    fun listFiles(namePrefix: String? = null): List<GDriveFileEntry>

    /** Download and parse a JSON file by exact name, or null when absent. */
    fun downloadJson(name: String): JSONObject?

    /** Download raw bytes by exact name, or null when absent. */
    fun downloadBytes(name: String): ByteArray?

    /** Upload (create or overwrite) a JSON file in `appDataFolder`. */
    fun uploadJson(name: String, json: JSONObject)

    /** Upload (create or overwrite) raw bytes in `appDataFolder`. */
    fun uploadBytes(name: String, bytes: ByteArray)

    /** Delete a file by exact name if present. */
    fun deleteFile(name: String)

    /** Evict cached file IDs. */
    fun clearCache()
}

/**
 * Persists Google OAuth configuration and tokens in `SharedPreferences("aliasvault")`.
 */
class GDriveAuthConfigStore(context: Context) {
    companion object {
        private const val PREFS_NAME = "aliasvault"
        private const val KEY_CLIENT_ID = "gdriveClientId"
        private const val KEY_ACCESS_TOKEN = "gdriveAccessToken"
        private const val KEY_REFRESH_TOKEN = "gdriveRefreshToken"
        private const val KEY_TOKEN_EXPIRY = "gdriveTokenExpiry"
        private const val KEY_USER_EMAIL = "gdriveUserEmail"
        private const val EXPIRY_SKEW_MS = 60_000L
    }

    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /** Save updated Google OAuth settings; empty clientId leaves the previous clientId intact when omitted. */
    fun saveConfig(
        clientId: String?,
        accessToken: String?,
        refreshToken: String?,
        expiresAt: Long?,
        email: String?,
    ) {
        val editor = prefs.edit()
        if (!clientId.isNullOrBlank()) {
            editor.putString(KEY_CLIENT_ID, clientId.trim())
        }
        if (!accessToken.isNullOrBlank()) {
            editor.putString(KEY_ACCESS_TOKEN, accessToken.trim())
        }
        if (!refreshToken.isNullOrBlank()) {
            editor.putString(KEY_REFRESH_TOKEN, refreshToken.trim())
        }
        if (expiresAt != null && expiresAt > 0L) {
            editor.putLong(KEY_TOKEN_EXPIRY, expiresAt)
        }
        if (!email.isNullOrBlank()) {
            editor.putString(KEY_USER_EMAIL, email.trim().lowercase())
        }
        editor.commit()
    }

    /** Configured Google OAuth Android Client ID. */
    fun getClientId(): String = prefs.getString(KEY_CLIENT_ID, "") ?: ""

    /** Stored Google account email if known. */
    fun getUserEmail(): String? = prefs.getString(KEY_USER_EMAIL, null)

    /** Stored refresh token if available. */
    fun getRefreshToken(): String? = prefs.getString(KEY_REFRESH_TOKEN, null)

    /** Non-expired access token, or null when missing/expired. */
    fun getValidAccessToken(): String? {
        val token = prefs.getString(KEY_ACCESS_TOKEN, null) ?: return null
        val expiry = prefs.getLong(KEY_TOKEN_EXPIRY, 0L)
        if (expiry > 0L && System.currentTimeMillis() + EXPIRY_SKEW_MS >= expiry) {
            return null
        }
        return token
    }

    /** Clear OAuth session tokens while keeping the configured Client ID for future sign-ins. */
    fun clearTokens() {
        prefs.edit()
            .remove(KEY_ACCESS_TOKEN)
            .remove(KEY_REFRESH_TOKEN)
            .remove(KEY_TOKEN_EXPIRY)
            .remove(KEY_USER_EMAIL)
            .apply()
    }
}

/**
 * In-memory implementation of [IGDriveFileStore] used for deterministic JVM unit tests.
 */
class InMemoryGDriveFileStore : IGDriveFileStore {
    private data class StoredEntry(
        val id: String,
        val name: String,
        val bytes: ByteArray,
        val modifiedTime: String,
    )

    private val files = ConcurrentHashMap<String, StoredEntry>()
    private var nextId = 1

    override fun listFiles(namePrefix: String?): List<GDriveFileEntry> {
        return files.values
            .filter { namePrefix.isNullOrEmpty() || it.name.startsWith(namePrefix) }
            .map { GDriveFileEntry(it.id, it.name, it.modifiedTime) }
    }

    override fun downloadJson(name: String): JSONObject? {
        val bytes = downloadBytes(name) ?: return null
        return JSONObject(String(bytes, Charsets.UTF_8))
    }

    override fun downloadBytes(name: String): ByteArray? {
        return files[name]?.bytes?.copyOf()
    }

    override fun uploadJson(name: String, json: JSONObject) {
        uploadBytes(name, json.toString().toByteArray(Charsets.UTF_8))
    }

    override fun uploadBytes(name: String, bytes: ByteArray) {
        val existingId = files[name]?.id ?: "mem-${nextId++}"
        files[name] = StoredEntry(existingId, name, bytes.copyOf(), System.currentTimeMillis().toString())
    }

    override fun deleteFile(name: String) {
        files.remove(name)
    }

    override fun clearCache() {
        // No separate cache for in-memory backing map.
    }
}

/**
 * Google Drive REST API v3 file store strictly scoped to `appDataFolder`.
 */
class GDriveHttpClient(
    private val authStore: GDriveAuthConfigStore,
) : IGDriveFileStore {
    companion object {
        private const val DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files"
        private const val DRIVE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
        private const val OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val READ_TIMEOUT_MS = 120_000
        private const val HTTP_NOT_FOUND = 404
        private const val HTTP_UNAUTHORIZED = 401
        private const val HTTP_OK_START = 200
        private const val HTTP_OK_END = 299
    }

    private val fileIdCache = ConcurrentHashMap<String, String>()

    override fun listFiles(namePrefix: String?): List<GDriveFileEntry> {
        val queryParts = mutableListOf("trashed = false")
        if (!namePrefix.isNullOrEmpty()) {
            queryParts.add("name contains '${escapeDriveQuery(namePrefix)}'")
        }
        val results = mutableListOf<GDriveFileEntry>()
        var pageToken: String? = null

        do {
            val encodedQuery = encodeParam(queryParts.joinToString(" and "))
            val tokenSuffix = if (pageToken != null) "&pageToken=${encodeParam(pageToken)}" else ""
            val url = "$DRIVE_FILES_URL?spaces=appDataFolder&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=1000&q=$encodedQuery$tokenSuffix"
            val response = executeWithAuth("GET", url, null, null)
            if (response.status !in HTTP_OK_START..HTTP_OK_END) {
                error("Google Drive list failed: HTTP ${response.status} ${response.text}")
            }
            val json = JSONObject(response.text)
            val files = json.optJSONArray("files")
            if (files != null) {
                for (i in 0 until files.length()) {
                    val item = files.getJSONObject(i)
                    val name = item.getString("name")
                    if (namePrefix.isNullOrEmpty() || name.startsWith(namePrefix)) {
                        results.add(
                            GDriveFileEntry(
                                id = item.getString("id"),
                                name = name,
                                modifiedTime = item.optString("modifiedTime", ""),
                            ),
                        )
                    }
                }
            }
            pageToken = json.optString("nextPageToken", "").takeIf { it.isNotEmpty() }
        } while (pageToken != null)

        return results
    }

    override fun downloadJson(name: String): JSONObject? {
        val bytes = downloadBytes(name) ?: return null
        return JSONObject(String(bytes, Charsets.UTF_8))
    }

    override fun downloadBytes(name: String): ByteArray? {
        val fileId = resolveFileId(name) ?: return null
        val url = "$DRIVE_FILES_URL/${encodeParam(fileId)}?alt=media"
        val response = executeWithAuth("GET", url, null, null, readBinary = true)
        if (response.status == HTTP_NOT_FOUND) {
            fileIdCache.remove(name)
            return null
        }
        if (response.status !in HTTP_OK_START..HTTP_OK_END) {
            error("Google Drive download failed for $name: HTTP ${response.status}")
        }
        return response.bytes
    }

    override fun uploadJson(name: String, json: JSONObject) {
        uploadWithMime(name, json.toString().toByteArray(Charsets.UTF_8), "application/json; charset=UTF-8")
    }

    override fun uploadBytes(name: String, bytes: ByteArray) {
        uploadWithMime(name, bytes, "application/octet-stream")
    }

    override fun deleteFile(name: String) {
        val fileId = resolveFileId(name) ?: return
        val url = "$DRIVE_FILES_URL/${encodeParam(fileId)}"
        val response = executeWithAuth("DELETE", url, null, null)
        fileIdCache.remove(name)
        if (response.status !in HTTP_OK_START..HTTP_OK_END && response.status != HTTP_NOT_FOUND) {
            error("Google Drive delete failed for $name: HTTP ${response.status}")
        }
    }

    override fun clearCache() {
        fileIdCache.clear()
    }

    private data class HttpRequestSpec(
        val method: String,
        val urlString: String,
        val accessToken: String?,
        val contentType: String?,
        val bodyBytes: ByteArray?,
        val readBinary: Boolean,
    )

    private data class RawResponse(
        val status: Int,
        val text: String = "",
        val bytes: ByteArray? = null,
    )

    private fun uploadWithMime(name: String, bytes: ByteArray, mimeType: String) {
        val existingId = resolveFileId(name)
        if (existingId != null) {
            val patchUrl = "$DRIVE_UPLOAD_URL/${encodeParam(existingId)}?uploadType=media"
            val patchRes = executeWithAuth("PATCH", patchUrl, mimeType, bytes)
            if (patchRes.status == HTTP_NOT_FOUND) {
                fileIdCache.remove(name)
            } else if (patchRes.status !in HTTP_OK_START..HTTP_OK_END) {
                error("Google Drive update failed for $name: HTTP ${patchRes.status} ${patchRes.text}")
            } else {
                return
            }
        }

        val boundary = "aliasvault_gdrive_${UUID.randomUUID().toString().replace("-", "")}"
        val metadata = JSONObject()
            .put("name", name)
            .put("parents", org.json.JSONArray().put("appDataFolder"))
            .toString()

        val bodyOut = ByteArrayOutputStream()
        bodyOut.write(
            (
                "--$boundary\r\n" +
                    "Content-Type: application/json; charset=UTF-8\r\n\r\n" +
                    "$metadata\r\n" +
                    "--$boundary\r\n" +
                    "Content-Type: $mimeType\r\n\r\n"
                ).toByteArray(Charsets.UTF_8),
        )
        bodyOut.write(bytes)
        bodyOut.write("\r\n--$boundary--".toByteArray(Charsets.UTF_8))

        val createUrl = "$DRIVE_UPLOAD_URL?uploadType=multipart&fields=id"
        val createRes = executeWithAuth(
            method = "POST",
            url = createUrl,
            contentType = "multipart/related; boundary=$boundary",
            bodyBytes = bodyOut.toByteArray(),
        )
        if (createRes.status !in HTTP_OK_START..HTTP_OK_END) {
            error("Google Drive create failed for $name: HTTP ${createRes.status} ${createRes.text}")
        }
        val createdId = JSONObject(createRes.text).optString("id", "")
        if (createdId.isNotEmpty()) {
            fileIdCache[name] = createdId
        }
    }

    private fun resolveFileId(name: String): String? {
        fileIdCache[name]?.let { return it }
        val q = encodeParam("name = '${escapeDriveQuery(name)}' and trashed = false")
        val url = "$DRIVE_FILES_URL?spaces=appDataFolder&fields=files(id,name,modifiedTime)&pageSize=20&q=$q"
        val response = executeWithAuth("GET", url, null, null)
        if (response.status !in HTTP_OK_START..HTTP_OK_END) {
            error("Google Drive lookup failed for $name: HTTP ${response.status}")
        }
        val files = JSONObject(response.text).optJSONArray("files") ?: return null
        if (files.length() == 0) {
            return null
        }

        val matches = (0 until files.length()).map { idx ->
            val obj = files.getJSONObject(idx)
            GDriveFileEntry(
                id = obj.getString("id"),
                name = obj.getString("name"),
                modifiedTime = obj.optString("modifiedTime", ""),
            )
        }.sortedByDescending { it.modifiedTime }

        val chosen = matches.first().id
        fileIdCache[name] = chosen
        return chosen
    }

    private fun executeWithAuth(
        method: String,
        url: String,
        contentType: String?,
        bodyBytes: ByteArray?,
        readBinary: Boolean = false,
    ): RawResponse {
        val token = authStore.getValidAccessToken()
            ?: refreshAccessToken()
            ?: throw GDriveAuthException("Google Drive authentication required")

        val first = performHttp(HttpRequestSpec(method, url, token, contentType, bodyBytes, readBinary))
        if (first.status != HTTP_UNAUTHORIZED) {
            return first
        }

        val refreshed = refreshAccessToken() ?: throw GDriveAuthException("Google Drive session expired")
        val retry = performHttp(HttpRequestSpec(method, url, refreshed, contentType, bodyBytes, readBinary))
        if (retry.status == HTTP_UNAUTHORIZED) {
            throw GDriveAuthException("Google Drive session expired")
        }
        return retry
    }

    private fun refreshAccessToken(): String? {
        val clientId = authStore.getClientId()
        val refreshToken = authStore.getRefreshToken()
        if (clientId.isBlank() || refreshToken.isNullOrBlank()) {
            return null
        }
        val form = "grant_type=refresh_token" +
            "&client_id=${encodeParam(clientId)}" +
            "&refresh_token=${encodeParam(refreshToken)}"
        val response = performHttp(
            HttpRequestSpec(
                method = "POST",
                urlString = OAUTH_TOKEN_URL,
                accessToken = null,
                contentType = "application/x-www-form-urlencoded",
                bodyBytes = form.toByteArray(Charsets.UTF_8),
                readBinary = false,
            ),
        )
        if (response.status !in HTTP_OK_START..HTTP_OK_END) {
            return null
        }
        val json = JSONObject(response.text)
        val accessToken = json.optString("access_token", "").takeIf { it.isNotEmpty() } ?: return null
        val expiresIn = json.optLong("expires_in", 3600L).coerceAtLeast(60L)
        val expiresAt = System.currentTimeMillis() + expiresIn * 1000L
        authStore.saveConfig(
            clientId = null,
            accessToken = accessToken,
            refreshToken = json.optString("refresh_token", "").takeIf { it.isNotEmpty() },
            expiresAt = expiresAt,
            email = null,
        )
        return accessToken
    }

    private fun performHttp(spec: HttpRequestSpec): RawResponse {
        val connection = URL(spec.urlString).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = spec.method
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            connection.doInput = true
            if (spec.accessToken != null) {
                connection.setRequestProperty("Authorization", "Bearer ${spec.accessToken}")
            }
            if (spec.contentType != null) {
                connection.setRequestProperty("Content-Type", spec.contentType)
            }
            if (spec.bodyBytes != null && spec.method in setOf("POST", "PATCH", "PUT")) {
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(spec.bodyBytes.size)
                connection.outputStream.use { it.write(spec.bodyBytes) }
            }

            val status = connection.responseCode
            return if (status in HTTP_OK_START..HTTP_OK_END && spec.readBinary) {
                RawResponse(status = status, bytes = connection.inputStream.use { it.readBytes() })
            } else {
                val stream = if (status in HTTP_OK_START..HTTP_OK_END) connection.inputStream else connection.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                RawResponse(status = status, text = text)
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun escapeDriveQuery(value: String): String {
        return value.replace("\\", "\\\\").replace("'", "\\'")
    }

    private fun encodeParam(value: String): String {
        return URLEncoder.encode(value, "UTF-8")
    }
}
