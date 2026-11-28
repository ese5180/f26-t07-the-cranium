package com.craniumiot.cranium.shell

import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.Base64

/**
 * usb.* against fake J-Links: the two ports, the permission, the console's lines, the bootloader's answer
 * after the restart, an image of about 900 KB in the page's chunks (bridge.js USB_WRITE_BYTES), and with two
 * J-Links on the cable the question which board (#348).
 */
class ShellUsbTest {
    /**
     * A J-Link on the fake cable at [address], with [ports] ports; what is written to a port is kept, and
     * [answer] says what the board sends back. As on Android, its serial number shows once it is allowed.
     */
    private class FakeJLink(val address: String, val serial: String, var ports: Int = 2, var allowed: Boolean = true) {
        var granted = false
        val written = HashMap<Int, ByteArrayOutputStream>()
        val readers = HashMap<Int, (ByteArray) -> Unit>()
        val errors = HashMap<Int, () -> Unit>()
        val closed = mutableListOf<Int>()
        var answer: (Int, ByteArray) -> ByteArray? = { _, _ -> null }

        fun board() = UsbBoard(address, "SEGGER J-Link", if (granted) serial else null, ports)
    }

    /** The cable: one J-Link with [ports] ports (none for 0), and more added to [cable] by a test. */
    private class FakePorts(ports: Int = 2, allowed: Boolean = true, override val hasHost: Boolean = true) : UsbPorts {
        val cable = mutableListOf<FakeJLink>()
        var asked = 0
        var baud = 0

        init {
            if (ports > 0) cable += FakeJLink(ADDRESS_A, SERIAL_A, ports, allowed)
        }

        // The first J-Link's, for the tests of one board.
        val written get() = cable.first().written
        val readers get() = cable.first().readers
        val errors get() = cable.first().errors
        val closed get() = cable.first().closed
        var answer: (Int, ByteArray) -> ByteArray?
            get() = cable.first().answer
            set(value) {
                cable.first().answer = value
            }

        operator fun get(serial: String) = cable.single { it.serial == serial }

        override fun boards() = cable.map { it.board() }

        override suspend fun permit(board: UsbBoard): UsbBoard? {
            val jlink = cable.firstOrNull { it.address == board.address } ?: return null
            if (!jlink.granted) {
                asked += 1
                jlink.granted = jlink.allowed
            }
            return if (jlink.granted) jlink.board() else null
        }

        override suspend fun open(board: UsbBoard, index: Int, baudRate: Int, onData: (ByteArray) -> Unit, onError: () -> Unit): UsbLine {
            // As AndroidUsbPorts: the J-Link at that address with that serial number, or none.
            val jlink = cable.firstOrNull { it.address == board.address && (board.serial == null || it.serial == board.serial) }
                ?: throw IOException("not on the cable")
            baud = baudRate
            jlink.readers[index] = onData
            jlink.errors[index] = onError
            jlink.written[index] = ByteArrayOutputStream()
            return object : UsbLine {
                override suspend fun write(bytes: ByteArray) {
                    jlink.written.getValue(index).write(bytes)
                    jlink.answer(index, bytes)?.let(onData)
                }

                override suspend fun close() {
                    jlink.closed += index
                }
            }
        }
    }

    /** The question which board: what it was shown, each time, and [pick]'s answer. */
    private class FakeChooser(var pick: suspend (List<UsbBoard>) -> UsbBoard? = { it.firstOrNull() }) : UsbChooser {
        val shown = mutableListOf<List<UsbBoard>>()

        override suspend fun choose(boards: List<UsbBoard>): UsbBoard? {
            shown += boards
            return pick(boards)
        }
    }

    private class Setup(scope: TestScope, val fake: FakePorts, val chooser: FakeChooser = FakeChooser()) {
        val events = mutableListOf<Pair<String, JsonObject>>()
        val usb = ShellUsb(scope, { name, data -> events += name to data }, fake, chooser)
        val bridge = Bridge { if (usb.available) setOf("usb") else emptySet() }.apply {
            register("usb.open") { usb.open(it) }
            register("usb.write") { usb.write(it) }
            register("usb.close") { usb.close(it) }
        }
        private var id = 0

        suspend fun call(method: String, params: JsonObject = JsonObject(emptyMap())): JsonObject {
            id += 1
            val text = buildJsonObject {
                put("v", 1)
                put("id", id)
                put("method", method)
                put("params", params)
            }.toString()
            return Json.parseToJsonElement(bridge.handle(text)!!).jsonObject
        }

