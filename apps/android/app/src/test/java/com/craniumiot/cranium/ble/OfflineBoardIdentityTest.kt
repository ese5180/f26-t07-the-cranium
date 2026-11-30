package com.craniumiot.cranium.ble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class OfflineBoardIdentityTest {
    @Test
    fun `parses the board SoC id`() {
        assertEquals("fe5b26c0c5b1dcd7", parseOfflineBoardIdentity("fe5b26c0c5b1dcd7".toByteArray(Charsets.US_ASCII)))
    }

    @Test
    fun `refuses malformed identity values`() {
        for (value in listOf("", "fe5b26c0c5b1dcd", "fe5b26c0c5b1dcd77", "FE5B26C0C5B1DCD7", "fe5b26c0c5b1dcdg")) {
            assertNull(value, parseOfflineBoardIdentity(value.toByteArray(Charsets.US_ASCII)))
        }
        assertNull(parseOfflineBoardIdentity(ByteArray(16) { 0xff.toByte() }))
        assertNull(parseOfflineBoardIdentity(null))
    }
}
