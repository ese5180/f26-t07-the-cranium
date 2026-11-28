package com.craniumiot.cranium.shell

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.Base64

/**
 * The bridge's usb.* (apps/shared/bridge.json): the J-Link's virtual COM ports on the USB cable, which the
 * page uses as its Web Serial (bridge.js createBridgeSerial) for the Serial console and Board setup. The page
 * runs the flows (serial.js, setup.js, recovery.js): MCUboot's serial recovery is base64 lines of at most 128
 * bytes and the image goes up in requests of at most 1 KiB, so the bridge only carries bytes both ways, with
 * no pacing of its own. Writes go out in order, one at a time; what the board sends goes to the page as
 * usb.data as it comes, so the bootloader's half-second window after ENTER_BOOTLOADER is the page's to meet.
 * Everything runs on [scope], the main thread.
 *
 * Which board (#348): with more than one SEGGER J-Link on the cable (two DKs on a hub), every usb.open asks
 * the person which one ([chooser], by product name and serial number), Board setup's second open (the log
 * port) included, as the Mac app does (#332): a port the page holds is no sign of which board a new flow
 * means. Android first asks for each J-Link it has not allowed yet, so the list can show their serial
 * numbers. With one J-Link, Android's permission question (once per device) is all. The page holds one board
 * at a time: while it has a port of one open, another is refused as busy, so after a replug nothing reaches
 * a board nobody chose.
 */
class ShellUsb(
    private val scope: CoroutineScope,
    private val emit: (String, JsonObject) -> Unit,
    private val ports: UsbPorts,
    private val chooser: UsbChooser,
) {
    /** A port the page opened: its line, the J-Link it is a port of, and the token its reader's bytes carry. */
    private class Open(val line: UsbLine, val board: UsbBoard, val token: Any)

    private val open = HashMap<Int, Open>()
    private var choosing = false

    /** Goes up when the page is left (closeAll); an open that began before is not finished. */
    private var generation = 0

    /** Whether this phone can be a USB host: the feature `usb` of app.hello. */
    val available: Boolean get() = ports.hasHost

    suspend fun open(params: JsonObject): JsonObject {
        val baudRate = params.whole("baudRate").toInt()
        if (!ports.hasHost) throw BridgeError("unavailable", "This phone cannot be a USB host.")
        // A question is up for the person; a second request meanwhile would stack another.
        if (choosing) throw BridgeError("busy", "The board's USB port is being chosen already.")
        choosing = true
        try {
            return openChosen(baudRate)
        } finally {
            choosing = false
        }
    }

    private suspend fun openChosen(baudRate: Int): JsonObject {
        val started = generation
        val boards = ports.boards()
        if (boards.isEmpty()) {
            throw BridgeError(
                "failed",
                "No board found on the USB cable. Connect the DK's J-Link USB port to the phone (with a USB OTG " +
                    "adapter if the phone needs one), switch the DK on, and try again.",
            )
        }
        val board = if (boards.size == 1) {
            ports.permit(boards[0]) ?: throw notAllowed()
        } else {
            // Android's question for each J-Link not allowed yet, so the list shows their serial numbers;
            // one the person refused is not offered.
            val allowed = boards.mapNotNull { ports.permit(it) }
            if (allowed.isEmpty()) throw notAllowed()
            if (generation != started) throw left()
            chooser.choose(allowed)
                ?: throw BridgeError("cancelled", "No board was chosen. Choose the board's J-Link when the app asks.")
        }
        // The page was reloaded or closed while a question was up: nothing opens for it.
        if (generation != started) throw left()
        // One board at a time: while the page has a port of one open, another is refused.
        val held = open.values.firstOrNull()?.board
        if (held != null && held.key != board.key) {
            throw BridgeError("busy", "This page has another board's port open already. Close it first, then connect this board.")
        }
        // The console (VCOM1, the last) first, then the other one.
        val index = (board.ports - 1 downTo 0).firstOrNull { it !in open }
            ?: throw BridgeError("busy", "Every port of the board is open already.")
        val token = Any()
        val line = try {
            ports.open(
                board,
                index,
                baudRate,
                onData = { bytes -> scope.launch { received(index, token, bytes) } },
                onError = { scope.launch { lost(index, token) } },
            )
        } catch (e: Exception) {
            throw BridgeError("failed", "The port could not be opened. Another app may have it: close that app, unplug the board and plug it in again.")
        }
        if (generation != started) {
            runCatching { line.close() }
            throw left()
        }
        open[index] = Open(line, board, token)
        return buildJsonObject {
            put("port", index)
            put("ports", board.ports)
        }
    }

    suspend fun write(params: JsonObject): JsonObject {
        val port = params.whole("port").toInt()
        val line = open[port]?.line ?: throw BridgeError("failed", "That port is not open.")
        val bytes = try {
            Base64.getDecoder().decode(params.text("data"))
        } catch (e: IllegalArgumentException) {
            throw BridgeError("bad_request", "data: not base64")
        }
        try {
            line.write(bytes)
        } catch (e: Exception) {
            throw BridgeError("failed", "The write to the board did not go.")
        }
        return EMPTY
    }

    suspend fun close(params: JsonObject): JsonObject {
        open.remove(params.whole("port").toInt())?.let { runCatching { it.line.close() } }
        return EMPTY
    }

    /** Every port closed: the page went away, or the app is done. An open still waiting for the person is dropped. */
    suspend fun closeAll() {
        generation += 1
        val lines = open.values.map { it.line }
        open.clear()
        for (line in lines) runCatching { line.close() }
    }

    /**
     * A J-Link came off the cable ([address], as UsbBoard.address has it; null for any): its ports are
     * closed and the page told. Another board's ports stay open.
     */
    fun unplugged(address: String? = null) {
        for ((port, entry) in open.entries.toList()) {
            if (address == null || entry.board.address == address) lost(port, entry.token, "unplugged")
        }
    }

    /** Bytes from a port's reader; none from a line closed before, even when its number is open again. */
    private fun received(port: Int, token: Any, bytes: ByteArray) {
        if (open[port]?.token !== token || bytes.isEmpty()) return
        emit("usb.data", buildJsonObject {
            put("port", port)
            put("data", Base64.getEncoder().encodeToString(bytes))
        })
    }

    private fun lost(port: Int, token: Any, reason: String = "failed") {
        val entry = open[port]?.takeIf { it.token === token } ?: return
        open.remove(port)
        scope.launch { runCatching { entry.line.close() } }
        emit("usb.closed", buildJsonObject {
            put("port", port)
            put("reason", reason)
        })
    }

    private fun notAllowed() =
        BridgeError("cancelled", "The app was not allowed to use the board's USB port. Choose Allow when Android asks.")

    private fun left() = BridgeError("cancelled", "The page was left before a board was chosen.")

    private companion object {
        val EMPTY = JsonObject(emptyMap())
    }
}