        suspend fun open() = call("usb.open", buildJsonObject { put("baudRate", 115200) })

        suspend fun write(port: Int, bytes: ByteArray) =
            call("usb.write", buildJsonObject {
                put("port", port)
                put("data", Base64.getEncoder().encodeToString(bytes))
            })

        fun data(port: Int): ByteArray {
            val out = ByteArrayOutputStream()
            for ((name, data) in events) {
                if (name == "usb.data" && data.getValue("port").jsonPrimitive.int == port) {
                    out.write(Base64.getDecoder().decode(data.getValue("data").jsonPrimitive.content))
                }
            }
            return out.toByteArray()
        }
    }

    private fun JsonObject.ok() = getValue("ok").jsonPrimitive.content == "true"

    private fun JsonObject.code() = getValue("error").jsonObject.getValue("code").jsonPrimitive.content

    private fun JsonObject.result() = getValue("result").jsonObject

    @Test
    fun `the console's port opens first, then the other, then none`() = runTest {
        val setup = Setup(this, FakePorts())
        val first = setup.open()
        assertEquals(1, first.result().getValue("port").jsonPrimitive.int)
        assertEquals(2, first.result().getValue("ports").jsonPrimitive.int)
        assertEquals(115200, setup.fake.baud)
        assertEquals(0, setup.open().result().getValue("port").jsonPrimitive.int)
        assertEquals("busy", setup.open().code())
        setup.call("usb.close", buildJsonObject { put("port", 1) })
        assertEquals(listOf(1), setup.fake.closed)
        assertEquals(1, setup.open().result().getValue("port").jsonPrimitive.int)
    }

    @Test
    fun `no board, a refusal and a phone that is no USB host are said`() = runTest {
        assertEquals("failed", Setup(this, FakePorts(ports = 0)).open().code())
        val refused = Setup(this, FakePorts(allowed = false))
        assertEquals("cancelled", refused.open().code())
        assertEquals(1, refused.fake.asked)
        assertEquals("unavailable", Setup(this, FakePorts(hasHost = false)).open().code())
        val setup = Setup(this, FakePorts())
        assertEquals("bad_request", setup.call("usb.open", buildJsonObject { put("baudRate", 50) }).code())
        assertEquals("failed", setup.write(1, byteArrayOf(1)).code())
    }

    @Test
    fun `a console line of 384 bytes goes out and comes back whole, in order`() = runTest {
        val fake = FakePorts().apply { answer = { _, bytes -> bytes } }
        val setup = Setup(this, fake)
        setup.open()
        val line = ByteArray(383) { ('A'.code + it % 26).toByte() } + '\r'.code.toByte()
        assertTrue(setup.write(1, line).ok())
        runCurrent()
        assertArrayEquals(line, fake.written.getValue(1).toByteArray())
        assertArrayEquals(line, setup.data(1))
    }

    @Test
    fun `after ENTER_BOOTLOADER the bootloader's answer reaches the page at once`() = runTest {
        val enter = "\rENTER_BOOTLOADER\r".toByteArray()
        // MCUboot's serial recovery: a frame starts with 06 09, then base64 and a newline.
        val frame = byteArrayOf(6, 9) + "AAwBAAAAAAABAAAA\n".toByteArray()
        val fake = FakePorts().apply { answer = { _, bytes -> if (bytes.contentEquals(enter)) frame else null } }
        val setup = Setup(this, fake)
        setup.open()
        setup.write(1, enter)
        runCurrent()
        assertEquals(0L, testScheduler.currentTime)
        assertArrayEquals(frame, setup.data(1))
    }

    @Test
    fun `an image of 900 KB goes up in the page's chunks, byte for byte`() = runTest {
        val fake = FakePorts()
        val setup = Setup(this, fake)
        setup.open()
        val image = ByteArray(900 * 1024) { (it * 31 + 7).toByte() }
        // The page sends recovery lines of at most 128 bytes, in requests of at most 1 KiB, and never
        // more than 12 KiB (USB_WRITE_BYTES) in one usb.write; the largest chunk tests the bridge's limit.
        var at = 0
        while (at < image.size) {
            val end = minOf(image.size, at + 12288)
            assertTrue(setup.write(1, image.copyOfRange(at, end)).ok())
            at = end
        }
        val sent = fake.written.getValue(1).toByteArray()
        val sha = MessageDigest.getInstance("SHA-256")
        assertArrayEquals(sha.digest(image), MessageDigest.getInstance("SHA-256").digest(sent))
        val tooLong = Base64.getEncoder().encodeToString(ByteArray(12289))
        assertEquals("bad_request", setup.call("usb.write", buildJsonObject {
            put("port", 1)
            put("data", tooLong)
        }).code())
    }

