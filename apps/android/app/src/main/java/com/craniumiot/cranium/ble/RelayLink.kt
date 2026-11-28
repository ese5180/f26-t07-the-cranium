package com.craniumiot.cranium.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothSocket
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.ParcelUuid
import androidx.annotation.RequiresApi
import com.craniumiot.cranium.core.RelayCandidates
import com.craniumiot.cranium.core.RelayProtocol
import com.craniumiot.cranium.core.RelayPump
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.IOException
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

/**
 * The Bluetooth relay for one board (firmware 1.21.0, docs/ble-relay.md): this phone carries the board's own
 * TLS connection to AWS IoT. It finds a board advertising the relay service, reads the PSM over GATT, opens
 * the L2CAP channel (API 29 and later) and lets [RelayPump] decide; TCP is a plain [Socket], with no TLS of its
 * own, since the bytes are the board's TLS already, and only to the fleet's [endpoint].
 *
 * The board's PSM can be read only on a link paired with its own passkey: the read is what makes Android ask for
 * it, and the channel opens on that paired link ([BluetoothDevice.createL2capChannel], which needs it too). A
 * pairing that fails (a wrong passkey, none typed, or the board letting the link go meanwhile) ends the relay with
 * state "stopped", and the app does not try again by itself: each wrong passkey counts towards the board's lock
 * (docs/ble-relay.md, "Pairing"). Each side is read on its own coroutine and written with
 * blocking writes, so a slow side holds the other back: L2CAP's credits stop the board, TCP's window the server.
 *
 * A board that turns out to be another one is let go, and the next one tried; a board that goes out of reach is
 * looked for again until [stop]. [onStatus] is called on [scope]'s thread.
 */
