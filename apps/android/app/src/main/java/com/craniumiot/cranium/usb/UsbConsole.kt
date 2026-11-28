package com.craniumiot.cranium.usb

import android.app.Application
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import com.craniumiot.cranium.core.SerialLink
import com.craniumiot.cranium.core.SerialRules
import com.craniumiot.cranium.core.SerialSession
import com.hoho.android.usbserial.driver.CdcAcmSerialDriver
import com.hoho.android.usbserial.driver.UsbSerialPort
import com.hoho.android.usbserial.util.SerialInputOutputManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.time.LocalTime
import java.time.format.DateTimeFormatter

/**
 * The serial console over a USB cable: the board's J-Link, a SEGGER device (vendor 0x1366), shows
 * two CDC ACM virtual COM ports, and the application's console is the second, VCOM1, at 115200
 * 8N1. The phone has to be a USB host (USB OTG) and the person has to allow the app to use the
 * device, which Android asks for. What is typed goes over the cable to the board and nowhere else.
 *
 * Which board (#348): with more than one J-Link on the cable (two DKs on a hub), Connect asks which one,
 * by product name and serial number ([ProbeChoice]); Android asks first for each J-Link it has not allowed
 * yet, so the list can show their serial numbers. "Try the other port" stays on the J-Link that was open,
 * and when that one is no longer on the cable it opens nothing.
 */
class UsbConsole(private val app: Application, private val scope: CoroutineScope) {

    /** A J-Link that is plugged in: where (UsbDevice.deviceName), and its serial number once Android shows it. */
    data class Probe(
        val name: String,
        val ports: Int,
        val deviceId: Int,
        val address: String = "",
        val serial: String? = null,
    ) {
        /** As the question which board lists it: "SEGGER J-Link (001050012345), 2 ports". */
        val title: String
            get() = buildString {
                append(name)
                append(if (serial != null) " ($serial)" else " at $address")
                append(if (ports == 1) ", 1 port" else ", $ports ports")
            }

        /** Whether [chosen] is this J-Link: plugged in at the same time (Android's device id) and, once known, the same serial number. */
        fun isSameAs(chosen: Probe): Boolean = deviceId == chosen.deviceId && (chosen.serial == null || serial == chosen.serial)
    }

    data class UsbState(
        /** The J-Links the phone sees now. */
        val probes: List<Probe> = emptyList(),
        /** The port of the probe that is open or being opened, 0 or 1. */
        val port: Int? = null,
        val ports: Int = 0,
        val askingPermission: Boolean = false,
        val usbHost: Boolean = true,
        /** The J-Link that is open or being opened. */
        val probe: Probe? = null,
        /** While the question which board is up: the J-Links to choose from. */
        val choosing: List<Probe>? = null,
    )

    val session = SerialSession(scope) { LocalTime.now().format(TIME) }

    private val _usb = MutableStateFlow(UsbState())
    val usb: StateFlow<UsbState> = _usb.asStateFlow()

    private val manager: UsbManager? = app.getSystemService(UsbManager::class.java)

    @OptIn(ExperimentalCoroutinesApi::class)
    private val writer = Dispatchers.IO.limitedParallelism(1)

    /** Android's question that is up: the device's id, and the answer. */
    private var asking: Pair<Int, CompletableDeferred<Boolean>>? = null

    /** The question which board, while it is up. */
    private var choice: CompletableDeferred<Probe?>? = null
    private var open: Opened? = null
    private var registered = false