    @Test
    fun `a port that fails or comes off the cable is closed and the page told`() = runTest {
        val fake = FakePorts()
        val setup = Setup(this, fake)
        setup.open()
        setup.open()
        fake.errors.getValue(0)()
        runCurrent()
        assertEquals("usb.closed", setup.events.last().first)
        assertEquals("failed", setup.events.last().second.getValue("reason").jsonPrimitive.content)
        setup.usb.unplugged()
        runCurrent()
        assertEquals(1, setup.events.last().second.getValue("port").jsonPrimitive.int)
        assertEquals("unplugged", setup.events.last().second.getValue("reason").jsonPrimitive.content)
        assertEquals("failed", setup.write(1, byteArrayOf(1)).code())
        // Data after the close does not reach the page.
        fake.readers.getValue(1)(byteArrayOf(1, 2))
        runCurrent()
        assertEquals(0, setup.data(1).size)
        assertEquals(setOf(0, 1), fake.closed.toSet())
    }

    /** Two DKs on a hub: A and B, each a J-Link of two ports. */
    private fun twoBoards() = FakePorts().apply { cable += FakeJLink(ADDRESS_B, SERIAL_B) }

    private fun pick(serial: String): suspend (List<UsbBoard>) -> UsbBoard? = { boards -> boards.single { it.serial == serial } }

    private fun JsonObject.port() = result().getValue("port").jsonPrimitive.int

    @Test
    fun `with two J-Links every open asks which, and the bytes reach the chosen board`() = runTest {
        val fake = twoBoards()
        val chooser = FakeChooser(pick(SERIAL_B))
        val setup = Setup(this, fake, chooser)
        assertEquals(1, setup.open().port())
        // Android asked for each first, so the question names both by product name and serial number.
        assertEquals(2, fake.asked)
        assertEquals(
            listOf("SEGGER J-Link ($SERIAL_A), 2 ports", "SEGGER J-Link ($SERIAL_B), 2 ports"),
            chooser.shown.single().map { it.title },
        )
        val line = "STATUS\r".toByteArray()
        assertTrue(setup.write(1, line).ok())
        assertArrayEquals(line, fake[SERIAL_B].written.getValue(1).toByteArray())
        assertTrue(fake[SERIAL_A].written.isEmpty())
        // Board setup's second open (the log port) is asked too; Android is not asked again.
        assertEquals(0, setup.open().port())
        assertEquals(2, chooser.shown.size)
        assertEquals(2, fake.asked)
        assertEquals(setOf(0, 1), fake[SERIAL_B].written.keys)
        assertTrue(fake[SERIAL_A].written.isEmpty())
        // What board B sends reaches the page.
        fake[SERIAL_B].readers.getValue(1)("OK\r".toByteArray())
        runCurrent()
        assertArrayEquals("OK\r".toByteArray(), setup.data(1))
        // Cancel opens nothing.
        setup.call("usb.close", buildJsonObject { put("port", 0) })
        chooser.pick = { null }
        assertEquals("cancelled", setup.open().code())
        assertEquals(3, chooser.shown.size)
        assertEquals(listOf(0), fake[SERIAL_B].closed)
        assertTrue(fake[SERIAL_A].readers.isEmpty())
        // A J-Link the person did not allow when Android asked is not offered; none allowed is cancelled.
        val oneAllowed = twoBoards().apply { this[SERIAL_A].allowed = false }
        val asked = FakeChooser(pick(SERIAL_B))
        assertEquals(1, Setup(this, oneAllowed, asked).open().port())
        assertEquals(listOf(SERIAL_B), asked.shown.single().map { it.serial })
        val noneAllowed = twoBoards().apply { cable.forEach { it.allowed = false } }
        val never = FakeChooser()
        assertEquals("cancelled", Setup(this, noneAllowed, never).open().code())
        assertTrue(never.shown.isEmpty())
    }