@SuppressLint("MissingPermission")
@RequiresApi(Build.VERSION_CODES.Q)
class RelayLink(
    private val context: Context,
    private val scope: CoroutineScope,
    private val thing: String?,
    /** The name the board the person picked advertises (`Cranium-XXXX`), null for any board. */
    private val bluetoothName: String?,
    private val endpoint: String,
    private val onStatus: (Status) -> Unit,
) {
    data class Status(val state: String, val thing: String?, val bytesUp: Long, val bytesDown: Long, val error: String?)

    @Volatile
    var status = Status("looking", null, 0, 0, null)
        private set

    private var job: Job? = null
    private val tried = mutableSetOf<String>()
    /** Boards whose HELLO named another one, left alone a while. Used on [scope]'s thread and the scan's. */
    private val rule = RelayCandidates()
    /** What a blocking connect may be waiting on, for [stop] to close: cancelling does not interrupt it. */
    @Volatile private var openChannel: BluetoothSocket? = null
    @Volatile private var openServer: Socket? = null
    private val adapter get() = (context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter

    fun start() {
        if (job != null) return
        job = scope.launch {
            while (isActive) {
                report(status.copy(state = "looking"))
                val device = find() ?: continue
                tried += device.address
                val words = try {
                    relay(device)
                } catch (e: PairingFailed) {
                    // No other try: the next could be another wrong passkey, and three lock the board's.
                    report(status.copy(state = "stopped", error = e.words))
                    return@launch
                } catch (e: IOException) {
                    "The board went out of reach."
                }
                report(status.copy(state = "looking", error = words))
            }
        }
    }

    suspend fun stop() {
        val running = job
        job = null
        // First what a blocking connect or read waits on, so that Stop answers at once.
        runCatching { openChannel?.close() }
        runCatching { openServer?.close() }
        running?.cancelAndJoin()
        report(status.copy(state = "stopped"))
    }

    private fun report(next: Status) {
        status = next
        scope.launch { onStatus(next) }
    }

    /** The next board offering the relay that was not tried yet; null after 10 s with none, which starts over. */
    private suspend fun find(): BluetoothDevice? {
        val scanner = adapter?.takeIf { it.isEnabled }?.bluetoothLeScanner
        if (scanner == null) {
            report(status.copy(state = "looking", error = "Bluetooth is off. Switch it on."))
            kotlinx.coroutines.delay(SCAN_MS)
            return null
        }
        val found = withTimeoutOrNull(SCAN_MS) {
            suspendCancellableCoroutine { waiting ->
                val callback = object : ScanCallback() {
                    override fun onScanResult(callbackType: Int, result: ScanResult) {
                        val address = result.device.address
                        // Only the board the person picked, by the name it advertises, before any pairing: pairing
                        // comes before HELLO, and a passkey typed for one board counts on another's lock.
                        val advertised = result.scanRecord?.deviceName ?: runCatching { result.device.name }.getOrNull()
                        val named = RelayCandidates.isNamed(advertised, bluetoothName)
                        val allowed = synchronized(rule) { rule.mayTry(address, System.currentTimeMillis()) }
                        if (address in tried || !allowed || !named || !waiting.isActive) return
                        scanner.stopScan(this)
                        waiting.resume(result.device)
                    }
                }
                val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(UUID.fromString(RelayProtocol.SERVICE_UUID))).build()
                val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
                scanner.startScan(listOf(filter), settings, callback)
                waiting.invokeOnCancellation { runCatching { scanner.stopScan(callback) } }
            }
        }
        if (found == null) tried.clear()
        return found
    }

    private class PairingFailed(val words: String) : Exception(words)

    /**
     * One board, from connecting to the end of its channel. Returns why it ended, in words, or throws
     * [PairingFailed].
     */
    private suspend fun relay(device: BluetoothDevice): String? {
        report(status.copy(state = "connecting", error = null))
        val psm = CompletableDeferred<Int>()
        val asked = AtomicBoolean(false)
        val reader = psmReader(psm) {
            asked.set(true)
            report(status.copy(state = "pairing", error = null))
        }
        val gatt = device.connectGatt(context.applicationContext, false, reader, BluetoothDevice.TRANSPORT_LE)
        var channel: BluetoothSocket? = null
        try {
            val number = try {
                withTimeoutOrNull(PAIRING_MS) { psm.await() }
            } catch (e: IOException) {
                // The board lets a link go whose pairing failed.
                if (asked.get()) throw PairingFailed(NOT_PAIRED) else throw e
            }
            when {
                number == null && asked.get() -> throw PairingFailed(NOT_PAIRED_IN_TIME)
                number == null -> return "The board did not open the relay in time."
                number < 0 -> throw PairingFailed(NOT_PAIRED)
                number == 0 -> return "The board's relay is not listening yet."
            }
            report(status.copy(state = "connecting", error = null))
            channel = device.createL2capChannel(number!!)
            openChannel = channel
            withContext(Dispatchers.IO) { channel.connect() }
            return pipe(channel)
        } finally {
            openChannel = null
            runCatching { channel?.close() }
            gatt.disconnect()
            gatt.close()
        }
    }

    /** The PSM, 0 for a board that does not offer it, or -1 for a read refused because the pairing failed. */
    private fun psmReader(psm: CompletableDeferred<Int>, onPairing: () -> Unit) = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
            if (newState == BluetoothProfile.STATE_CONNECTED) gatt.discoverServices()
            else if (newState == BluetoothProfile.STATE_DISCONNECTED) psm.completeExceptionally(IOException("gone"))
        }

        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
            val characteristic = gatt.getService(UUID.fromString(RelayProtocol.SERVICE_UUID))
                ?.getCharacteristic(UUID.fromString(RelayProtocol.PSM_UUID))
            if (characteristic == null) {
                psm.complete(0)
                return
            }
            // The PSM needs the pairing: Android asks for the passkey now, and reads once it has paired.
            onPairing()
            gatt.readCharacteristic(characteristic)
        }

        @Deprecated("Before Android 13")
        @Suppress("DEPRECATION")
        override fun onCharacteristicRead(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
            if (Build.VERSION.SDK_INT < 33) take(characteristic.value, status)
        }

        override fun onCharacteristicRead(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray, status: Int) =
            take(value, status)

        private fun take(value: ByteArray?, status: Int) {
            if (status != BluetoothGatt.GATT_SUCCESS) psm.complete(-1)
            else if (value == null || value.size < 2) psm.complete(0)
            else psm.complete((value[0].toInt() and 0xff) or ((value[1].toInt() and 0xff) shl 8))
        }
    }

    /** The channel's life: both ways at once, until the pump ends it or a side goes. */
    private suspend fun pipe(channel: BluetoothSocket): String? = coroutineScope {
        val pump = RelayPump(thing, endpoint)
        val lock = Mutex()
        val toBoard = Mutex()
        val toServer = Mutex()
        var server: Socket? = null
        var serverJob: Job? = null
        val ended = CompletableDeferred<String?>()

        suspend fun write(out: OutputStream, guard: Mutex, bytes: ByteArray) = guard.withLock {
            withContext(Dispatchers.IO) {
                out.write(bytes)
                out.flush()
            }
        }

        lateinit var perform: suspend (List<RelayPump.Action>) -> Unit
        suspend fun step(take: RelayPump.() -> List<RelayPump.Action>) {
            val actions = lock.withLock { pump.take() }
            perform(actions)
            report(Status(
                state = when (pump.state) {
                    is RelayPump.State.Relaying -> "relaying"
                    is RelayPump.State.Ended -> status.state
                    else -> "ready"
                },
                thing = pump.thing ?: status.thing,
                bytesUp = pump.bytesUp,
                bytesDown = pump.bytesDown,
                error = null,
            ))
        }

        perform = { actions ->
            for (action in actions) {
                when (action) {
                    is RelayPump.Action.ToBoard -> runCatching { write(channel.outputStream, toBoard, action.bytes) }
                        .onFailure { ended.complete("The board went out of reach.") }
                    is RelayPump.Action.Connect -> {
                        serverJob?.cancel()
                        serverJob = launch {
                            val socket = Socket()
                            openServer = socket
                            val connected = runCatching {
                                withContext(Dispatchers.IO) { socket.connect(InetSocketAddress(action.host, action.port), CONNECT_MS) }
                            }.isSuccess
                            if (!connected) {
                                runCatching { socket.close() }
                                step { serverFailed() }
                                return@launch
                            }
                            server = socket
                            step { serverConnected() }
                            val buffer = ByteArray(BUFFER)
                            while (isActive) {
                                val count = runCatching { withContext(Dispatchers.IO) { socket.getInputStream().read(buffer) } }.getOrDefault(-1)
                                if (count < 0) break
                                if (count > 0) step { fromServer(buffer.copyOf(count)) }
                            }
                            if (server === socket) {
                                server = null
                                runCatching { socket.close() }
                                step { serverClosed() }
                            }
                        }
                    }
                    is RelayPump.Action.ToServer -> {
                        val socket = server
                        if (socket != null) {
                            runCatching { write(socket.getOutputStream(), toServer, action.bytes) }.onFailure {
                                if (server === socket) {
                                    server = null
                                    runCatching { socket.close() }
                                    step { serverClosed() }
                                }
                            }
                        }
                    }
                    RelayPump.Action.CloseServer -> {
                        val socket = server
                        server = null
                        serverJob?.cancel()
                        runCatching { socket?.close() }
                    }
                    RelayPump.Action.CloseChannel -> {
                        if (pump.wrongBoard) {
                            synchronized(rule) { rule.wrongBoard(channel.remoteDevice.address, System.currentTimeMillis()) }
                        }
                        ended.complete((pump.state as? RelayPump.State.Ended)?.words)
                    }
                }
            }
        }

        val boardJob = launch {
            val buffer = ByteArray(BUFFER)
            while (isActive) {
                val count = runCatching { withContext(Dispatchers.IO) { channel.inputStream.read(buffer) } }.getOrDefault(-1)
                if (count < 0) {
                    step { channelClosed() }
                    ended.complete("The board went out of reach.")
                    break
                }
                if (count > 0) step { fromBoard(buffer.copyOf(count)) }
            }
        }

        try {
            ended.await()
        } finally {
            openServer = null
            runCatching { server?.close() }
            runCatching { channel.close() }
            serverJob?.cancel()
            boardJob.cancel()
        }
    }

    private companion object {
        const val SCAN_MS = 10_000L
        /** From connecting to the PSM, the person typing the passkey into the system's box included. */
        const val PAIRING_MS = 60_000L
        const val NOT_PAIRED = "The board did not pair. Start the relay again and type the passkey that Board setup showed."
        const val NOT_PAIRED_IN_TIME =
            "The board did not pair in time. Start the relay again and type the passkey that Board setup showed."
        const val CONNECT_MS = 10_000
        const val BUFFER = 4096
    }
}