/** A SEGGER J-Link on the cable, as the question which board lists it: by product name and serial number. */
data class UsbBoard(
    /** Where it is plugged in now (UsbDevice.deviceName): another place after a replug. */
    val address: String,
    /** Its manufacturer and product name, as it gives them ("SEGGER J-Link"). */
    val name: String,
    /** Its USB serial number; null until Android lets the app use it (Android 10 and later). */
    val serial: String?,
    /** Its virtual COM ports, at most [MAX_PORTS]. */
    val ports: Int,
) {
    /** Which board it is, the same across a replug: its serial number, else where it is plugged in. */
    val key: String get() = serial ?: address

    /** As the question lists it: "SEGGER J-Link (001050012345), 2 ports". */
    val title: String
        get() = buildString {
            append(name)
            serial?.let { append(" ($it)") }
            append(if (ports == 1) ", 1 port" else ", $ports ports")
        }

    companion object {
        /** A port index (usb.open's `port`) is at most 7 (apps/shared/bridge.json). */
        const val MAX_PORTS = 8
    }
}

/** The J-Links on the cable, as ShellUsb needs them: AndroidUsbPorts on a phone, a fake in the tests. */
interface UsbPorts {
    val hasHost: Boolean

    /** Every SEGGER J-Link on the cable, in the order Android numbered them; empty when there is none. */
    fun boards(): List<UsbBoard>

    /**
     * Whether the app may use [board]: Android asks the person the first time for each device. The board as
     * read with the permission (its serial number), or null when refused or no longer on the cable.
     */
    suspend fun permit(board: UsbBoard): UsbBoard?

    /** Opens port [index] of [board] at [baudRate], 8N1; [onData] and [onError] come from a reading thread. */
    suspend fun open(board: UsbBoard, index: Int, baudRate: Int, onData: (ByteArray) -> Unit, onError: () -> Unit): UsbLine
}

/** The question which board, when more than one J-Link is on the cable: a dialog on the phone, a fake in the tests. */
fun interface UsbChooser {
    /** One of [boards], or null when the person cancels. */
    suspend fun choose(boards: List<UsbBoard>): UsbBoard?
}

/** One open port. */
interface UsbLine {
    suspend fun write(bytes: ByteArray)

    suspend fun close()
}
