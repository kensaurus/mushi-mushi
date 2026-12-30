package dev.mushimushi.sdk.network

import android.content.Context
import android.util.Base64
import androidx.test.core.app.ApplicationProvider
import com.google.gson.Gson
import dev.mushimushi.sdk.config.MushiConfig
import dev.mushimushi.sdk.config.PIIConfig
import dev.mushimushi.sdk.storage.OfflineQueue
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class FlushQueueTest {
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val answers = ConcurrentLinkedQueue<Pair<Int, String>>()

    /** The Content-Type and body of each request. */
    private val requests = CopyOnWriteArrayList<Pair<String, String>>()

    init {
        // Answers the requests with `answers` in turn, every later one with 200.
        thread(isDaemon = true) {
            while (true) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                socket.use {
                    val input = it.getInputStream().bufferedReader()
                    var length = 0
                    var contentType = ""
                    while (true) {
                        val line = input.readLine()
                        if (line.isNullOrEmpty()) break
                        if (line.startsWith("Content-Length:", ignoreCase = true)) length = line.substringAfter(":").trim().toInt()
                        if (line.startsWith("Content-Type:", ignoreCase = true)) contentType = line.substringAfter(":").trim()
                    }
                    val body = buildString { repeat(length) { append(input.read().toChar()) } }
                    requests += contentType to body
                    val (status, type) = answers.poll() ?: OK
                    it.getOutputStream().write(
                        "HTTP/1.1 $status X\r\nContent-Type: $type\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".toByteArray(),
                    )
                }
            }
        }
    }

    @After
    fun stop() = server.close()

    /** Queues a, b and c, flushes once, and returns the ids still queued. */
    private fun flush(status: Int, type: String, maxBatch: Int = 25): List<Any?> =
        ids(flush(listOf(status to type), maxBatch = maxBatch))

    private fun ids(reports: List<Map<String, Any?>>) = reports.map { it["id"] }

    /** Queues [reports], flushes once, and returns the reports still queued. */
    private fun flush(
        answers: List<Pair<Int, String>>,
        reports: List<Map<String, Any?>> = listOf("a", "b", "c").map { mapOf("id" to it) },
        maxBatch: Int = 25,
    ): List<Map<String, Any?>> {
        this.answers.clear()
        this.answers.addAll(answers)
        requests.clear()
        val queue = openQueue()
        queue.clearDelivered(queue.count())
        for (report in reports) queue.enqueue(report)
        ApiClient(MushiConfig("p", "k", "http://127.0.0.1:${server.localPort}"), queue).flushQueue(maxBatch)
        // Opened again, as after a restart of the app.
        return openQueue().peek(10)
    }

    private fun openQueue() = OfflineQueue(ApplicationProvider.getApplicationContext<Context>(), maxBytes = 100_000)

    /** Submits [report] and returns the body that reached the server. */
    private fun submitted(report: Map<String, Any?>, pii: PIIConfig = PIIConfig()): String {
        val sent = CountDownLatch(1)
        requests.clear()
        ApiClient(MushiConfig("p", "k", "http://127.0.0.1:${server.localPort}", pii = pii), openQueue()) { sent.countDown() }
            .submitReport(report)
        assertTrue(sent.await(10, TimeUnit.SECONDS))
        return requests.single().second
    }

    private fun sentLines(lines: Collection<String>, pii: PIIConfig = PIIConfig()): Any? {
        val body = Gson().fromJson(submitted(mapOf("metadata" to mapOf("lines" to lines)), pii), Map::class.java)
        return (body["metadata"] as Map<*, *>)["lines"]
    }

    /** The same lines as in the iOS and Flutter tests. */
    @Test
    fun encodedEmailsGoAndFullIsoTimesStay() {
        val lines = mapOf(
            "https://app.example/cb?next=jake%40example.com" to "https://app.example/cb?next=[REDACTED_EMAIL]",
            "https://app.example/u/jake%40example.com" to "https://app.example/u/[REDACTED_EMAIL]",
            "2026-12-30T12:30:45.123-0500" to "2026-12-30T12:30:45.123-0500",
            "2026-12-30T12:30:45.090-1234-5678" to "2026-12-30T12:30:[REDACTED_PHONE]-5678",
            "2026-12-30T12:30:45.123-0500 4567" to "2026-12-30T12:30:[REDACTED_PHONE] 4567",
            "45.123-0500" to "[REDACTED_PHONE]",
        )
        assertEquals(lines.values.toList(), sentLines(lines.keys))
    }

    @Test
    fun whatTheHostSwitchedOffStays() {
        val lines = listOf("jake@example.com", "090-1234-5678")
        assertEquals(listOf("jake@example.com", "[REDACTED_PHONE]"), sentLines(lines, PIIConfig(emails = false)))
    }

    private data class Cart(val items: Int, val total: Double)

    @Test
    fun wholeNumbersInObjectsAndArraysStayWhole() {
        val body = submitted(mapOf("metadata" to mapOf("cart" to Cart(42, 1.5), "ids" to intArrayOf(42))))
        assertTrue(body, body.contains("\"items\":42,") && body.contains("\"total\":1.5") && body.contains("\"ids\":[42]"))
    }

    /** The sentence and the values of packages/core/src/report-scrub.test.ts. */
    @Test
    fun aReportLeavesWithoutPersonalDataInAnyField() {
        val email = "jake@example.com"
        // In pieces, so that secret scanners do not take it for a real token.
        val jwt = listOf("eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "c2lnbmF0dXJl").joinToString(".")
        val code = "4f9c2a71e8"
        val text = "Mail $email, token $jwt, back from https://app.example/callback?code=$code&state=x"
        // The phone pattern matches inside this one.
        val id = "01a64ca8-1709-7093-8471-a1546dcc0001"
        val user = mapOf("id" to "u1", "email" to email)
        val received = submitted(
            mapOf(
                "description" to text,
                "summary" to text,
                "breadcrumbs" to listOf(mapOf("message" to text, "data" to mapOf("note" to text))),
                "metadata" to mapOf(
                    "note" to text,
                    "page" to mapOf("titles" to listOf(text)),
                    "fromCapacitor" to JSONObject().put("list", JSONArray().put(text)),
                    "order" to id,
                    "count" to 3,
                    "user" to user,
                    "userEmail" to email,
                ),
            ),
        )

        val body = Gson().fromJson(received, Map::class.java)
        val metadata = body["metadata"] as Map<*, *>
        val rest = body.filterKeys { it != "metadata" }.toString() + metadata.filterKeys { it != "user" && it != "userEmail" }
        for (secret in listOf(email, jwt, code)) assertFalse("$secret in $rest", rest.contains(secret))
        assertTrue("$body", (body["description"] as String).endsWith("/callback?code=[Scrubbed]&state=x"))
        assertEquals(user, metadata["user"])
        assertEquals(email, metadata["userEmail"])
        assertEquals(id, metadata["order"])
        assertEquals(3.0, metadata["count"])
    }

    @Test
    fun a403ThatIsNotOursSendsTheSameReportEncoded() {
        assertEquals(0, flush(listOf(PAGE, OK)).size)
        assertEquals(4, requests.size)
        val (type, body) = requests[1]
        assertEquals("application/json; encoded=base64", type)
        val field = Regex("^\\{\"mushiBase64\":\"([A-Za-z0-9+/=]+)\"\\}$").find(body)!!.groupValues[1]
        assertEquals(requests[0].second, String(Base64.decode(field, Base64.DEFAULT)))
    }

    @Test
    fun notAcceptedEncodedEitherTheReportStays() {
        for (second in listOf(PAGE) + listOf(400, 413, 415, 422).map { it to JSON }) {
            assertEquals("$second", listOf("a"), ids(flush(listOf(PAGE, second))))
            assertEquals(4, requests.size)
        }
    }

    @Test
    fun aKeptReportWaits10MinutesAndIsSentWithoutItsMarks() {
        val before = System.currentTimeMillis()
        val kept = flush(listOf(400 to JSON)).single()
        val wait = (kept["_mushiWaitUntil"] as Number).toLong() - before
        assertTrue("$wait", wait in 600_000L..660_000L)

        assertEquals(listOf("a"), ids(flush(emptyList(), listOf(kept))))
        assertEquals(0, requests.size)

        assertEquals(0, flush(emptyList(), listOf(kept + ("_mushiWaitUntil" to before - 1))).size)
        assertEquals(listOf("{\"id\":\"a\"}"), requests.map { it.second })
    }

    @Test
    fun aKeptReportEnds24HoursAfterTheFirstRefusal() {
        for ((hours, left) in listOf(23 to listOf("a"), 25 to emptyList())) {
            val since = System.currentTimeMillis() - hours * 3_600_000L
            val report = mapOf("id" to "a", "_mushiRefusedAt" to since, "_mushiWaitUntil" to since)
            assertEquals("$hours", left, ids(flush(listOf(400 to JSON), listOf(report))))
        }
    }

    @Test
    fun aWaitingReportDoesNotHoldUpTheOnesBehindIt() {
        val later = System.currentTimeMillis() + 60_000
        assertEquals(listOf("a"), ids(flush(emptyList(), listOf(mapOf("id" to "a", "_mushiWaitUntil" to later), mapOf("id" to "b")))))
        assertEquals(1, requests.size)
    }

    @Test
    fun aRefusedReportStaysAndTheOthersAreSent() {
        for ((status, type) in listOf(400 to JSON, 413 to JSON, 422 to JSON)) {
            assertEquals("$status", listOf("a"), flush(status, type))
            assertEquals(3, requests.size)
        }
    }

    @Test
    fun anAnswerAboutTheKeyOrTheAddressEndsThePass() {
        for (status in listOf(401, 403, 404)) {
            assertEquals("$status", listOf("a", "b", "c"), flush(status, JSON))
            assertEquals(1, requests.size)
        }
    }

    @Test
    fun aRefusedReportWaitsBehindTheOnesNotReached() {
        assertEquals(listOf("c", "a"), flush(400, JSON, maxBatch = 2))
    }

    private companion object {
        const val JSON = "application/json"
        val OK = 200 to JSON
        val PAGE = 403 to "text/html; charset=UTF-8"
    }
}
