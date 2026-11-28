package com.craniumiot.cranium.usb

import org.junit.Assert.assertEquals
import org.junit.Test

/** The classic serial console's choice of J-Link (#348): never the first on the cable when there are two. */
class ProbeChoiceTest {
    private val a = UsbConsole.Probe("SEGGER J-Link", 2, deviceId = 1002, address = "/dev/bus/usb/001/002", serial = "001050000001")
    private val b = UsbConsole.Probe("SEGGER J-Link", 2, deviceId = 1003, address = "/dev/bus/usb/001/003", serial = "001050000002")

    @Test
    fun `with two J-Links and none chosen it asks, listing both`() {
        assertEquals(ProbeChoice.Ask(listOf(a, b)), ProbeChoice.of(listOf(a, b), chosen = null))
        assertEquals(ProbeChoice.Ask(listOf(b, a)), ProbeChoice.of(listOf(b, a), chosen = null))
    }

    @Test
    fun `the chosen J-Link is the one opened, not the first on the cable`() {
        assertEquals(ProbeChoice.Use(b), ProbeChoice.of(listOf(a, b), chosen = b))
        // Chosen before Android showed its serial number: the same device, now with it.
        assertEquals(ProbeChoice.Use(b), ProbeChoice.of(listOf(a, b), chosen = b.copy(serial = null)))
    }

    @Test
    fun `one J-Link is used without a question, none is none`() {
        assertEquals(ProbeChoice.Use(a), ProbeChoice.of(listOf(a), chosen = null))
        assertEquals(ProbeChoice.None, ProbeChoice.of(emptyList(), chosen = null))
    }

    @Test
    fun `a chosen J-Link that is gone is not replaced by another`() {
        // B came off the cable: A, alone now, is not opened in its place ("Try the other port").
        assertEquals(ProbeChoice.Gone, ProbeChoice.of(listOf(a), chosen = b))
        // B plugged in again is another device (a new id), so Connect asks again.
        val replugged = b.copy(deviceId = 1005, address = "/dev/bus/usb/001/005")
        assertEquals(ProbeChoice.Gone, ProbeChoice.of(listOf(a, replugged), chosen = b))
        // Another board at that device id is not the chosen one.
        assertEquals(ProbeChoice.Gone, ProbeChoice.of(listOf(a, b.copy(serial = "001050000009")), chosen = b))
        assertEquals(ProbeChoice.Gone, ProbeChoice.of(emptyList(), chosen = b))
    }

    @Test
    fun `the question names each J-Link by serial number, else by where it is`() {
        assertEquals("SEGGER J-Link (001050000001), 2 ports", a.title)
        assertEquals("SEGGER J-Link at /dev/bus/usb/001/003, 1 port", b.copy(serial = null, ports = 1).title)
    }
}
