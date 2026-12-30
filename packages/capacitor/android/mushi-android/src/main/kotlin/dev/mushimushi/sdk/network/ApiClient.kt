package dev.mushimushi.sdk.network

import android.util.Base64
import com.google.gson.GsonBuilder
import com.google.gson.ToNumberPolicy
import dev.mushimushi.sdk.MushiInfo
import dev.mushimushi.sdk.config.MushiConfig
import dev.mushimushi.sdk.pii.toScrubber
import dev.mushimushi.sdk.storage.OfflineQueue
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * HTTP client for submitting reports. Scrubs PII from every text field before
 * sending. On any non-2xx (or transport error), the payload is enqueued to
 * [OfflineQueue] for later flushing with retry+jitter — mirrors the JS core
 * SDK behaviour for cross-platform parity.
 */
class ApiClient(
    private val config: MushiConfig,
    private val queue: OfflineQueue,
    private val onSubmitted: ((Map<String, Any?>) -> Unit)? = null
) {
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()
    // Without the policy, reading an object back in `deep` makes 42 into 42.0.
    private val gson = GsonBuilder().setObjectToNumberStrategy(ToNumberPolicy.LONG_OR_DOUBLE).create()
    private val scrubber = config.pii.toScrubber()
    private val mediaJson = "application/json; charset=utf-8".toMediaType()
    private val mediaEncoded = "application/json; encoded=base64".toMediaType()

    fun submitReport(report: Map<String, Any?>) {
        val payload = scrubReport(report) + mapOf(
            "projectId" to config.projectId,
            "sdkName" to MushiInfo.SDK_NAME,
            "sdkVersion" to MushiInfo.SDK_VERSION,
        )

        val body = gson.toJson(payload).toRequestBody(mediaJson)
        val request = Request.Builder()
            .url("${config.endpoint}/v1/reports")
            .post(body)
            .header("Content-Type", "application/json")
            .header("X-Mushi-Api-Key", config.apiKey)
            .header("X-Mushi-Project", config.projectId)
            .header("X-Mushi-SDK-Package", MushiInfo.SDK_NAME)
            .header("X-Mushi-SDK-Version", MushiInfo.SDK_VERSION)
            .build()

        client.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                queue.enqueue(payload)
            }

            override fun onResponse(call: Call, response: Response) {
                response.use {
                    if (!it.isSuccessful) {
                        queue.enqueue(payload)
                        return
                    }
                    onSubmitted?.invoke(payload)
                }
            }
        })
    }

    /**
     * Best-effort flush of the offline queue with retry+jitter. A report that
     * was refused itself goes to the back of the queue and the next one is
     * tried; it waits 10 minutes, and ends 24 hours after the first refusal.
     * Any other failure ends the pass.
     *
     * Called from the dedicated `mushi-flush` executor (see [Mushi.startFlushTimer]),
     * so blocking (Thread.sleep) is safe here.
     */
    fun flushQueue(maxBatch: Int = 25) {
        val batch = queue.peek(maxBatch)
        if (batch.isEmpty()) return

        var done = 0
        var tried = false
        val keep = mutableListOf<Map<String, Any?>>()
        for (queued in batch) {
            val now = System.currentTimeMillis()
            if (((queued[WAIT_UNTIL] as? Number)?.toLong() ?: 0L) > now) {
                keep += queued
                done++
                continue
            }
            val payload = queued - REFUSED_AT - WAIT_UNTIL
            val outcome = sendWithRetry(gson.toJson(payload))
            if (outcome == Outcome.FAILED) break
            if (outcome == Outcome.REFUSED) {
                val since = (queued[REFUSED_AT] as? Number)?.toLong() ?: now
                if (now - since < REFUSED_MAX_AGE_MS) {
                    keep += payload + mapOf(REFUSED_AT to since, WAIT_UNTIL to now + REFUSED_WAIT_MS)
                }
            }
            tried = true
            done++
        }
        // When the whole queue only waits, there is nothing to write.
        if (tried || done == maxBatch) queue.clearDelivered(done, keep)
    }

    /** REFUSED is about this one report, FAILED about the connection, the key or the server. */
    private enum class Outcome { SENT, REFUSED, FAILED }

    // Added: retry+jitter (Phase 2.4)
    // `encoded` sends the same JSON as base64 in one field. The server decodes it before every
    // check it makes (ADR 0155).
    private fun sendWithRetry(body: String, attempt: Int = 0, encoded: Boolean = false): Outcome {
        // OkHttp takes Content-Type from the body. As bytes: for a String it adds a charset, and
        // the server takes the encoded type only as it is.
        val requestBody = if (encoded) {
            val base64 = Base64.encodeToString(body.toByteArray(), Base64.NO_WRAP)
            "{\"mushiBase64\":\"$base64\"}".toByteArray().toRequestBody(mediaEncoded)
        } else {
            body.toRequestBody(mediaJson)
        }
        val req = Request.Builder()
            .url("${config.endpoint}/v1/reports")
            .post(requestBody)
            .header("X-Mushi-Api-Key", config.apiKey)
            .header("X-Mushi-Project", config.projectId)
            .header("X-Mushi-SDK-Package", MushiInfo.SDK_NAME)
            .header("X-Mushi-SDK-Version", MushiInfo.SDK_VERSION)
            .build()
        val response = try {
            client.newCall(req).execute()
        } catch (_: IOException) {
            null
        }
        val code = response?.code ?: -1
        val json = response?.header("Content-Type")?.contains("json", ignoreCase = true) == true
        response?.close()
        if ((code == 429 || code >= 500) && attempt < 3) {
            val delayMs = minOf(1000L * (1L shl attempt) + (Math.random() * 500).toLong(), 10000L)
            Thread.sleep(delayMs)
            return sendWithRetry(body, attempt + 1, encoded)
        }
        // The API's own answers are JSON. A 403 that is not JSON says nothing about the key: the
        // report goes out once more, encoded.
        val notOurs = code == 403 && !json
        if (notOurs && !encoded) return sendWithRetry(body, encoded = true)
        return when {
            code in 200..299 -> Outcome.SENT
            notOurs || code == 400 || code == 413 || code == 422 -> Outcome.REFUSED
            encoded && code == 415 -> Outcome.REFUSED
            else -> Outcome.FAILED
        }
    }

    /**
     * The last scrub before a report is sent or queued: the same fields as `scrubReport` in
     * packages/core/src/report-scrub.ts. Who the report is about stays as the host sent it.
     */
    private fun scrubReport(report: Map<String, Any?>): Map<String, Any?> = report.mapValues { (key, value) ->
        when {
            key == "description" || key == "summary" || key == "breadcrumbs" -> deep(value)
            key == "metadata" && value is Map<*, *> ->
                value.entries.associate { (k, v) -> k.toString() to if (k.toString() in IDENTITY) v else deep(v, 1) }
            else -> value
        }
    }

    /** [value] with its text scrubbed. Past 8 levels a value is dropped, never sent unscrubbed. */
    private fun deep(value: Any?, depth: Int = 0): Any? = when {
        value == null || value === JSONObject.NULL -> null
        value is Number || value is Boolean -> value
        value is CharSequence -> scrubber.scrub(value.toString())
        depth > 7 -> null
        value is Map<*, *> -> value.entries.associate { (k, v) -> k.toString() to deep(v, depth + 1) }
        value is Iterable<*> -> value.map { deep(it, depth + 1) }
        // Capacitor hands nested metadata over in these two.
        value is JSONObject -> value.keys().asSequence().associateWith { deep(value.opt(it), depth + 1) }
        value is JSONArray -> (0 until value.length()).map { deep(value.opt(it), depth + 1) }
        // Any other object: what Gson would send for it. One it cannot read is lost alone.
        else -> runCatching { deep(gson.fromJson(gson.toJsonTree(value), Any::class.java), depth + 1) }.getOrNull()
    }

    companion object {
        // Kept in a queued report that was refused, never sent.
        private const val REFUSED_AT = "_mushiRefusedAt"
        private const val WAIT_UNTIL = "_mushiWaitUntil"
        private const val REFUSED_WAIT_MS = 10 * 60 * 1000L
        private const val REFUSED_MAX_AGE_MS = 24 * 60 * 60 * 1000L

        private val IDENTITY = setOf("user", "userId", "userEmail", "userName")
    }
}
