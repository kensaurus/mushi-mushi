package dev.mushimushi.sdk

import android.app.Application
import android.view.View
import android.view.ViewGroup
import androidx.fragment.app.FragmentActivity
import androidx.test.core.app.ApplicationProvider
import dev.mushimushi.sdk.config.MushiConfig
import dev.mushimushi.sdk.config.TriggerMode
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.TimeUnit
import java.util.concurrent.LinkedBlockingQueue
import kotlin.concurrent.thread

/** The Capacitor plugin starts the SDK from the page, after the activity came up (BL-425). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class LateStartTest {
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val requests = LinkedBlockingQueue<String>()
    private val app: Application = ApplicationProvider.getApplicationContext()

    init {
        thread(isDaemon = true) {
            while (true) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                socket.use {
                    requests += it.getInputStream().bufferedReader().readLine().orEmpty()
                    it.getOutputStream().write("HTTP/1.1 200 X\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}".toByteArray())
                }
            }
        }
    }

    /** One process has one Application, so the SDK listens to it once. Here every test has its own. */
    @Before
    fun listenToThisApp() {
        Mushi::class.java.getDeclaredField("lifecycleRegistered").apply { isAccessible = true }.setBoolean(Mushi, false)
    }

    @After
    fun stop() = server.close()

    private fun config() = MushiConfig(
        projectId = "p",
        apiKey = "k",
        endpoint = "http://127.0.0.1:${server.localPort}",
        triggerMode = TriggerMode.BUTTON,
        captureScreenshot = false,
    )

    private fun button(activity: FragmentActivity): View? {
        val found = arrayListOf<View>()
        activity.findViewById<ViewGroup>(android.R.id.content)
            .findViewsWithText(found, "Report a bug", View.FIND_VIEWS_WITH_CONTENT_DESCRIPTION)
        return found.firstOrNull()
    }

    @Test
    fun `a report goes out although the SDK saw no activity`() {
        Mushi.init(app, config())
        Mushi.report("The save button does nothing")
        assertEquals("POST /v1/reports HTTP/1.1", requests.poll(10, TimeUnit.SECONDS))
    }

    @Test
    fun `the button is on the screen that was already up`() {
        val screen = Robolectric.buildActivity(FragmentActivity::class.java).setup()
        Mushi.init(app, config(), screen.get())
        assertNotNull(button(screen.get()))
        screen.pause().stop()
        assertNull(button(screen.get()))
    }

    @Test
    fun `an activity that is not on the screen is not used`() {
        val screen = Robolectric.buildActivity(FragmentActivity::class.java).create()
        Mushi.init(app, config(), screen.get())
        assertNull(button(screen.get()))
        screen.start()
        assertTrue(button(screen.get()) != null)
        screen.stop()
    }
}