    @Test
    fun `while the page has a port of one board open another board is busy, the same board's log port is not`() = runTest {
        val fake = twoBoards()
        val chooser = FakeChooser(pick(SERIAL_A))
        val setup = Setup(this, fake, chooser)
        assertEquals(1, setup.open().port())
        chooser.pick = pick(SERIAL_B)
        assertEquals("busy", setup.open().code())
        assertTrue(fake[SERIAL_B].readers.isEmpty())
        // The second port of the same J-Link (Board setup's log port) still opens.
        chooser.pick = pick(SERIAL_A)
        assertEquals(0, setup.open().port())
        assertEquals(setOf(0, 1), fake[SERIAL_A].readers.keys)
        // Once the page has closed A's ports, B opens.
        setup.call("usb.close", buildJsonObject { put("port", 0) })
        setup.call("usb.close", buildJsonObject { put("port", 1) })
        chooser.pick = pick(SERIAL_B)
        assertEquals(1, setup.open().port())
        assertEquals(setOf(1), fake[SERIAL_B].readers.keys)
    }

    @Test
    fun `with one J-Link only Android's question is asked, once`() = runTest {
        val chooser = FakeChooser()
        val setup = Setup(this, FakePorts(), chooser)
        assertEquals(1, setup.open().port())
        assertEquals(0, setup.open().port())
        assertTrue(chooser.shown.isEmpty())
        assertEquals(1, setup.fake.asked)
    }

    @Test
    fun `a replug does not silently switch boards`() = runTest {
        val fake = twoBoards()
        val chooser = FakeChooser(pick(SERIAL_A))
        val setup = Setup(this, fake, chooser)
        assertEquals(1, setup.open().port())
        val before = fake[SERIAL_A].readers.getValue(1)
        // B comes off the cable: A's port stays open.
        fake.cable.remove(fake[SERIAL_B])
        setup.usb.unplugged(ADDRESS_B)
        runCurrent()
        assertTrue(setup.events.none { it.first == "usb.closed" })
        assertTrue(setup.write(1, byteArrayOf(1)).ok())
        // A comes off (the page is told) and both go back on, at new places, B now numbered first.
        fake.cable.remove(fake[SERIAL_A])
        setup.usb.unplugged(ADDRESS_A)
        runCurrent()
        assertEquals("usb.closed", setup.events.last().first)
        assertEquals("unplugged", setup.events.last().second.getValue("reason").jsonPrimitive.content)
        fake.cable += FakeJLink(ADDRESS_B2, SERIAL_B)
        fake.cable += FakeJLink(ADDRESS_A2, SERIAL_A)
        // The next open asks again instead of taking the first on the cable, and reaches A.
        assertEquals(1, setup.open().port())
        assertEquals(2, chooser.shown.size)
        val line = "STATUS\r".toByteArray()
        assertTrue(setup.write(1, line).ok())
        assertArrayEquals(line, fake[SERIAL_A].written.getValue(1).toByteArray())
        assertTrue(fake[SERIAL_B].written.isEmpty())
        // Bytes the old line of A still had do not reach the page as the new port's.
        before(byteArrayOf(9))
        runCurrent()
        assertEquals(0, setup.data(1).size)
        // A comes off again and the app is not told: B, alone on the cable, is not opened in A's place.
        fake.cable.remove(fake[SERIAL_A])
        assertEquals("busy", setup.open().code())
        assertTrue(fake[SERIAL_B].readers.isEmpty())
        assertEquals(2, chooser.shown.size)
    }

    @Test
    fun `a page left while the question is up opens nothing, and a second open meanwhile is busy`() = runTest {
        val fake = twoBoards()
        lateinit var setup: Setup
        var during: String? = null
        val chooser = FakeChooser { boards ->
            during = setup.open().code()
            setup.usb.closeAll()
            boards.first()
        }
        setup = Setup(this, fake, chooser)
        assertEquals("cancelled", setup.open().code())
        assertEquals("busy", during)
        assertEquals(1, chooser.shown.size)
        assertTrue(fake[SERIAL_A].readers.isEmpty())
        assertTrue(fake[SERIAL_B].readers.isEmpty())
        // The next page's open goes through.
        chooser.pick = pick(SERIAL_A)
        assertEquals(1, setup.open().port())
    }

    private companion object {
        const val ADDRESS_A = "/dev/bus/usb/001/002"
        const val ADDRESS_B = "/dev/bus/usb/001/003"
        const val ADDRESS_B2 = "/dev/bus/usb/001/004"
        const val ADDRESS_A2 = "/dev/bus/usb/001/005"
        const val SERIAL_A = "001050000001"
        const val SERIAL_B = "001050000002"
    }
}