    private class Opened(val device: UsbDevice, val port: UsbSerialPort, val connection: UsbDeviceConnection, val io: SerialInputOutputManager)

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                ACTION_PERMISSION -> {
                    val device = IntentCompat.getParcelableExtra(intent, UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
                    val granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
                    asking?.let { (id, answer) -> if (device == null || device.deviceId == id) answer.complete(granted) }
                }
                UsbManager.ACTION_USB_DEVICE_DETACHED -> {
                    val device = IntentCompat.getParcelableExtra(intent, UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
                    scope.launch {
                        if (device != null && open?.device?.deviceId == device.deviceId) session.lost(SerialRules.UNPLUGGED)
                        look()
                    }
                }
                UsbManager.ACTION_USB_DEVICE_ATTACHED -> scope.launch { look() }
            }
        }
    }

    /** Start listening for the cable and for the answer to the permission question. */
    fun start() {
        if (registered) return
        registered = true
        val filter = IntentFilter().apply {
            addAction(ACTION_PERMISSION)
            addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
            addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
        }
        ContextCompat.registerReceiver(app, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        look()
    }

    fun stop() {
        if (!registered) return
        registered = false
        runCatching { app.unregisterReceiver(receiver) }
        asking?.second?.complete(false)
        choice?.complete(null)
    }

    /** Look at what is plugged in. */
    fun look() {
        val host = app.packageManager.hasSystemFeature("android.hardware.usb.host") && manager != null
        val probes = jlinks().map { device ->
            Probe(
                name = listOfNotNull(device.manufacturerName, device.productName).joinToString(" ").ifEmpty { "SEGGER J-Link" },
                ports = CdcAcmSerialDriver(device).ports.size,
                deviceId = device.deviceId,
                address = device.deviceName,
                serial = serialOf(device),
            )
        }
        _usb.update { it.copy(probes = probes, usbHost = host) }
    }

    private fun jlinks(): List<UsbDevice> =
        manager?.deviceList?.values?.filter { it.vendorId == SerialRules.SEGGER_VENDOR_ID }.orEmpty().sortedBy { it.deviceId }

    /** Android shows a device's serial number only once the person has allowed the app to use it (Android 10 on). */
    private fun serialOf(device: UsbDevice): String? = runCatching { device.serialNumber }.getOrNull()?.trim()?.ifEmpty { null }

    /** [probe]'s device, while it is still on the cable and still the same J-Link. */
    private fun device(probe: Probe): UsbDevice? =
        jlinks().firstOrNull { it.deviceId == probe.deviceId }?.takeIf { probe.serial == null || serialOf(it) == probe.serial }

    /**
     * Connect to the console: on [port] if given, else the second port (VCOM1) where there are two, of
     * [probe] if given (the J-Link that was open), else of the only J-Link on the cable, else of the one the
     * person chooses. Android asks the person first if the app may use the device.
     */
    fun connect(port: Int? = null, probe: Probe? = null) {
        if (session.isOpen || session.state.value.phase != SerialSession.Phase.IDLE) return
        session.setPhase(SerialSession.Phase.OPENING, problem = null)
        scope.launch { connecting(port, probe) }
    }

    private suspend fun connecting(port: Int?, wanted: Probe?) {
        look()
        val probe = when (val choice = ProbeChoice.of(_usb.value.probes, wanted)) {
            ProbeChoice.None -> return session.failedToOpen(
                "No board found on the USB cable. Connect the DK's J-Link USB port to the phone (with a USB OTG adapter if " +
                    "the phone needs one), switch the DK on, and try again.",
            )
            ProbeChoice.Gone -> return session.failedToOpen(GONE)
            is ProbeChoice.Use -> choice.probe
            is ProbeChoice.Ask -> {
                // Android's question for each J-Link not allowed yet, so the list shows their serial numbers;
                // one the person refused is not offered.
                val allowed = choice.probes.filter { jlink -> device(jlink)?.let { permit(it) } == true }.map { it.deviceId }
                look()
                val offered = _usb.value.probes.filter { it.deviceId in allowed }
                if (offered.isEmpty()) return session.failedToOpen(NOT_ALLOWED)
                ask(offered) ?: return session.failedToOpen("No board was chosen. Connect again and choose the board's J-Link.")
            }
        }
        val device = device(probe) ?: return session.failedToOpen(GONE)
        val count = CdcAcmSerialDriver(device).ports.size
        val chosen = (port ?: if (count >= 2) 1 else 0).coerceIn(0, maxOf(0, count - 1))
        _usb.update { it.copy(port = chosen, ports = count, probe = probe) }
        if (!permit(device)) return session.failedToOpen(NOT_ALLOWED)
        openPort(device, chosen)
    }

    /** Whether the app may use [device]: Android asks the person the first time, one device at a time. */
    private suspend fun permit(device: UsbDevice): Boolean {
        val usb = manager ?: return false
        if (usb.hasPermission(device)) return true
        asking?.second?.complete(false)
        val answer = CompletableDeferred<Boolean>()
        asking = device.deviceId to answer
        _usb.update { it.copy(askingPermission = true) }
        val intent = Intent(ACTION_PERMISSION).setPackage(app.packageName)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        usb.requestPermission(device, PendingIntent.getBroadcast(app, 0, intent, flags))
        return try {
            answer.await()
        } finally {
            if (asking?.second === answer) asking = null
            _usb.update { it.copy(askingPermission = false) }
        }
    }

    /** The question which board: one of [probes], or null when the person cancels. */
    private suspend fun ask(probes: List<Probe>): Probe? {
        choice?.complete(null)
        val answer = CompletableDeferred<Probe?>()
        choice = answer
        _usb.update { it.copy(choosing = probes) }
        return try {
            answer.await()
        } finally {
            if (choice === answer) choice = null
            _usb.update { it.copy(choosing = null) }
        }
    }

    /** The person's answer to the question which board: one of [UsbState.choosing], or null for Cancel. */
    fun choose(probe: Probe?) {
        choice?.complete(probe)
    }

    /** No answer on this port: the other one carries the console, on the same J-Link. */
    fun tryOtherPort() {
        val current = _usb.value.port ?: 0
        val count = _usb.value.ports
        val probe = _usb.value.probe
        scope.launch {
            session.disconnect()
            connect(if (count >= 2) 1 - current else current, probe)
        }
    }

    fun disconnect() {
        scope.launch { session.disconnect() }
    }

    private suspend fun openPort(device: UsbDevice, index: Int) {
        val usb = manager ?: return
        val opened = withContext(Dispatchers.IO) {
            runCatching {
                val connection = usb.openDevice(device) ?: throw IOException("no connection")
                val port = CdcAcmSerialDriver(device).ports[index]
                try {
                    port.open(connection)
                    port.setParameters(SerialRules.BAUD_RATE, UsbSerialPort.DATABITS_8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE)
                    runCatching { port.dtr = true }
                } catch (e: Exception) {
                    runCatching { port.close() }
                    runCatching { connection.close() }
                    throw e
                }
                port to connection
            }
        }
        val (port, connection) = opened.getOrElse {
            session.failedToOpen(
                "The port could not be opened. Another app may have it: close that app, unplug the board and plug it in again.",
            )
            return
        }
        val io = SerialInputOutputManager(port, object : SerialInputOutputManager.Listener {
            override fun onNewData(data: ByteArray) {
                val copy = data.copyOf()
                scope.launch { session.received(copy) }
            }

            override fun onRunError(e: Exception) {
                scope.launch { if (open?.port === port) session.lost(SerialRules.UNPLUGGED) }
            }
        })
        val current = Opened(device, port, connection, io)
        open = current
        io.start()
        session.attach(object : SerialLink {
            override suspend fun write(bytes: ByteArray) = withContext(writer) { port.write(bytes, WRITE_TIMEOUT_MS) }

            override suspend fun close() = withContext(writer) {
                if (open === current) open = null
                runCatching { io.listener = null }
                runCatching { io.stop() }
                runCatching { port.close() }
                runCatching { connection.close() }
                Unit
            }
        })
    }

    companion object {
        private const val ACTION_PERMISSION = "com.craniumiot.cranium.USB_PERMISSION"
        private const val WRITE_TIMEOUT_MS = 2_000
        private const val NOT_ALLOWED = "The app was not allowed to use the board's USB port. Connect again and choose Allow when Android asks."
        private const val GONE = "That board's J-Link is no longer on the cable. Connect again and choose the board."
        private val TIME: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm:ss")
    }
}
