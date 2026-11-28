package com.craniumiot.cranium.shell

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import com.craniumiot.cranium.core.SerialRules
import com.hoho.android.usbserial.driver.CdcAcmSerialDriver
import com.hoho.android.usbserial.driver.UsbSerialPort
import com.hoho.android.usbserial.util.SerialInputOutputManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.withContext
import java.io.IOException

/**
 * UsbPorts on the phone, with the classic console's pieces (usb/UsbConsole.kt): every SEGGER J-Link (vendor
 * 0x1366) on the cable, their CDC ACM ports through usb-serial-for-android, Android's permission question for
 * each, and [onDetached] with the address (UsbDevice.deviceName) of a J-Link that comes off the cable.
 */
class AndroidUsbPorts(private val app: Context, private val onDetached: (String) -> Unit) : UsbPorts {
    private val manager: UsbManager? = app.getSystemService(UsbManager::class.java)

    /** Android's question that is up: the J-Link's address, and the answer. */
    private var asking: Pair<String, CompletableDeferred<Boolean>>? = null
    private var registered = false

    @OptIn(ExperimentalCoroutinesApi::class)
    private val writer = Dispatchers.IO.limitedParallelism(1)

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val device = IntentCompat.getParcelableExtra(intent, UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
            when (intent.action) {
                ACTION_PERMISSION -> asking?.let { (address, answer) ->
                    if (device == null || device.deviceName == address) {
                        answer.complete(intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false))
                    }
                }
                UsbManager.ACTION_USB_DEVICE_DETACHED ->
                    if (device?.vendorId == SerialRules.SEGGER_VENDOR_ID) onDetached(device.deviceName)
            }
        }
    }

    override val hasHost: Boolean
        get() = manager != null && app.packageManager.hasSystemFeature("android.hardware.usb.host")

    private fun jlinks(): List<UsbDevice> =
        manager?.deviceList?.values?.filter { it.vendorId == SerialRules.SEGGER_VENDOR_ID }.orEmpty().sortedBy { it.deviceId }

    /** Android shows a device's serial number only once the person has allowed the app to use it (Android 10 on). */
    private fun serialOf(device: UsbDevice): String? = runCatching { device.serialNumber }.getOrNull()?.trim()?.ifEmpty { null }

    private fun board(device: UsbDevice) = UsbBoard(
        address = device.deviceName,
        name = listOfNotNull(device.manufacturerName, device.productName).joinToString(" ").trim().ifEmpty { "SEGGER J-Link" },
        serial = serialOf(device),
        ports = minOf(UsbBoard.MAX_PORTS, CdcAcmSerialDriver(device).ports.size),
    )

    /** [board]'s device, while it is still where it was and still the same J-Link. */
    private fun device(board: UsbBoard): UsbDevice? =
        jlinks().firstOrNull { it.deviceName == board.address }?.takeIf { board.serial == null || serialOf(it) == board.serial }

    override fun boards(): List<UsbBoard> = jlinks().map(::board)

    private fun listen() {
        if (registered) return
        registered = true
        val filter = IntentFilter().apply {
            addAction(ACTION_PERMISSION)
            addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
        }
        ContextCompat.registerReceiver(app, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    fun release() {
        if (!registered) return
        registered = false
        runCatching { app.unregisterReceiver(receiver) }
        asking?.second?.complete(false)
    }

    override suspend fun permit(board: UsbBoard): UsbBoard? {
        val usb = manager ?: return null
        val device = device(board) ?: return null
        listen()
        if (!usb.hasPermission(device) && !ask(usb, device)) return null
        // With the permission Android shows the serial number, which says which board it is.
        return board(device)
    }

    /** Android's question for [device]; one at a time, as ShellUsb asks. */
    private suspend fun ask(usb: UsbManager, device: UsbDevice): Boolean {
        asking?.let { (address, answer) ->
            if (address == device.deviceName) return answer.await()
            answer.complete(false)
        }
        val answer = CompletableDeferred<Boolean>()
        asking = device.deviceName to answer
        val intent = Intent(ACTION_PERMISSION).setPackage(app.packageName)
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        usb.requestPermission(device, PendingIntent.getBroadcast(app, 0, intent, flags))
        return try {
            answer.await()
        } finally {
            if (asking?.second === answer) asking = null
        }
    }

    override suspend fun open(board: UsbBoard, index: Int, baudRate: Int, onData: (ByteArray) -> Unit, onError: () -> Unit): UsbLine {
        val usb = manager ?: throw IOException("no USB")
        // The very J-Link that was chosen, or none: never another one in its place.
        val device = device(board) ?: throw IOException("that J-Link is no longer on the cable")
        val (port, connection) = withContext(Dispatchers.IO) {
            val connection = usb.openDevice(device) ?: throw IOException("no connection")
            val port = CdcAcmSerialDriver(device).ports[index]
            try {
                port.open(connection)
                port.setParameters(baudRate, UsbSerialPort.DATABITS_8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE)
                runCatching { port.dtr = true }
            } catch (e: Exception) {
                runCatching { port.close() }
                runCatching { connection.close() }
                throw e
            }
            port to connection
        }
        val io = SerialInputOutputManager(port, object : SerialInputOutputManager.Listener {
            override fun onNewData(data: ByteArray) = onData(data.copyOf())

            override fun onRunError(e: Exception) = onError()
        })
        io.start()
        return object : UsbLine {
            override suspend fun write(bytes: ByteArray) = withContext(writer) { port.write(bytes, WRITE_TIMEOUT_MS) }

            override suspend fun close() = withContext(writer) {
                runCatching { io.listener = null }
                runCatching { io.stop() }
                runCatching { port.close() }
                runCatching { connection.close() }
                Unit
            }
        }
    }

    private companion object {
        const val ACTION_PERMISSION = "com.craniumiot.cranium.SHELL_USB_PERMISSION"
        const val WRITE_TIMEOUT_MS = 5_000
    }
}
