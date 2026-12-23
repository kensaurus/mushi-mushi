package dev.mushimushi.sdk.network

import android.util.Base64
import com.google.gson.Gson
import dev.mushimushi.sdk.MushiInfo
import dev.mushimushi.sdk.config.MushiConfig
import dev.mushimushi.sdk.storage.OfflineQueue
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * HTTP client for submitting reports. Scrubs PII from description before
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
    private val gson = Gson()
    private val mediaJson = "application/json; charset=utf-8".toMediaType()
    private val mediaEncoded = "application/json; encoded=base64".toMediaType()

    fun submitReport(report: Map<String, Any?>) {
        val payload = report.toMutableMap().apply {
            put("projectId", config.projectId)
            put("sdkName", MushiInfo.SDK_NAME)
            put("sdkVersion", MushiInfo.SDK_VERSION)
        }

        // PII scrubbing — applied to every free-text vector that can pick up
        // user-pasted secrets. Mirrors packages/core/src/pii-scrubber.ts so
        // server-side and SDK-side redaction stay in lockstep.
        (payload["description"] as? String)?.let { payload["description"] = scrubPii(it) }
        (payload["summary"] as? String)?.let { payload["summary"] = scrubPii(it) }
        @Suppress("UNCHECKED_CAST")
        (payload["breadcrumbs"] as? List<Map<String, Any?>>)?.let { crumbs ->
            payload["breadcrumbs"] = crumbs.map { crumb ->
                val msg = crumb["message"] as? String ?: return@map crumb
                crumb.toMutableMap().also { it["message"] = scrubPii(msg) }
            }
        }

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

    // PII scrubbing — Wave S2 / D-16
    //
    // Mirrors packages/core/src/pii-scrubber.ts so an Android user who pastes
    // a Stripe key, an OpenAI key, a JWT, or a credit card into a bug report
    // never ships it to our servers. Order matters: high-entropy / high-cost
    // tokens first so generic email/phone regex never wins a tie. We omit
    // IPv4/IPv6 by default (too noisy: `192.168.1.1` is rarely PII).
    private fun scrubPii(text: String): String {
        var result = text
        for ((regex, replacement) in SCRUB_PATTERNS) {
            result = regex.replace(result, replacement)
        }
        return result
    }

    companion object {
        // Kept in a queued report that was refused, never sent.
        private const val REFUSED_AT = "_mushiRefusedAt"
        private const val WAIT_UNTIL = "_mushiWaitUntil"
        private const val REFUSED_WAIT_MS = 10 * 60 * 1000L
        private const val REFUSED_MAX_AGE_MS = 24 * 60 * 60 * 1000L

        private val SCRUB_PATTERNS: List<Pair<Regex, String>> = listOf(
            Regex("\\b\\d{3}-\\d{2}-\\d{4}\\b") to "[REDACTED_SSN]",
            Regex("\\b(?:\\d[ -]*){12,18}\\d\\b") to "[REDACTED_CC]",
            Regex("\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b") to "[REDACTED_AWS_KEY]",
            Regex(
                "(?:aws_secret_access_key|secret_access_key)[\"'\\s:=]+[A-Za-z0-9/+=]{40}\\b",
                RegexOption.IGNORE_CASE
            ) to "aws_secret_access_key=[REDACTED_AWS_SECRET]",
            Regex("\\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{24,}\\b") to "[REDACTED_STRIPE_KEY]",
            Regex("\\bpk_(?:live|test)_[A-Za-z0-9]{24,}\\b") to "[REDACTED_STRIPE_PK]",
            Regex("\\bxox[abpor]-[A-Za-z0-9-]{10,}\\b") to "[REDACTED_SLACK_TOKEN]",
            Regex("\\bghp_[A-Za-z0-9]{36}\\b") to "[REDACTED_GITHUB_PAT]",
            Regex("\\bgithub_pat_[A-Za-z0-9_]{80,}\\b") to "[REDACTED_GITHUB_PAT]",
            Regex("\\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\\b") to "[REDACTED_OPENAI_KEY]",
            Regex("\\bsk-ant-[A-Za-z0-9_-]{20,}\\b") to "[REDACTED_ANTHROPIC_KEY]",
            Regex("\\bAIza[0-9A-Za-z_-]{35}\\b") to "[REDACTED_GOOGLE_KEY]",
            Regex("\\beyJ[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\b") to "[REDACTED_JWT]",
            Regex("\\b[A-Za-z0-9._%+\\-]+@[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}\\b") to "[REDACTED_EMAIL]",
            Regex("(?:\\+\\d{1,3}[\\s.\\-])?\\(?\\d{2,4}\\)?[\\s.\\-]\\d{3,4}[\\s.\\-]\\d{3,4}\\b") to "[REDACTED_PHONE]",
        )
    }
}
